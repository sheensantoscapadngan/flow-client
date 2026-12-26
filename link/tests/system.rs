//! What joining, leaving and updating do to a machine, against a `System`
//! that keeps its files under a temporary folder and records its commands.

mod common;

use std::{path::Path, time::Duration};

use common::*;
use flow_link::{
    ca::Ca,
    install::{self, Plan},
    list::{self, Device, Kind, List},
    root::RootKey,
    state::{RelayCfg, Role},
    system::{Owner, System},
    update::{self, What},
};

const KEY_ONE: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGludmVudGVkLWtleS1vbmU flow";
const KEY_TWO: &str = "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQinventedKeyTwo flow";
const AUTH: &str = "/home/tester/.ssh/authorized_keys";

fn quiet(_: &str) {}

fn tester(sys: &TestSystem) -> flow_link::system::User {
    sys.user("tester").unwrap().unwrap()
}

/// A plan for a machine, as a checked decision from the laptop gives it.
fn machine_plan(sys: &TestSystem, keys: &[&str]) -> Plan {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let dir = tmp();
    let root = rt
        .block_on(RootKey::load_or_create(&dir.path().join("root.json"), None))
        .unwrap();
    let authority =
        Ca::load_or_create(&dir.path().join("ca.key"), &dir.path().join("ca.pem")).unwrap();
    let device_key = install::existing_device_key(sys).unwrap_or_else(new_key);
    let laptop = new_key().public();
    let devices = vec![
        Device {
            id: laptop,
            kind: Kind::Laptop,
            name: "laptop".into(),
        },
        Device {
            id: device_key.public(),
            kind: Kind::Machine,
            name: "tester@build-box".into(),
        },
    ];
    let list = rt
        .block_on(list::sign(
            &List {
                serial: 4,
                issued: flow_link::now_unix(),
                devices,
            },
            &root,
        ))
        .unwrap();
    Plan {
        role: Role::Machine,
        user: tester(sys),
        device_key,
        relay: RelayCfg {
            url: "https://203.0.113.5".into(),
            token: TOKEN.into(),
            ca: authority.pem().to_string(),
        },
        root: root.public().to_hex(),
        list,
        ssh_keys: keys.iter().map(|k| k.to_string()).collect(),
        relay_setup: None,
    }
}

#[test]
fn keys_are_added_for_this_machine_only_and_nothing_else_is_touched() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let user = tester(&sys);

    // No folder yet: it is made, private, the account's own.
    let added = install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string()]).unwrap();
    assert_eq!(added, [format!("from=\"127.0.0.1,::1\" {KEY_ONE}")]);
    assert_eq!(
        sys.text(AUTH),
        format!("from=\"127.0.0.1,::1\" {KEY_ONE}\n")
    );
    assert_eq!(
        (
            sys.mode("/home/tester/.ssh"),
            sys.owner_name("/home/tester/.ssh")
        ),
        (0o700, "tester".into())
    );
    assert_eq!(
        (sys.mode(AUTH), sys.owner_name(AUTH)),
        (0o600, "tester".into())
    );

    // The same key again changes nothing; a second key goes after it.
    assert!(
        install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string()])
            .unwrap()
            .is_empty()
    );
    let added =
        install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string(), KEY_TWO.to_string()]).unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(
        sys.text(AUTH),
        format!("from=\"127.0.0.1,::1\" {KEY_ONE}\nfrom=\"127.0.0.1,::1\" {KEY_TWO}\n")
    );
}

#[test]
fn existing_lines_keep_their_place_and_an_existing_key_is_not_added_twice() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let user = tester(&sys);
    std::fs::create_dir_all(sys.map(Path::new("/home/tester/.ssh"))).unwrap();
    // The person's own lines: a comment, a key with options, and the very
    // key Flow would add, under another comment. No newline at the end.
    let (kind, blob) = KEY_ONE
        .split_once(' ')
        .map(|(k, rest)| (k, rest.split(' ').next().unwrap()))
        .unwrap();
    let before = format!(
        "# my keys\nno-pty,command=\"/usr/bin/true\" ssh-rsa AAAAB3NzaC1yc2Einvented me@example.com\n{kind} {blob} me@example.com"
    );
    std::fs::write(sys.map(Path::new(AUTH)), &before).unwrap();
    std::fs::set_permissions(
        sys.map(Path::new(AUTH)),
        std::os::unix::fs::PermissionsExt::from_mode(0o644),
    )
    .unwrap();
    sys.owners
        .lock()
        .unwrap()
        .insert(AUTH.into(), Owner::of(&user));

    let added =
        install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string(), KEY_TWO.to_string()]).unwrap();
    assert_eq!(added, [format!("from=\"127.0.0.1,::1\" {KEY_TWO}")]);
    assert_eq!(
        sys.text(AUTH),
        format!("{before}\nfrom=\"127.0.0.1,::1\" {KEY_TWO}\n")
    );
    // The file keeps the mode it had.
    assert_eq!(sys.mode(AUTH), 0o644);
}

