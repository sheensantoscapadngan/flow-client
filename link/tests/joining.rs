//! Joining: one pasted line adds a machine, or makes a machine the relay.
//!
//! The laptop is the real connector, driven through its control socket. The
//! machine is the real `join` code with a `System` that keeps its files
//! under a temporary folder and starts the units it is asked to start as
//! connectors and relays inside the test.

mod common;

use std::{
    net::Ipv4Addr,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

use common::*;
use flow_link::{
    install,
    join::{self, JoinerOptions, Say},
    list::{self, Device, Kind, List},
    net::{self, NoHooks, Transport},
    state::{self, Config, Role},
    system::System,
    ticket::{self, Meet, Ticket},
    wire::{self, LineReader},
};
use iroh::endpoint::{Connection, RecvStream, SendStream};
use serde_json::{Value, json};
use tokio::io::AsyncWriteExt;

const KEY_LINE: &str = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGludmVudGVkLWtleS1mb3ItdGVzdHMtb25seQ";

fn joiner_options(relay_port: Option<u16>) -> JoinerOptions {
    JoinerOptions {
        listen_ip: Ipv4Addr::LOCALHOST.into(),
        relay_port,
        decision_grace: Duration::from_secs(20),
        resume_wait: Duration::from_secs(20),
    }
}

/// What the machine printed, line by line.
#[derive(Clone, Default)]
struct Said(Arc<Mutex<Vec<String>>>);

impl Said {
    fn say(&self) -> Say {
        let lines = self.0.clone();
        Arc::new(move |words: &str| lines.lock().unwrap().push(words.to_string()))
    }

    fn all(&self) -> String {
        self.0.lock().unwrap().join("\n")
    }
}

type Joiner = tokio::task::JoinHandle<anyhow::Result<()>>;

fn start_joiner(line: &str, sys: &Arc<TestSystem>, opts: JoinerOptions, said: &Said) -> Joiner {
    let line = line.to_string();
    let sys: Arc<dyn System> = sys.clone();
    let say = said.say();
    tokio::spawn(async move { join::run(&line, sys, opts, say).await })
}

/// Waits until `join-state` says `want`. Any other final state is a failure.
async fn wait_state(laptop: &Laptop, want: &str) -> Value {
    let started = tokio::time::Instant::now();
    loop {
        let state = laptop.ctl(json!({"op": "join-state"})).await;
        let now = state["state"].as_str().unwrap().to_string();
        if now == want {
            return state;
        }
        if matches!(now.as_str(), "joined" | "failed" | "expired" | "cancelled") {
            panic!("the join ended as {state}, not {want}");
        }
        assert!(
            started.elapsed() < LONG,
            "still {state} while waiting for {want}"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A laptop with a relay and a public ssh key of its own, running.
async fn laptop_with_relay(relay: &TestRelay) -> Laptop {
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let opts = options_with_ssh_key(&laptop);
    laptop.start_with(opts).await;
    laptop
}

/// The laptop's options, with a public ssh key of its own to hand out.
fn options_with_ssh_key(laptop: &Laptop) -> flow_link::laptop::LaptopOptions {
    let ssh = laptop.tmp.path().join("ssh");
    std::fs::create_dir(&ssh).unwrap();
    std::fs::write(
        ssh.join("id_ed25519.pub"),
        format!("{KEY_LINE} tester@example.com\n"),
    )
    .unwrap();
    std::fs::write(ssh.join("id_ed25519"), "not a public key\n").unwrap();
    std::fs::write(ssh.join("known_hosts"), "nothing\n").unwrap();
    let mut opts = laptop_options();
    opts.ssh_dir = Some(ssh);
    opts
}

async fn open_join(laptop: &Laptop) -> String {
    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    assert_eq!(reply["ok"], true, "{reply}");
    let now = flow_link::now_unix();
    let expires = reply["expires"].as_u64().unwrap();
    assert!(expires > now + 590 && expires <= now + 601, "{reply}");
    let line = reply["ticket"].as_str().unwrap().to_string();
    assert!(line.starts_with("FLOW1-"));
    line
}

#[tokio::test]
async fn a_machine_joins_with_one_line() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let before = laptop.list();
    assert_eq!(
        laptop.ctl(json!({"op": "join-state"})).await["state"],
        "none"
    );

    let line = open_join(&laptop).await;
    assert_eq!(
        laptop.ctl(json!({"op": "join-state"})).await["state"],
        "waiting"
    );

    let sys = Arc::new(TestSystem::new(sshd.addr));
    let said = Said::default();
    let joiner = start_joiner(&line, &sys, joiner_options(None), &said);

    // The machine answers and says who it is. Nothing is installed yet.
    let state = wait_state(&laptop, "candidate").await;
    let candidate = &state["candidate"];
    assert_eq!(candidate["hostname"], "Build-Box.example.com");
    assert_eq!(candidate["os"], "Test Linux 1.0");
    assert_eq!(candidate["arch"], "x86_64");
    assert_eq!(candidate["user"], "tester");
    assert_eq!(candidate["name"], "build-box-example-com");
    let phrase = candidate["phrase"].as_str().unwrap().to_string();
    assert_eq!(phrase.split(' ').count(), 5);
    assert!(!sys.has(install::STATE_DIR));
    assert!(sys.ran().is_empty(), "{:?}", sys.ran());
    // Both sides show the same five words.
    wait_for("the machine to show the words", || async {
        said.all().contains(&phrase)
    })
    .await;

    // Yes.
    let host = "tester@build-box";
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": host}))
            .await,
        json!({"ok": true})
    );
    let state = wait_state(&laptop, "joined").await;
    assert_eq!(state["host"], host);
    // What `status` says in the very next moment is what just happened:
    // the machine answered and has the list it is on.
    let status = laptop.ctl(json!({"op": "status"})).await;
    let entry = &status["hosts"][0];
    assert_eq!(
        (&entry["host"], &entry["state"], &entry["error"]),
        (&json!(host), &json!("connected"), &json!(null)),
        "{status}"
    );
    assert_eq!(entry["serial"], status["serial"], "{status}");
    joiner.await.unwrap().unwrap();

    // The laptop: a new list that names the machine, the host, its script.
    let id = sys.connector_id().expect("the unit started the connector");
    let after = laptop.list();
    assert_eq!(after.list.serial, before.list.serial + 1);
    let device = after.list.device(&id).unwrap();
    assert_eq!(
        (device.kind.clone(), device.name.as_str()),
        (Kind::Machine, host)
    );
    let hosts = state::load_hosts(&laptop.dir.hosts()).unwrap();
    assert_eq!(
        hosts.get(host).map(|h| (h.id, h.kind.clone())),
        Some((id, Kind::Machine))
    );
    assert!(laptop.dir.pipe(host).exists());

    // The machine: the program, its state, the unit, the key.
    assert_eq!(
        std::fs::read(sys.map(Path::new(install::BIN))).unwrap(),
        EXE_BYTES
    );
    assert_eq!(
        (sys.mode(install::BIN), sys.owner_name(install::BIN)),
        (0o755, "root".into())
    );
    assert_eq!(
        (
            sys.mode(install::STATE_DIR),
            sys.owner_name(install::STATE_DIR)
        ),
        (0o700, "flow-link".into())
    );
    for file in ["device.key", "config.json", "list.json", "state.json"] {
        let path = format!("{}/{file}", install::STATE_DIR);
        assert_eq!(
            (sys.mode(&path), sys.owner_name(&path)),
            (0o600, "flow-link".into()),
            "{file}"
        );
    }
    let config = Config::load(&sys.state_dir().config()).unwrap();
    assert_eq!(config.role, Role::Machine);
    assert_eq!(
        config.root.as_deref(),
        Some(laptop.root().public().to_hex().as_str())
    );
    let config_relay = config.relay.unwrap();
    assert_eq!(
        (config_relay.url.as_str(), config_relay.token.as_str()),
        (relay.cfg.url.as_str(), relay.cfg.token.as_str())
    );
    assert_eq!(
        config_relay.ca_certs().unwrap(),
        relay.cfg.ca_certs().unwrap()
    );
    assert_eq!(
        sys.text(&format!("{}/list.json", install::STATE_DIR))
            .trim_end(),
        after.envelope
    );
    assert_eq!(sys.text(install::LINK_UNIT_PATH), install::link_unit());
    assert_eq!(
        (
            sys.mode(install::LINK_UNIT_PATH),
            sys.owner_name(install::LINK_UNIT_PATH)
        ),
        (0o644, "root".into())
    );
    assert!(!sys.has(install::RELAY_UNIT_PATH));
    assert!(!sys.has(install::ETC_DIR));
    assert!(sys.is_active(install::LINK_UNIT));

    // Flow's key, from the laptop's own public key, without its comment,
    // let in from this machine only.
    assert_eq!(
        sys.text("/home/tester/.ssh/authorized_keys"),
        format!("from=\"127.0.0.1,::1\" {KEY_LINE} flow\n")
    );
    assert_eq!(
        (
            sys.mode("/home/tester/.ssh/authorized_keys"),
            sys.owner_name("/home/tester/.ssh/authorized_keys")
        ),
        (0o600, "tester".into())
    );
    assert_eq!(
        (
            sys.mode("/home/tester/.ssh"),
            sys.owner_name("/home/tester/.ssh")
        ),
        (0o700, "tester".into())
    );

    // The commands, as argument vectors.
    let ran = sys.ran();
    assert!(ran.contains(&"useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin flow-link".to_string()), "{ran:?}");
    assert!(!ran.iter().any(|c| c.contains("flow-relay")), "{ran:?}");
    assert!(ran.contains(&"systemctl daemon-reload".to_string()));
    assert!(ran.contains(&"systemctl enable flow-link.service".to_string()));
    assert!(ran.contains(&"systemctl restart flow-link.service".to_string()));

    // And it works: a pipe reaches the machine's SSH server.
    let mut pipe = laptop.pipe(host).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    pipe.write_all(b"joined").await.unwrap();
    assert_eq!(read_n(&mut pipe, 6).await, b"joined");

    // The line is used up.
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@again"}))
            .await["ok"],
        false
    );
    sys.shutdown().await;
}

#[tokio::test]
async fn joining_again_keeps_the_machines_identity_and_its_name() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    // The account already lets this key in, with other options and comment.
    std::fs::create_dir_all(sys.map(Path::new("/home/tester/.ssh"))).unwrap();
    let existing = format!(
        "ssh-rsa AAAAB3NzaC1yc2EinventedOther other@example.com\ncommand=\"/bin/true\" {KEY_LINE} mine\n"
    );
    sys.put("/home/tester/.ssh/authorized_keys", &existing);

    let line = open_join(&laptop).await;
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_state(&laptop, "joined").await;
    joiner.await.unwrap().unwrap();
    let first_id = sys.connector_id().unwrap();
    let first_serial = laptop.list().list.serial;
    // The key was there already: the file is as it was.
    assert_eq!(sys.text("/home/tester/.ssh/authorized_keys"), existing);

    // The same machine, a second line.
    let line = open_join(&laptop).await;
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    let state = wait_state(&laptop, "candidate").await;
    // It is recognised: the name it has is the one suggested.
    assert_eq!(state["candidate"]["name"], "build-box");
    assert_eq!(state["candidate"]["id"], first_id.to_string());
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@renamed"}))
        .await;
    wait_state(&laptop, "joined").await;
    joiner.await.unwrap().unwrap();

    assert_eq!(sys.connector_id().unwrap(), first_id);
    let list = laptop.list();
    assert_eq!(list.list.serial, first_serial + 1);
    assert_eq!(
        list.list
            .devices
            .iter()
            .filter(|d| d.id == first_id)
            .count(),
        1
    );
    // One device, one name: the old name is gone, the new one works.
    let hosts = state::load_hosts(&laptop.dir.hosts()).unwrap();
    assert_eq!(hosts.keys().collect::<Vec<_>>(), ["tester@renamed"]);
    assert!(!laptop.dir.pipe("tester@build-box").exists());
    let mut pipe = laptop.pipe("tester@renamed").await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    sys.shutdown().await;
}

