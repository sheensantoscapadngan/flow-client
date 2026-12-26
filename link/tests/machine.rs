//! A machine only answers, and only to devices the signed list names as a
//! laptop. These tests play every other kind of caller against a
//! real connector, through a real relay running inside the test.

mod common;

use std::time::Duration;

use common::*;
use flow_link::{
    list::{self, Device, Kind, List, SerialState},
    root::RootKey,
    state::Role,
};
use iroh::{EndpointId, SecretKey};

/// A relay, a laptop's keys, and one machine that the laptop's list names.
struct World {
    relay: TestRelay,
    sshd: FakeSshd,
    laptop: Laptop,
    laptop_key: SecretKey,
    machine: Machine,
}

/// Other devices to put on the list next to the laptop and the machine.
async fn world(others: &[(&str, EndpointId, Kind)]) -> World {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    let mut devices = vec![("tester@build-box", machine.id, Kind::Machine)];
    devices.extend(others.iter().cloned());
    let verified = laptop.enroll(&devices).await;
    machine.give_list(&verified);
    machine.start().await;
    World {
        relay,
        sshd,
        laptop,
        laptop_key,
        machine,
    }
}

/// A list signed by `root` with this serial and these devices.
async fn signed(root: &RootKey, serial: u64, devices: &[(EndpointId, Kind)]) -> list::Verified {
    let devices = devices
        .iter()
        .map(|(id, kind)| Device {
            id: *id,
            kind: kind.clone(),
            name: "device".into(),
        })
        .collect();
    list::sign(
        &List {
            serial,
            issued: flow_link::now_unix(),
            devices,
        },
        root,
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn a_device_that_is_not_on_the_list_is_turned_away_before_any_handshake() {
    let w = world(&[]).await;
    let stranger = bare_endpoint(new_key(), &w.relay.cfg).await;
    // The relay says who the attempt is from, and that device is not on
    // the list: the machine says no at once and does no handshake for it.
    dial_refused(&stranger, &w.relay.cfg, w.machine.id).await;
    dial_refused(&stranger, &w.relay.cfg, w.machine.id).await;
    let stats = w.machine.handle().admission();
    assert_eq!((stats.handshakes, stats.peak), (0, 0), "{stats:?}");
    assert!(stats.turned_away >= 2 && stats.answered >= 2, "{stats:?}");
    assert_eq!(w.machine.handle().connections(), 0);
}

/// Anyone who holds the relay's token can send a machine connection
/// attempts. They cost the machine no handshake and take no place, so the
/// laptop is served through a flood of them as if they were not there.
#[tokio::test]
async fn a_flood_of_strangers_takes_no_place_and_does_not_hold_up_the_laptop() {
    use std::sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    };
    const STRANGERS: u64 = 24;
    const ROUNDS: u64 = 5;

    let w = world(&[]).await;
    let stop = Arc::new(AtomicBool::new(false));
    let mut flood = tokio::task::JoinSet::new();
    for _ in 0..STRANGERS {
        let endpoint = bare_endpoint(new_key(), &w.relay.cfg).await;
        let addr = w.relay.settings().addr_of(w.machine.id);
        let stop = stop.clone();
        flood.spawn(async move {
            // One attempt after the other, as fast as they are turned
            // down. Told no, or not answered at all: never let in.
            while !stop.load(Ordering::Relaxed) {
                let attempt = flow_link::net::dial(
                    &endpoint,
                    addr.clone(),
                    flow_link::wire::ALPN,
                    Duration::from_millis(300),
                )
                .await;
                assert!(attempt.is_err(), "a stranger was let in");
            }
        });
    }
    let turned_away = || w.machine.handle().admission().turned_away;
    wait_for("the flood to be under way", || async {
        turned_away() >= STRANGERS * 2
    })
    .await;

    // While it goes on, the laptop connects again and again and is
    // answered each time, in bounded time.
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    for round in 0..ROUNDS {
        let before = turned_away();
        let started = tokio::time::Instant::now();
        let (conn, reply) = tokio::time::timeout(Duration::from_secs(10), async {
            let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
            let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"status\"}\n").await.unwrap();
            let reply = read_reply(&mut reader).await.unwrap();
            (conn, reply)
        })
        .await
        .unwrap_or_else(|_| panic!("round {round}: the laptop was held up by the flood"));
        assert_eq!(reply["ok"], true, "{reply}");
        assert!(started.elapsed() < Duration::from_secs(10));
        conn.close(0u32.into(), b"");
        // The flood did go on in the meantime.
        wait_for("more strangers", || async { turned_away() > before }).await;
    }
    stop.store(true, Ordering::Relaxed);
    while let Some(done) = flood.join_next().await {
        done.unwrap();
    }

    // The only handshakes the machine ever did were the laptop's own.
    let stats = w.machine.handle().admission();
    assert_eq!((stats.handshakes, stats.peak), (ROUNDS, 1), "{stats:?}");
    assert!(stats.turned_away >= STRANGERS * 2, "{stats:?}");
    assert_eq!(stats.busy, 0, "{stats:?}");
}

