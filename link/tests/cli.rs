//! The program itself, started the way the app and `ssh` start it.

mod common;

use std::{os::unix::fs::PermissionsExt, path::Path, process::Stdio, time::Duration};

use common::*;
use flow_link::{
    list::Kind,
    state::{Dir, Role},
};
use serde_json::json;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
};

const BIN: &str = env!("CARGO_BIN_EXE_flow-link");
const HOST: &str = "tester@build-box";

fn flow_link() -> Command {
    let mut command = Command::new(BIN);
    command
        .env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

async fn output(args: &[&str]) -> (i32, String, String) {
    let out = tokio::time::timeout(LONG, flow_link().args(args).output())
        .await
        .expect("the program ends")
        .unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

/// Sends SIGTERM to exactly this child.
fn terminate(child: &Child) {
    let pid = rustix::process::Pid::from_raw(child.id().expect("still running") as i32).unwrap();
    rustix::process::kill_process(pid, rustix::process::Signal::TERM).unwrap();
}

async fn exit_code(child: &mut Child) -> i32 {
    tokio::time::timeout(Duration::from_secs(10), child.wait())
        .await
        .expect("the program ends promptly")
        .unwrap()
        .code()
        .unwrap_or(-1)
}

fn mode(path: &Path) -> u32 {
    std::fs::metadata(path).unwrap().permissions().mode() & 0o7777
}

/// `run` for a laptop's folder, with standard input held open.
async fn run_laptop(dir: &Dir) -> Child {
    let child = flow_link()
        .args(["run", "--watch-stdin", "--dir"])
        .arg(dir.path())
        .env("HOME", dir.path())
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let sock = dir.sock();
    wait_for("the control socket", || async {
        sock.exists() && tokio::net::UnixStream::connect(&sock).await.is_ok()
    })
    .await;
    child
}

#[tokio::test]
async fn version_is_one_exact_line() {
    assert_eq!(
        output(&["--version"]).await,
        (0, "flow-link 0.1.0\n".into(), String::new())
    );
    assert_eq!(output(&["-V"]).await.1, "flow-link 0.1.0\n");
}

#[tokio::test]
async fn a_command_that_does_not_exist_is_refused() {
    let (code, out, err) = output(&["serve"]).await;
    assert_eq!((code, out.as_str()), (2, ""));
    assert!(err.contains("unrecognized subcommand"), "{err}");
    // No way in for where ssh streams go, by flag or by environment.
    let tmp = tmp();
    let dir = tmp.path().join("link");
    for flag in ["--ssh-target", "--ssh", "--target", "--ssh-addr"] {
        let (code, _, err) = output(&[
            "run",
            "--dir",
            dir.to_str().unwrap(),
            flag,
            "127.0.0.1:2222",
        ])
        .await;
        assert_eq!(code, 2, "{flag}: {err}");
    }
}

/// The line lets a machine in, so `join` takes it on standard input only:
/// an argument can be read by every account on the machine while the
/// command runs. Whatever is given as one is refused, and not repeated.
#[tokio::test]
async fn join_takes_the_line_on_standard_input_and_never_as_an_argument() {
    const LINE: &str = "FLOW1-aW52ZW50ZWQtbGluZS1mb3ItdGVzdHMtb25seQ";
    let given: [&[&str]; 6] = [
        &["join", LINE],
        &["join"],
        &["join", "-", LINE],
        &["join", LINE, "-"],
        &["join", "--", LINE],
        &["join", "--line", LINE],
    ];
    for args in given {
        let (code, out, err) = output(args).await;
        assert_eq!(code, 1, "{args:?}: {err}");
        assert!(out.is_empty(), "{args:?}: {out}");
        assert!(
            err.contains("never given as an argument")
                && err.contains("`flow-link join -`")
                && err.contains("standard input"),
            "{args:?}: {err}"
        );
        assert!(!err.contains("FLOW1") && !err.contains("aW52"), "{err}");
    }

    // With `-` the line is read from standard input. This one is no line
    // from Flow, and that is what the answer is about.
    let mut child = flow_link()
        .args(["join", "-"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"hello\n").await.unwrap();
    drop(stdin);
    let out = tokio::time::timeout(LONG, child.wait_with_output())
        .await
        .expect("the program ends")
        .unwrap();
    let err = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1), "{err}");
    assert!(err.contains("copy it again"), "{err}");
    assert!(!err.contains("never given as an argument"), "{err}");
}

#[tokio::test]
async fn init_makes_a_private_folder_once() {
    let tmp = tmp();
    let dir = Dir::new(tmp.path().join("link"));
    let path = dir.path().to_str().unwrap().to_string();
    let (code, out, err) = output(&["init", "--dir", &path]).await;
    assert_eq!((code, err.as_str()), (0, ""), "{out}");
    let first: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(
        (
            first["ok"].as_bool(),
            first["provider"].as_str(),
            first["serial"].as_u64()
        ),
        (Some(true), Some("file"), Some(1))
    );
    assert_eq!(first["id"].as_str().unwrap().len(), 64);
    assert_eq!(first["root"].as_str().unwrap().len(), 66);

    assert_eq!(mode(dir.path()), 0o700);
    for file in [
        dir.device_key(),
        dir.config(),
        dir.root(),
        dir.list(),
        dir.state(),
    ] {
        assert_eq!(mode(&file), 0o600, "{}", file.display());
    }
    // What it printed holds no key.
    let key = std::fs::read(dir.device_key()).unwrap();
    let root = std::fs::read_to_string(dir.root()).unwrap();
    let root: serde_json::Value = serde_json::from_str(&root).unwrap();
    assert!(!out.contains(root["key"].as_str().unwrap()));

    // Again: the same answer, the same files.
    let before: Vec<Vec<u8>> = [
        dir.device_key(),
        dir.config(),
        dir.root(),
        dir.list(),
        dir.state(),
    ]
    .iter()
    .map(|f| std::fs::read(f).unwrap())
    .collect();
    let (code, again, _) = output(&["init", "--dir", &path]).await;
    assert_eq!((code, again), (0, out));
    let after: Vec<Vec<u8>> = [
        dir.device_key(),
        dir.config(),
        dir.root(),
        dir.list(),
        dir.state(),
    ]
    .iter()
    .map(|f| std::fs::read(f).unwrap())
    .collect();
    assert_eq!(before, after);
    assert_eq!(std::fs::read(dir.device_key()).unwrap(), key);
}

#[tokio::test]
async fn run_without_a_folder_says_why() {
    let tmp = tmp();
    let (code, out, err) =
        output(&["run", "--dir", tmp.path().join("nothing").to_str().unwrap()]).await;
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.starts_with("flow-link: "), "{err}");
    assert_eq!(err.lines().count(), 1, "{err}");
}

