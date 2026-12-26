//! A root key that lives in an external signer (on a Mac, the Secure
//! Enclave). The signer here is a stand-in that keeps the real one's
//! contract and can be told to cancel, fail, hang or lie.

mod common;

use std::{
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use common::*;
use flow_link::{
    init,
    join::{self, JoinerOptions},
    list::{self, Device, Kind, List},
    root::{Provider, RootKey, SignError},
    state::{Config, Dir},
};
use serde_json::json;

/// A private copy of the stand-in, with its own `mode` file beside it.
struct Signer {
    dir: tempfile::TempDir,
    program: PathBuf,
}

impl Signer {
    fn new() -> Signer {
        let dir = tmp();
        let program = dir.path().join("signer");
        std::fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/stand-in-signer.py"),
            &program,
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        Signer { dir, program }
    }

    fn mode(&self, mode: &str) {
        std::fs::write(self.dir.path().join("mode"), mode).unwrap();
    }

    fn last_message(&self) -> Vec<u8> {
        std::fs::read(self.dir.path().join("last-message")).unwrap()
    }

    /// The process id of a signer that was told to hang.
    fn pid(&self) -> i32 {
        std::fs::read_to_string(self.dir.path().join("pid"))
            .unwrap()
            .trim()
            .parse()
            .unwrap()
    }
}

fn alive(pid: i32) -> bool {
    rustix::process::test_kill_process(rustix::process::Pid::from_raw(pid).unwrap()).is_ok()
}

async fn a_list(root: &RootKey, serial: u64) -> Result<list::Verified, SignError> {
    let devices = vec![Device {
        id: new_key().public(),
        kind: Kind::Laptop,
        name: "laptop".into(),
    }];
    list::sign(
        &List {
            serial,
            issued: flow_link::now_unix(),
            devices,
        },
        root,
    )
    .await
}

#[tokio::test]
async fn the_signer_is_used_when_it_says_it_is_available() {
    let signer = Signer::new();
    let dir = tmp();
    let dir = Dir::new(dir.path().join("link"));
    let done = init::init(&dir, Some(signer.program.clone()))
        .await
        .unwrap();
    assert_eq!(done.provider, Provider::Enclave);
    let file: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(dir.root()).unwrap()).unwrap();
    assert_eq!(file["provider"], "enclave");
    assert_eq!(file["pub"], done.root);
    assert_eq!(
        std::fs::metadata(dir.root()).unwrap().permissions().mode() & 0o777,
        0o600
    );

    // The first list was signed by it, over the prefix and the exact bytes
    // of the list, and verifies under the public key in root.json.
    let root = RootKey::load(&dir.root(), Some(signer.program.clone())).unwrap();
    let first = list::load(&dir.list(), &dir.state(), root.public()).unwrap();
    assert_eq!(first.list.serial, 1);
    let mut expected = list::SIGN_PREFIX.to_vec();
    expected.extend_from_slice(first.list_bytes.as_bytes());
    assert_eq!(signer.last_message(), expected);

    // Running init again keeps the key and asks for no new signature.
    std::fs::remove_file(signer.dir.path().join("last-message")).unwrap();
    let again = init::init(&dir, Some(signer.program.clone()))
        .await
        .unwrap();
    assert_eq!(again.root, done.root);
    assert!(!signer.dir.path().join("last-message").exists());
}

#[tokio::test]
async fn a_key_in_a_file_is_used_when_the_signer_is_not_available() {
    let signer = Signer::new();
    signer.mode("no-enclave");
    let dir = tmp();
    let dir = Dir::new(dir.path().join("link"));
    assert_eq!(
        init::init(&dir, Some(signer.program.clone()))
            .await
            .unwrap()
            .provider,
        Provider::File
    );
    // And with no signer at all, or one that is not there.
    let dir = tmp();
    assert_eq!(
        init::init(&Dir::new(dir.path().join("a")), None)
            .await
            .unwrap()
            .provider,
        Provider::File
    );
    let missing = Some(PathBuf::from("/nonexistent/flow-sign"));
    assert_eq!(
        init::init(&Dir::new(dir.path().join("b")), missing)
            .await
            .unwrap()
            .provider,
        Provider::File
    );
}