/// What the old way (look at the path, then read the path) let through: a
/// second name for a file that lives elsewhere, and a file other accounts
/// can change. Root would have copied either one's content into a new file.
#[test]
fn a_keys_file_that_is_not_the_accounts_own_plain_file_is_refused() {
    use std::os::unix::fs::PermissionsExt;
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let user = tester(&sys);
    let ssh = sys.map(Path::new("/home/tester/.ssh"));
    std::fs::create_dir_all(&ssh).unwrap();
    let auth = sys.map(Path::new(AUTH));

    let elsewhere = sys.map(Path::new("/etc/elsewhere"));
    sys.put("/etc/elsewhere", "not for the account\n");
    std::fs::hard_link(&elsewhere, &auth).unwrap();
    let err = install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string()]).unwrap_err();
    assert!(err.to_string().contains("more than one name"), "{err:#}");
    assert_eq!(
        std::fs::read_to_string(&elsewhere).unwrap(),
        "not for the account\n"
    );
    assert_eq!(std::fs::read_dir(&ssh).unwrap().count(), 1);

    std::fs::remove_file(&auth).unwrap();
    std::fs::write(
        &auth,
        "ssh-rsa AAAAB3NzaC1yc2EinventedMine me@example.com\n",
    )
    .unwrap();
    std::fs::set_permissions(&auth, PermissionsExt::from_mode(0o666)).unwrap();
    let err = install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string()]).unwrap_err();
    assert!(
        err.to_string().contains("changed by other accounts"),
        "{err:#}"
    );
    assert_eq!(
        sys.text(AUTH),
        "ssh-rsa AAAAB3NzaC1yc2EinventedMine me@example.com\n"
    );
}

/// The folder is opened as a folder and never through a link: a link there
/// would let root make and change files anywhere.
#[test]
fn a_link_where_the_ssh_folder_should_be_is_refused() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let user = tester(&sys);
    let target = sys.map(Path::new("/etc/target-folder"));
    std::fs::create_dir_all(&target).unwrap();
    std::fs::create_dir_all(sys.map(Path::new("/home/tester"))).unwrap();
    std::os::unix::fs::symlink(&target, sys.map(Path::new("/home/tester/.ssh"))).unwrap();
    let err = install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string()]).unwrap_err();
    assert!(err.to_string().contains("not a folder"), "{err:#}");
    assert_eq!(std::fs::read_dir(&target).unwrap().count(), 0);
}

#[test]
fn leaving_never_writes_through_a_link_and_still_finishes() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let plan = machine_plan(&sys, &[KEY_ONE]);
    install::prepare(&sys, &plan, &quiet).unwrap();
    let flows_line = sys.text(AUTH);
    assert!(flows_line.contains(KEY_ONE));

    // Since joining, the account put a link where its keys file was. It
    // points at a file that holds the very line leaving would take out.
    let target = sys.map(Path::new("/etc/target"));
    std::fs::write(&target, &flows_line).unwrap();
    std::fs::remove_file(sys.map(Path::new(AUTH))).unwrap();
    std::os::unix::fs::symlink(&target, sys.map(Path::new(AUTH))).unwrap();

    let said = std::sync::Mutex::new(Vec::new());
    install::leave(
        &sys,
        &|words| said.lock().unwrap().push(words.to_string()),
        Duration::ZERO,
    )
    .unwrap();

    assert_eq!(std::fs::read_to_string(&target).unwrap(), flows_line);
    assert!(
        std::fs::symlink_metadata(sys.map(Path::new(AUTH)))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    // Everything else is gone all the same, and the person is told.
    for gone in [
        install::STATE_DIR,
        install::LINK_UNIT_PATH,
        install::LIB_DIR,
    ] {
        assert!(!sys.has(gone), "{gone} is still there");
    }
    let said = said.lock().unwrap();
    assert_eq!(said.len(), 3, "{said:?}");
    assert_eq!(said[0], install::LEAVING);
    assert!(
        said[1].contains("left in place") && said[1].contains("not a regular file"),
        "{said:?}"
    );
}