#[tokio::test]
async fn saying_no_leaves_everything_as_it_was() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let before = std::fs::read(laptop.dir.list()).unwrap();
    let line = open_join(&laptop).await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;

    assert_eq!(
        laptop.ctl(json!({"op": "join-cancel"})).await,
        json!({"ok": true})
    );
    let state = laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["state"], "cancelled");

    // The machine is told, and changes nothing.
    let err = joiner.await.unwrap().unwrap_err();
    assert!(err.to_string().contains("did not confirm"), "{err:#}");
    assert!(!sys.has(install::STATE_DIR));
    assert!(!sys.has(install::BIN));
    assert!(sys.ran().is_empty(), "{:?}", sys.ran());
    assert_eq!(std::fs::read(laptop.dir.list()).unwrap(), before);
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["hosts"],
        json!([])
    );

    // The line is dead: confirming now does nothing.
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
            .await["code"],
        "no-candidate"
    );
}

#[tokio::test]
async fn a_line_that_is_not_used_in_time_expires() {
    let relay = TestRelay::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut opts = laptop_options();
    opts.join_lifetime = Duration::from_secs(1);
    laptop.start_with(opts).await;
    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    let line = reply["ticket"].as_str().unwrap().to_string();
    wait_for("the join to expire", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "expired"
    })
    .await;

    // A machine that is given the line after that refuses it by itself.
    let sshd = FakeSshd::start().await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    wait_for("the line's time to pass", || async {
        flow_link::now_unix() > reply["expires"].as_u64().unwrap()
    })
    .await;
    let err = join::run(
        &line,
        sys.clone(),
        joiner_options(None),
        Said::default().say(),
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("too old"), "{err:#}");
    assert!(sys.ran().is_empty());
}

#[tokio::test]
async fn a_waiting_machine_is_told_no_when_the_line_runs_out() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut opts = laptop_options();
    opts.join_lifetime = Duration::from_secs(3);
    laptop.start_with(opts).await;
    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(
        reply["ticket"].as_str().unwrap(),
        &sys,
        joiner_options(None),
        &Said::default(),
    );
    // It answers in time, and then nobody confirms.
    wait_for("the candidate, then the end", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "expired"
    })
    .await;
    assert!(joiner.await.unwrap().is_err());
    assert!(!sys.has(install::STATE_DIR));
}

