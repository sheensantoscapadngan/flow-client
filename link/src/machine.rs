//! The connector on a machine: it only answers.
//!
//! It connects outwards to the relay and waits. Who it lets in is decided by
//! the signed list alone: a device whose id is on the current list as a
//! laptop. That is checked before a handshake is even started
//! (by the device the relay names as the sender), when the handshake ends
//! (by the key the device proved it has), again when the connection is
//! taken up, and again for every stream; and the moment a new list is
//! applied, connections from devices it no longer allows are closed.

use std::{
    collections::HashSet,
    net::SocketAddr,
    path::PathBuf,
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};

use anyhow::{Context, Result, anyhow, bail};
use iroh::{
    Endpoint, EndpointId,
    endpoint::{
        AfterHandshakeOutcome, Connection, EndpointHooks, IncomingAddr, RecvStream, SendStream,
        Side,
    },
};
use tokio::{
    net::TcpStream,
    sync::{OwnedSemaphorePermit, Semaphore},
};

use crate::{
    info, keys,
    list::{self, Freshness, ListError, Membership, SerialState, Verified},
    net::{self, RelayHealth, RelaySettings, RelayState, RelayWatch, Transport},
    root::RootPub,
    state::{Config, Dir, Role},
    warn,
    wire::{self, Header, LineReader, Reply},
};

/// Where `ssh` streams go. Fixed: it is never taken from the wire.
const SSH_TARGET: ([u8; 4], u16) = ([127, 0, 0, 1], 22);
/// The relay program on a relay machine.
pub const RELAY_BINARY: &str = "/usr/local/lib/flow-link/iroh-relay";
/// How many streams a laptop may have open at once on one connection.
const MAX_STREAMS: u32 = 256;
/// How long a pushed list may take to arrive.
const LIST_TIMEOUT: Duration = Duration::from_secs(30);
/// How many handshakes may be in progress at once. One more waits for a
/// place: it gets no answer, and the device's own retry is its next try.
pub const HANDSHAKES_MAX: usize = 32;
/// How long a handshake may hold its place.
const HANDSHAKE_LIMIT: Duration = Duration::from_secs(10);
/// How many devices that are not on the list are told so in one second.
/// The rest of a flood gets no answer at all.
pub const REFUSALS_PER_SECOND: u32 = 20;

/// Settings that differ between the real program and its tests. The real
/// program only ever uses [`MachineOptions::production`]: none of these can
/// be set from the command line, the environment, a file or the wire.
#[derive(Clone, Debug)]
pub struct MachineOptions {
    /// Where an `ssh` stream is carried to.
    pub ssh_target: SocketAddr,
    /// How long a stream's header line may take.
    pub header_timeout: Duration,
    /// The relay program whose version a relay's connector reports.
    pub relay_binary: PathBuf,
}

impl MachineOptions {
    pub fn production() -> Self {
        MachineOptions {
            ssh_target: SocketAddr::from(SSH_TARGET),
            header_timeout: wire::HEADER_TIMEOUT,
            relay_binary: PathBuf::from(RELAY_BINARY),
        }
    }
}

/// Who may connect right now. Shared between the handshake hook, the
/// connection loop and every stream.
#[derive(Debug, Default)]
struct Gate {
    allowed: RwLock<Arc<HashSet<EndpointId>>>,
}

impl Gate {
    fn allows(&self, id: &EndpointId) -> bool {
        // A poisoned lock means a panic elsewhere: let nobody in.
        self.allowed
            .read()
            .map(|set| set.contains(id))
            .unwrap_or(false)
    }

    fn set(&self, allowed: HashSet<EndpointId>) {
        if let Ok(mut slot) = self.allowed.write() {
            *slot = Arc::new(allowed);
        }
    }
}

/// What the connector did with the connection attempts that reached it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct AdmissionStats {
    /// Handshakes that were started: attempts from devices on the list.
    pub handshakes: u64,
    /// The most handshakes that were ever in progress at once.
    pub peak: usize,
    /// Attempts from devices that are not on the list. None of them got a
    /// handshake.
    pub turned_away: u64,
    /// How many of those were told so (the rest got no answer).
    pub answered: u64,
    /// Attempts from devices on the list that found every place taken.
    pub busy: u64,
}