#[test]
fn keys_that_are_not_keys_and_files_that_are_links_are_refused() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let user = tester(&sys);
    for bad in [
        "",
        "ssh-ed25519",
        "ssh-ed25519 AAAA\nssh-ed25519 BBBB",
        "command=\"id\" ssh-ed25519 AAAA",
        "ssh-ed25519 AAAA$(id)",
    ] {
        assert!(
            install::add_ssh_keys(&sys, &user, &[bad.to_string()]).is_err(),
            "{bad:?}"
        );
    }
    assert!(!sys.has(AUTH));

    // A link where the file should be: writing through it as root could
    // reach any file on the machine.
    std::fs::create_dir_all(sys.map(Path::new("/home/tester/.ssh"))).unwrap();
    let target = sys.map(Path::new("/etc/target"));
    std::fs::write(&target, "untouched\n").unwrap();
    std::os::unix::fs::symlink(&target, sys.map(Path::new(AUTH))).unwrap();
    let err = install::add_ssh_keys(&sys, &user, &[KEY_ONE.to_string()]).unwrap_err();
    assert!(err.to_string().contains("not a regular file"), "{err:#}");
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "untouched\n");
}

#[test]
fn the_ssh_server_is_looked_at_by_its_greeting_and_never_started() {
    // Something else listens there, or something that says nothing: not an
    // SSH server. Joining says what is missing and what to do about it, and
    // runs no command at all: starting an SSH server is the person's to do.
    for greeting in [&b"HTTP/1.1 400 Bad Request\r\n\r\n"[..], b""] {
        let sys = TestSystem::new(banner_server(greeting));
        let err = install::check_sshd(&sys).unwrap_err().to_string();
        assert!(
            err.contains("SSH server isn't running")
                && err.contains("sudo systemctl enable --now ssh")
                && err.contains("run the line again"),
            "{err}"
        );
        assert!(sys.ran().is_empty(), "{:?}", sys.ran());

        // Preparing the machine stops there too, before anything is stopped,
        // made or written.
        let plan = machine_plan(&sys, &[KEY_ONE]);
        let err = install::prepare(&sys, &plan, &quiet).unwrap_err();
        assert!(
            err.to_string().contains("SSH server isn't running"),
            "{err:#}"
        );
        assert!(sys.ran().is_empty(), "{:?}", sys.ran());
        for path in [
            install::LIB_DIR,
            install::STATE_DIR,
            install::LINK_UNIT_PATH,
            "/home/tester/.ssh",
        ] {
            assert!(!sys.has(path), "{path} was made");
        }
        assert!(sys.user("flow-link").unwrap().is_none());
    }

    let sys = TestSystem::new(banner_server(b"SSH-2.0-OpenSSH_9.6\r\n"));
    install::check_sshd(&sys).unwrap();
    assert!(sys.ran().is_empty());
    // With one running, preparing goes through, and still starts or enables
    // nothing that is not Flow's own.
    let plan = machine_plan(&sys, &[KEY_ONE]);
    install::prepare(&sys, &plan, &quiet).unwrap();
    let ran = sys.ran();
    assert!(
        !ran.iter().any(|c| c.contains("ssh")
            || c.contains("systemctl enable")
            || c.contains("systemctl start")
            || c.contains("systemctl restart")),
        "{ran:?}"
    );
}

#[test]
fn preparing_needs_root_and_systemd() {
    let mut sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let plan = machine_plan(&sys, &[KEY_ONE]);
    sys.is_root = false;
    assert!(
        install::prepare(&sys, &plan, &quiet)
            .unwrap_err()
            .to_string()
            .contains("needs root")
    );
    sys.is_root = true;
    sys.systemd = false;
    assert!(
        install::prepare(&sys, &plan, &quiet)
            .unwrap_err()
            .to_string()
            .contains("systemd")
    );
    assert!(sys.ran().is_empty());
    assert!(!sys.has(install::LIB_DIR));
}