#[tokio::test]
async fn opening_a_join_cancels_the_one_before() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let first = open_join(&laptop).await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(&first, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;

    let second = open_join(&laptop).await;
    assert_ne!(first, second);
    // The candidate of the first is told no; the new one waits.
    assert!(joiner.await.unwrap().is_err());
    assert_eq!(
        laptop.ctl(json!({"op": "join-state"})).await["state"],
        "waiting"
    );
    assert!(!sys.has(install::STATE_DIR));

    // The second line works.
    let joiner = start_joiner(&second, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_state(&laptop, "joined").await;
    joiner.await.unwrap().unwrap();
    sys.shutdown().await;
}

#[tokio::test]
async fn a_name_that_is_not_usable_or_is_taken_is_refused_at_once() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let other = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    laptop
        .enroll(&[("tester@taken", other.id, Kind::Machine)])
        .await;
    laptop.start().await;
    let line = open_join(&laptop).await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;

    for host in [
        "",
        "-oProxyCommand=id",
        "a b",
        "..",
        "tester@x\n",
        "$(id)",
        "tester@x;id",
    ] {
        let reply = laptop
            .ctl(json!({"op": "join-confirm", "host": host}))
            .await;
        assert_eq!(reply["code"], "bad-host", "{host:?}");
    }
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@taken"}))
            .await["code"],
        "host-taken"
    );
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "Tester@TAKEN"}))
            .await["code"],
        "host-taken"
    );
    let reply = laptop.ctl(json!({"op": "join-confirm", "host": "tester@ok", "ssh_keys": ["ssh-ed25519 AAAA\ncommand=\"id\""]})).await;
    assert_eq!(reply["ok"], false);
    // None of that used the line up.
    assert_eq!(
        laptop.ctl(json!({"op": "join-state"})).await["state"],
        "candidate"
    );
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@ok", "ssh_keys": []}))
            .await,
        json!({"ok": true})
    );
    wait_state(&laptop, "joined").await;
    joiner.await.unwrap().unwrap();
    // No key was asked for, so no file was made.
    assert!(!sys.has("/home/tester/.ssh/authorized_keys"));
    sys.shutdown().await;
}

/// Without an SSH server on the machine there is nothing for Flow to
/// reach. Joining says so before it does anything, and starts none: a
/// machine's SSH server is the person's to switch on.
#[tokio::test]
async fn a_machine_without_an_ssh_server_is_told_what_to_do_and_nothing_is_started_or_installed() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let before = std::fs::read(laptop.dir.list()).unwrap();
    let line = open_join(&laptop).await;

    // Something answers where the SSH server should be, and it is none.
    let sys = Arc::new(TestSystem::new(banner_server(
        b"HTTP/1.1 400 Bad Request\r\n\r\n",
    )));
    let err = join::run(
        &line,
        sys.clone(),
        joiner_options(None),
        Said::default().say(),
    )
    .await
    .unwrap_err()
    .to_string();
    assert!(
        err.contains("SSH server isn't running")
            && err.contains("sudo systemctl enable --now ssh")
            && err.contains("run the line again"),
        "{err}"
    );
    // No command was run at all: nothing was enabled, started or stopped,
    // the SSH server least of all. And nothing was installed.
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

    // The laptop was never answered, so nothing was signed and the line is
    // as good as before.
    let state = laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["state"], "waiting", "{state}");
    assert_eq!(std::fs::read(laptop.dir.list()).unwrap(), before);

    // "Then run the line again": with an SSH server running, the same line
    // links the machine.
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_state(&laptop, "joined").await;
    joiner.await.unwrap().unwrap();
    // Joining ran nothing that has to do with the SSH server here either.
    let ran = sys.ran();
    assert!(!ran.iter().any(|c| c.contains("ssh")), "{ran:?}");
    sys.shutdown().await;
}

#[tokio::test]
async fn a_machine_that_fails_to_install_says_why_and_the_laptop_changes_nothing() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let before = std::fs::read(laptop.dir.list()).unwrap();
    // The machine can't make the account its connector runs as.
    let sys = Arc::new(TestSystem::new(sshd.addr));
    sys.fail("useradd");
    let line = open_join(&laptop).await;
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;

    wait_for("the join to fail", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    let state = laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["code"], "machine-failed");
    assert!(
        state["error"]
            .as_str()
            .unwrap()
            .contains("making the account flow-link failed"),
        "{state}"
    );
    let err = joiner.await.unwrap().unwrap_err();
    assert!(
        err.to_string()
            .contains("making the account flow-link failed"),
        "{err:#}"
    );
    assert!(!sys.is_active(install::LINK_UNIT));

    // The laptop: same list, no host. The serial that was signed for this
    // join is not used again.
    assert_eq!(std::fs::read(laptop.dir.list()).unwrap(), before);
    let status = laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["hosts"], json!([]));
    let serials = list::SerialState::load(&laptop.dir.state()).unwrap();
    assert_eq!(serials.signed, laptop.list().list.serial + 1);
    assert_eq!(serials.next_serial(), laptop.list().list.serial + 2);

    // The machine was sent a list that names it, so the laptop keeps in
    // mind that it may have to be told otherwise: quietly (the person was
    // told the join failed, there is nothing more for them to see), with
    // the serial that was sent, and no list to send yet.
    assert_eq!(status["untold"], json!([]));
    let kept = untold_file(&laptop);
    assert_eq!(kept["devices"].as_array().unwrap().len(), 1, "{kept}");
    let entry = &kept["devices"][0];
    assert_eq!(entry["host"], "tester@build-box");
    assert_eq!(entry["quiet"], true);
    assert_eq!(entry["above"], json!(serials.signed));
    assert_eq!(entry["list"], json!(null));
}

/// The machine's side of a join, played by the test: takes every connection
/// that comes in under the join identity and returns the first that sends
/// its opening line, as the real machine does (the laptop may have dialled
/// more than once).
async fn first_to_speak(
    endpoint: &iroh::Endpoint,
) -> (Connection, SendStream, LineReader<RecvStream>) {
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    let mut handling = tokio::task::JoinSet::new();
    let opened = async {
        loop {
            tokio::select! {
                Some(incoming) = endpoint.accept() => {
                    let tx = tx.clone();
                    handling.spawn(async move {
                        let Ok(conn) = incoming.await else { return };
                        let Ok((send, recv)) = conn.accept_bi().await else { return };
                        let mut reader = LineReader::new(recv);
                        if reader.read_line(wire::JOIN_LINE_MAX).await.is_ok() {
                            let _ = tx.send((conn, send, reader)).await;
                        }
                    });
                }
                Some(opened) = rx.recv() => return opened,
            }
        }
    };
    tokio::time::timeout(LONG, opened)
        .await
        .expect("the laptop reaches the machine")
}

