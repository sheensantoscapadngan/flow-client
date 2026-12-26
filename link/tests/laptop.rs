//! The laptop's connector, through its control socket, against real
//! machine connectors and a real relay running inside the test.

mod common;

use std::{os::unix::fs::PermissionsExt, time::Duration};

use common::*;
use flow_link::{
    list::{Kind, SerialState},
    state::{self, Role},
};
use serde_json::json;
use tokio::io::AsyncWriteExt;

const HOST: &str = "tester@build-box";

struct World {
    relay: TestRelay,
    sshd: FakeSshd,
    laptop: Laptop,
    machine: Machine,
}

/// A relay, a machine on the laptop's list, and the laptop, all running.
async fn world() -> World {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    machine.give_list(&laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await);
    machine.start().await;
    laptop.start().await;
    World {
        relay,
        sshd,
        laptop,
        machine,
    }
}

fn host_status(status: &serde_json::Value, host: &str) -> serde_json::Value {
    status["hosts"]
        .as_array()
        .unwrap()
        .iter()
        .find(|h| h["host"] == host)
        .cloned()
        .unwrap_or(json!(null))
}

#[tokio::test]
async fn a_pipe_carries_bytes_both_ways_and_half_closes() {
    let w = world().await;
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    // From the machine first: the SSH server's banner.
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    // To the machine and back.
    pipe.write_all(b"hello over the relay").await.unwrap();
    assert_eq!(read_n(&mut pipe, 20).await, b"hello over the relay");
    pipe.write_all(&[0, 255, 10, 13, 0]).await.unwrap();
    assert_eq!(read_n(&mut pipe, 5).await, [0, 255, 10, 13, 0]);
    // This side stops sending. The machine's SSH server sees the end of
    // its input, says its last words, and those still arrive.
    pipe.shutdown().await.unwrap();
    assert_eq!(read_all(&mut pipe).await, b"\nEOF:25\n");
}

#[tokio::test]
async fn the_machine_side_ending_first_ends_the_pipe() {
    let relay = TestRelay::start().await;
    // An SSH server that says one line and hangs up.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else {
                return;
            };
            let _ = stream.write_all(b"SSH-2.0-Goodbye\r\n").await;
            let _ = stream.shutdown().await;
        }
    });
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), addr);
    machine.give_list(&laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await);
    machine.start().await;
    laptop.start().await;
    let mut pipe = laptop.pipe(HOST).await.unwrap();
    // Everything it said arrives, then the end, with this side still open.
    assert_eq!(read_all(&mut pipe).await, b"SSH-2.0-Goodbye\r\n");
}

#[tokio::test]
async fn forty_pipes_at_once_share_one_connection() {
    let w = world().await;
    let mut tasks = tokio::task::JoinSet::new();
    for i in 0..40u32 {
        let sock = w.laptop.sock();
        tasks.spawn(async move {
            let mut pipe = pipe(&sock, HOST).await.unwrap();
            assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
            // Each pipe sends its own bytes and must get exactly those back.
            let payload: Vec<u8> = (0..50_000u32)
                .map(|n| ((n * 31 + i * 7) % 251) as u8)
                .collect();
            let (mut read, mut write) = pipe.into_split();
            let sent = payload.clone();
            let writer = tokio::spawn(async move {
                write.write_all(&sent).await.unwrap();
                write.shutdown().await.unwrap();
            });
            let all = read_all(&mut read).await;
            writer.await.unwrap();
            let tail = format!("\nEOF:{}\n", payload.len()).into_bytes();
            assert_eq!(all.len(), payload.len() + tail.len(), "pipe {i}");
            assert_eq!(&all[..payload.len()], &payload[..], "pipe {i}");
            assert_eq!(&all[payload.len()..], &tail[..], "pipe {i}");
        });
    }
    while let Some(done) = tasks.join_next().await {
        done.unwrap();
    }
    assert_eq!(
        w.sshd.connections.load(std::sync::atomic::Ordering::SeqCst),
        40
    );
    // One long-lived connection carried all of them.
    assert_eq!(w.machine.handle().connections(), 1);
}

#[tokio::test]
async fn a_large_transfer_arrives_whole() {
    let w = world().await;
    let pipe = w.laptop.pipe(HOST).await.unwrap();
    let (mut read, mut write) = pipe.into_split();
    let payload: Vec<u8> = (0..6_000_000u32)
        .map(|n| (n.wrapping_mul(2654435761) >> 24) as u8)
        .collect();
    let sent = payload.clone();
    let writer = tokio::spawn(async move {
        write.write_all(&sent).await.unwrap();
        write.shutdown().await.unwrap();
    });
    assert_eq!(read_n(&mut read, BANNER.len()).await, BANNER);
    let all = read_all(&mut read).await;
    writer.await.unwrap();
    let tail = format!("\nEOF:{}\n", payload.len()).into_bytes();
    assert_eq!(all.len(), payload.len() + tail.len());
    assert!(all[..payload.len()] == payload[..]);
    assert_eq!(&all[payload.len()..], &tail[..]);
}

#[tokio::test]
async fn the_list_is_pushed_first_on_connecting() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    let first = laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    machine.give_list(&first);
    // The laptop's list moves on while the machine still has the first.
    let second = laptop
        .enroll(&[("second-laptop", new_key().public(), Kind::Laptop)])
        .await;
    assert!(second.list.serial > first.list.serial);
    machine.start().await;
    laptop.start().await;
    assert_eq!(machine.handle().serial().await, first.list.serial);

    // The first stream is the list; the ssh stream comes after it.
    let mut pipe = laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    assert_eq!(machine.handle().serial().await, second.list.serial);
    assert_eq!(
        std::fs::read_to_string(machine.dir.list())
            .unwrap()
            .trim_end(),
        second.envelope
    );

    let status = laptop.ctl(json!({"op": "status"})).await;
    let host = host_status(&status, HOST);
    assert_eq!(host["state"], "connected");
    assert_eq!(host["serial"], second.list.serial);
    assert_eq!(host["version"], "0.1.0");
    assert_eq!(host["error"], json!(null));
}