#[test]
fn leave_takes_away_what_joining_put_there_and_nothing_else() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    std::fs::create_dir_all(sys.map(Path::new("/home/tester/.ssh"))).unwrap();
    sys.put(AUTH, "ssh-rsa AAAAB3NzaC1yc2EinventedMine me@example.com\n");
    let plan = machine_plan(&sys, &[KEY_ONE, KEY_TWO]);
    install::prepare(&sys, &plan, &quiet).unwrap();
    // The person adds a line of their own after Flow's.
    let mut auth = sys.text(AUTH);
    auth.push_str("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIinventedLater later@example.com\n");
    std::fs::write(sys.map(Path::new(AUTH)), &auth).unwrap();
    assert_eq!(auth.lines().count(), 4);
    assert!(
        sys.has(install::STATE_DIR)
            && sys.has(install::LINK_UNIT_PATH)
            && sys.has(install::BIN)
            && sys.has(install::INSTALL_RECORD)
    );
    assert!(sys.user("flow-link").unwrap().is_some());
    sys.commands.lock().unwrap().clear();

    // What it says, each with how many commands had run by then.
    let said = std::sync::Mutex::new(Vec::new());
    install::leave(
        &sys,
        &|words| {
            said.lock()
                .unwrap()
                .push((words.to_string(), sys.ran().len()))
        },
        Duration::ZERO,
    )
    .unwrap();

    for gone in [
        install::STATE_DIR,
        install::ETC_DIR,
        install::LINK_UNIT_PATH,
        install::RELAY_UNIT_PATH,
        install::LIB_DIR,
    ] {
        assert!(!sys.has(gone), "{gone} is still there");
    }
    assert!(sys.user("flow-link").unwrap().is_none());
    assert!(sys.user("tester").unwrap().is_some());
    // Flow's two lines are gone; the person's two are there, in order.
    assert_eq!(
        sys.text(AUTH),
        "ssh-rsa AAAAB3NzaC1yc2EinventedMine me@example.com\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIinventedLater later@example.com\n"
    );
    let ran = sys.ran();
    assert_eq!(
        &ran[..2],
        [
            "systemctl disable --now flow-link.service",
            "systemctl disable --now flow-relay.service"
        ]
    );
    assert!(ran.contains(&"systemctl daemon-reload".to_string()));
    assert!(ran.contains(&"userdel flow-link".to_string()));
    assert!(!ran.contains(&"userdel flow-relay".to_string()));
    // That it is leaving comes first, before anything is stopped: stopping
    // the connector cuts a session that came in through it.
    let said = said.lock().unwrap().clone();
    assert_eq!(said.len(), 2);
    assert_eq!(said[0], (install::LEAVING.to_string(), 0));
    assert!(said[1].1 > 0);

    // Again, on a machine that has nothing of it: no failure.
    install::leave(&sys, &quiet, Duration::ZERO).unwrap();
    // Both services were looked at after they were told to stop, and before
    // anything was removed.
    let looked = |unit: &str| {
        ran.iter()
            .position(|c| *c == format!("systemctl is-active {unit}"))
            .unwrap_or_else(|| panic!("{unit} was not looked at: {ran:?}"))
    };
    let first_removal = ran
        .iter()
        .position(|c| c == "systemctl daemon-reload")
        .unwrap();
    assert!(looked("flow-link.service") > 1 && looked("flow-link.service") < first_removal);
    assert!(looked("flow-relay.service") > 1 && looked("flow-relay.service") < first_removal);

    let mut not_root = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    not_root.is_root = false;
    let said = std::sync::Mutex::new(Vec::new());
    assert!(
        install::leave(
            &not_root,
            &|words| said.lock().unwrap().push(words.to_string()),
            Duration::ZERO
        )
        .is_err()
    );
    // It did not begin, so it does not say that it is leaving.
    assert!(said.lock().unwrap().is_empty());
    assert!(not_root.ran().is_empty());
}

/// What is on a machine that joined: everything `leave` takes away.
fn everything_is_still_there(sys: &TestSystem) {
    for kept in [
        install::STATE_DIR,
        install::LINK_UNIT_PATH,
        install::BIN,
        install::INSTALL_RECORD,
    ] {
        assert!(sys.has(kept), "{kept} is gone");
    }
    assert!(sys.has(&format!("{}/device.key", install::STATE_DIR)));
    assert!(sys.text(AUTH).contains(KEY_ONE));
    assert!(sys.user("flow-link").unwrap().is_some());
}

#[test]
fn leave_removes_nothing_while_a_service_is_still_up_and_says_so() {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    let plan = machine_plan(&sys, &[KEY_ONE]);
    install::prepare(&sys, &plan, &quiet).unwrap();
    std::fs::write(
        sys.map(Path::new(install::RELAY_UNIT_PATH)),
        install::relay_unit(),
    )
    .unwrap();
    let leave = |sys: &TestSystem| {
        let said = std::sync::Mutex::new(Vec::new());
        let result = install::leave(
            sys,
            &|words| said.lock().unwrap().push(words.to_string()),
            Duration::ZERO,
        );
        (result, said.into_inner().unwrap())
    };

    // The connector runs, and stopping it does not work.
    sys.restart_fires(install::LINK_UNIT);
    sys.commands.lock().unwrap().clear();
    sys.fail("systemctl disable --now flow-link.service");
    let (result, said) = leave(&sys);
    let err = result.unwrap_err().to_string();
    assert!(
        err.contains("flow-link.service did not stop") && err.contains("nothing was removed"),
        "{err}"
    );
    // It said it was leaving, and never that it was done.
    assert_eq!(said, [install::LEAVING]);
    everything_is_still_there(&sys);
    assert!(sys.is_active(install::LINK_UNIT));
    let ran = sys.ran();
    assert!(!ran.iter().any(|c| c.starts_with("userdel")), "{ran:?}");
    assert!(!ran.contains(&"systemctl daemon-reload".to_string()));

    // The same for the relay's service.
    sys.failing.lock().unwrap().clear();
    sys.restart_fires(install::RELAY_UNIT);
    sys.fail("systemctl disable --now flow-relay.service");
    let (result, said) = leave(&sys);
    let err = result.unwrap_err().to_string();
    assert!(err.contains("flow-relay.service did not stop"), "{err}");
    assert_eq!(said, [install::LEAVING]);
    everything_is_still_there(&sys);
    assert!(sys.has(install::RELAY_UNIT_PATH));

    // A service that was told to stop and is still on its way down is not
    // down yet either.
    sys.failing.lock().unwrap().clear();
    sys.stopping
        .lock()
        .unwrap()
        .push(install::LINK_UNIT.to_string());
    let (result, said) = leave(&sys);
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("flow-link.service did not stop")
    );
    assert_eq!(said, [install::LEAVING]);
    everything_is_still_there(&sys);

    // Run again once everything stops: it leaves, and says so.
    sys.stopping.lock().unwrap().clear();
    let (result, said) = leave(&sys);
    result.unwrap();
    assert_eq!(said.len(), 2, "{said:?}");
    for gone in [
        install::STATE_DIR,
        install::LINK_UNIT_PATH,
        install::RELAY_UNIT_PATH,
        install::LIB_DIR,
    ] {
        assert!(!sys.has(gone), "{gone} is still there");
    }
    assert!(!sys.text(AUTH).contains(KEY_ONE));
}