/// A machine that was sent the signed list and then never said how its
/// installation went may have installed itself all the same, and lets the
/// laptop in while the laptop's list does not name it. It is told a list
/// that leaves it out as soon as there is one it will accept (one with a
/// higher serial than the one it was sent), and that one list only.
#[tokio::test]
async fn a_machine_whose_join_broke_off_after_the_list_was_sent_is_told_the_next_list() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let mut c = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let before = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@c", c.id, Kind::Machine),
        ])
        .await;
    a.give_list(&before);
    c.give_list(&before);
    a.start().await;
    c.start().await;
    let opts = options_with_ssh_key(&laptop);
    laptop.start_with(opts).await;

    // B joins, played by the test up to the list, and then is gone.
    let mut b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let line = open_join(&laptop).await;
    let ticket = Ticket::decode(&line).unwrap();
    let endpoint = net::bind(
        ticket.join_identity(),
        &Transport::Relay(relay.settings()),
        vec![wire::ALPN_JOIN.to_vec()],
        None::<NoHooks>,
        4,
    )
    .await
    .unwrap();
    let (_conn, mut send, mut reader) = first_to_speak(&endpoint).await;
    let hello = json!({
        "v": 1,
        "id": b.id.to_string(),
        "hostname": "build-box",
        "os": "Linux",
        "arch": "x86_64",
        "user": "tester",
        "version": flow_link::VERSION,
    });
    send.write_all(format!("{hello}\n").as_bytes())
        .await
        .unwrap();
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    let decision = read_reply(&mut reader).await.unwrap();
    assert_eq!(decision["ok"], true, "{decision}");
    let sent = list::verify(
        &serde_json::to_vec(&decision["envelope"]).unwrap(),
        root.public(),
    )
    .unwrap();
    assert_eq!(sent.list.serial, before.list.serial + 1);
    assert!(sent.list.may_answer(&b.id));
    net::close(&endpoint).await;
    drop(endpoint);
    wait_for("the join to fail", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    assert_eq!(
        laptop.ctl(json!({"op": "join-state"})).await["code"],
        "connection-lost"
    );

    // The laptop's list is as it was, and B is not on it. B is kept in
    // mind, out of the person's sight, with nothing to send it yet: no
    // list the laptop has is one B would take.
    assert_eq!(laptop.list().envelope, before.envelope);
    let status = laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["untold"], json!([]));
    let entry = untold_file(&laptop)["devices"][0].clone();
    assert_eq!(entry["id"], json!(b.id.to_string()));
    assert_eq!(entry["host"], "tester@build-box");
    assert_eq!(entry["quiet"], true);
    assert_eq!(entry["above"], json!(sent.list.serial));
    assert_eq!(entry["list"], json!(null));
    assert_eq!(
        laptop.ctl(json!({"op": "sync"})).await,
        json!({"ok": true, "pending": []})
    );
    assert_eq!(untold_file(&laptop)["devices"][0]["list"], json!(null));

    // The next change of the list gives one with a higher serial that
    // leaves B out: that is the list for B, from now on and whatever comes
    // after it.
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@a"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));
    let for_b = laptop.list();
    assert_eq!(for_b.list.serial, sent.list.serial + 1);
    assert_eq!(
        untold_file(&laptop)["devices"][0]["list"],
        json!(for_b.envelope)
    );
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@c"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));
    assert_eq!(laptop.list().list.serial, sent.list.serial + 2);
    let entry = untold_file(&laptop)["devices"][0].clone();
    assert_eq!(entry["list"], json!(for_b.envelope));
    assert_eq!(entry["quiet"], true);
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!([])
    );

    // B did install itself, with the list it was sent. It hears the list
    // kept for it, and with that it lets nobody in.
    b.give_list(&sent);
    b.start().await;
    assert_eq!(b.handle().serial().await, sent.list.serial);
    wait_for("the machine to hear", || async {
        laptop.ctl(json!({"op": "sync"})).await;
        b.handle().serial().await > sent.list.serial
    })
    .await;
    assert_eq!(b.handle().serial().await, for_b.list.serial);
    wait_for("the laptop to know that it heard", || async {
        untold_file(&laptop) == json!(null)
    })
    .await;
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    laptop.stop().await;
    let caller = bare_endpoint(laptop_key, &relay.cfg).await;
    dial_refused(&caller, &relay.cfg, b.id).await;
}

#[tokio::test]
async fn a_connector_that_does_not_come_online_fails_the_join() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    sys.fail("systemctl restart flow-link.service");
    let line = open_join(&laptop).await;
    let joiner = start_joiner(&line, &sys, joiner_options(None), &Said::default());
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_for("the join to fail", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    assert!(joiner.await.unwrap().is_err());
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["hosts"],
        json!([])
    );
    // Nothing is left running on the machine, or set to start with it.
    assert_eq!(
        sys.ran().last().map(String::as_str),
        Some("systemctl disable --now flow-link.service")
    );
    assert!(!sys.is_active("flow-link.service"));
    sys.shutdown().await;
}

#[tokio::test]
async fn join_refuses_before_it_touches_anything() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = laptop_with_relay(&relay).await;
    let line = open_join(&laptop).await;
    let run = |sys: TestSystem, line: String| async move {
        let sys = Arc::new(sys);
        let err = join::run(
            &line,
            sys.clone(),
            joiner_options(None),
            Said::default().say(),
        )
        .await
        .unwrap_err();
        assert!(sys.ran().is_empty(), "{:?}", sys.ran());
        assert!(!sys.has(install::LIB_DIR));
        format!("{err:#}")
    };

    // Not root.
    let mut sys = TestSystem::new(sshd.addr);
    sys.is_root = false;
    assert!(run(sys, line.clone()).await.contains("needs root"));
    // Not systemd.
    let mut sys = TestSystem::new(sshd.addr);
    sys.systemd = false;
    assert!(run(sys, line.clone()).await.contains("systemd"));
    // A kind of machine there is no program for.
    let mut sys = TestSystem::new(sshd.addr);
    sys.arch = "riscv64".into();
    assert!(run(sys, line.clone()).await.contains("64-bit"));
    // An account that does not exist.
    let mut sys = TestSystem::new(sshd.addr);
    sys.sudo_user = Some("nobody-here".into());
    assert!(run(sys, line.clone()).await.contains("does not exist"));

    // Lines that are not lines. The error never repeats the line.
    for bad in [
        "",
        "FLOW1-",
        "hello",
        &line[..line.len() - 7],
        &format!("{line}AAAA"),
        &line.replace("FLOW1-", "FLOW2-"),
    ] {
        let said = run(TestSystem::new(sshd.addr), bad.to_string()).await;
        assert!(said.contains("not a line from Flow"), "{said}");
        assert!(!said.contains("FLOW"), "{said}");
    }
}

/// A line made by hand, for a laptop that the test plays itself.
struct Fake {
    relay: TestRelay,
    signer: Laptop,
    key: iroh::SecretKey,
    ticket: Ticket,
}

impl Fake {
    async fn new() -> Fake {
        let relay = TestRelay::start().await;
        let signer = Laptop::new(None).await;
        let key = new_key();
        let ca = relay.cfg.ca_certs().unwrap().remove(0);
        let ticket = Ticket {
            meet: Meet::Machine {
                relay_url: relay.cfg.url.clone(),
                relay_token: relay.cfg.token.clone(),
                relay_ca: ca.to_vec(),
            },
            code: flow_link::keys::random_32().unwrap(),
            laptop: key.public(),
            root: signer.root().public().clone(),
            expires: flow_link::now_unix() + 600,
        };
        Fake {
            relay,
            signer,
            key,
            ticket,
        }
    }

    async fn connect(&self, key: iroh::SecretKey) -> anyhow::Result<Connection> {
        let endpoint = bare_endpoint(key, &self.relay.cfg).await;
        let addr = self
            .relay
            .settings()
            .addr_of(self.ticket.join_identity().public());
        // Keep trying, as the laptop does: the machine may not be up yet.
        let started = tokio::time::Instant::now();
        loop {
            match net::dial(
                &endpoint,
                addr.clone(),
                wire::ALPN_JOIN,
                Duration::from_millis(400),
            )
            .await
            {
                Ok(conn) => {
                    // Keep the endpoint alive as long as the connection.
                    std::mem::forget(endpoint);
                    return Ok(conn);
                }
                Err(e) if started.elapsed() > LONG => return Err(e.into()),
                Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
            }
        }
    }

    /// Says hello as the laptop and returns the machine's answer.
    async fn hello(
        &self,
    ) -> (
        Connection,
        iroh::endpoint::SendStream,
        LineReader<iroh::endpoint::RecvStream>,
        Value,
    ) {
        let conn = self.connect(self.key.clone()).await.unwrap();
        let (send, mut reader) = open_stream(&conn, b"{\"v\":1}\n").await.unwrap();
        let hello = read_reply(&mut reader).await.unwrap();
        (conn, send, reader, hello)
    }