/// More devices than there are places, all on the list, all at once: the
/// ones that find every place taken try again by themselves, and all of
/// them get in.
#[tokio::test]
async fn more_devices_than_places_all_get_in() {
    const CALLERS: usize = flow_link::machine::HANDSHAKES_MAX + 8;
    let keys: Vec<SecretKey> = (0..CALLERS).map(|_| new_key()).collect();
    let names: Vec<String> = (0..CALLERS).map(|n| format!("laptop-{n}")).collect();
    let others: Vec<(&str, EndpointId, Kind)> = names
        .iter()
        .zip(&keys)
        .map(|(name, key)| (name.as_str(), key.public(), Kind::Laptop))
        .collect();
    let w = world(&others).await;

    let mut dials = tokio::task::JoinSet::new();
    for key in keys {
        let endpoint = bare_endpoint(key, &w.relay.cfg).await;
        let (cfg, machine) = (w.relay.cfg.clone(), w.machine.id);
        dials.spawn(async move {
            let conn = dial(&endpoint, &cfg, machine).await.unwrap();
            let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"status\"}\n").await.unwrap();
            assert_eq!(read_reply(&mut reader).await.unwrap()["ok"], true);
            // Both live on until the test has looked at the machine.
            (endpoint, conn)
        });
    }
    let mut conns = Vec::new();
    while let Some(done) = dials.join_next().await {
        conns.push(done.unwrap());
    }
    assert_eq!(conns.len(), CALLERS);
    wait_for("every laptop to be connected", || async {
        w.machine.handle().connections() == CALLERS
    })
    .await;
    let stats = w.machine.handle().admission();
    // One handshake each, never more than the cap at once.
    assert_eq!(stats.handshakes, CALLERS as u64, "{stats:?}");
    assert!(
        stats.peak >= 1 && stats.peak <= flow_link::machine::HANDSHAKES_MAX,
        "{stats:?}"
    );
    assert_eq!(stats.turned_away, 0, "{stats:?}");
}

/// A connector that starts while the relay is away (a machine that came
/// back before its relay did) finds no relay, and by itself would look
/// again only every 20 to 26 seconds. It is on the relay within a few
/// seconds of the relay answering.
#[tokio::test]
async fn a_machine_that_started_without_its_relay_is_on_it_soon_after_it_returns() {
    let mut relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    relay.stop().await;
    machine.start_without_relay().await;
    wait_for("the machine to see that the relay is away", || async {
        machine.handle().relay_health().state == flow_link::net::RelayState::Unreachable
    })
    .await;

    // Left to itself the connector takes 18 seconds and more from here
    // (its next look is 20 to 26 seconds after it started).
    relay.restart().await;
    machine
        .handle()
        .wait_online(Duration::from_secs(15))
        .await
        .unwrap_or_else(|health| panic!("not on the relay after 15 seconds: {health:?}"));
}

#[tokio::test]
async fn a_machine_can_not_call_a_machine() {
    let other = new_key();
    let w = world(&[("tester@other-box", other.public(), Kind::Machine)]).await;
    let endpoint = bare_endpoint(other, &w.relay.cfg).await;
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;
}

#[tokio::test]
async fn a_relay_can_not_call_a_machine() {
    let other = new_key();
    let w = world(&[("root@relay", other.public(), Kind::Relay)]).await;
    let endpoint = bare_endpoint(other, &w.relay.cfg).await;
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;
}