#[tokio::test]
async fn every_way_the_signer_can_say_no_is_told_apart() {
    let signer = Signer::new();
    let dir = tmp();
    let path = dir.path().join("root.json");
    let root = RootKey::load_or_create(&path, Some(signer.program.clone()))
        .await
        .unwrap();
    assert_eq!(root.provider(), Provider::Enclave);
    a_list(&root, 1).await.unwrap();

    signer.mode("cancel");
    assert_eq!(a_list(&root, 2).await.unwrap_err(), SignError::Cancelled);
    assert_eq!(SignError::Cancelled.code(), "cancelled");

    signer.mode("unavailable");
    let err = a_list(&root, 2).await.unwrap_err();
    assert!(matches!(err, SignError::Unavailable(_)), "{err:?}");
    assert_eq!(err.code(), "unavailable");

    signer.mode("fail");
    let err = a_list(&root, 2).await.unwrap_err();
    assert!(
        matches!(&err, SignError::Failed(why) if why.contains("told to fail")),
        "{err:?}"
    );
    assert_eq!(err.code(), "failed");

    // An answer that is not a signature.
    signer.mode("garbage");
    assert!(matches!(
        a_list(&root, 2).await.unwrap_err(),
        SignError::Failed(_)
    ));

    // A signature, by another key: checked against the public key before
    // it is used for anything.
    signer.mode("other-key");
    let err = a_list(&root, 2).await.unwrap_err();
    assert!(
        matches!(&err, SignError::Failed(why) if why.contains("does not match")),
        "{err:?}"
    );

    // Back to normal.
    signer.mode("ok");
    a_list(&root, 2).await.unwrap();
}

/// `flow-link init` whose first list was not approved: the last line on
/// standard error carries the code a join uses for the same thing, and
/// nothing is left that looks like a list.
#[test]
fn init_says_with_a_code_why_the_first_list_was_not_signed() {
    let run = |dir: &Path, signer: &Signer| {
        let out = std::process::Command::new(env!("CARGO_BIN_EXE_flow-link"))
            .args(["init", "--dir"])
            .arg(dir)
            .arg("--signer")
            .arg(&signer.program)
            .output()
            .unwrap();
        let stderr = String::from_utf8(out.stderr).unwrap();
        let last = stderr.lines().last().unwrap_or("").to_string();
        (
            out.status.code(),
            last,
            String::from_utf8(out.stdout).unwrap(),
        )
    };
    for (mode, start) in [
        ("cancel", "flow-link: sign-cancelled: "),
        ("unavailable", "flow-link: sign-unavailable: "),
        ("fail", "flow-link: sign-failed: "),
        ("garbage", "flow-link: sign-failed: "),
    ] {
        let signer = Signer::new();
        let tmp = tmp();
        let dir = tmp.path().join("link");
        signer.mode(mode);
        let (code, last, stdout) = run(&dir, &signer);
        assert_eq!(code, Some(1), "{mode}: {last}");
        assert!(
            last.starts_with(start) && last.len() > start.len(),
            "{mode}: {last:?}"
        );
        // One code, then words: nothing that could be taken for another.
        assert_eq!(last.matches("sign-").count(), 1, "{mode}: {last:?}");
        assert!(stdout.is_empty(), "{mode}: {stdout:?}");
        assert!(!dir.join("list.json").exists(), "{mode}");

        // Asked again and approved, the same folder is finished.
        signer.mode("ok");
        let (code, last, stdout) = run(&dir, &signer);
        assert_eq!(code, Some(0), "{mode}: {last}");
        assert!(stdout.contains("enclave"), "{mode}: {stdout:?}");
        assert!(dir.join("list.json").exists(), "{mode}");
    }

    // Any other failure is words only, with no code in front.
    let signer = Signer::new();
    let tmp = tmp();
    let dir = tmp.path().join("link");
    std::fs::create_dir(&dir).unwrap();
    std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(dir.join("config.json"), "not json\n").unwrap();
    let (code, last, _) = run(&dir, &signer);
    assert_eq!(code, Some(1), "{last}");
    assert!(
        last.starts_with("flow-link: ") && !last.contains("sign-"),
        "{last:?}"
    );
}