    /// A list signed by this laptop's root.
    async fn envelope(&self, devices: &[(iroh::EndpointId, Kind)]) -> Value {
        let devices = devices
            .iter()
            .map(|(id, kind)| Device {
                id: *id,
                kind: kind.clone(),
                name: "tester@build-box".into(),
            })
            .collect();
        let signed = list::sign(
            &List {
                serial: 7,
                issued: flow_link::now_unix(),
                devices,
            },
            &self.signer.root(),
        )
        .await
        .unwrap();
        serde_json::from_str(&signed.envelope).unwrap()
    }
}

/// Sends `decision` as the laptop and returns what the machine answered and
/// how its `join` ended.
async fn decide(
    fake: &Fake,
    sys: &Arc<TestSystem>,
    decision: impl FnOnce(iroh::EndpointId) -> futures_decision::Boxed,
) -> (Value, String) {
    let joiner = start_joiner(
        &fake.ticket.encode().unwrap(),
        sys,
        joiner_options(None),
        &Said::default(),
    );
    let (conn, mut send, mut reader, hello) = fake.hello().await;
    let id = flow_link::keys::parse_device_id(hello["id"].as_str().unwrap()).unwrap();
    let decision = decision(id).await;
    send.write_all(format!("{decision}\n").as_bytes())
        .await
        .unwrap();
    let answer = read_reply(&mut reader).await.unwrap();
    // Heard: hang up, as the laptop does.
    conn.close(wire::close_code(wire::CLOSE_DONE), b"");
    let err = joiner.await.unwrap().unwrap_err();
    (answer, format!("{err:#}"))
}

mod futures_decision {
    pub type Boxed = std::pin::Pin<Box<dyn Future<Output = serde_json::Value> + Send>>;
}

#[tokio::test]
async fn the_machine_installs_nothing_unless_the_list_checks_out() {
    let sshd = FakeSshd::start().await;
    let fake = Arc::new(Fake::new().await);
    let nothing_installed = |sys: &TestSystem| {
        assert!(sys.ran().is_empty(), "{:?}", sys.ran());
        assert!(!sys.has(install::STATE_DIR));
        assert!(!sys.has(install::BIN));
        assert!(!sys.has("/home/tester/.ssh"));
    };

    // A list signed by another root.
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let other = Laptop::new(None).await;
    let laptop_id = fake.key.public();
    let (answer, err) = decide(&fake, &sys, |id| {
        Box::pin(async move {
            let devices = vec![
                Device { id: laptop_id, kind: Kind::Laptop, name: "laptop".into() },
                Device { id, kind: Kind::Machine, name: "tester@build-box".into() },
            ];
            let signed = list::sign(&List { serial: 7, issued: 0, devices }, &other.root()).await.unwrap();
            json!({"ok": true, "host": "tester@build-box", "envelope": serde_json::from_str::<Value>(&signed.envelope).unwrap(), "ssh_keys": []})
        })
    })
    .await;
    assert_eq!(answer["ok"], false);
    assert!(err.contains("not signed"), "{err}");
    nothing_installed(&sys);

    // A list that does not name this machine.
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let f = fake.clone();
    let (answer, err) = decide(&fake, &sys, |_id| {
        Box::pin(async move { json!({"ok": true, "host": "tester@build-box", "envelope": f.envelope(&[(f.key.public(), Kind::Laptop)]).await, "ssh_keys": []}) })
    })
    .await;
    assert_eq!(answer["ok"], false);
    assert!(err.contains("does not name this machine"), "{err}");
    nothing_installed(&sys);

    // A list that names it as a relay, or as a laptop.
    for kind in [Kind::Relay, Kind::Laptop, Kind::Unknown("toaster".into())] {
        let sys = Arc::new(TestSystem::new(sshd.addr));
        let f = fake.clone();
        let (answer, _) = decide(&fake, &sys, |id| {
            Box::pin(async move {
                json!({"ok": true, "host": "tester@build-box", "envelope": f.envelope(&[(f.key.public(), Kind::Laptop), (id, kind)]).await, "ssh_keys": []})
            })
        })
        .await;
        assert_eq!(answer["ok"], false);
        nothing_installed(&sys);
    }

    // A list that does not name the laptop that sent it.
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let f = fake.clone();
    let (answer, _) = decide(&fake, &sys, |id| {
        Box::pin(async move { json!({"ok": true, "host": "tester@build-box", "envelope": f.envelope(&[(id, Kind::Machine)]).await, "ssh_keys": []}) })
    })
    .await;
    assert_eq!(answer["ok"], false);
    nothing_installed(&sys);

    // A good list with a tampered envelope, a bad host, a bad key.
    let tamper: [fn(&mut Value); 5] = [
        |d| {
            let list = d["envelope"]["list"]
                .as_str()
                .unwrap()
                .replace("\"serial\":7", "\"serial\":8");
            d["envelope"]["list"] = json!(list);
        },
        |d| d["host"] = json!("-oProxyCommand=id"),
        |d| d["host"] = json!("tester@build box"),
        |d| d["ssh_keys"] = json!(["ssh-ed25519 AAAA\nssh-ed25519 BBBB"]),
        |d| d["ssh_keys"] = json!(["command=\"id\" ssh-ed25519 AAAA"]),
    ];
    for change in tamper {
        let sys = Arc::new(TestSystem::new(sshd.addr));
        let f = fake.clone();
        let (answer, _) = decide(&fake, &sys, |id| {
            Box::pin(async move {
                let mut decision = json!({
                    "ok": true,
                    "host": "tester@build-box",
                    "envelope": f.envelope(&[(f.key.public(), Kind::Laptop), (id, Kind::Machine)]).await,
                    "ssh_keys": [KEY_LINE],
                });
                change(&mut decision);
                decision
            })
        })
        .await;
        assert_eq!(answer["ok"], false);
        nothing_installed(&sys);
    }
}

#[tokio::test]
async fn the_machine_accepts_a_good_decision_from_the_laptop_in_the_line() {
    // The same hand-played laptop, doing everything right: the checks
    // above refuse for the reason they name, not for some other.
    let sshd = FakeSshd::start().await;
    let fake = Fake::new().await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let said = Said::default();
    let joiner = start_joiner(
        &fake.ticket.encode().unwrap(),
        &sys,
        joiner_options(None),
        &said,
    );
    let (_conn, mut send, mut reader, hello) = fake.hello().await;
    assert_eq!(hello["v"], 1);
    assert_eq!(hello["user"], "tester");
    assert_eq!(hello["version"], "0.1.0");
    assert!(hello.get("tls_pub").is_none());
    let id = flow_link::keys::parse_device_id(hello["id"].as_str().unwrap()).unwrap();
    // The words are the ones anybody can compute from the line and the ids.
    let phrase = ticket::phrase(&fake.ticket.code, &fake.key.public(), &id);
    wait_for("the words", || async { said.all().contains(&phrase) }).await;
    let decision = json!({
        "ok": true,
        "host": "tester@build-box",
        "envelope": fake.envelope(&[(fake.key.public(), Kind::Laptop), (id, Kind::Machine)]).await,
        "ssh_keys": [KEY_LINE],
        "later": "fields this version does not know are ignored",
    });
    send.write_all(format!("{decision}\n").as_bytes())
        .await
        .unwrap();
    assert_eq!(read_reply(&mut reader).await.unwrap(), json!({"ok": true}));
    drop(_conn);
    joiner.await.unwrap().unwrap();
    assert_eq!(sys.connector_id(), Some(id));
    sys.shutdown().await;
}