#[tokio::test]
async fn a_kind_this_version_does_not_know_is_kept_and_never_let_in() {
    let other = new_key();
    let w = world(&[("thing", other.public(), Kind::Unknown("toaster".into()))]).await;
    // Kept: the list was accepted with it and is in force.
    assert_eq!(
        w.machine.handle().serial().await,
        w.laptop.list().list.serial
    );
    assert!(w.laptop.list().list.device(&other.public()).is_some());
    // Never let in.
    let endpoint = bare_endpoint(other, &w.relay.cfg).await;
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;
}

#[tokio::test]
async fn a_second_laptop_is_let_in_like_the_first() {
    let second = new_key();
    let w = world(&[("second-laptop", second.public(), Kind::Laptop)]).await;
    let endpoint = bare_endpoint(second, &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"status\"}\n").await.unwrap();
    let reply = read_reply(&mut reader).await.unwrap();
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["role"], "machine");
}

#[tokio::test]
async fn status_says_serial_version_and_role() {
    let w = world(&[]).await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    // Header fields this version does not know are ignored.
    let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"status\",\"later\":{\"x\":1}}\n")
        .await
        .unwrap();
    let reply = read_reply(&mut reader).await.unwrap();
    assert_eq!(reply["ok"], true);
    assert_eq!(reply["serial"], w.laptop.list().list.serial);
    assert_eq!(reply["version"], "0.1.0");
    assert_eq!(reply["role"], "machine");
    assert!(reply.get("relay_version").is_none());
}

#[tokio::test]
async fn an_unknown_service_is_refused_and_the_stream_closed() {
    let w = world(&[]).await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let (_send, reader) = open_stream(&conn, b"{\"svc\":\"shell\"}\n").await.unwrap();
    let (mut recv, _) = reader.into_parts();
    let all = read_all(&mut recv).await;
    let reply: serde_json::Value =
        serde_json::from_slice(all.strip_suffix(b"\n").unwrap()).unwrap();
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["error"], "unknown service");
    // The connection itself is fine: the next stream works.
    let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"status\"}\n").await.unwrap();
    assert_eq!(read_reply(&mut reader).await.unwrap()["ok"], true);
}

#[tokio::test]
async fn a_header_that_is_too_long_is_refused() {
    let w = world(&[]).await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    // 8 KiB is the limit; this is more, with no end of line in sight.
    let long = vec![b'a'; 9 * 1024];
    let (_send, mut reader) = open_stream(&conn, &long).await.unwrap();
    let reply = read_reply(&mut reader).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("longer than 8192"),
        "{reply}"
    );

    // Exactly at the limit still works.
    let mut header = b"{\"svc\":\"status\",\"pad\":\"".to_vec();
    header.resize(8 * 1024 - 2, b'x');
    header.extend_from_slice(b"\"}\n");
    assert_eq!(header.len(), 8 * 1024 + 1);
    let (_send, mut reader) = open_stream(&conn, &header).await.unwrap();
    assert_eq!(read_reply(&mut reader).await.unwrap()["ok"], true);
}

#[tokio::test]
async fn a_header_that_does_not_arrive_in_time_is_refused() {
    let w = world(&[]).await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    // The start of a header and then nothing. The machine in this test
    // waits 600 ms for a header (10 s in the real program).
    let started = tokio::time::Instant::now();
    let (_send, mut reader) = open_stream(&conn, b"{\"svc\":").await.unwrap();
    let reply = read_reply(&mut reader).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"].as_str().unwrap().contains("in time"),
        "{reply}"
    );
    assert!(started.elapsed() >= Duration::from_millis(500));
}

#[tokio::test]
async fn a_header_that_is_not_json_is_refused() {
    let w = world(&[]).await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    for header in [
        &b"hello\n"[..],
        b"{}\n",
        b"{\"svc\":7}\n",
        b"\xff\xfe\n",
        b"\n",
    ] {
        let (_send, mut reader) = open_stream(&conn, header).await.unwrap();
        let reply = read_reply(&mut reader).await.unwrap();
        assert_eq!(reply["ok"], false, "{header:?}");
    }
}