/// What to do with one connection attempt.
#[derive(Debug)]
enum Verdict {
    /// Shake hands. The place is held for as long as the permit lives.
    Handshake(OwnedSemaphorePermit),
    /// Not on the list: say so, without a handshake.
    Refuse,
    /// No answer.
    Ignore,
}

#[derive(Debug)]
struct RefusalWindow {
    started: Instant,
    answered: u32,
    /// Attempts in this window that got no answer.
    silent: u64,
}

/// Decides, before any handshake, what an attempt may cost this machine.
///
/// Everything reaches a machine through the relay, and the relay names the
/// device each packet came from (it has checked that device's key itself).
/// So a device that is not on the list is known before any cryptography is
/// done for it: it is turned away at once and takes no place. Only devices
/// on the list get a handshake, at most [`HANDSHAKES_MAX`] at a time, and
/// the handshake then proves the device is who the relay said.
///
/// A holder of the relay's token can therefore make a machine look at a
/// packet and, [`REFUSALS_PER_SECOND`] times a second, send a short "no".
/// It can not take a place the laptop needs.
#[derive(Debug)]
struct Admission {
    places: Arc<Semaphore>,
    window: Mutex<RefusalWindow>,
    handshakes: AtomicU64,
    peak: AtomicUsize,
    turned_away: AtomicU64,
    answered: AtomicU64,
    busy: AtomicU64,
}

impl Admission {
    fn new(now: Instant) -> Self {
        Admission {
            places: Arc::new(Semaphore::new(HANDSHAKES_MAX)),
            window: Mutex::new(RefusalWindow {
                started: now,
                answered: 0,
                silent: 0,
            }),
            handshakes: AtomicU64::new(0),
            peak: AtomicUsize::new(0),
            turned_away: AtomicU64::new(0),
            answered: AtomicU64::new(0),
            busy: AtomicU64::new(0),
        }
    }

    /// `sender` is the device the relay says the attempt came from; `None`
    /// when it did not come through the relay, which nothing on a machine
    /// allows.
    fn decide(&self, sender: Option<EndpointId>, gate: &Gate, now: Instant) -> Verdict {
        let Some(id) = sender.filter(|id| gate.allows(id)) else {
            self.turned_away.fetch_add(1, Ordering::Relaxed);
            return self.turn_away(sender, now);
        };
        match self.places.clone().try_acquire_owned() {
            Ok(place) => {
                self.handshakes.fetch_add(1, Ordering::Relaxed);
                let taken = HANDSHAKES_MAX.saturating_sub(self.places.available_permits());
                self.peak.fetch_max(taken, Ordering::Relaxed);
                Verdict::Handshake(place)
            }
            Err(_) => {
                if self.busy.fetch_add(1, Ordering::Relaxed) == 0 {
                    warn!(
                        "{HANDSHAKES_MAX} connections are being set up at once; {id} waits its turn"
                    );
                }
                Verdict::Ignore
            }
        }
    }

    /// The first few in every second are answered; the first is logged, and
    /// the rest are counted and logged as one line when the second is over.
    fn turn_away(&self, sender: Option<EndpointId>, now: Instant) -> Verdict {
        let Ok(mut window) = self.window.lock() else {
            return Verdict::Ignore;
        };
        if now.saturating_duration_since(window.started) >= Duration::from_secs(1) {
            let more = u64::from(window.answered.saturating_sub(1)) + window.silent;
            if more > 0 {
                info!("refused {more} more attempts from devices that are not on the list");
            }
            *window = RefusalWindow {
                started: now,
                answered: 0,
                silent: 0,
            };
        }
        if window.answered >= REFUSALS_PER_SECOND {
            window.silent += 1;
            return Verdict::Ignore;
        }
        if window.answered == 0 {
            match sender {
                Some(id) => info!("refused {id}: not on the list"),
                None => info!("refused a connection that did not come through the relay"),
            }
        }
        window.answered += 1;
        self.answered.fetch_add(1, Ordering::Relaxed);
        Verdict::Refuse
    }

    fn stats(&self) -> AdmissionStats {
        AdmissionStats {
            handshakes: self.handshakes.load(Ordering::Relaxed),
            peak: self.peak.load(Ordering::Relaxed),
            turned_away: self.turned_away.load(Ordering::Relaxed),
            answered: self.answered.load(Ordering::Relaxed),
            busy: self.busy.load(Ordering::Relaxed),
        }
    }
}