#[tokio::test]
async fn only_the_laptop_in_the_line_is_answered_and_three_strangers_end_the_join() {
    let sshd = FakeSshd::start().await;
    let fake = Fake::new().await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(
        &fake.ticket.encode().unwrap(),
        &sys,
        joiner_options(None),
        &Said::default(),
    );

    // Somebody who has the line but is not the laptop it names.
    for _ in 0..3 {
        let conn = fake.connect(new_key()).await.unwrap();
        let (code, _) = closed_with(&conn).await;
        assert_eq!(code, 403);
    }
    let err = joiner.await.unwrap().unwrap_err();
    assert!(err.to_string().contains("three times"), "{err:#}");
    assert!(sys.ran().is_empty());
    assert!(!sys.has(install::STATE_DIR));
}

#[tokio::test]
async fn two_strangers_do_not_stop_the_laptop() {
    let sshd = FakeSshd::start().await;
    let fake = Fake::new().await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(
        &fake.ticket.encode().unwrap(),
        &sys,
        joiner_options(None),
        &Said::default(),
    );
    for _ in 0..2 {
        let conn = fake.connect(new_key()).await.unwrap();
        assert_eq!(closed_with(&conn).await.0, 403);
    }
    let (conn, mut send, _reader, hello) = fake.hello().await;
    assert_eq!(hello["v"], 1);
    send.write_all(b"{\"ok\":false,\"error\":\"declined\"}\n")
        .await
        .unwrap();
    assert!(joiner.await.unwrap().is_err());
    drop(conn);
}

/// A machine that becomes the relay waits on a UDP port, where anyone who
/// can send it a packet can finish a handshake with a key of their own.
/// They are turned away, and that is all: the line is not thrown away for
/// it, and the laptop it names still gets through.
#[tokio::test]
async fn strangers_at_the_port_of_a_machine_becoming_the_relay_do_not_end_its_join() {
    let sshd = FakeSshd::start().await;
    let signer = Laptop::new(None).await;
    let key = new_key();
    let port = free_udp_port();
    let ticket = Ticket {
        meet: Meet::Relay {
            addr: Ipv4Addr::LOCALHOST,
            port,
        },
        code: flow_link::keys::random_32().unwrap(),
        laptop: key.public(),
        root: signer.root().public().clone(),
        expires: flow_link::now_unix() + 600,
    };
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let joiner = start_joiner(
        &ticket.encode().unwrap(),
        &sys,
        joiner_options(Some(sys.relay_port)),
        &Said::default(),
    );
    let target = net::direct_addr(
        ticket.join_identity().public(),
        Ipv4Addr::LOCALHOST.into(),
        port,
    );
    // Dials the port with `key`, again and again until the machine is there.
    let reach = |key: iroh::SecretKey| {
        let target = target.clone();
        async move {
            let endpoint = net::bind(key, &Transport::DirectDial, Vec::new(), None::<NoHooks>, 0)
                .await
                .unwrap();
            let started = tokio::time::Instant::now();
            loop {
                let dialled = net::dial(
                    &endpoint,
                    target.clone(),
                    wire::ALPN_JOIN,
                    Duration::from_millis(400),
                )
                .await;
                match dialled {
                    Ok(conn) => return (endpoint, conn),
                    Err(e) if started.elapsed() > LONG => panic!("nobody at the port: {e}"),
                    Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
                }
            }
        }
    };

    // Far more strangers than would end a join through a relay.
    for _ in 0..8 {
        let (endpoint, conn) = reach(new_key()).await;
        assert_eq!(closed_with(&conn).await.0, 403);
        net::close(&endpoint).await;
    }
    assert!(!joiner.is_finished());

    // The laptop in the line is answered, and it is its "no" that ends the
    // join.
    let (endpoint, conn) = reach(key).await;
    let (mut send, mut reader) = open_stream(&conn, b"{\"v\":1}\n").await.unwrap();
    let hello = read_reply(&mut reader).await.unwrap();
    assert_eq!(hello["v"], 1);
    assert!(hello["tls_pub"].is_string(), "{hello}");
    send.write_all(b"{\"ok\":false,\"error\":\"declined\"}\n")
        .await
        .unwrap();
    let err = joiner.await.unwrap().unwrap_err().to_string();
    assert!(err.contains("did not confirm this machine"), "{err}");
    assert!(sys.ran().is_empty(), "{:?}", sys.ran());
    drop(conn);
    net::close(&endpoint).await;
}

// ------------------------------------------------------------ the relay

const RELAY_PROGRAM: &[u8] = b"#!/bin/sh\necho 'iroh-relay 1.7.0'\n";
const RELAY_URL: &str = "https://downloads.example.com/iroh-relay-x86_64.tar.gz";