#[tokio::test]
async fn the_laptop_stops_when_the_app_that_started_it_is_gone() {
    let laptop = Laptop::new(None).await;
    let mut child = run_laptop(&laptop.dir).await;
    assert_eq!(mode(&laptop.sock()), 0o600);
    assert_eq!(
        ctl(&laptop.sock(), json!({"op": "status"})).await["ok"],
        true
    );

    // The app's end of standard input closes.
    drop(child.stdin.take());
    assert_eq!(exit_code(&mut child).await, 0);
    assert!(!laptop.sock().exists());
}

#[tokio::test]
async fn the_laptop_stops_on_sigterm_and_on_stop() {
    let laptop = Laptop::new(None).await;
    let mut child = run_laptop(&laptop.dir).await;
    // Its input stays open: the signal alone stops it.
    let input = child.stdin.take().unwrap();
    terminate(&child);
    assert_eq!(exit_code(&mut child).await, 0);
    assert!(!laptop.sock().exists());
    drop(input);

    // And when asked on its socket, with its input still open.
    let mut child = run_laptop(&laptop.dir).await;
    let input = child.stdin.take().unwrap();
    assert_eq!(
        ctl(&laptop.sock(), json!({"op": "stop"})).await,
        json!({"ok": true})
    );
    assert_eq!(exit_code(&mut child).await, 0);
    assert!(!laptop.sock().exists());
    drop(input);
}