#[tokio::test]
async fn the_list_is_pushed_to_every_machine_when_it_changes() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let mut b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    b.give_list(&list);
    a.start().await;
    b.start().await;
    laptop.start().await;

    // A is in use, B has never been connected to.
    let mut pipe_a = laptop.pipe("tester@a").await.unwrap();
    assert_eq!(read_n(&mut pipe_a, BANNER.len()).await, BANNER);

    // Removing B changes the list. Both hear of it without anyone asking:
    // A on the connection it has, B on one made for the purpose.
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));
    let serial = list.list.serial + 1;
    assert_eq!(a.handle().serial().await, serial);
    assert_eq!(b.handle().serial().await, serial);
    assert_eq!(laptop.ctl(json!({"op": "status"})).await["serial"], serial);

    // The stream that was open on A is untouched by all this.
    pipe_a.write_all(b"still here").await.unwrap();
    assert_eq!(read_n(&mut pipe_a, 10).await, b"still here");
}

#[tokio::test]
async fn removing_a_machine_takes_it_off_everywhere() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let mut b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    b.give_list(&list);
    a.start().await;
    b.start().await;
    laptop.start().await;
    assert!(laptop.dir.pipe("tester@b").exists());
    let mut pipe_b = laptop.pipe("tester@b").await.unwrap();
    assert_eq!(read_n(&mut pipe_b, BANNER.len()).await, BANNER);

    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));

    // On the laptop: off the list, off hosts.json, its pipe script gone.
    let on_disk = laptop.list();
    assert!(on_disk.list.device(&b.id).is_none());
    assert!(on_disk.list.device(&a.id).is_some());
    let hosts = state::load_hosts(&laptop.dir.hosts()).unwrap();
    assert_eq!(hosts.keys().collect::<Vec<_>>(), ["tester@a"]);
    assert!(!laptop.dir.pipe("tester@b").exists());
    assert!(laptop.dir.pipe("tester@a").exists());
    let answer = laptop.pipe("tester@b").await.unwrap_err();
    assert_eq!(answer["code"], "unknown-host");

    // On the removed machine: it has the list and lets nobody in, the
    // laptop included; the pipe that was open is cut.
    assert_eq!(b.handle().serial().await, on_disk.list.serial);
    wait_for("the removed machine to drop its connections", || async {
        b.handle().connections() == 0
    })
    .await;
    let _ = read_all(&mut pipe_b).await;
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    laptop.stop().await;
    let endpoint = bare_endpoint(laptop_key, &relay.cfg).await;
    dial_refused(&endpoint, &relay.cfg, b.id).await;
}

#[tokio::test]
async fn removing_says_which_machines_were_not_reached() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let c = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
            ("tester@c", c.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    a.start().await;
    // B and C are switched off.
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_millis(700);
    laptop.start_with(opts).await;

    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(
        reply,
        json!({"ok": true, "pending": ["tester@b", "tester@c"]})
    );
    // It is removed all the same.
    assert!(laptop.list().list.device(&b.id).is_none());
    assert_eq!(a.handle().serial().await, list.list.serial + 1);

    // Things that can't be removed.
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["code"], "unknown-host");
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "../../etc/passwd"}))
        .await;
    assert_eq!(reply["ok"], false);
    let reply = laptop.ctl(json!({"op": "remove"})).await;
    assert_eq!(reply["ok"], false);
}

#[tokio::test]
async fn a_machine_removed_while_it_was_away_is_told_when_it_is_back() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let mut b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    b.give_list(&list);
    a.start().await;
    // B is switched off.
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_millis(700);
    laptop.start_with(opts.clone()).await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!([])
    );

    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": ["tester@b"]}));
    let removed = list.list.serial + 1;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!(["tester@b"])
    );
    // Asking everyone again does not count it among the machines, and does
    // not wait for it.
    let reply = laptop.ctl(json!({"op": "sync"})).await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));

    // Kept across a restart of the laptop's connector, in a private file,
    // with the one list it is to be sent: the list that removed it.
    laptop.stop().await;
    let file = laptop.dir.path().join("untold.json");
    assert_eq!(
        std::fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let kept = untold_file(&laptop);
    assert_eq!(kept["v"], 2);
    assert_eq!(kept["devices"].as_array().unwrap().len(), 1);
    let entry = &kept["devices"][0];
    assert_eq!(
        (
            &entry["host"],
            &entry["id"],
            &entry["quiet"],
            &entry["above"]
        ),
        (
            &json!("tester@b"),
            &json!(b.id.to_string()),
            &json!(false),
            &json!(list.list.serial)
        )
    );
    assert_eq!(entry["list"], json!(laptop.list().envelope));
    assert_eq!(laptop.list().list.serial, removed);
    laptop.start_with(opts).await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!(["tester@b"])
    );

    // B comes back, with the list it had: it still lets the laptop in. The
    // next time everyone is asked, it hears, and lets nobody in.
    b.start().await;
    assert_eq!(b.handle().serial().await, list.list.serial);
    wait_for("the removed machine to hear", || async {
        laptop.ctl(json!({"op": "sync"})).await;
        b.handle().serial().await == removed
    })
    .await;
    wait_for("the laptop to know that it heard", || async {
        laptop.ctl(json!({"op": "status"})).await["untold"] == json!([])
    })
    .await;
    assert!(!file.exists());
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    laptop.stop().await;
    let endpoint = bare_endpoint(laptop_key, &relay.cfg).await;
    dial_refused(&endpoint, &relay.cfg, b.id).await;
}