#[tokio::test]
async fn an_ssh_stream_goes_to_the_fixed_target_whatever_the_header_says() {
    let w = world(&[]).await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    // A header that tries to name a target of its own.
    let header =
        b"{\"svc\":\"ssh\",\"target\":\"203.0.113.5:22\",\"host\":\"203.0.113.5\",\"port\":2222}\n";
    let (mut send, mut reader) = open_stream(&conn, header).await.unwrap();
    assert_eq!(read_reply(&mut reader).await.unwrap()["ok"], true);
    let (mut recv, rest) = reader.into_parts();
    let mut seen = rest;
    while seen.len() < BANNER.len() {
        seen.extend(read_n(&mut recv, 1).await);
    }
    assert_eq!(seen, BANNER);
    assert_eq!(
        w.sshd.connections.load(std::sync::atomic::Ordering::SeqCst),
        1
    );
    send.write_all(b"ping").await.unwrap();
    assert_eq!(read_n(&mut recv, 4).await, b"ping");
    send.finish().unwrap();
    assert_eq!(read_all(&mut recv).await, b"\nEOF:4\n");
}

#[tokio::test]
async fn ssh_fails_plainly_when_the_ssh_server_is_not_there() {
    let relay = TestRelay::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    // A port nothing listens on.
    let nothing = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), nothing);
    machine.give_list(
        &laptop
            .enroll(&[("tester@build-box", machine.id, Kind::Machine)])
            .await,
    );
    machine.start().await;
    let endpoint = bare_endpoint(laptop_key, &relay.cfg).await;
    let conn = dial(&endpoint, &relay.cfg, machine.id).await.unwrap();
    let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"ssh\"}\n").await.unwrap();
    let reply = read_reply(&mut reader).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert_eq!(reply["code"], "failed");
    assert!(
        reply["error"].as_str().unwrap().contains("SSH server"),
        "{reply}"
    );
}

#[tokio::test]
async fn a_newer_list_is_applied_and_survives_a_restart() {
    let mut w = world(&[]).await;
    let root = w.laptop.root();
    let before = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();

    let newer = signed(
        &root,
        before + 5,
        &[(w.laptop.id, Kind::Laptop), (w.machine.id, Kind::Machine)],
    )
    .await;
    let reply = push_list(&conn, &newer.envelope).await.unwrap();
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["serial"], before + 5);
    assert_eq!(reply["version"], "0.1.0");
    assert_eq!(w.machine.handle().serial().await, before + 5);

    // The highest serial is on disk, with the list.
    let stored = SerialState::load(&w.machine.dir.state()).unwrap();
    assert_eq!(stored.serial, Some(before + 5));
    assert_eq!(stored.sha256.as_deref(), Some(newer.sha256().as_str()));
    assert_eq!(
        std::fs::read_to_string(w.machine.dir.list())
            .unwrap()
            .trim_end(),
        newer.envelope
    );

    // The same list again is fine (equal serial, identical bytes).
    let reply = push_list(&conn, &newer.envelope).await.unwrap();
    assert_eq!(reply["ok"], true, "{reply}");

    // After a restart the machine still refuses anything older.
    w.machine.stop().await;
    w.machine.start().await;
    assert_eq!(w.machine.handle().serial().await, before + 5);
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let older = signed(
        &root,
        before + 4,
        &[(w.laptop.id, Kind::Laptop), (w.machine.id, Kind::Machine)],
    )
    .await;
    let reply = push_list(&conn, &older.envelope).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"].as_str().unwrap().contains("older"),
        "{reply}"
    );
    assert_eq!(w.machine.handle().serial().await, before + 5);
}

#[tokio::test]
async fn a_list_with_a_lower_serial_is_refused() {
    let w = world(&[]).await;
    let root = w.laptop.root();
    let current = w.machine.handle().serial().await;
    assert!(current >= 2);
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    // Properly signed, by the right key, naming everyone: only older.
    let older = signed(
        &root,
        current - 1,
        &[(w.laptop.id, Kind::Laptop), (w.machine.id, Kind::Machine)],
    )
    .await;
    let reply = push_list(&conn, &older.envelope).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"].as_str().unwrap().contains("older"),
        "{reply}"
    );
    assert_eq!(w.machine.handle().serial().await, current);
    assert_eq!(
        std::fs::read_to_string(w.machine.dir.list())
            .unwrap()
            .trim_end(),
        w.laptop.list().envelope
    );
}