#[tokio::test]
async fn a_second_laptop_connector_for_the_same_folder_is_refused() {
    let laptop = Laptop::new(None).await;
    let mut first = run_laptop(&laptop.dir).await;
    let (code, _, err) = output(&["run", "--dir", laptop.dir.path().to_str().unwrap()]).await;
    assert_eq!(code, 1);
    assert!(err.contains("already running"), "{err}");
    // The first one is untouched and still answers.
    assert_eq!(
        ctl(&laptop.sock(), json!({"op": "status"})).await["ok"],
        true
    );
    terminate(&first);
    assert_eq!(exit_code(&mut first).await, 0);
}

#[tokio::test]
async fn pipe_says_why_it_cannot_connect() {
    // Nothing is listening.
    let tmp = tmp();
    let sock = tmp.path().join("link.sock");
    let (code, out, err) =
        output(&["pipe", "--sock", sock.to_str().unwrap(), "--host", HOST]).await;
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.starts_with("flow-link: not-running: "), "{err}");
    assert_eq!(err.lines().count(), 1);

    // The connector runs, and does not know the machine.
    let laptop = Laptop::new(None).await;
    let mut child = run_laptop(&laptop.dir).await;
    let (code, out, err) = output(&[
        "pipe",
        "--sock",
        laptop.sock().to_str().unwrap(),
        "--host",
        HOST,
    ])
    .await;
    assert_eq!((code, out.as_str()), (1, ""));
    assert!(err.starts_with("flow-link: unknown-host: "), "{err}");
    // A name that is not a host name never reaches anything.
    let (code, _, err) = output(&[
        "pipe",
        "--sock",
        laptop.sock().to_str().unwrap(),
        "--host",
        "-oProxyCommand=true",
    ])
    .await;
    assert_eq!(code, 2, "{err}");
    let (code, _, err) = output(&[
        "pipe",
        "--sock",
        laptop.sock().to_str().unwrap(),
        "--host=-oProxyCommand=true",
    ])
    .await;
    assert_eq!(code, 1, "{err}");
    assert!(err.starts_with("flow-link: unknown-host: "), "{err}");
    terminate(&child);
    exit_code(&mut child).await;
}

/// A relay, a machine on the laptop's list (inside the test), and the laptop
/// as the real program.
struct World {
    relay: TestRelay,
    _sshd: FakeSshd,
    laptop: Laptop,
    machine: Machine,
    child: Child,
}

async fn world() -> World {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    machine.give_list(&laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await);
    machine.start().await;
    let child = run_laptop(&laptop.dir).await;
    World {
        relay,
        _sshd: sshd,
        laptop,
        machine,
        child,
    }
}