#[tokio::test]
async fn a_removed_machine_that_stays_away_is_not_tried_every_time_someone_asks() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let mut b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    b.give_list(&list);
    a.start().await;
    // B is switched off, and after a try without an answer the next one
    // waits an hour.
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_millis(700);
    opts.untold_wait = Duration::from_secs(3600);
    laptop.start_with(opts.clone()).await;
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": ["tester@b"]}));
    let removed = list.list.serial + 1;
    // The first try, started by the removal, ends without an answer.
    tokio::time::sleep(Duration::from_secs(3)).await;

    // B is back. Asking everyone again and again does not dial it: its
    // wait is not over.
    b.start().await;
    for _ in 0..4 {
        let reply = laptop.ctl(json!({"op": "sync"})).await;
        assert_eq!(reply, json!({"ok": true, "pending": []}));
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    assert_eq!(b.handle().serial().await, list.list.serial);
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!(["tester@b"])
    );

    // The wait is this run's only: a laptop that starts again tries at
    // once, and B hears.
    laptop.stop().await;
    laptop.start_with(opts).await;
    wait_for("the removed machine to hear", || async {
        laptop.ctl(json!({"op": "sync"})).await;
        b.handle().serial().await == removed
    })
    .await;
    wait_for("the laptop to know that it heard", || async {
        laptop.ctl(json!({"op": "status"})).await["untold"] == json!([])
    })
    .await;
}

#[tokio::test]
async fn a_machine_that_left_is_removed_without_being_told_or_waited_for() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    a.start().await;
    // B took its own remote access away: nothing of it runs any more. A
    // machine that is only switched off would be waited for this long.
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_secs(600);
    laptop.start_with(opts).await;

    let began = std::time::Instant::now();
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b", "left": true}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));
    assert!(began.elapsed() < Duration::from_secs(60));
    // It is not named as a machine that has not heard: it said it left.
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!([])
    );
    // Off the list like any other, and the others heard.
    assert!(laptop.list().list.device(&b.id).is_none());
    assert_eq!(a.handle().serial().await, list.list.serial + 1);
    let answer = laptop.pipe("tester@b").await.unwrap_err();
    assert_eq!(answer["code"], "unknown-host");
}

/// `leave` on the machine said it was leaving, and then did not get to the
/// end (its service would not stop, the machine was switched off under it).
/// The laptop took it off the list without telling it. Its connector, with
/// the list it had, would let the laptop in for good.
#[tokio::test]
async fn a_machine_that_said_it_left_and_is_still_there_is_told_when_it_answers_again() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let mut b = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", b.id, Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    b.give_list(&list);
    a.start().await;
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_millis(700);
    laptop.start_with(opts).await;

    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b", "left": true}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));
    let removed = list.list.serial + 1;
    // Not named to the person, and remembered all the same, with the list
    // that removed it.
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!([])
    );
    let kept = untold_file(&laptop);
    let entry = &kept["devices"][0];
    assert_eq!(
        (
            &entry["host"],
            &entry["id"],
            &entry["quiet"],
            &entry["above"]
        ),
        (
            &json!("tester@b"),
            &json!(b.id.to_string()),
            &json!(true),
            &json!(list.list.serial)
        )
    );
    assert_eq!(entry["list"], json!(laptop.list().envelope));

    // Its connector is there again, with the list it had.
    b.start().await;
    assert_eq!(b.handle().serial().await, list.list.serial);
    wait_for("the machine that did not leave to hear", || async {
        let reply = laptop.ctl(json!({"op": "sync"})).await;
        // Never counted among the machines that were not reached.
        assert_eq!(reply, json!({"ok": true, "pending": []}));
        b.handle().serial().await == removed
    })
    .await;
    wait_for("the laptop to know that it heard", || async {
        untold_file(&laptop) == json!(null)
    })
    .await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!([])
    );
    // From here it lets nobody in, this laptop included.
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    laptop.stop().await;
    let endpoint = bare_endpoint(laptop_key, &relay.cfg).await;
    dial_refused(&endpoint, &relay.cfg, b.id).await;
}