// ------------------------------------------------------------- updates

const OLD: &[u8] = b"the program from before";
const NEW: &[u8] = b"the new program";
const URL: &str = "https://downloads.example.com/flow-link-linux-x86_64";

/// A machine with flow-link installed and a new version to download.
fn installed() -> TestSystem {
    let sys = TestSystem::new(banner_server(b"SSH-2.0-Test\r\n"));
    sys.make_dir(Path::new(install::LIB_DIR), Owner::ROOT, 0o755)
        .unwrap();
    sys.write(Path::new(install::BIN), OLD, Owner::ROOT, 0o755)
        .unwrap();
    std::fs::write(
        sys.map(Path::new(install::LINK_UNIT_PATH)),
        install::link_unit(),
    )
    .unwrap();
    sys.downloads
        .lock()
        .unwrap()
        .insert(URL.into(), NEW.to_vec());
    // The service has been running for a while.
    sys.restart_fires(install::LINK_UNIT);
    sys.advance(Duration::from_secs(3600));
    sys
}

/// The update's restart happened and the new program has stayed up.
fn restarted_and_settled(sys: &TestSystem, unit: &str) {
    sys.restart_fires(unit);
    sys.advance(update::STEADY);
}

fn bin(sys: &TestSystem) -> Vec<u8> {
    std::fs::read(sys.map(Path::new(install::BIN))).unwrap()
}

#[test]
fn an_update_is_swapped_in_with_a_timer_that_undoes_it() {
    let sys = installed();
    let version = update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    assert_eq!(version, "flow-link 9.9.9");

    assert_eq!(bin(&sys), NEW);
    assert_eq!(
        (sys.mode(install::BIN), sys.owner_name(install::BIN)),
        (0o755, "root".into())
    );
    assert_eq!(
        std::fs::read(sys.map(Path::new(install::BIN_PREV))).unwrap(),
        OLD
    );
    assert!(!sys.has("/usr/local/lib/flow-link/flow-link.new"));
    let record: serde_json::Value = serde_json::from_str(&sys.text(update::UPDATE_RECORD)).unwrap();
    assert_eq!(
        (
            record["what"].as_str(),
            record["state"].as_str(),
            record["undo_after"].as_u64()
        ),
        (Some("link"), Some("pending"), Some(90))
    );
    let timer = record["timer"].as_str().unwrap().to_string();

    // The order: download, try the new program, arm the way back, and only
    // then restart, from outside the session.
    let ran = sys.ran();
    assert_eq!(ran.len(), 5, "{ran:?}");
    // The download, word for word: `-q` comes first (root's own curl
    // settings are not read), and the address is taken as it is.
    assert_eq!(
        ran[0],
        format!(
            "curl -q -fsSL --globoff --proto =https --proto-redir =https --max-time 600 --max-filesize {} -o /usr/local/lib/flow-link/.download.{} {URL}",
            install::DOWNLOAD_MAX,
            std::process::id()
        )
    );
    assert_eq!(ran[1], "/usr/local/lib/flow-link/flow-link.new --version");
    // Which run of the service this is, written down before the swap.
    assert_eq!(
        ran[2],
        "systemctl show flow-link.service --property=InvocationID,ActiveState,SubState,ActiveEnterTimestampMonotonic"
    );
    assert_eq!(record["before"], format!("{:032x}", 1));
    // The way back is the program from before, not the new one.
    assert_eq!(
        ran[3],
        format!(
            "systemd-run --unit {timer} --on-active=90 --timer-property=AccuracySec=1s /usr/local/lib/flow-link/flow-link.prev update-undo"
        )
    );
    assert!(
        ran[4].starts_with("systemd-run --unit flow-link-restart-")
            && ran[4].ends_with(
                "--on-active=2 --timer-property=AccuracySec=1s systemctl restart flow-link.service"
            ),
        "{ran:?}"
    );

    // A second update while this one waits is refused.
    let err = update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap_err();
    assert!(
        err.to_string().contains("waiting to be confirmed"),
        "{err:#}"
    );
}