fn free_udp_port() -> u16 {
    std::net::UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

struct RelaySetupWorld {
    laptop: Laptop,
    sys: Arc<TestSystem>,
    sshd: FakeSshd,
    download: Value,
}

/// A laptop with no relay, and a machine that is to become it.
async fn relay_world() -> RelaySetupWorld {
    let sshd = FakeSshd::start().await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let archive = relay_archive(RELAY_PROGRAM);
    let download = json!({"x86_64": {"url": RELAY_URL, "sha256": sha256_hex(&archive)}});
    sys.downloads
        .lock()
        .unwrap()
        .insert(RELAY_URL.into(), archive);
    let mut laptop = Laptop::new(None).await;
    let mut opts = laptop_options();
    opts.join_port = free_udp_port();
    opts.relay_port = Some(sys.relay_port);
    laptop.start_with(opts.clone()).await;
    RelaySetupWorld {
        laptop,
        sys,
        sshd,
        download,
    }
}

#[tokio::test]
async fn a_machine_becomes_the_relay_with_one_line() {
    let w = relay_world().await;
    let (laptop, sys) = (&w.laptop, &w.sys);
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["relay"],
        json!(null)
    );

    let reply = laptop.ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": w.download})).await;
    assert_eq!(reply["ok"], true, "{reply}");
    let line = reply["ticket"].as_str().unwrap().to_string();
    let said = Said::default();
    let joiner = start_joiner(&line, sys, joiner_options(Some(sys.relay_port)), &said);

    let state = wait_state(laptop, "candidate").await;
    let phrase = state["candidate"]["phrase"].as_str().unwrap().to_string();
    wait_for("the machine to show the words", || async {
        said.all().contains(&phrase)
    })
    .await;
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@relay"}))
            .await,
        json!({"ok": true})
    );
    let state = wait_state(laptop, "joined").await;
    assert_eq!(state["host"], "tester@relay");
    // What `status` says in the very next moment is what just happened:
    // the laptop is on the new relay, and the relay's machine answered.
    let status = laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["relay"]["state"], "connected", "{status}");
    assert_eq!(status["hosts"].as_array().unwrap().len(), 1, "{status}");
    let host = &status["hosts"][0];
    assert_eq!(
        (&host["host"], &host["state"], &host["error"]),
        (&json!("tester@relay"), &json!("connected"), &json!(null)),
        "{status}"
    );
    assert_eq!(host["serial"], status["serial"], "{status}");
    joiner.await.unwrap().unwrap();

    // The laptop: the relay is in its settings, its endpoint is on it, and
    // the relay's own connector is on the list as a relay.
    let url = format!("https://127.0.0.1:{}", sys.relay_port);
    let config = Config::load(&laptop.dir.config()).unwrap();
    let relay = config.relay.clone().unwrap();
    assert_eq!(relay.url, url);
    assert_eq!(
        relay.ca,
        std::fs::read_to_string(laptop.dir.ca_pem()).unwrap()
    );
    assert_eq!(
        std::fs::metadata(laptop.dir.ca_key())
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let id = sys.connector_id().unwrap();
    assert_eq!(
        laptop.list().list.device(&id).map(|d| d.kind.clone()),
        Some(Kind::Relay)
    );
    let hosts = state::load_hosts(&laptop.dir.hosts()).unwrap();
    assert_eq!(
        hosts.get("tester@relay").map(|h| h.kind.clone()),
        Some(Kind::Relay)
    );
    wait_for("the laptop to be on the relay", || async {
        laptop.ctl(json!({"op": "status"})).await["relay"]["state"] == "connected"
    })
    .await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["relay"]["url"],
        url
    );

    // The machine: the relay program out of its archive, the key that
    // never left it, a certificate for it, the settings, both units.
    assert_eq!(
        std::fs::read(sys.map(Path::new(install::RELAY_BIN))).unwrap(),
        RELAY_PROGRAM
    );
    assert_eq!(
        (
            sys.mode(install::RELAY_BIN),
            sys.owner_name(install::RELAY_BIN)
        ),
        (0o755, "root".into())
    );
    for file in [install::RELAY_KEY, install::RELAY_PEM, install::RELAY_TOML] {
        assert_eq!(
            (sys.mode(file), sys.owner_name(file)),
            (0o600, "flow-relay".into()),
            "{file}"
        );
    }
    assert_eq!(
        sys.text(install::RELAY_TOML),
        install::relay_toml(&url, &relay.token).unwrap()
    );
    assert_eq!(sys.text(install::RELAY_UNIT_PATH), install::relay_unit());
    assert_eq!(sys.text(install::LINK_UNIT_PATH), install::link_unit());
    assert!(sys.is_active(install::RELAY_UNIT) && sys.is_active(install::LINK_UNIT));
    let machine_config = Config::load(&sys.state_dir().config()).unwrap();
    assert_eq!(machine_config.role, Role::Relay);
    assert_eq!(machine_config.relay, Some(relay.clone()));

    // The certificate: issued by the laptop's authority, for the relay's
    // own key, for the address that was typed, and what the relay serves.
    let chain = sys.text(install::RELAY_PEM);
    let key = flow_link::ca::tls_key_from_pem(&sys.text(install::RELAY_KEY)).unwrap();
    let leaf =
        flow_link::ca::check_relay_cert(&chain, &relay.ca, &key.spki_der, Ipv4Addr::LOCALHOST)
            .unwrap();
    assert!(
        flow_link::ca::check_relay_cert(
            &chain,
            &relay.ca,
            &key.spki_der,
            Ipv4Addr::new(203, 0, 113, 5)
        )
        .is_err()
    );
    let roots = relay.ca_certs().unwrap();
    let served = net::tls_handshake(
        ("127.0.0.1", sys.relay_port),
        rustls::pki_types::ServerName::try_from("127.0.0.1").unwrap(),
        &roots,
    )
    .await
    .unwrap();
    assert_eq!(served.first(), Some(&leaf));

    // The order that makes it possible: the relay was started only after
    // everything was in place, and the connector after the relay.
    let ran = sys.ran();
    let at = |what: &str| {
        ran.iter()
            .position(|c| c == what)
            .unwrap_or_else(|| panic!("{what} was not run: {ran:?}"))
    };
    assert!(at("systemctl daemon-reload") < at("systemctl restart flow-relay.service"));
    assert!(at("systemctl restart flow-relay.service") < at("systemctl restart flow-link.service"));
    // The download, word for word: `-q` comes first (root's own curl
    // settings are not read), and the address is taken as it is.
    let download = format!(
        "curl -q -fsSL --globoff --proto =https --proto-redir =https --max-time 600 --max-filesize {} -o /usr/local/lib/flow-link/.download.{} {RELAY_URL}",
        install::DOWNLOAD_MAX,
        std::process::id()
    );
    assert!(ran.contains(&download), "{ran:?}");

    // The relay's own connector is reached like any machine, and says
    // which relay program it runs.
    let mut pipe = laptop.pipe("tester@relay").await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    assert_eq!(
        laptop.ctl(json!({"op": "sync"})).await,
        json!({"ok": true, "pending": []})
    );
    let status = laptop.ctl(json!({"op": "status"})).await;
    let host = &status["hosts"][0];
    assert_eq!(
        (host["kind"].as_str(), host["relay_version"].as_str()),
        (Some("relay"), Some("1.7.0"))
    );

    // And a machine can now join through it.
    let machine_sys = Arc::new(TestSystem::new(w.sshd.addr));
    let line = open_join(laptop).await;
    let joiner = start_joiner(&line, &machine_sys, joiner_options(None), &Said::default());
    wait_state(laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_state(laptop, "joined").await;
    joiner.await.unwrap().unwrap();
    let mut pipe = laptop.pipe("tester@build-box").await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    // The relay's connector heard about the new list too.
    wait_for("the relay's connector to have the new list", || async {
        list::SerialState::load(&sys.state_dir().state())
            .is_ok_and(|s| s.serial == Some(laptop.list().list.serial))
    })
    .await;

    machine_sys.shutdown().await;
    sys.shutdown().await;
}

/// On a real machine the relay takes seconds to start, long after the
/// laptop was told it would. The laptop goes on the relay when it answers,
/// not before: one that connects to a relay that is not there yet finds
/// none and stays off it for a good while, with the join long finished.
#[tokio::test]
async fn the_laptop_is_on_a_relay_that_took_its_time_to_start() {
    let w = relay_world().await;
    let (laptop, sys) = (&w.laptop, &w.sys);
    *sys.relay_start_takes.lock().unwrap() = Duration::from_secs(3);

    let reply = laptop.ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": w.download})).await;
    let line = reply["ticket"].as_str().unwrap().to_string();
    let joiner = start_joiner(
        &line,
        sys,
        joiner_options(Some(sys.relay_port)),
        &Said::default(),
    );
    wait_state(laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@relay"}))
        .await;
    wait_state(laptop, "joined").await;

    let status = laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["relay"]["state"], "connected", "{status}");
    let host = &status["hosts"][0];
    assert_eq!(
        (&host["host"], &host["state"], &host["error"]),
        (&json!("tester@relay"), &json!("connected"), &json!(null)),
        "{status}"
    );
    joiner.await.unwrap().unwrap();
    // And a pipe to it works at once.
    let _sshd = &w.sshd;
    laptop.pipe("tester@relay").await.unwrap();
}

#[tokio::test]
async fn setting_up_the_relay_again_at_the_same_address_keeps_everything_working() {
    let w = relay_world().await;
    let (laptop, sys) = (&w.laptop, &w.sys);
    let download = &w.download;
    let join_relay = |host: &'static str| async move {
        let reply = laptop.ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": download})).await;
        assert_eq!(reply["ok"], true, "{reply}");
        let joiner = start_joiner(
            reply["ticket"].as_str().unwrap(),
            sys,
            joiner_options(Some(sys.relay_port)),
            &Said::default(),
        );
        wait_state(laptop, "candidate").await;
        laptop
            .ctl(json!({"op": "join-confirm", "host": host}))
            .await;
        wait_state(laptop, "joined").await;
        joiner.await.unwrap().unwrap();
    };
    join_relay("tester@relay").await;
    let first = Config::load(&laptop.dir.config()).unwrap().relay.unwrap();
    let first_key = sys.text(install::RELAY_KEY);
    let first_id = sys.connector_id().unwrap();

    // Another address is refused while this relay is set up.
    let reply = laptop.ctl(json!({"op": "join-open", "mode": "relay", "addr": "203.0.113.5", "download": w.download})).await;
    assert_eq!(reply["code"], "relay-exists");

    // The same address again: the relay that runs is stopped to free its
    // port, set up afresh, and comes back with the same token, authority,
    // key and identity.
    join_relay("tester@relay").await;
    let second = Config::load(&laptop.dir.config()).unwrap().relay.unwrap();
    assert_eq!(second, first);
    assert_eq!(sys.text(install::RELAY_KEY), first_key);
    assert_eq!(sys.connector_id().unwrap(), first_id);
    assert!(
        sys.ran()
            .contains(&"systemctl stop flow-relay.service".to_string())
    );
    assert_eq!(
        laptop
            .list()
            .list
            .devices
            .iter()
            .filter(|d| d.kind == Kind::Relay)
            .count(),
        1
    );
    wait_for("the laptop to be back on the relay", || async {
        match laptop.pipe("tester@relay").await {
            Ok(mut pipe) => read_n(&mut pipe, BANNER.len()).await == BANNER,
            Err(_) => false,
        }
    })
    .await;
    sys.shutdown().await;
}