/// A removed machine in somebody else's hands: it is there, takes every
/// list it is sent and never says yes. It must not learn from that which
/// machines were added after it was removed.
#[tokio::test]
async fn a_removed_device_that_never_says_yes_is_sent_the_list_that_removed_it_and_no_later_one() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let root = laptop.root();
    let mut a = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let key = new_key();
    let list = laptop
        .enroll(&[
            ("tester@a", a.id, Kind::Machine),
            ("tester@b", key.public(), Kind::Machine),
        ])
        .await;
    a.give_list(&list);
    a.start().await;
    let b = StandIn::start(key, &relay.cfg).await;
    b.refuse_lists();
    laptop.start().await;

    // Removed: it is sent the list that removes it, and says no.
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b"}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": ["tester@b"]}));
    let removal = laptop.list();
    assert!(removal.list.device(&b.id).is_none());
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!(["tester@b"])
    );
    // The laptop keeps no connection to it meanwhile.
    wait_for("the connection to the removed device to end", || async {
        b.open() == 0
    })
    .await;

    // The list moves on: a machine is added after the removal.
    laptop.stop().await;
    let mut c = Machine::new(Role::Machine, &relay.cfg, &root, sshd.addr);
    let later = laptop.enroll(&[("tester@c", c.id, Kind::Machine)]).await;
    assert!(later.list.serial > removal.list.serial);
    c.give_list(&later);
    c.start().await;
    laptop.start().await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["serial"],
        later.list.serial
    );

    // Round after round it is told again, and it is the same list each
    // time: the one that removed it, which names nothing added since.
    let before = b.lists().len();
    assert!(before >= 1);
    for round in 1..=3 {
        wait_for("another round to reach the removed device", || async {
            laptop.ctl(json!({"op": "sync"})).await;
            b.lists().len() >= before + round
        })
        .await;
    }
    let sent = b.lists();
    for (n, envelope) in sent.iter().enumerate() {
        assert_eq!(
            envelope, &removal.envelope,
            "what it was sent the {n}th time"
        );
        assert!(!envelope.contains(&c.id.to_string()));
    }
    // The machines that are on the list did get the later one.
    assert_eq!(c.handle().serial().await, later.list.serial);
    wait_for("the machine on the list to have the later list", || async {
        a.handle().serial().await == later.list.serial
    })
    .await;
    // It has still not heard, and the person still sees that.
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["untold"],
        json!(["tester@b"])
    );
    wait_for("no connection to the removed device to be kept", || async {
        b.open() == 0
    })
    .await;
    b.stop().await;
}

/// A pipe takes a moment to open. A machine that is removed in that moment
/// must not be reached by it afterwards: no byte is carried, and the
/// connection the pipe made is not kept.
#[tokio::test]
async fn a_pipe_that_began_before_its_machine_was_removed_carries_nothing() {
    let relay = TestRelay::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let key = new_key();
    let list = laptop
        .enroll(&[("tester@b", key.public(), Kind::Machine)])
        .await;
    let b = StandIn::start(key, &relay.cfg).await;
    laptop.start().await;

    // The pipe begins: the laptop connects and sends the list first, and
    // the machine takes its time to answer.
    b.hold_answers();
    let sock = laptop.sock();
    let opening = tokio::spawn(async move { pipe(&sock, "tester@b").await });
    wait_for("the pipe to be on its way", || async {
        b.lists().len() == 1
    })
    .await;
    assert_eq!(b.open(), 1);

    // Meanwhile the machine is taken off the list.
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "tester@b", "left": true}))
        .await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));

    // The machine answers at last, and would carry the stream.
    b.release();
    let answer = opening.await.unwrap().unwrap_err();
    assert_eq!(answer["code"], "unknown-host", "{answer}");
    wait_for(
        "no connection to the removed machine to be kept",
        || async { b.open() == 0 },
    )
    .await;
    // All it was ever sent is the list it was on.
    assert_eq!(b.lists(), std::slice::from_ref(&list.envelope));
    b.stop().await;
}

/// Nobody calls a laptop, and whoever tries (any device that has the
/// relay's token can) is refused before a handshake, and is not left in a
/// queue that nobody empties.
#[tokio::test]
async fn a_device_that_calls_the_laptop_is_turned_away_at_once() {
    let w = world().await;
    wait_for("the laptop to be on the relay", || async {
        w.laptop.ctl(json!({"op": "status"})).await["relay"]["state"] == "connected"
    })
    .await;
    // Refused, not left without an answer; and the next time too.
    let stranger = bare_endpoint(new_key(), &w.relay.cfg).await;
    dial_refused(&stranger, &w.relay.cfg, w.laptop.id).await;
    dial_refused(&stranger, &w.relay.cfg, w.laptop.id).await;
    // The laptop still does what it is for.
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
}

#[tokio::test]
async fn sync_pushes_the_list_to_every_machine_now() {
    let mut w = world().await;
    let serial = w.laptop.list().list.serial;
    let reply = w.laptop.ctl(json!({"op": "sync"})).await;
    assert_eq!(reply, json!({"ok": true, "pending": []}));
    let status = w.laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(host_status(&status, HOST)["state"], "connected");
    assert_eq!(host_status(&status, HOST)["serial"], serial);

    // With the machine switched off, it is named as not reached.
    w.machine.stop().await;
    w.laptop.stop().await;
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_millis(700);
    w.laptop.start_with(opts).await;
    let reply = w.laptop.ctl(json!({"op": "sync"})).await;
    assert_eq!(reply, json!({"ok": true, "pending": [HOST]}));
    let status = w.laptop.ctl(json!({"op": "status"})).await;
    let host = host_status(&status, HOST);
    assert_eq!(host["state"], "unreachable");
    assert!(
        host["error"].as_str().unwrap().contains("did not answer"),
        "{host}"
    );
}

#[tokio::test]
async fn a_pipe_works_again_after_the_machine_restarts() {
    let mut w = world().await;
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);

    w.machine.stop().await;
    // The open pipe ends rather than hangs.
    let _ = read_all(&mut pipe).await;
    w.machine.start().await;

    // No waiting, no retrying by the caller: the next pipe finds the old
    // connection gone, makes a new one, and sends the list on it first.
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    pipe.write_all(b"back").await.unwrap();
    assert_eq!(read_n(&mut pipe, 4).await, b"back");
    assert_eq!(w.machine.handle().connections(), 1);
}