#[tokio::test]
async fn a_list_with_the_same_serial_and_other_content_is_refused() {
    let w = world(&[]).await;
    let root = w.laptop.root();
    let current = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let extra = new_key().public();
    let same = signed(
        &root,
        current,
        &[
            (w.laptop.id, Kind::Laptop),
            (w.machine.id, Kind::Machine),
            (extra, Kind::Laptop),
        ],
    )
    .await;
    let reply = push_list(&conn, &same.envelope).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"].as_str().unwrap().contains("same number"),
        "{reply}"
    );
    // The extra laptop did not get in that way.
    let endpoint = bare_endpoint(new_key(), &w.relay.cfg).await;
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;
}

#[tokio::test]
async fn a_list_signed_by_another_root_is_refused() {
    let w = world(&[]).await;
    let other_laptop = Laptop::new(None).await;
    let intruder = new_key();
    let current = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let forged = signed(
        &other_laptop.root(),
        current + 10,
        &[
            (intruder.public(), Kind::Laptop),
            (w.machine.id, Kind::Machine),
        ],
    )
    .await;
    let reply = push_list(&conn, &forged.envelope).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"].as_str().unwrap().contains("not signed"),
        "{reply}"
    );
    assert_eq!(w.machine.handle().serial().await, current);
    let endpoint = bare_endpoint(intruder, &w.relay.cfg).await;
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;
}

#[tokio::test]
async fn a_tampered_envelope_is_refused() {
    let w = world(&[]).await;
    let root = w.laptop.root();
    let intruder = new_key();
    let current = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    // A good list for a device that is a machine; then its kind is edited
    // to "laptop" inside the signed text.
    let good = signed(
        &root,
        current + 1,
        &[
            (w.laptop.id, Kind::Laptop),
            (w.machine.id, Kind::Machine),
            (intruder.public(), Kind::Relay),
        ],
    )
    .await;
    let tampered = good.envelope.replace("relay", "laptop");
    assert_ne!(tampered, good.envelope);
    let reply = push_list(&conn, &tampered).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"].as_str().unwrap().contains("not signed"),
        "{reply}"
    );

    // The same list with one character of the signature changed.
    let mut value: serde_json::Value = serde_json::from_str(&good.envelope).unwrap();
    let sig = value["sig"].as_str().unwrap().to_string();
    let flipped = match sig.strip_prefix('A') {
        Some(rest) => format!("B{rest}"),
        None => format!("A{}", &sig[1..]),
    };
    value["sig"] = serde_json::Value::String(flipped);
    let reply = push_list(&conn, &value.to_string()).await.unwrap();
    assert_eq!(reply["ok"], false);

    // And things that are not envelopes at all.
    for junk in ["{}", "[]", "not json", "{\"list\":\"{}\",\"sig\":\"\"}"] {
        let reply = push_list(&conn, junk).await.unwrap();
        assert_eq!(reply["ok"], false, "{junk}");
    }
    assert_eq!(w.machine.handle().serial().await, current);
}

#[tokio::test]
async fn a_list_that_names_the_machine_as_a_laptop_is_refused() {
    let w = world(&[]).await;
    let root = w.laptop.root();
    let current = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let wrong = signed(
        &root,
        current + 1,
        &[(w.laptop.id, Kind::Laptop), (w.machine.id, Kind::Laptop)],
    )
    .await;
    let reply = push_list(&conn, &wrong.envelope).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert!(
        reply["error"]
            .as_str()
            .unwrap()
            .contains("other than a machine"),
        "{reply}"
    );
    assert_eq!(w.machine.handle().serial().await, current);
}

#[tokio::test]
async fn a_list_larger_than_the_limit_is_refused() {
    let w = world(&[]).await;
    let current = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let huge = format!(
        "{{\"list\":\"{}\",\"sig\":\"\"}}",
        "x".repeat(1024 * 1024 + 10)
    );
    let reply = push_list(&conn, &huge).await.unwrap();
    assert_eq!(reply["ok"], false);
    assert_eq!(w.machine.handle().serial().await, current);
}