/// The handshake hook: the check that counts. What the relay said about a
/// device let it start a handshake; the handshake proves who it is, and a
/// device that is not on the list is closed before it can open a stream,
/// and is told why.
#[derive(Debug)]
struct GateHook(Arc<Gate>);

impl EndpointHooks for GateHook {
    async fn after_handshake(&self, conn: &Connection) -> AfterHandshakeOutcome {
        // A machine never dials, so every connection is an incoming one.
        if conn.side() == Side::Server
            && conn.alpn() == wire::ALPN
            && self.0.allows(&conn.remote_id())
        {
            AfterHandshakeOutcome::Accept
        } else {
            info!("refused {}: not on the list", conn.remote_id());
            AfterHandshakeOutcome::Reject {
                error_code: wire::close_code(wire::CLOSE_NOT_ALLOWED),
                reason: b"not on the list".to_vec(),
            }
        }
    }
}

/// The devices a list lets in on this machine: its laptops when
/// the machine is on it, nobody when it was removed or named as anything else.
fn callers(list: &list::List, own: &EndpointId) -> HashSet<EndpointId> {
    match list::check_membership(list, own) {
        Ok(Membership::Member) => list
            .devices
            .iter()
            .filter(|d| d.kind.may_call())
            .map(|d| d.id)
            .collect(),
        _ => HashSet::new(),
    }
}

struct Lists {
    state: SerialState,
    current: Option<Verified>,
}

#[derive(Default)]
struct RelayVersion {
    seen: Option<(SystemTime, u64)>,
    value: Option<String>,
}

struct Shared {
    dir: Dir,
    opts: MachineOptions,
    own: EndpointId,
    role: Role,
    root: RootPub,
    gate: Arc<Gate>,
    admission: Admission,
    /// Held while a list is applied, so two pushes can't interleave.
    lists: tokio::sync::Mutex<Lists>,
    conns: Mutex<Vec<Connection>>,
    relay_version: tokio::sync::Mutex<RelayVersion>,
}

/// What applying a pushed list did.
struct Applied {
    serial: u64,
}

impl Shared {
    fn serial(&self, lists: &Lists) -> u64 {
        lists
            .current
            .as_ref()
            .map(|v| v.list.serial)
            .or(lists.state.serial)
            .unwrap_or(0)
    }

    /// Applies a list that arrived on a stream: every rule of the list, in
    /// order. On success the list is on disk and in force when this returns.
    async fn apply_list(&self, envelope: &[u8]) -> Result<Applied, String> {
        // Rules 1, 2 and 5: signature over the exact bytes, shape, sizes.
        let verified = list::verify(envelope, &self.root).map_err(|e| e.to_string())?;
        let mut lists = self.lists.lock().await;
        // Rule 3: never an older one.
        let fresh = list::check_serial(&verified, lists.state.accepted().as_ref())
            .map_err(|e| e.to_string())?;
        // Rule 4: this machine is on it as a machine, or it is a removal.
        let membership = list::check_membership(&verified.list, &self.own)
            .map_err(|e: ListError| e.to_string())?;
        if fresh == Freshness::Same {
            return Ok(Applied {
                serial: verified.list.serial,
            });
        }
        // On disk first, the serial included, and only then in force.
        list::store(&self.dir.list(), &verified)
            .map_err(|e| format!("this machine could not store the list: {e:#}"))?;
        let mut state = lists.state.clone();
        state.record(&verified);
        state
            .save(&self.dir.state())
            .map_err(|e| format!("this machine could not store the list: {e:#}"))?;
        lists.state = state;

        self.gate.set(callers(&verified.list, &self.own));
        let serial = verified.list.serial;
        lists.current = Some(verified);
        match membership {
            Membership::Member => info!("list {serial} applied"),
            Membership::Removed => info!(
                "list {serial} applied: this machine was removed and accepts nobody until it joins again"
            ),
        }
        Ok(Applied { serial })
    }

    /// Closes every connection from a device the current list does not let
    /// in, except `keep` (the connection a reply is still being sent on).
    fn close_disallowed(&self, keep: Option<usize>) {
        let Ok(mut conns) = self.conns.lock() else {
            return;
        };
        conns.retain(|conn| {
            if conn.close_reason().is_some() {
                return false;
            }
            if self.gate.allows(&conn.remote_id()) || Some(conn.stable_id()) == keep {
                return true;
            }
            info!(
                "closing the connection from {}: no longer on the list",
                conn.remote_id()
            );
            conn.close(
                wire::close_code(wire::CLOSE_REMOVED),
                b"no longer on the list",
            );
            false
        });
    }