#[tokio::test]
async fn a_pipe_works_again_after_the_relay_restarts() {
    let mut w = world().await;
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    drop(pipe);

    w.relay.stop().await;
    wait_for("the laptop to notice", || async {
        w.laptop.ctl(json!({"op": "status"})).await["relay"]["state"] != "connected"
    })
    .await;
    let answer = w.laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "relay-unreachable", "{answer}");

    w.relay.restart().await;
    w.machine.handle().wait_online(LONG).await.unwrap();
    wait_for("the laptop to be back", || async {
        w.laptop.ctl(json!({"op": "status"})).await["relay"]["state"] == "connected"
    })
    .await;
    wait_for("a pipe to work again", || async {
        match w.laptop.pipe(HOST).await {
            Ok(mut pipe) => read_n(&mut pipe, BANNER.len()).await == BANNER,
            Err(_) => false,
        }
    })
    .await;
}

#[tokio::test]
async fn status_describes_the_laptop_the_relay_and_the_machines() {
    let w = world().await;
    let status = w.laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["ok"], true);
    assert_eq!(status["version"], "0.1.0");
    assert_eq!(status["id"], w.laptop.id.to_string());
    assert_eq!(status["serial"], w.laptop.list().list.serial);
    assert_eq!(status["provider"], "file");
    assert_eq!(status["relay"]["url"], w.relay.cfg.url);
    wait_for("the relay to be connected", || async {
        w.laptop.ctl(json!({"op": "status"})).await["relay"]["state"] == "connected"
    })
    .await;
    let host = host_status(&status, HOST);
    assert_eq!(host["id"], w.machine.id.to_string());
    assert_eq!(host["kind"], "machine");
    // Not connected to yet: a connection is made on first use.
    assert_eq!(host["state"], "idle");
    assert_eq!(host["serial"], json!(null));
    assert_eq!(host["version"], json!(null));
    assert_eq!(host["error"], json!(null));
    // The relay's token is nowhere in it.
    assert!(!status.to_string().contains(TOKEN));
}

#[tokio::test]
async fn hosts_json_and_the_pipe_scripts_are_written_at_start() {
    let w = world().await;
    let text = std::fs::read_to_string(w.laptop.dir.hosts()).unwrap();
    let hosts: serde_json::Value = serde_json::from_str(&text).unwrap();
    let script = w.laptop.dir.pipe(HOST);
    assert_eq!(
        hosts,
        json!({"v": 1, "hosts": {HOST: {"id": w.machine.id.to_string(), "kind": "machine", "pipe": script.to_str().unwrap()}}})
    );
    assert!(script.is_absolute());
    let exe = env!("CARGO_BIN_EXE_flow-link");
    assert_eq!(
        std::fs::read_to_string(&script).unwrap(),
        format!(
            "#!/bin/sh\nexec '{exe}' pipe --sock '{}' --host '{HOST}'\n",
            w.laptop.sock().display()
        )
    );
    let mode =
        |path: &std::path::Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o7777;
    assert_eq!(mode(&script), 0o700);
    assert_eq!(mode(w.laptop.dir.path()), 0o700);
    assert_eq!(mode(&w.laptop.dir.pipe_dir()), 0o700);
    assert_eq!(mode(&w.laptop.sock()), 0o600);
    for file in [
        "device.key",
        "config.json",
        "root.json",
        "list.json",
        "state.json",
        "hosts.json",
    ] {
        assert_eq!(mode(&w.laptop.dir.path().join(file)), 0o600, "{file}");
    }
}

#[tokio::test]
async fn a_name_whose_device_is_not_on_the_list_is_dropped_at_start() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    let with_machine = laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    machine.give_list(&with_machine);
    machine.start().await;

    // As a crash in the middle of a removal leaves things: the list no
    // longer names the machine, hosts.json and the pipe script still do.
    let hosts_before = std::fs::read(laptop.dir.hosts()).unwrap();
    laptop.start().await;
    laptop.stop().await;
    let script = laptop.dir.pipe(HOST);
    assert!(script.exists());
    let without = {
        let current = laptop.list();
        let mut serials = SerialState::load(&laptop.dir.state()).unwrap();
        let devices = current
            .list
            .devices
            .iter()
            .filter(|d| d.id != machine.id)
            .cloned()
            .collect();
        let next = flow_link::list::List {
            serial: serials.next_serial(),
            issued: flow_link::now_unix(),
            devices,
        };
        let verified = flow_link::list::sign(&next, &laptop.root()).await.unwrap();
        flow_link::list::store(&laptop.dir.list(), &verified).unwrap();
        serials.record(&verified);
        serials.save(&laptop.dir.state()).unwrap();
        verified
    };
    std::fs::write(laptop.dir.hosts(), &hosts_before).unwrap();
    assert!(String::from_utf8_lossy(&hosts_before).contains(HOST));

    laptop.start().await;
    let hosts: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(laptop.dir.hosts()).unwrap()).unwrap();
    assert_eq!(hosts, json!({"v": 1, "hosts": {}}));
    assert!(!script.exists());
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "unknown-host");
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["serial"],
        without.list.serial
    );
    // The machine was never dialled: it still has the old list.
    assert_eq!(machine.handle().serial().await, with_machine.list.serial);
}