#[tokio::test]
async fn a_device_taken_off_the_list_is_cut_off_at_once() {
    let second = new_key();
    let w = world(&[("second-laptop", second.public(), Kind::Laptop)]).await;
    let root = w.laptop.root();
    let current = w.machine.handle().serial().await;

    // The second laptop is connected, with a stream open and bytes flowing.
    let second_endpoint = bare_endpoint(second.clone(), &w.relay.cfg).await;
    let second_conn = dial(&second_endpoint, &w.relay.cfg, w.machine.id)
        .await
        .unwrap();
    let (mut send, mut reader) = open_stream(&second_conn, b"{\"svc\":\"ssh\"}\n")
        .await
        .unwrap();
    assert_eq!(read_reply(&mut reader).await.unwrap()["ok"], true);
    send.write_all(b"x").await.unwrap();
    wait_for("both connections", || async {
        w.machine.handle().connections() == 1
    })
    .await;

    // The laptop pushes a list without the second laptop.
    let laptop_endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let laptop_conn = dial(&laptop_endpoint, &w.relay.cfg, w.machine.id)
        .await
        .unwrap();
    let without = signed(
        &root,
        current + 1,
        &[(w.laptop.id, Kind::Laptop), (w.machine.id, Kind::Machine)],
    )
    .await;
    let reply = push_list(&laptop_conn, &without.envelope).await.unwrap();
    assert_eq!(reply["ok"], true, "{reply}");

    // Its connection is closed by the machine, with the reason.
    let (code, reason) = closed_with(&second_conn).await;
    assert_eq!((code, reason.as_str()), (410, "no longer on the list"));
    // And it does not get back in.
    dial_refused(&second_endpoint, &w.relay.cfg, w.machine.id).await;
    // The laptop is untouched.
    let (_send, mut reader) = open_stream(&laptop_conn, b"{\"svc\":\"status\"}\n")
        .await
        .unwrap();
    assert_eq!(
        read_reply(&mut reader).await.unwrap()["serial"],
        current + 1
    );
}

#[tokio::test]
async fn a_machine_taken_off_the_list_stores_it_and_accepts_nobody() {
    let mut w = world(&[]).await;
    let root = w.laptop.root();
    let current = w.machine.handle().serial().await;
    let endpoint = bare_endpoint(w.laptop_key.clone(), &w.relay.cfg).await;
    let conn = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let second = dial(&endpoint, &w.relay.cfg, w.machine.id).await.unwrap();
    let (_s, mut reader) = open_stream(&second, b"{\"svc\":\"status\"}\n")
        .await
        .unwrap();
    assert_eq!(read_reply(&mut reader).await.unwrap()["ok"], true);

    // A removal: the machine's own id is absent.
    let removal = signed(&root, current + 1, &[(w.laptop.id, Kind::Laptop)]).await;
    let reply = push_list(&conn, &removal.envelope).await.unwrap();
    assert_eq!(reply["ok"], true, "{reply}");
    assert_eq!(reply["serial"], current + 1);

    // Every connection is dropped, the one that brought the list included.
    assert_eq!(closed_with(&second).await.0, 410);
    assert_eq!(closed_with(&conn).await.0, 410);
    wait_for("no connections", || async {
        w.machine.handle().connections() == 0
    })
    .await;

    // It is stored, and the laptop that is still on it gets nowhere.
    assert_eq!(
        std::fs::read_to_string(w.machine.dir.list())
            .unwrap()
            .trim_end(),
        removal.envelope
    );
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;

    // The same after a restart.
    w.machine.stop().await;
    w.machine.start().await;
    assert_eq!(w.machine.handle().serial().await, current + 1);
    dial_refused(&endpoint, &w.relay.cfg, w.machine.id).await;
}