    /// Takes up a connection only if its device is allowed right now. The
    /// check and the registration happen under one lock, so a list applied
    /// at the same moment either sees the connection or was seen by it.
    fn register(&self, conn: &Connection) -> bool {
        let Ok(mut conns) = self.conns.lock() else {
            return false;
        };
        if !self.gate.allows(&conn.remote_id()) {
            return false;
        }
        conns.push(conn.clone());
        true
    }

    fn unregister(&self, conn: &Connection) {
        if let Ok(mut conns) = self.conns.lock() {
            conns.retain(|c| c.stable_id() != conn.stable_id());
        }
    }

    /// The relay program's version on a relay machine ("1.7.0"), from what
    /// `iroh-relay --version` prints. Run once and remembered until the
    /// program on disk changes.
    async fn relay_version(&self) -> Option<String> {
        if self.role != Role::Relay {
            return None;
        }
        let meta = tokio::fs::metadata(&self.opts.relay_binary).await.ok()?;
        let seen = (meta.modified().ok()?, meta.len());
        let mut cache = self.relay_version.lock().await;
        if cache.seen == Some(seen) {
            return cache.value.clone();
        }
        let output = tokio::time::timeout(
            Duration::from_secs(5),
            tokio::process::Command::new(&self.opts.relay_binary)
                .arg("--version")
                .stdin(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .output(),
        )
        .await;
        let value = match output {
            Ok(Ok(out)) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout);
                // "iroh-relay 1.7.0": the last word is the version.
                let first = text.lines().next().unwrap_or("");
                let word = first.split_whitespace().next_back().unwrap_or("");
                let version = crate::validate::display_text(word, 40);
                (!version.is_empty()).then_some(version)
            }
            _ => None,
        };
        cache.seen = Some(seen);
        cache.value = value.clone();
        value
    }
}

/// A running machine connector.
pub struct MachineHandle {
    shared: Arc<Shared>,
    endpoint: Endpoint,
    relay: Arc<RelayWatch>,
    tasks: Vec<tokio::task::JoinHandle<()>>,
}

impl MachineHandle {
    pub fn id(&self) -> EndpointId {
        self.shared.own
    }

    pub fn relay_health(&self) -> RelayHealth {
        self.relay.current()
    }

    /// Waits until the relay is connected, or says why it is not.
    pub async fn wait_online(&self, limit: Duration) -> Result<(), RelayHealth> {
        self.relay.wait_online(limit).await
    }

    /// The serial of the list in force.
    pub async fn serial(&self) -> u64 {
        let lists = self.shared.lists.lock().await;
        self.shared.serial(&lists)
    }

    /// How many connections are open right now.
    pub fn connections(&self) -> usize {
        self.shared
            .conns
            .lock()
            .map(|c| c.iter().filter(|c| c.close_reason().is_none()).count())
            .unwrap_or(0)
    }

    /// What became of the connection attempts so far.
    pub fn admission(&self) -> AdmissionStats {
        self.shared.admission.stats()
    }

    pub async fn stop(self) {
        for task in &self.tasks {
            task.abort();
        }
        net::close(&self.endpoint).await;
    }
}