#[tokio::test]
async fn a_name_that_points_at_a_laptop_or_an_unlisted_device_is_never_dialled() {
    let relay = TestRelay::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let second = new_key().public();
    laptop
        .enroll(&[("second-laptop", second, Kind::Laptop)])
        .await;
    let stranger = new_key().public();
    // hosts.json written by hand, as if it had been edited.
    let text = json!({"v": 1, "hosts": {
        "tester@second-laptop": {"id": second.to_string(), "kind": "machine", "pipe": "/tmp/x"},
        "tester@stranger": {"id": stranger.to_string(), "kind": "machine", "pipe": "/tmp/y"},
        "tester@self": {"id": laptop.id.to_string(), "kind": "machine", "pipe": "/tmp/z"},
        "-oProxyCommand=evil": {"id": stranger.to_string(), "kind": "machine", "pipe": "/tmp/w"},
    }})
    .to_string();
    std::fs::write(laptop.dir.hosts(), text).unwrap();
    laptop.start().await;
    for host in [
        "tester@second-laptop",
        "tester@stranger",
        "tester@self",
        "-oProxyCommand=evil",
    ] {
        let answer = laptop.pipe(host).await.unwrap_err();
        assert_eq!(answer["code"], "unknown-host", "{host}");
    }
    let hosts: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(laptop.dir.hosts()).unwrap()).unwrap();
    assert_eq!(hosts, json!({"v": 1, "hosts": {}}));
}

#[tokio::test]
async fn a_list_newer_than_the_recorded_serial_is_taken_up_and_an_older_one_is_refused() {
    let relay = TestRelay::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let first = laptop.list();
    let second = laptop
        .enroll(&[("second-laptop", new_key().public(), Kind::Laptop)])
        .await;

    // A crash after list.json was written and before state.json was: the
    // list is ahead of the record. It is taken up and the record fixed.
    let mut serials = SerialState::load(&laptop.dir.state()).unwrap();
    serials.serial = Some(first.list.serial);
    serials.sha256 = Some(first.sha256());
    serials.save(&laptop.dir.state()).unwrap();
    laptop.start().await;
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["serial"],
        second.list.serial
    );
    laptop.stop().await;
    assert_eq!(
        SerialState::load(&laptop.dir.state()).unwrap().serial,
        Some(second.list.serial)
    );

    // An old list put back in place of the current one is refused: the
    // connector does not start with it.
    flow_link::list::store(&laptop.dir.list(), &first).unwrap();
    let err = flow_link::laptop::start(laptop.dir.clone(), laptop_options())
        .await
        .err()
        .unwrap();
    assert!(format!("{err:#}").contains("older"), "{err:#}");

    // So is one signed by another key.
    let other = Laptop::new(None).await;
    std::fs::copy(other.dir.list(), laptop.dir.list()).unwrap();
    let err = flow_link::laptop::start(laptop.dir.clone(), laptop_options())
        .await
        .err()
        .unwrap();
    assert!(format!("{err:#}").contains("not signed"), "{err:#}");
}

#[tokio::test]
async fn a_serial_is_never_used_twice() {
    let w = world().await;
    let before = w.laptop.list().list.serial;
    // A removal that fails after signing (nothing to remove is not such a
    // case), then two that work: serials only ever go up.
    let _ = w.laptop.ctl(json!({"op": "remove", "host": HOST})).await;
    let after = w.laptop.list().list.serial;
    assert_eq!(after, before + 1);
    let serials = SerialState::load(&w.laptop.dir.state()).unwrap();
    assert_eq!(serials.signed, after);
    assert_eq!(serials.next_serial(), after + 1);
}

#[tokio::test]
async fn an_unknown_host_is_said_so() {
    let w = world().await;
    for host in [
        "tester@other-box",
        "",
        "-oProxyCommand=id",
        "a b",
        "tester@build-box\n",
        "..",
        &"x".repeat(300),
    ] {
        let answer = w.laptop.pipe(host).await.unwrap_err();
        assert_eq!(answer["ok"], false);
        assert_eq!(answer["code"], "unknown-host", "{host:?}");
    }
}

#[tokio::test]
async fn a_machine_that_is_switched_off_is_machine_unreachable() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_millis(800);
    laptop.start_with(opts).await;
    let started = tokio::time::Instant::now();
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "machine-unreachable", "{answer}");
    assert!(started.elapsed() < Duration::from_secs(8));
}

#[tokio::test]
async fn a_pipe_never_takes_longer_than_its_limit() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    // A dial that would take longer than a pipe may.
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_secs(60);
    opts.pipe_limit = Duration::from_millis(900);
    laptop.start_with(opts).await;
    let started = tokio::time::Instant::now();
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "machine-unreachable", "{answer}");
    let took = started.elapsed();
    assert!(
        took >= Duration::from_millis(800) && took < Duration::from_secs(5),
        "{took:?}"
    );
}

#[tokio::test]
async fn a_machine_that_no_longer_has_the_laptop_on_its_list_is_machine_refused() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    let with_machine = laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    // The machine holds a newer list that removed it, which this laptop's
    // folder (put back from a copy, say) knows nothing of.
    let devices = vec![flow_link::list::Device {
        id: laptop.id,
        kind: Kind::Laptop,
        name: "laptop".into(),
    }];
    let removal = flow_link::list::sign(
        &flow_link::list::List {
            serial: with_machine.list.serial + 1,
            issued: flow_link::now_unix(),
            devices,
        },
        &laptop.root(),
    )
    .await
    .unwrap();
    machine.give_list(&removal);
    machine.start().await;
    laptop.start().await;
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "machine-refused", "{answer}");
    assert!(
        answer["error"]
            .as_str()
            .unwrap()
            .contains("not on the list"),
        "{answer}"
    );
}

#[tokio::test]
async fn a_wrong_relay_token_is_relay_refused() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let wrong = relay.cfg_with_token("not-the-token-0123456789");
    let mut laptop = Laptop::new(Some(&wrong)).await;
    let machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    laptop.start().await;
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "relay-refused", "{answer}");
    let status = laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["relay"]["state"], "refused");
    // Neither the answer nor the status gives the token away.
    assert!(!answer.to_string().contains("not-the-token"));
    assert!(!status.to_string().contains("not-the-token"));
}