#[tokio::test]
async fn a_relay_download_that_is_not_the_expected_file_fails_the_set_up() {
    let w = relay_world().await;
    let (laptop, sys) = (&w.laptop, &w.sys);
    // The archive at the address is another one than the checksum names.
    sys.downloads.lock().unwrap().insert(
        RELAY_URL.into(),
        relay_archive(b"#!/bin/sh\necho tampered\n"),
    );
    let reply = laptop.ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": w.download})).await;
    let joiner = start_joiner(
        reply["ticket"].as_str().unwrap(),
        sys,
        joiner_options(Some(sys.relay_port)),
        &Said::default(),
    );
    wait_state(laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@relay"}))
        .await;
    wait_for("the set-up to fail", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    let state = laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["code"], "machine-failed");
    assert!(
        state["error"].as_str().unwrap().contains("checksum"),
        "{state}"
    );
    assert!(joiner.await.unwrap().is_err());

    // Nothing of the relay was put in place or started, and the laptop
    // has no relay.
    assert!(!sys.has(install::RELAY_BIN));
    assert!(!sys.has(install::RELAY_TOML));
    assert!(!sys.is_active(install::RELAY_UNIT));
    assert!(sys.ran_matching("restart").is_empty());
    assert!(Config::load(&laptop.dir.config()).unwrap().relay.is_none());
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["relay"],
        json!(null)
    );
    assert_eq!(laptop.list().list.devices.len(), 1);
}

#[tokio::test]
async fn a_relay_that_does_not_come_up_fails_the_set_up_and_the_laptop_keeps_no_relay() {
    let sshd = FakeSshd::start().await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let archive = relay_archive(RELAY_PROGRAM);
    let download = json!({"x86_64": {"url": RELAY_URL, "sha256": sha256_hex(&archive)}});
    sys.downloads
        .lock()
        .unwrap()
        .insert(RELAY_URL.into(), archive);
    sys.fail("systemctl restart flow-relay.service");
    let mut laptop = Laptop::new(None).await;
    let mut opts = laptop_options();
    opts.join_port = free_udp_port();
    opts.relay_port = Some(sys.relay_port);
    opts.resume_limit = Duration::from_secs(3);
    laptop.start_with(opts).await;

    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": download}))
        .await;
    let mut joiner_opts = joiner_options(Some(sys.relay_port));
    joiner_opts.resume_wait = Duration::from_secs(2);
    let joiner = start_joiner(
        reply["ticket"].as_str().unwrap(),
        &sys,
        joiner_opts,
        &Said::default(),
    );
    wait_state(&laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@relay"}))
        .await;
    wait_for("the set-up to fail", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    let state = laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["code"], "relay-down", "{state}");
    let err = joiner.await.unwrap().unwrap_err();
    assert!(format!("{err:#}").contains("starting the relay"), "{err:#}");
    // Neither service is left running, or set to start with the machine.
    let ran = sys.ran();
    assert_eq!(
        ran.iter().rev().take(2).rev().collect::<Vec<_>>(),
        [
            "systemctl disable --now flow-link.service",
            "systemctl disable --now flow-relay.service"
        ],
        "{ran:#?}"
    );
    assert!(!sys.is_active("flow-relay.service") && !sys.is_active("flow-link.service"));

    assert!(Config::load(&laptop.dir.config()).unwrap().relay.is_none());
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["relay"],
        json!(null)
    );
    assert_eq!(laptop.list().list.devices.len(), 1);
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["hosts"],
        json!([])
    );
}

#[tokio::test]
async fn a_relay_whose_own_connector_fails_tells_the_laptop_why_and_is_stopped_again() {
    let w = relay_world().await;
    // The relay itself comes up; the machine's own connector does not.
    w.sys.fail("systemctl restart flow-link.service");
    let reply = w
        .laptop
        .ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": &w.download}))
        .await;
    let joiner = start_joiner(
        reply["ticket"].as_str().unwrap(),
        &w.sys,
        joiner_options(Some(w.sys.relay_port)),
        &Said::default(),
    );
    wait_state(&w.laptop, "candidate").await;
    w.laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@relay"}))
        .await;
    wait_for("the set-up to fail", || async {
        w.laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    // The laptop heard it from the machine, through the new relay, in the
    // machine's own words: it did not have to wait and guess.
    let state = w.laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["code"], "machine-failed", "{state}");
    assert!(
        state["error"]
            .as_str()
            .unwrap()
            .contains("starting remote access"),
        "{state}"
    );
    let err = joiner.await.unwrap().unwrap_err();
    assert!(
        format!("{err:#}").contains("starting remote access"),
        "{err:#}"
    );

    // Nothing is left running on the machine, and the laptop kept nothing.
    assert!(!w.sys.is_active("flow-relay.service") && !w.sys.is_active("flow-link.service"));
    let ran = w.sys.ran();
    assert_eq!(
        ran.iter().rev().take(2).rev().collect::<Vec<_>>(),
        [
            "systemctl disable --now flow-link.service",
            "systemctl disable --now flow-relay.service"
        ],
        "{ran:#?}"
    );
    assert!(
        Config::load(&w.laptop.dir.config())
            .unwrap()
            .relay
            .is_none()
    );
    let status = w.laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(
        (&status["relay"], &status["hosts"]),
        (&json!(null), &json!([]))
    );
    assert_eq!(w.laptop.list().list.devices.len(), 1);
    w.sys.shutdown().await;
    drop(w.sshd);
}

#[tokio::test]
async fn a_relay_needs_a_download_for_the_machines_kind() {
    let w = relay_world().await;
    let (laptop, sys) = (&w.laptop, &w.sys);
    // Downloads that are not https or not a checksum are refused at once.
    for bad in [
        json!({"x86_64": {"url": "http://downloads.example.com/x.tar.gz", "sha256": "0".repeat(64)}}),
        json!({"x86_64": {"url": RELAY_URL, "sha256": "abc"}}),
        json!({"sparc": {"url": RELAY_URL, "sha256": "0".repeat(64)}}),
    ] {
        let reply = laptop
            .ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": bad}))
            .await;
        assert_eq!(reply["ok"], false, "{reply}");
    }
    // Only one for another kind of machine: found out when it says what it is.
    let other = json!({"aarch64": {"url": RELAY_URL, "sha256": "0".repeat(64)}});
    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "relay", "addr": "127.0.0.1", "download": other}))
        .await;
    let joiner = start_joiner(
        reply["ticket"].as_str().unwrap(),
        sys,
        joiner_options(Some(sys.relay_port)),
        &Said::default(),
    );
    wait_state(laptop, "candidate").await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@relay"}))
        .await;
    wait_for("the set-up to fail", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    assert!(joiner.await.unwrap().is_err());
    assert!(sys.ran().is_empty(), "{:?}", sys.ran());
}

use std::os::unix::fs::PermissionsExt;