#[tokio::test]
async fn an_enclave_key_never_falls_back_to_a_file() {
    let signer = Signer::new();
    let dir = tmp();
    let path = dir.path().join("root.json");
    RootKey::load_or_create(&path, Some(signer.program.clone()))
        .await
        .unwrap();
    let before = std::fs::read(&path).unwrap();

    // The signer's path is not given, or the signer is gone.
    let root = RootKey::load(&path, None).unwrap();
    assert!(matches!(
        a_list(&root, 1).await.unwrap_err(),
        SignError::Unavailable(_)
    ));
    let root = RootKey::load(&path, Some(PathBuf::from("/nonexistent/flow-sign"))).unwrap();
    assert!(matches!(
        a_list(&root, 1).await.unwrap_err(),
        SignError::Unavailable(_)
    ));
    // load_or_create with a signer that now says it is not available keeps
    // the key that is there.
    signer.mode("no-enclave");
    let root = RootKey::load_or_create(&path, Some(signer.program.clone()))
        .await
        .unwrap();
    assert_eq!(root.provider(), Provider::Enclave);
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[tokio::test]
async fn a_signer_that_does_not_answer_is_asked_to_stop_and_is_gone_afterwards() {
    let signer = Signer::new();
    let dir = tmp();
    let root = RootKey::load_or_create(&dir.path().join("root.json"), Some(signer.program.clone()))
        .await
        .unwrap();
    let root = root.with_sign_limit(Duration::from_millis(1500));

    // It stops when asked, the way the real one closes its prompt.
    signer.mode("hang");
    let started = tokio::time::Instant::now();
    let err = a_list(&root, 1).await.unwrap_err();
    assert!(
        matches!(&err, SignError::Failed(why) if why.contains("no answer")),
        "{err:?}"
    );
    assert!(
        started.elapsed() < Duration::from_millis(4000),
        "{:?}",
        started.elapsed()
    );
    assert!(!alive(signer.pid()));

    // It ignores being asked: killed three seconds later, never left behind.
    signer.mode("hang-hard");
    std::fs::remove_file(signer.dir.path().join("pid")).unwrap();
    let started = tokio::time::Instant::now();
    assert!(a_list(&root, 1).await.is_err());
    let took = started.elapsed();
    assert!(
        took >= Duration::from_millis(4400) && took < Duration::from_secs(9),
        "{took:?}"
    );
    assert!(!alive(signer.pid()));
}

/// A laptop whose root key is in the signer, with a relay, running.
async fn laptop_with_signer(relay: &TestRelay, signer: &Signer) -> Laptop {
    let tmp = tmp();
    let dir = Dir::new(tmp.path().join("link"));
    let done = init::init(&dir, Some(signer.program.clone()))
        .await
        .unwrap();
    let mut config = Config::load(&dir.config()).unwrap();
    config.relay = Some(relay.cfg.clone());
    config.save(&dir.config()).unwrap();
    let mut laptop = Laptop {
        tmp,
        dir,
        id: done.id,
        handle: None,
    };
    let mut opts = laptop_options();
    opts.signer = Some(signer.program.clone());
    laptop.start_with(opts).await;
    laptop
}

#[tokio::test]
async fn cancelling_at_the_prompt_cancels_the_join_and_is_not_a_failure() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let signer = Signer::new();
    let laptop = laptop_with_signer(&relay, &signer).await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["provider"],
        "enclave"
    );
    let list_before = std::fs::read(laptop.dir.list()).unwrap();

    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    let sys = Arc::new(TestSystem::new(sshd.addr));
    let line = reply["ticket"].as_str().unwrap().to_string();
    let joiner = {
        let sys = sys.clone();
        let opts = JoinerOptions {
            listen_ip: std::net::Ipv4Addr::LOCALHOST.into(),
            relay_port: None,
            decision_grace: Duration::from_secs(20),
            resume_wait: Duration::from_secs(20),
        };
        tokio::spawn(async move { join::run(&line, sys, opts, Arc::new(|_: &str| {})).await })
    };
    wait_for("the candidate", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "candidate"
    })
    .await;

    // The person says yes in Flow and then no at the prompt.
    signer.mode("cancel");
    assert_eq!(
        laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
            .await,
        json!({"ok": true})
    );
    wait_for("the join to end", || async {
        !matches!(
            laptop.ctl(json!({"op": "join-state"})).await["state"].as_str(),
            Some("signing" | "candidate")
        )
    })
    .await;
    let state = laptop.ctl(json!({"op": "join-state"})).await;
    assert_eq!(state["state"], "cancelled", "{state}");
    assert_eq!(state["code"], "sign-cancelled", "{state}");

    // The machine was told no and installed nothing; the laptop's list is
    // the one it had.
    assert!(joiner.await.unwrap().is_err());
    assert!(sys.ran().is_empty());
    assert_eq!(std::fs::read(laptop.dir.list()).unwrap(), list_before);

    // A signer that fails is a failure, and says which kind.
    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    let line = reply["ticket"].as_str().unwrap().to_string();
    let joiner = {
        let sys = sys.clone();
        let opts = JoinerOptions {
            listen_ip: std::net::Ipv4Addr::LOCALHOST.into(),
            relay_port: None,
            decision_grace: Duration::from_secs(20),
            resume_wait: Duration::from_secs(20),
        };
        tokio::spawn(async move { join::run(&line, sys, opts, Arc::new(|_: &str| {})).await })
    };
    wait_for("the candidate", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "candidate"
    })
    .await;
    signer.mode("unavailable");
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_for("the join to end", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "failed"
    })
    .await;
    assert_eq!(
        laptop.ctl(json!({"op": "join-state"})).await["code"],
        "sign-unavailable"
    );
    assert!(joiner.await.unwrap().is_err());

    // With the signer working it goes through, signed by the enclave key.
    signer.mode("ok");
    let reply = laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    let line = reply["ticket"].as_str().unwrap().to_string();
    let joiner = {
        let sys = sys.clone();
        let opts = JoinerOptions {
            listen_ip: std::net::Ipv4Addr::LOCALHOST.into(),
            relay_port: None,
            decision_grace: Duration::from_secs(20),
            resume_wait: Duration::from_secs(20),
        };
        tokio::spawn(async move { join::run(&line, sys, opts, Arc::new(|_: &str| {})).await })
    };
    wait_for("the candidate", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "candidate"
    })
    .await;
    laptop
        .ctl(json!({"op": "join-confirm", "host": "tester@build-box"}))
        .await;
    wait_for("the machine to join", || async {
        laptop.ctl(json!({"op": "join-state"})).await["state"] == "joined"
    })
    .await;
    joiner.await.unwrap().unwrap();
    // Each attempt used a serial of its own; none was used twice.
    let serials = list::SerialState::load(&laptop.dir.state()).unwrap();
    assert_eq!((serials.serial, serials.signed), (Some(4), 4));

    // Removing asks the signer too, and a no there is reported with its word.
    signer.mode("cancel");
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@build-box"}))
        .await;
    assert_eq!(
        (reply["ok"].as_bool(), reply["code"].as_str()),
        (Some(false), Some("cancelled")),
        "{reply}"
    );
    // Nothing was removed, and the serial that was asked for is used up.
    assert_eq!(
        list::SerialState::load(&laptop.dir.state()).unwrap().signed,
        5
    );
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["hosts"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    sys.shutdown().await;
}