#[tokio::test]
async fn a_relay_with_another_authority_is_relay_untrusted() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg_with_other_authority())).await;
    let machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    laptop.start().await;
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "relay-untrusted", "{answer}");
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["relay"]["state"],
        "untrusted"
    );
}

#[tokio::test]
async fn a_relay_that_is_not_there_is_relay_unreachable() {
    let mut relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    relay.stop().await;
    laptop.start().await;
    let answer = laptop.pipe(HOST).await.unwrap_err();
    assert_eq!(answer["code"], "relay-unreachable", "{answer}");
    wait_for("the status to say so", || async {
        laptop.ctl(json!({"op": "status"})).await["relay"]["state"] == "unreachable"
    })
    .await;
}

/// A laptop that was opened while the relay was away finds no relay, and by
/// itself would look again only every 20 to 26 seconds. It is on the relay
/// within a few seconds of the relay answering, and a pipe works.
#[tokio::test]
async fn a_laptop_that_started_without_its_relay_is_on_it_soon_after_it_returns() {
    let mut relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    let list = laptop.enroll(&[(HOST, machine.id, Kind::Machine)]).await;
    machine.give_list(&list);
    machine.start().await;
    relay.stop().await;
    laptop.start().await;
    wait_for("the laptop to see that the relay is away", || async {
        laptop.ctl(json!({"op": "status"})).await["relay"]["state"] == "unreachable"
    })
    .await;

    // Left to itself the laptop takes 18 seconds and more from here.
    relay.restart().await;
    let started = tokio::time::Instant::now();
    loop {
        let status = laptop.ctl(json!({"op": "status"})).await;
        if status["relay"]["state"] == "connected" {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "not on the relay after 15 seconds: {status}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    machine.handle().wait_online(LONG).await.unwrap();
    wait_for("a pipe to work", || async {
        laptop.pipe(HOST).await.is_ok()
    })
    .await;
}

#[tokio::test]
async fn the_relay_is_forgotten_only_when_no_machine_is_left() {
    let w = world().await;
    let reply = w.laptop.ctl(json!({"op": "relay-forget"})).await;
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["code"], "machines-left");
    assert!(
        flow_link::state::Config::load(&w.laptop.dir.config())
            .unwrap()
            .relay
            .is_some()
    );

    assert_eq!(
        w.laptop.ctl(json!({"op": "remove", "host": HOST})).await["ok"],
        true
    );
    assert_eq!(
        w.laptop.ctl(json!({"op": "relay-forget"})).await,
        json!({"ok": true})
    );
    assert!(
        flow_link::state::Config::load(&w.laptop.dir.config())
            .unwrap()
            .relay
            .is_none()
    );
    let status = w.laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(status["relay"], json!(null));
    assert_eq!(status["hosts"], json!([]));
    // Again is fine.
    assert_eq!(
        w.laptop.ctl(json!({"op": "relay-forget"})).await,
        json!({"ok": true})
    );
    // Without a relay a machine can't be added by a line.
    let reply = w
        .laptop
        .ctl(json!({"op": "join-open", "mode": "machine"}))
        .await;
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["code"], "no-relay");
}

#[tokio::test]
async fn forgetting_the_relay_takes_its_own_connector_off_the_list() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut vm = Machine::new(Role::Relay, &relay.cfg, &laptop.root(), sshd.addr);
    let list = laptop.enroll(&[("root@relay", vm.id, Kind::Relay)]).await;
    vm.give_list(&list);
    vm.start().await;
    laptop.start().await;

    // The relay's connector is reached like a machine, and is not removed
    // like one.
    let mut pipe = laptop.pipe("root@relay").await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    let reply = laptop
        .ctl(json!({"op": "remove", "host": "root@relay"}))
        .await;
    assert_eq!(reply["code"], "is-relay");

    assert_eq!(
        laptop.ctl(json!({"op": "relay-forget"})).await,
        json!({"ok": true})
    );
    assert!(laptop.list().list.device(&vm.id).is_none());
    assert_eq!(vm.handle().serial().await, list.list.serial + 1);
    wait_for("the relay's connector to drop the laptop", || async {
        vm.handle().connections() == 0
    })
    .await;
    assert!(!laptop.dir.pipe("root@relay").exists());
}

#[tokio::test]
async fn forgetting_a_relay_that_took_itself_away_waits_for_nobody() {
    let mut relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut vm = Machine::new(Role::Relay, &relay.cfg, &laptop.root(), sshd.addr);
    let list = laptop.enroll(&[("root@relay", vm.id, Kind::Relay)]).await;
    vm.give_list(&list);
    vm.start().await;
    // A dial that finds nobody takes a minute here: an answer that waited
    // for one would be late by that much.
    let mut opts = laptop_options();
    opts.dial_limit = Duration::from_secs(60);
    laptop.start_with(opts).await;
    let mut pipe = laptop.pipe("root@relay").await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    drop(pipe);

    // `flow-link leave` ran on the server: its connector and the relay
    // itself are gone.
    vm.stop().await;
    relay.stop().await;

    let began = std::time::Instant::now();
    assert_eq!(
        laptop
            .ctl(json!({"op": "relay-forget", "left": true}))
            .await,
        json!({"ok": true})
    );
    // Told, it is waited for: some 9 s here, with the relay gone too.
    assert!(began.elapsed() < Duration::from_secs(5));
    assert!(laptop.list().list.device(&vm.id).is_none());
    assert!(!laptop.dir.pipe("root@relay").exists());
    assert_eq!(untold_file(&laptop), json!(null));
    assert_eq!(
        laptop.ctl(json!({"op": "status"})).await["relay"],
        json!(null)
    );
}