#[tokio::test]
async fn ssh_reaches_the_machine_through_the_pipe_script() {
    let mut w = world().await;
    // The script the connector wrote for this host: what ssh is given as
    // its ProxyCommand.
    let script = w.laptop.dir.path().join("pipe").join(HOST);
    assert_eq!(mode(&script), 0o700);
    let text = std::fs::read_to_string(&script).unwrap();
    assert!(text.contains(BIN) && text.contains("pipe"), "{text}");

    let mut pipe = Command::new(&script)
        .env_clear()
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut to = pipe.stdin.take().unwrap();
    let mut from = pipe.stdout.take().unwrap();
    assert_eq!(read_n(&mut from, BANNER.len()).await, BANNER);
    to.write_all(b"hello through the program").await.unwrap();
    assert_eq!(read_n(&mut from, 25).await, b"hello through the program");
    // A megabyte each way, in order.
    let big: Vec<u8> = (0..1024 * 1024u32).map(|i| (i % 251) as u8).collect();
    let writer = {
        let big = big.clone();
        tokio::spawn(async move {
            to.write_all(&big).await.unwrap();
            to
        })
    };
    assert_eq!(read_n(&mut from, big.len()).await, big);
    // ssh is done sending: the machine's last words still arrive, then the
    // program ends by itself with nothing on standard error.
    drop(writer.await.unwrap());
    assert_eq!(
        read_all(&mut from).await,
        format!("\nEOF:{}\n", 25 + big.len()).as_bytes()
    );
    assert_eq!(exit_code(&mut pipe).await, 0);
    let mut err = String::new();
    pipe.stderr
        .take()
        .unwrap()
        .read_to_string(&mut err)
        .await
        .unwrap();
    assert_eq!(err, "");

    terminate(&w.child);
    assert_eq!(exit_code(&mut w.child).await, 0);
    w.machine.stop().await;
}

#[tokio::test]
async fn pipe_ends_when_the_machine_side_ends_though_its_input_never_does() {
    let mut w = world().await;
    let sock = w.laptop.sock();
    let mut pipe = flow_link()
        .args(["pipe", "--host", HOST, "--sock"])
        .arg(&sock)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    let mut from = pipe.stdout.take().unwrap();
    let input = pipe.stdin.take().unwrap();
    assert_eq!(read_n(&mut from, BANNER.len()).await, BANNER);
    // The machine goes away. Standard input stays open the whole time.
    w.machine.stop().await;
    read_all(&mut from).await;
    exit_code(&mut pipe).await;
    drop(input);

    // The next one says the machine is not reachable.
    let (code, _, err) = output(&["pipe", "--sock", sock.to_str().unwrap(), "--host", HOST]).await;
    assert_eq!(code, 1);
    assert!(err.starts_with("flow-link: machine-unreachable: "), "{err}");
    terminate(&w.child);
    exit_code(&mut w.child).await;
}

#[tokio::test]
async fn the_laptop_log_holds_no_secret() {
    let mut w = world().await;
    let sock = w.laptop.sock();
    // A pipe, a join that is opened and cancelled, a status and a sync.
    drop(pipe(&sock, HOST).await.unwrap());
    let opened = ctl(&sock, json!({"op": "join-open", "mode": "machine"})).await;
    let line = opened["ticket"].as_str().unwrap().to_string();
    assert!(line.starts_with("FLOW1-"));
    ctl(&sock, json!({"op": "join-cancel"})).await;
    ctl(&sock, json!({"op": "status"})).await;
    assert_eq!(ctl(&sock, json!({"op": "sync"})).await["ok"], true);
    // Things said to it that it refuses.
    ctl(&sock, json!({"op": "pipe", "host": "nobody@nowhere"})).await;
    ctl(
        &sock,
        json!({"op": "join-confirm", "host": "tester@build-box-2"}),
    )
    .await;
    terminate(&w.child);
    assert_eq!(exit_code(&mut w.child).await, 0);

    let log = std::fs::read_to_string(w.laptop.dir.log()).unwrap();
    assert_eq!(mode(&w.laptop.dir.log()), 0o600);
    assert!(log.contains("(laptop)"), "{log}");
    assert!(!log.contains(TOKEN), "the relay's token is in the log");
    assert!(
        !log.contains("FLOW1-") && !log.contains(&line),
        "a join line is in the log"
    );
    let key = std::fs::read(w.laptop.dir.device_key()).unwrap();
    assert!(
        !log.contains(&hex::encode(&key)) && !log.contains(String::from_utf8_lossy(&key).trim()),
        "the device key is in the log"
    );
    let root: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(w.laptop.dir.root()).unwrap()).unwrap();
    assert!(
        !log.contains(root["key"].as_str().unwrap()),
        "the root key is in the log"
    );
    // Nor in what the program printed.
    let mut printed = String::new();
    w.child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut printed)
        .await
        .unwrap();
    w.child
        .stdout
        .take()
        .unwrap()
        .read_to_string(&mut printed)
        .await
        .unwrap();
    assert!(
        !printed.contains(TOKEN) && !printed.contains("FLOW1-"),
        "{printed}"
    );
    w.machine.stop().await;
    drop(w.relay);
}