#[test]
fn a_confirmed_update_stays_and_is_not_undone() {
    let sys = installed();
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    let record: serde_json::Value = serde_json::from_str(&sys.text(update::UPDATE_RECORD)).unwrap();
    let timer = record["timer"].as_str().unwrap().to_string();
    restarted_and_settled(&sys, install::LINK_UNIT);
    sys.commands.lock().unwrap().clear();

    update::confirm(&sys, &quiet).unwrap();
    assert!(!sys.has(update::UPDATE_RECORD));
    assert_eq!(
        sys.ran(),
        [
            "systemctl show flow-link.service --property=InvocationID,ActiveState,SubState,ActiveEnterTimestampMonotonic".to_string(),
            format!("systemctl stop {timer}.timer")
        ]
    );

    // The timer, had it fired anyway, does nothing now.
    sys.commands.lock().unwrap().clear();
    update::undo(&sys, &quiet).unwrap();
    assert_eq!(bin(&sys), NEW);
    assert!(sys.ran().is_empty());
    // Confirming twice is fine.
    update::confirm(&sys, &quiet).unwrap();
    // And another update can follow.
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 30, &quiet).unwrap();
}

#[test]
fn an_update_that_is_not_confirmed_is_undone() {
    let sys = installed();
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    sys.commands.lock().unwrap().clear();

    // What the timer runs.
    update::undo(&sys, &quiet).unwrap();
    assert_eq!(bin(&sys), OLD);
    assert_eq!(sys.mode(install::BIN), 0o755);
    assert_eq!(
        sys.ran(),
        ["systemctl --no-block restart flow-link.service"]
    );
    let record: serde_json::Value = serde_json::from_str(&sys.text(update::UPDATE_RECORD)).unwrap();
    assert_eq!(record["state"], "undone");

    // Too late to confirm, and it says so.
    let err = update::confirm(&sys, &quiet).unwrap_err();
    assert!(err.to_string().contains("was undone"), "{err:#}");
    // Undoing twice does nothing more.
    sys.commands.lock().unwrap().clear();
    update::undo(&sys, &quiet).unwrap();
    assert!(sys.ran().is_empty());
    // A new update can be tried.
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    assert_eq!(bin(&sys), NEW);
}

#[test]
fn an_update_that_is_not_what_was_expected_changes_nothing() {
    let unchanged = |sys: &TestSystem| {
        assert_eq!(bin(sys), OLD);
        assert!(!sys.has(install::BIN_PREV));
        assert!(!sys.has(update::UPDATE_RECORD));
        assert!(!sys.has("/usr/local/lib/flow-link/flow-link.new"));
        assert!(sys.ran_matching("systemd-run").is_empty());
        assert!(sys.ran_matching("restart").is_empty());
    };

    // The wrong checksum.
    let sys = installed();
    let err = update::apply(
        &sys,
        URL,
        &sha256_hex(b"something else"),
        What::Link,
        90,
        &quiet,
    )
    .unwrap_err();
    assert!(err.to_string().contains("checksum"), "{err:#}");
    unchanged(&sys);
    assert!(
        std::fs::read_dir(sys.map(Path::new(install::LIB_DIR)))
            .unwrap()
            .flatten()
            .all(|e| !e.file_name().to_string_lossy().contains("download"))
    );

    // A download that fails.
    let sys = installed();
    let err = update::apply(
        &sys,
        "https://downloads.example.com/missing",
        &sha256_hex(NEW),
        What::Link,
        90,
        &quiet,
    )
    .unwrap_err();
    assert!(err.to_string().contains("download"), "{err:#}");
    unchanged(&sys);

    // A program that does not start.
    let sys = installed();
    sys.versions
        .lock()
        .unwrap()
        .insert("flow-link.new".into(), None);
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).is_err());
    unchanged(&sys);

    // A program that starts and is something else.
    let sys = installed();
    sys.versions
        .lock()
        .unwrap()
        .insert("flow-link.new".into(), Some("another-program 1.0".into()));
    let err = update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap_err();
    assert!(err.to_string().contains("not flow-link"), "{err:#}");
    unchanged(&sys);

    // The timer can't be armed: no way back, so no swap.
    let sys = installed();
    sys.fail("systemd-run --unit flow-link-undo");
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).is_err());
    assert_eq!(bin(&sys), OLD);
    assert!(!sys.has(update::UPDATE_RECORD));
    assert!(sys.ran_matching("restart").is_empty());

    // Arguments that are refused before anything is fetched.
    let sys = installed();
    assert!(
        update::apply(
            &sys,
            "http://downloads.example.com/x",
            &sha256_hex(NEW),
            What::Link,
            90,
            &quiet
        )
        .is_err()
    );
    assert!(
        update::apply(
            &sys,
            "https://downloads.example.com/x y",
            &sha256_hex(NEW),
            What::Link,
            90,
            &quiet
        )
        .is_err()
    );
    assert!(update::apply(&sys, URL, "abc", What::Link, 90, &quiet).is_err());
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 5, &quiet).is_err());
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 100_000, &quiet).is_err());
    // The relay is not installed on this machine.
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Relay, 90, &quiet).is_err());
    assert!(sys.ran().is_empty());
    unchanged(&sys);

    // Not root.
    let mut sys = installed();
    sys.is_root = false;
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).is_err());
    assert!(update::confirm(&sys, &quiet).is_err());
    assert!(update::undo(&sys, &quiet).is_err());
    assert!(sys.ran().is_empty());
}