/// Starts the connector for the state folder `dir`.
pub async fn start(dir: Dir, opts: MachineOptions) -> Result<MachineHandle> {
    let config = Config::load(&dir.config())?;
    if config.role == Role::Laptop {
        bail!(
            "{} belongs to a laptop, not a machine",
            dir.path().display()
        );
    }
    let key = keys::load_device_key(&dir.device_key())?;
    let own = key.public();
    let root_hex = config
        .root
        .as_deref()
        .ok_or_else(|| anyhow!("{} names no root key", dir.config().display()))?;
    let root =
        RootPub::from_hex(root_hex).with_context(|| format!("{}", dir.config().display()))?;
    let relay_cfg = config
        .relay
        .as_ref()
        .ok_or_else(|| anyhow!("{} names no relay", dir.config().display()))?;
    let relay = RelaySettings::from_config(relay_cfg)?;

    crate::fsx::remove_stale_temp_files(dir.path());
    let gate = Arc::new(Gate::default());
    let state = SerialState::load(&dir.state())?;
    // The stored list goes through the same rules as one from the network.
    // If it does not pass, nobody is let in: fail closed, keep running.
    let current = match list::load(&dir.list(), &dir.state(), &root) {
        Ok(verified) => {
            gate.set(callers(&verified.list, &own));
            Some(verified)
        }
        Err(e) => {
            warn!("no usable list, so nobody is let in: {e:#}");
            None
        }
    };
    // `load` may have brought the serial up to date.
    let state = SerialState::load(&dir.state()).unwrap_or(state);

    let shared = Arc::new(Shared {
        dir,
        opts,
        own,
        role: config.role,
        root,
        gate: gate.clone(),
        admission: Admission::new(Instant::now()),
        lists: tokio::sync::Mutex::new(Lists { state, current }),
        conns: Mutex::new(Vec::new()),
        relay_version: tokio::sync::Mutex::new(RelayVersion::default()),
    });

    let endpoint = net::bind(
        key,
        &Transport::Relay(relay.clone()),
        vec![wire::ALPN.to_vec()],
        Some(GateHook(gate)),
        MAX_STREAMS,
    )
    .await?;
    let relay_watch = Arc::new(RelayWatch::start(&endpoint, &relay));
    info!(
        "flow-link {} up as {} ({})",
        crate::VERSION,
        own,
        config.role.as_str()
    );

    let tasks = vec![
        tokio::spawn(report_relay(shared.clone(), relay_watch.clone())),
        tokio::spawn(accept_loop(shared.clone(), endpoint.clone())),
    ];
    Ok(MachineHandle {
        shared,
        endpoint,
        relay: relay_watch,
        tasks,
    })
}

/// Runs the connector until `shutdown` resolves.
pub async fn run(dir: Dir, opts: MachineOptions, shutdown: impl Future<Output = ()>) -> Result<()> {
    let handle = start(dir, opts).await?;
    shutdown.await;
    info!("stopping");
    handle.stop().await;
    Ok(())
}

#[derive(serde::Serialize)]
struct StatusFile<'a> {
    v: u32,
    relay: &'a str,
    detail: &'a str,
    at: u64,
}

/// Logs every change in the relay's state and keeps `status.json` current,
/// so the installer can see that the service came online.
async fn report_relay(shared: Arc<Shared>, watch: Arc<RelayWatch>) {
    let mut rx = watch.subscribe();
    loop {
        let health = rx.borrow_and_update().clone();
        match health.state {
            RelayState::Connected => info!("relay: connected"),
            _ => info!("relay: {} {}", health.state.as_str(), health.detail),
        }
        let file = StatusFile {
            v: 1,
            relay: health.state.as_str(),
            detail: &health.detail,
            at: crate::now_unix(),
        };
        if let Ok(mut text) = serde_json::to_string(&file) {
            text.push('\n');
            let _ = crate::fsx::write_atomic(&shared.dir.status(), text.as_bytes(), 0o600);
        }
        if rx.changed().await.is_err() {
            return;
        }
    }
}

async fn accept_loop(shared: Arc<Shared>, endpoint: Endpoint) {
    while let Some(incoming) = endpoint.accept().await {
        // Decided here, one attempt after the other, before anything is
        // spent on it.
        let sender = match incoming.remote_addr() {
            IncomingAddr::Relay { endpoint_id, .. } => Some(endpoint_id),
            _ => None,
        };
        let place = match shared
            .admission
            .decide(sender, &shared.gate, Instant::now())
        {
            Verdict::Handshake(place) => place,
            Verdict::Refuse => {
                incoming.refuse();
                continue;
            }
            Verdict::Ignore => {
                incoming.ignore();
                continue;
            }
        };
        let shared = shared.clone();
        tokio::spawn(async move {
            // The hook turns away a device that is not who the relay said;
            // a failed, refused or slow handshake ends here.
            let shaken = tokio::time::timeout(HANDSHAKE_LIMIT, incoming).await;
            drop(place);
            let Ok(Ok(conn)) = shaken else { return };
            let who = conn.remote_id();
            if !shared.register(&conn) {
                conn.close(
                    wire::close_code(wire::CLOSE_NOT_ALLOWED),
                    b"not on the list",
                );
                return;
            }
            info!("connected: {who}");
            loop {
                match conn.accept_bi().await {
                    Ok((send, recv)) => {
                        tokio::spawn(handle_stream(shared.clone(), conn.clone(), send, recv));
                    }
                    Err(e) => {
                        info!("disconnected: {who} ({e})");
                        break;
                    }
                }
            }
            shared.unregister(&conn);
        });
    }
}