#[tokio::test]
async fn stop_ends_the_connector_and_removes_its_socket() {
    let mut w = world().await;
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    assert_eq!(
        w.laptop.ctl(json!({"op": "stop"})).await,
        json!({"ok": true})
    );
    let mut handle = w.laptop.handle.take().unwrap();
    tokio::time::timeout(LONG, handle.stop_requested())
        .await
        .unwrap();
    let sock = handle.sock();
    handle.stop().await;
    assert!(!sock.exists());
    // The open pipe ends, and the machine sees the laptop go.
    let _ = read_all(&mut pipe).await;
    wait_for("the machine to see the laptop go", || async {
        w.machine.handle().connections() == 0
    })
    .await;
}

#[tokio::test]
async fn only_one_connector_runs_per_folder() {
    let w = world().await;
    let err = flow_link::laptop::start(w.laptop.dir.clone(), laptop_options())
        .await
        .err()
        .unwrap();
    assert!(format!("{err:#}").contains("already running"), "{err:#}");
    // The one that runs is not disturbed: its socket still answers.
    assert_eq!(w.laptop.ctl(json!({"op": "status"})).await["ok"], true);
}

#[tokio::test]
async fn a_stale_socket_from_a_crash_is_replaced() {
    let relay = TestRelay::start().await;
    let mut laptop = Laptop::new(Some(&relay.cfg)).await;
    // What a crash leaves: a socket file nobody listens on, and a temporary
    // file from a write that never finished.
    drop(std::os::unix::net::UnixListener::bind(laptop.sock()).unwrap());
    assert!(laptop.sock().exists());
    let leftover = laptop.dir.path().join(".hosts.json.tmp.1.0");
    std::fs::write(&leftover, "{").unwrap();
    laptop.start().await;
    assert_eq!(laptop.ctl(json!({"op": "status"})).await["ok"], true);
    assert!(!leftover.exists());
}

#[tokio::test]
async fn requests_that_make_no_sense_get_an_error_and_nothing_else() {
    let w = world().await;
    assert_eq!(w.laptop.ctl(json!({"op": "reboot"})).await["ok"], false);
    assert_eq!(w.laptop.ctl(json!({"nothing": 1})).await["ok"], false);
    assert_eq!(w.laptop.ctl(json!([1, 2, 3])).await["ok"], false);
    assert_eq!(
        w.laptop
            .ctl(json!({"op": "join-confirm", "host": "tester@x"}))
            .await["ok"],
        false
    );
    assert_eq!(
        w.laptop
            .ctl(json!({"op": "join-open", "mode": "printer"}))
            .await["ok"],
        false
    );
    assert_eq!(
        w.laptop
            .ctl(json!({"op": "join-open", "mode": "relay", "addr": "example.com"}))
            .await["code"],
        "bad-address"
    );
    assert_eq!(
        w.laptop
            .ctl(json!({"op": "join-open", "mode": "relay", "addr": "203.0.113.5"}))
            .await["code"],
        "relay-exists"
    );
    assert_eq!(
        w.laptop.ctl(json!({"op": "join-state"})).await,
        json!({"ok": true, "state": "none"})
    );
    assert_eq!(
        w.laptop.ctl(json!({"op": "join-cancel"})).await,
        json!({"ok": true})
    );

    // Longer than a request may be, with no end of line.
    let mut stream = tokio::net::UnixStream::connect(w.laptop.sock())
        .await
        .unwrap();
    let _ = stream.write_all(&vec![b'x'; 70 * 1024]).await;
    let all = read_all(&mut stream).await;
    let answer: serde_json::Value =
        serde_json::from_slice(all.strip_suffix(b"\n").unwrap()).unwrap();
    assert_eq!(answer["ok"], false);

    // After all that it still works.
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
}

/// Thirty-five quiet seconds: longer than the time after which a silent
/// connection is given up. Slow, so it runs only when asked for:
/// `cargo test --test laptop -- --ignored`.
#[tokio::test]
#[ignore]
async fn a_quiet_connection_is_kept_and_a_dead_machine_is_noticed() {
    let mut w = world().await;
    let mut pipe = w.laptop.pipe(HOST).await.unwrap();
    assert_eq!(read_n(&mut pipe, BANNER.len()).await, BANNER);
    tokio::time::sleep(Duration::from_secs(35)).await;
    // Still the same connection, and the open stream still carries bytes.
    assert_eq!(w.machine.handle().connections(), 1);
    assert_eq!(
        w.sshd.connections.load(std::sync::atomic::Ordering::SeqCst),
        1
    );
    pipe.write_all(b"after a quiet while").await.unwrap();
    assert_eq!(read_n(&mut pipe, 19).await, b"after a quiet while");
    let status = w.laptop.ctl(json!({"op": "status"})).await;
    assert_eq!(host_status(&status, HOST)["state"], "connected");

    // The relay goes away without a word, which takes the machine with it
    // as far as the laptop can tell. Within 45 seconds the laptop knows.
    w.relay.stop().await;
    let started = tokio::time::Instant::now();
    loop {
        let status = w.laptop.ctl(json!({"op": "status"})).await;
        if host_status(&status, HOST)["state"] != "connected" {
            break;
        }
        assert!(
            started.elapsed() < Duration::from_secs(45),
            "the dead connection was not noticed"
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    w.machine.stop().await;
}