/// Asserts that `update-confirm` said "not started", with these words, and
/// left the update waiting with its timer armed.
fn not_started(sys: &TestSystem, words: &str) {
    let before = sys.text(update::UPDATE_RECORD);
    sys.commands.lock().unwrap().clear();
    let err = update::confirm(sys, &quiet).unwrap_err();
    let not_started = err
        .downcast_ref::<update::NotStarted>()
        .unwrap_or_else(|| panic!("a plain failure: {err:#}"));
    assert!(not_started.0.contains(words), "{not_started}");
    // Nothing was changed: the record is the same and no timer was stopped.
    assert_eq!(sys.text(update::UPDATE_RECORD), before);
    assert!(sys.ran_matching("stop").is_empty(), "{:?}", sys.ran());
}

#[test]
fn an_update_can_not_be_confirmed_before_the_new_version_runs() {
    let sys = installed();
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();

    // The restart has not fired yet: what answers is still the old program.
    not_started(&sys, "has not been started yet");
    // Waiting alone changes nothing; only a restart does.
    sys.advance(Duration::from_secs(60));
    not_started(&sys, "has not been started yet");

    // It fires. The new program has only just begun.
    sys.restart_fires(install::LINK_UNIT);
    not_started(&sys, "started less than 3 seconds ago");
    sys.advance(update::STEADY - Duration::from_millis(1));
    not_started(&sys, "started less than 3 seconds ago");

    // It has stayed up: now the confirmation counts.
    sys.advance(Duration::from_millis(1));
    update::confirm(&sys, &quiet).unwrap();
    assert!(!sys.has(update::UPDATE_RECORD));
    assert_eq!(bin(&sys), NEW);
}

#[test]
fn a_new_version_that_keeps_ending_is_never_confirmed() {
    let sys = installed();
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    // Started, ended at once, and about to be started again.
    sys.restart_fires(install::LINK_UNIT);
    sys.crashes(install::LINK_UNIT);
    sys.advance(Duration::from_secs(30));
    not_started(&sys, "is not running (the service is activating)");
    // Started again a moment ago, for the tenth time.
    sys.restart_fires(install::LINK_UNIT);
    sys.advance(Duration::from_secs(1));
    not_started(&sys, "started less than 3 seconds ago");

    // So the timer runs, and the program from before is back.
    update::undo(&sys, &quiet).unwrap();
    assert_eq!(bin(&sys), OLD);
    // After that it is a plain failure, not "ask again".
    let err = update::confirm(&sys, &quiet).unwrap_err();
    assert!(err.downcast_ref::<update::NotStarted>().is_none());
    assert!(err.to_string().contains("was undone"), "{err:#}");
}

#[test]
fn a_state_that_can_not_be_read_confirms_nothing() {
    // At apply: nothing is swapped.
    let sys = installed();
    sys.fail("systemctl show");
    assert!(update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).is_err());
    assert_eq!(bin(&sys), OLD);
    assert!(!sys.has(update::UPDATE_RECORD));
    assert!(!sys.has("/usr/local/lib/flow-link/flow-link.new"));
    assert!(sys.ran_matching("systemd-run").is_empty());

    // At confirm: a failure, and the update stays as it was.
    let sys = installed();
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    restarted_and_settled(&sys, install::LINK_UNIT);
    sys.fail("systemctl show");
    let err = update::confirm(&sys, &quiet).unwrap_err();
    assert!(err.downcast_ref::<update::NotStarted>().is_none());
    assert!(sys.has(update::UPDATE_RECORD));
    assert!(sys.ran_matching("stop").is_empty());
}