async fn reply_and_finish(send: &mut SendStream, reply: &Reply) {
    let _ = wire::write_json(send, reply).await;
    let _ = send.finish();
}

async fn handle_stream(
    shared: Arc<Shared>,
    conn: Connection,
    mut send: SendStream,
    recv: RecvStream,
) {
    let mut reader = LineReader::new(recv);
    let line = match reader
        .read_line_within(wire::HEADER_MAX, shared.opts.header_timeout)
        .await
    {
        Ok(line) => line,
        Err(e) => {
            reply_and_finish(&mut send, &Reply::failed(&e.to_string())).await;
            return;
        }
    };
    // Allowed when the connection was made is not enough: the list may have
    // changed since.
    if !shared.gate.allows(&conn.remote_id()) {
        reply_and_finish(&mut send, &Reply::refused("not on the list")).await;
        conn.close(
            wire::close_code(wire::CLOSE_REMOVED),
            b"no longer on the list",
        );
        return;
    }
    let Ok(header) = serde_json::from_slice::<Header>(&line) else {
        reply_and_finish(&mut send, &Reply::failed("unreadable header")).await;
        return;
    };
    match header.svc.as_str() {
        "ssh" => serve_ssh(&shared, send, reader).await,
        "list" => serve_list(&shared, &conn, send, reader).await,
        "status" => {
            let serial = {
                let lists = shared.lists.lock().await;
                shared.serial(&lists)
            };
            let reply = Reply {
                ok: true,
                serial: Some(serial),
                version: Some(crate::VERSION.to_string()),
                role: Some(shared.role.as_str().to_string()),
                relay_version: shared.relay_version().await,
                ..Default::default()
            };
            reply_and_finish(&mut send, &reply).await;
        }
        _ => reply_and_finish(&mut send, &Reply::failed("unknown service")).await,
    }
}

/// `ssh`: one line of answer, then raw bytes both ways to the SSH server on
/// this machine. The target is fixed; nothing from the wire chooses it.
async fn serve_ssh(shared: &Shared, mut send: SendStream, reader: LineReader<RecvStream>) {
    let target = shared.opts.ssh_target;
    let tcp = match tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(target)).await {
        Ok(Ok(tcp)) => tcp,
        _ => {
            reply_and_finish(
                &mut send,
                &Reply::failed("the SSH server on this machine is not answering"),
            )
            .await;
            return;
        }
    };
    let _ = tcp.set_nodelay(true);
    if wire::write_json(&mut send, &Reply::ok()).await.is_err() {
        return;
    }
    let (recv, already_read) = reader.into_parts();
    let (tcp_read, tcp_write) = tcp.into_split();
    wire::bridge(tcp_read, tcp_write, send, recv, already_read, Vec::new()).await;
}