#[tokio::test]
async fn a_machine_with_no_usable_list_lets_nobody_in() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();

    // No list at all.
    let mut machine = Machine::new(Role::Machine, &relay.cfg, &laptop.root(), sshd.addr);
    machine.start().await;
    let endpoint = bare_endpoint(laptop_key.clone(), &relay.cfg).await;
    dial_refused(&endpoint, &relay.cfg, machine.id).await;
    machine.stop().await;

    // A list on disk that was signed by somebody else.
    let other = Laptop::new(None).await;
    let forged = signed(
        &other.root(),
        9,
        &[(laptop.id, Kind::Laptop), (machine.id, Kind::Machine)],
    )
    .await;
    machine.give_list(&forged);
    machine.start().await;
    dial_refused(&endpoint, &relay.cfg, machine.id).await;
    machine.stop().await;

    // A list on disk that is older than the serial the machine recorded.
    let good = signed(
        &laptop.root(),
        3,
        &[(laptop.id, Kind::Laptop), (machine.id, Kind::Machine)],
    )
    .await;
    machine.give_list(&good);
    let mut serials = SerialState::load(&machine.dir.state()).unwrap();
    serials.serial = Some(4);
    serials.save(&machine.dir.state()).unwrap();
    machine.start().await;
    dial_refused(&endpoint, &relay.cfg, machine.id).await;
}

#[tokio::test]
async fn a_relays_own_connector_answers_and_says_the_relays_version() {
    let relay = TestRelay::start().await;
    let sshd = FakeSshd::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let laptop_key = flow_link::keys::load_device_key(&laptop.dir.device_key()).unwrap();
    let mut machine = Machine::new(Role::Relay, &relay.cfg, &laptop.root(), sshd.addr);
    machine.give_list(
        &laptop
            .enroll(&[("root@relay", machine.id, Kind::Relay)])
            .await,
    );

    // A stand-in for the relay program: it only knows `--version`.
    let program = machine.tmp.path().join("iroh-relay");
    std::fs::write(&program, "#!/bin/sh\necho 'iroh-relay 1.7.0'\n").unwrap();
    std::fs::set_permissions(
        &program,
        std::os::unix::fs::PermissionsExt::from_mode(0o755),
    )
    .unwrap();
    let mut opts = machine_options(sshd.addr);
    opts.relay_binary = program;
    machine.start_with(opts).await;

    let endpoint = bare_endpoint(laptop_key, &relay.cfg).await;
    let conn = dial(&endpoint, &relay.cfg, machine.id).await.unwrap();
    let (_send, mut reader) = open_stream(&conn, b"{\"svc\":\"status\"}\n").await.unwrap();
    let reply = read_reply(&mut reader).await.unwrap();
    assert_eq!(reply["role"], "relay");
    assert_eq!(reply["relay_version"], "1.7.0");
}

#[tokio::test]
async fn a_machine_with_the_wrong_relay_token_says_the_relay_refused_it() {
    let relay = TestRelay::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let sshd = FakeSshd::start().await;
    let machine = Machine::new(
        Role::Machine,
        &relay.cfg_with_token("another-token-0123456789"),
        &laptop.root(),
        sshd.addr,
    );
    let handle = flow_link::machine::start(machine.dir.clone(), machine_options(sshd.addr))
        .await
        .unwrap();
    let health = handle.wait_online(LONG).await.unwrap_err();
    assert_eq!(health.state.as_str(), "refused");
    // The installer reads this file to see whether the service is online.
    wait_for("status.json", || async {
        std::fs::read_to_string(machine.dir.status())
            .is_ok_and(|s| s.contains("\"relay\":\"refused\""))
    })
    .await;
    assert!(
        !std::fs::read_to_string(machine.dir.status())
            .unwrap()
            .contains("another-token")
    );
    handle.stop().await;
}

#[tokio::test]
async fn a_machine_that_trusts_another_authority_says_the_relay_is_not_trusted() {
    let relay = TestRelay::start().await;
    let laptop = Laptop::new(Some(&relay.cfg)).await;
    let sshd = FakeSshd::start().await;
    let machine = Machine::new(
        Role::Machine,
        &relay.cfg_with_other_authority(),
        &laptop.root(),
        sshd.addr,
    );
    let handle = flow_link::machine::start(machine.dir.clone(), machine_options(sshd.addr))
        .await
        .unwrap();
    let health = handle.wait_online(LONG).await.unwrap_err();
    assert_eq!(health.state.as_str(), "untrusted", "{health:?}");
    handle.stop().await;
}