#[test]
fn the_restart_happens_even_when_it_can_not_be_scheduled() {
    let sys = installed();
    sys.fail("systemd-run --unit flow-link-restart");
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    assert_eq!(bin(&sys), NEW);
    assert_eq!(
        sys.ran().last().map(String::as_str),
        Some("systemctl --no-block restart flow-link.service")
    );
}

#[test]
fn the_relay_is_updated_from_its_archive_and_undone_the_same_way() {
    let sys = installed();
    let relay_url = "https://downloads.example.com/iroh-relay.tar.gz";
    let old_relay = b"the relay from before";
    let new_relay = b"the new relay";
    sys.write(Path::new(install::RELAY_BIN), old_relay, Owner::ROOT, 0o755)
        .unwrap();
    std::fs::write(
        sys.map(Path::new(install::RELAY_UNIT_PATH)),
        install::relay_unit(),
    )
    .unwrap();
    let archive = relay_archive(new_relay);
    sys.downloads
        .lock()
        .unwrap()
        .insert(relay_url.into(), archive.clone());

    // The checksum is of the archive as downloaded, not of what is in it.
    assert!(
        update::apply(
            &sys,
            relay_url,
            &sha256_hex(new_relay),
            What::Relay,
            60,
            &quiet
        )
        .is_err()
    );
    let version = update::apply(
        &sys,
        relay_url,
        &sha256_hex(&archive),
        What::Relay,
        60,
        &quiet,
    )
    .unwrap();
    assert_eq!(version, "iroh-relay 9.9.9");
    assert_eq!(
        std::fs::read(sys.map(Path::new(install::RELAY_BIN))).unwrap(),
        new_relay
    );
    assert_eq!(
        std::fs::read(sys.map(Path::new(install::RELAY_BIN_PREV))).unwrap(),
        old_relay
    );
    // flow-link itself was not touched.
    assert_eq!(bin(&sys), OLD);
    assert!(!sys.has(install::BIN_PREV));
    let ran = sys.ran();
    // The relay's way back is run by flow-link, which was not replaced.
    assert!(
        ran.iter().any(|c| c.contains("--on-active=60")
            && c.ends_with("/usr/local/lib/flow-link/flow-link update-undo")),
        "{ran:?}"
    );
    assert!(
        ran.last()
            .unwrap()
            .ends_with("systemctl restart flow-relay.service"),
        "{ran:?}"
    );

    // It is the relay's service that must have been started again, not
    // flow-link's own.
    assert!(
        ran.iter()
            .any(|c| c.starts_with("systemctl show flow-relay.service ")),
        "{ran:?}"
    );
    not_started(&sys, "has not been started yet");
    restarted_and_settled(&sys, install::LINK_UNIT);
    not_started(&sys, "has not been started yet");
    sys.restart_fires(install::RELAY_UNIT);
    not_started(&sys, "started less than 3 seconds ago");

    update::undo(&sys, &quiet).unwrap();
    assert_eq!(
        std::fs::read(sys.map(Path::new(install::RELAY_BIN))).unwrap(),
        old_relay
    );
    assert_eq!(
        sys.ran().last().map(String::as_str),
        Some("systemctl --no-block restart flow-relay.service")
    );

    // An archive that holds something else is refused before any change.
    let sys2 = installed();
    sys2.write(Path::new(install::RELAY_BIN), old_relay, Owner::ROOT, 0o755)
        .unwrap();
    sys2.downloads
        .lock()
        .unwrap()
        .insert(relay_url.into(), NEW.to_vec());
    assert!(update::apply(&sys2, relay_url, &sha256_hex(NEW), What::Relay, 60, &quiet).is_err());
    assert_eq!(
        std::fs::read(sys2.map(Path::new(install::RELAY_BIN))).unwrap(),
        old_relay
    );
    assert!(!sys2.has(update::UPDATE_RECORD));
}

#[test]
fn leaving_stops_the_timer_of_an_update_that_waits() {
    let sys = installed();
    update::apply(&sys, URL, &sha256_hex(NEW), What::Link, 90, &quiet).unwrap();
    let record: serde_json::Value = serde_json::from_str(&sys.text(update::UPDATE_RECORD)).unwrap();
    let timer = record["timer"].as_str().unwrap().to_string();
    install::leave(&sys, &quiet, Duration::ZERO).unwrap();
    assert!(sys.ran().contains(&format!("systemctl stop {timer}.timer")));
    assert!(!sys.has(install::LIB_DIR));
}