#[tokio::test]
async fn a_machine_runs_from_its_folder_and_stops_on_sigterm() {
    let relay = TestRelay::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    // Port 22 of this computer is where its streams would go; none is opened.
    let unused = "127.0.0.1:22".parse().unwrap();
    let machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), unused);
    machine.give_list(&laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await);
    let mut child = flow_link()
        .args(["run", "--dir"])
        .arg(machine.dir.path())
        .spawn()
        .unwrap();
    let status = machine.dir.status();
    wait_for("the machine to reach the relay", || async {
        std::fs::read_to_string(&status).is_ok_and(|s| s.contains("\"connected\""))
    })
    .await;
    assert_eq!(mode(&status), 0o600);
    // No control socket and no log file on a machine: its log is standard error.
    assert!(!machine.dir.sock().exists() && !machine.dir.log().exists());

    terminate(&child);
    assert_eq!(exit_code(&mut child).await, 0);
    let mut log = String::new();
    child
        .stderr
        .take()
        .unwrap()
        .read_to_string(&mut log)
        .await
        .unwrap();
    assert!(
        log.contains("(machine)") && log.contains("relay: connected"),
        "{log}"
    );
    assert!(!log.contains(TOKEN), "the relay's token is in the log");
}

/// The words the command line is made of may never name a setting that
/// exists for tests.
#[test]
fn the_command_line_cannot_set_where_ssh_streams_go() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for file in ["cli.rs", "main.rs"] {
        let text = std::fs::read_to_string(src.join(file)).unwrap();
        let code: String = text
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .collect::<Vec<_>>()
            .join("\n");
        for word in [
            "ssh_target",
            "ssh_addr",
            "header_timeout",
            "listen_ip",
            "relay_port",
            "join_port",
            "SocketAddr",
            "env::var",
            "MachineOptions {",
            "LaptopOptions {",
            "JoinerOptions {",
        ] {
            assert!(!code.contains(word), "{file} mentions {word}");
        }
    }
    let cli = std::fs::read_to_string(src.join("cli.rs")).unwrap();
    assert_eq!(cli.matches("MachineOptions::production()").count(), 1);
    assert_eq!(cli.matches("LaptopOptions::production(").count(), 1);
    assert_eq!(cli.matches("JoinerOptions::production()").count(), 1);
    // Nowhere in the program is the target read from the environment, a
    // file or the wire: it is a constant in one place.
    let mut setters = Vec::new();
    for entry in walk(&src) {
        let text = std::fs::read_to_string(&entry).unwrap();
        for (n, line) in text.lines().enumerate() {
            if line.contains("ssh_target:")
                && !line.trim_start().starts_with("//")
                && !line.contains("pub ssh_target: SocketAddr")
            {
                setters.push(format!(
                    "{}:{}: {}",
                    entry.strip_prefix(&src).unwrap().display(),
                    n + 1,
                    line.trim()
                ));
            }
        }
    }
    assert_eq!(setters.len(), 1, "{setters:#?}");
    assert!(
        setters[0].starts_with("machine.rs:") && setters[0].contains("SSH_TARGET"),
        "{setters:#?}"
    );
}

fn walk(dir: &Path) -> Vec<std::path::PathBuf> {
    let mut files = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(walk(&path));
        } else if path.extension().is_some_and(|e| e == "rs") {
            files.push(path);
        }
    }
    files
}