/// `list`: the opener sends the envelope as one line; it is applied and
/// answered. Connections the new list no longer allows are closed at once;
/// the one the answer travels on is closed right after the answer.
async fn serve_list(
    shared: &Shared,
    conn: &Connection,
    mut send: SendStream,
    mut reader: LineReader<RecvStream>,
) {
    let envelope = match reader
        .read_line_within(list::MAX_ENVELOPE, LIST_TIMEOUT)
        .await
    {
        Ok(line) => line,
        Err(e) => {
            reply_and_finish(&mut send, &Reply::failed(&e.to_string())).await;
            return;
        }
    };
    match shared.apply_list(&envelope).await {
        Ok(applied) => {
            shared.close_disallowed(Some(conn.stable_id()));
            let reply = Reply {
                ok: true,
                serial: Some(applied.serial),
                version: Some(crate::VERSION.to_string()),
                relay_version: shared.relay_version().await,
                ..Default::default()
            };
            reply_and_finish(&mut send, &reply).await;
            if !shared.gate.allows(&conn.remote_id()) {
                // Give the answer a moment to arrive, then close this one too.
                let _ = tokio::time::timeout(Duration::from_secs(2), send.stopped()).await;
                shared.close_disallowed(None);
            }
        }
        Err(why) => {
            info!("a list from {} was not taken: {why}", conn.remote_id());
            reply_and_finish(&mut send, &Reply::failed(&why)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn device() -> EndpointId {
        iroh::SecretKey::from_bytes(&keys::random_32().unwrap()).public()
    }

    fn gate_with(ids: &[EndpointId]) -> Gate {
        let gate = Gate::default();
        gate.set(ids.iter().copied().collect());
        gate
    }

    #[test]
    fn a_device_that_is_not_on_the_list_never_gets_a_handshake() {
        let laptop = device();
        let gate = gate_with(&[laptop]);
        let now = Instant::now();
        let admission = Admission::new(now);
        // A flood within one second: the first few are told no, the rest
        // get nothing, and none of them is given a place.
        for n in 0..1000u32 {
            let verdict = admission.decide(Some(device()), &gate, now);
            if n < REFUSALS_PER_SECOND {
                assert!(matches!(verdict, Verdict::Refuse), "{n}: {verdict:?}");
            } else {
                assert!(matches!(verdict, Verdict::Ignore), "{n}: {verdict:?}");
            }
        }
        // Something that did not come through the relay is nobody.
        assert!(matches!(
            admission.decide(None, &gate, now),
            Verdict::Ignore
        ));
        assert_eq!(
            admission.stats(),
            AdmissionStats {
                handshakes: 0,
                peak: 0,
                turned_away: 1001,
                answered: u64::from(REFUSALS_PER_SECOND),
                busy: 0,
            }
        );
        // Every place is still free for the laptop, in the same instant.
        assert!(matches!(
            admission.decide(Some(laptop), &gate, now),
            Verdict::Handshake(_)
        ));

        // A second later, a device off the list is told no again.
        let later = now + Duration::from_secs(1);
        assert!(matches!(
            admission.decide(Some(device()), &gate, later),
            Verdict::Refuse
        ));
        assert!(matches!(
            admission.decide(None, &gate, later),
            Verdict::Refuse
        ));
    }

    #[test]
    fn nobody_is_on_an_empty_list() {
        let admission = Admission::new(Instant::now());
        let verdict = admission.decide(Some(device()), &Gate::default(), Instant::now());
        assert!(matches!(verdict, Verdict::Refuse), "{verdict:?}");
        assert_eq!(admission.stats().handshakes, 0);
    }

    #[test]
    fn handshakes_in_progress_are_capped_and_a_place_comes_back() {
        let laptop = device();
        let gate = gate_with(&[laptop]);
        let now = Instant::now();
        let admission = Admission::new(now);
        let mut places = Vec::new();
        for n in 0..HANDSHAKES_MAX {
            match admission.decide(Some(laptop), &gate, now) {
                Verdict::Handshake(place) => places.push(place),
                other => panic!("{n}: {other:?}"),
            }
        }
        // One more than the cap gets no answer (its own retry is its next
        // try), however often it asks, and a stranger is still just told no.
        for _ in 0..5 {
            assert!(matches!(
                admission.decide(Some(laptop), &gate, now),
                Verdict::Ignore
            ));
        }
        assert!(matches!(
            admission.decide(Some(device()), &gate, now),
            Verdict::Refuse
        ));
        // A handshake that ends gives its place back.
        places.pop();
        match admission.decide(Some(laptop), &gate, now) {
            Verdict::Handshake(place) => places.push(place),
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            admission.decide(Some(laptop), &gate, now),
            Verdict::Ignore
        ));
        assert_eq!(
            admission.stats(),
            AdmissionStats {
                handshakes: HANDSHAKES_MAX as u64 + 1,
                peak: HANDSHAKES_MAX,
                turned_away: 1,
                answered: 1,
                busy: 6,
            }
        );
        drop(places);
        assert!(matches!(
            admission.decide(Some(laptop), &gate, now),
            Verdict::Handshake(_)
        ));
        assert_eq!(admission.stats().peak, HANDSHAKES_MAX);
    }

    #[test]
    fn a_device_taken_off_the_list_is_turned_away_from_then_on() {
        let laptop = device();
        let gate = gate_with(&[laptop]);
        let now = Instant::now();
        let admission = Admission::new(now);
        assert!(matches!(
            admission.decide(Some(laptop), &gate, now),
            Verdict::Handshake(_)
        ));
        gate.set(HashSet::new());
        assert!(matches!(
            admission.decide(Some(laptop), &gate, now),
            Verdict::Refuse
        ));
    }
}
