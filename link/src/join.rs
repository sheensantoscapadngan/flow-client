//! Joining, on the machine: `flow-link join -`, with the line from Flow on
//! standard input.
//!
//! The machine answers under an identity derived from the one-time code in
//! the line, and only to the laptop the line names. It says who it is, shows
//! five words the person compares with the ones on the laptop, and installs
//! itself only after the laptop sent a list, signed by the key the line
//! names, that has this machine on it.
//!
//! A machine that becomes the relay can't give its final answer the same
//! way: it must let go of its UDP port before the relay can start, and that
//! ends the connection the laptop came in on. So it says "everything is in
//! place, carry on through the relay", starts the relay and its own
//! connector, and answers the laptop's second call, which arrives through
//! the new relay.

use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use iroh::{
    Endpoint, EndpointId, SecretKey,
    endpoint::{AfterHandshakeOutcome, Connection, EndpointHooks, RecvStream, SendStream},
};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore, mpsc},
    time::Instant,
};

use crate::{
    ca::{self, TlsKey},
    install::{self, Plan, RelaySetup},
    keys,
    list::{self, Kind},
    net::{self, RelaySettings, RelayWatch, Transport},
    state::{RelayCfg, Role},
    system::System,
    ticket::{self, Meet, Ticket},
    validate::{self, display_text},
    wire::{self, JoinDecision, JoinHello, JoinOpen, JoinResult, LineReader},
};

/// Settings that differ between the real program and its tests. The real
/// program only ever uses [`JoinerOptions::production`].
#[derive(Clone, Debug)]
pub struct JoinerOptions {
    /// The address a machine that becomes the relay listens on while joining.
    pub listen_ip: IpAddr,
    /// The relay's HTTPS port when it is not 443.
    pub relay_port: Option<u16>,
    /// How long the laptop may take to decide once the line has run out.
    pub decision_grace: Duration,
    /// How long a new relay waits for the laptop to come back for the outcome.
    pub resume_wait: Duration,
}

impl JoinerOptions {
    pub fn production() -> Self {
        JoinerOptions {
            listen_ip: IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            relay_port: None,
            decision_grace: Duration::from_secs(150),
            resume_wait: Duration::from_secs(150),
        }
    }
}

/// Where the machine's words go: the terminal the line was pasted into.
pub type Say = Arc<dyn Fn(&str) + Send + Sync>;

/// How many handshakes may be in progress at once while this machine waits
/// for the laptop. One more gets no answer; the laptop dials again by itself.
const HANDSHAKES_MAX: usize = 16;
/// How long a handshake may hold its place.
const HANDSHAKE_LIMIT: Duration = Duration::from_secs(10);
/// How long the laptop may take, once connected, to send its first line.
const OPEN_LIMIT: Duration = Duration::from_secs(20);

/// The places for handshakes in progress. Whoever can send this machine a
/// packet can start a handshake, so there are only so many at a time, and
/// each is held for a bounded time.
#[derive(Debug)]
struct Places(Arc<Semaphore>);

impl Places {
    fn new() -> Self {
        Places(Arc::new(Semaphore::new(HANDSHAKES_MAX)))
    }

    /// A place, held for as long as the permit lives; `None` when all are
    /// taken.
    fn take(&self) -> Option<OwnedSemaphorePermit> {
        self.0.clone().try_acquire_owned().ok()
    }
}

/// Counts the devices that reached this machine under the join identity
/// and were not the laptop the line names. The third ends the join: the
/// line has been seen by somebody it was not meant for.
#[derive(Debug, Default)]
struct Strikes {
    count: AtomicU32,
    notify: tokio::sync::Notify,
}

impl Strikes {
    fn strike(&self) {
        if self.count.fetch_add(1, Ordering::SeqCst) + 1 >= ticket::MAX_FAILED_HANDSHAKES {
            self.notify.notify_one();
        }
    }

    async fn out(&self) {
        loop {
            if self.count.load(Ordering::SeqCst) >= ticket::MAX_FAILED_HANDSHAKES {
                return;
            }
            self.notify.notified().await;
        }
    }
}

/// Lets in the laptop the line names, and nobody else.
#[derive(Debug)]
struct OnlyLaptop {
    laptop: EndpointId,
    /// Where a stranger is counted: only where reaching this machine takes
    /// the line. `None` on a port that anyone can send to.
    strikes: Option<Arc<Strikes>>,
}

impl OnlyLaptop {
    /// Through a relay, a handshake under the join identity was made by
    /// somebody who knows that identity and the relay's token, and only the
    /// line gives those away: such a stranger is counted. A machine that
    /// becomes the relay listens on a UDP port instead, where anyone who
    /// can send it a packet can finish a handshake with a key of their own
    /// (the machine's side of a handshake names the join identity to
    /// whoever asks). Counting those would let any passer-by end the join
    /// with three packets, so they are turned away and nothing more.
    fn new(laptop: EndpointId, transport: &Transport, strikes: &Arc<Strikes>) -> Self {
        let counted = !matches!(transport, Transport::DirectListen(_));
        OnlyLaptop {
            laptop,
            strikes: counted.then(|| strikes.clone()),
        }
    }
}

impl EndpointHooks for OnlyLaptop {
    async fn after_handshake(&self, conn: &Connection) -> AfterHandshakeOutcome {
        if conn.alpn() == wire::ALPN_JOIN && conn.remote_id() == self.laptop {
            AfterHandshakeOutcome::Accept
        } else {
            if let Some(strikes) = &self.strikes {
                strikes.strike();
            }
            AfterHandshakeOutcome::Reject {
                error_code: wire::close_code(wire::CLOSE_NOT_ALLOWED),
                reason: b"not expected".to_vec(),
            }
        }
    }
}

type Opened = (Connection, SendStream, LineReader<RecvStream>, JoinOpen);

/// Accepts connections until the laptop has opened a stream and sent its
/// first line. Every connection is handled by itself, so one that never
/// finishes its handshake holds nobody up; the laptop may have dialled
/// more than once, and the first stream to speak is the one.
async fn accept_laptop(
    endpoint: &Endpoint,
    strikes: &Strikes,
    deadline: Instant,
) -> Result<Opened> {
    let (tx, mut rx) = mpsc::channel::<Opened>(4);
    let places = Places::new();
    // Whatever is still being handled when this returns is dropped with it:
    // a connection that is half open keeps the UDP port, and a machine that
    // becomes the relay needs that port back.
    let mut handling = tokio::task::JoinSet::new();
    loop {
        tokio::select! {
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { bail!("the connection was shut down") };
                // Every place taken: no answer, and nothing kept of it.
                let Some(place) = places.take() else {
                    incoming.ignore();
                    continue;
                };
                let tx = tx.clone();
                handling.spawn(async move {
                    // Only the laptop gets past the handshake. A failed,
                    // refused or slow one ends here and gives its place up.
                    let shaken = tokio::time::timeout(HANDSHAKE_LIMIT, incoming).await;
                    drop(place);
                    let Ok(Ok(conn)) = shaken else { return };
                    let opened = tokio::time::timeout(OPEN_LIMIT, async {
                        let (send, recv) = conn.accept_bi().await.ok()?;
                        let mut reader = LineReader::new(recv);
                        let line = reader.read_line(wire::JOIN_LINE_MAX).await.ok()?;
                        let open: JoinOpen = serde_json::from_slice(&line).ok()?;
                        Some((conn, send, reader, open))
                    })
                    .await;
                    if let Ok(Some(opened)) = opened {
                        let _ = tx.send(opened).await;
                    }
                });
            }
            Some(opened) = rx.recv() => return Ok(opened),
            // Finished ones are cleared away as they end.
            Some(_) = handling.join_next() => {}
            _ = strikes.out() => bail!("someone else tried to use this line three times, so it was thrown away; make a new one in Flow"),
            _ = tokio::time::sleep_until(deadline) => bail!("nobody answered in time; make a new line in Flow and run it again"),
        }
    }
}

/// Waits until nothing holds the UDP address `addr` any more.
async fn port_is_free(addr: SocketAddr, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if std::net::UdpSocket::bind(addr).is_ok() {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Everything the laptop's decision must be before anything is installed.
fn check_decision(
    decision: &JoinDecision,
    ticket: &Ticket,
    own: &SecretKey,
    user: crate::system::User,
    tls_key: Option<TlsKey>,
    opts: &JoinerOptions,
) -> Result<Plan> {
    let host = decision.host.as_deref().unwrap_or("");
    if !validate::is_host(host) {
        bail!("Flow sent a name for this machine that is not valid");
    }
    // The list: signed by the key in the line, and naming this machine.
    let envelope = decision
        .envelope
        .as_ref()
        .ok_or_else(|| anyhow!("Flow sent no list"))?;
    let envelope = serde_json::to_vec(envelope)?;
    let verified = list::verify(&envelope, &ticket.root)
        .map_err(|e| anyhow!("Flow's list was not accepted: {e}"))?;
    let wanted = match ticket.meet {
        Meet::Machine { .. } => Kind::Machine,
        Meet::Relay { .. } => Kind::Relay,
    };
    if verified.list.device(&own.public()).map(|d| &d.kind) != Some(&wanted) {
        bail!(
            "Flow's list does not name this machine as a {}",
            wanted.as_str()
        );
    }
    if !verified.list.may_call(&ticket.laptop) {
        bail!("Flow's list does not name the laptop that sent it");
    }
    if decision.ssh_keys.len() > 20
        || !decision
            .ssh_keys
            .iter()
            .all(|key| validate::is_ssh_key(key))
    {
        bail!("Flow sent an ssh key that is not valid");
    }

    let (role, relay, relay_setup) = match &ticket.meet {
        Meet::Machine {
            relay_url,
            relay_token,
            relay_ca,
        } => {
            let cfg = RelayCfg {
                url: relay_url.clone(),
                token: relay_token.clone(),
                ca: ca::cert_pem(relay_ca),
            };
            (Role::Machine, cfg, None)
        }
        Meet::Relay { addr, .. } => {
            let grant = decision
                .relay
                .as_ref()
                .ok_or_else(|| anyhow!("Flow sent no relay settings"))?;
            let tls_key = tls_key.ok_or_else(|| anyhow!("this machine has no TLS key"))?;
            if !validate::is_token(&grant.token) {
                bail!("Flow sent relay settings that are not valid");
            }
            if !validate::is_https_url(&grant.download.url)
                || !validate::is_sha256_hex(&grant.download.sha256)
            {
                bail!("Flow sent a download for the relay that is not valid");
            }
            // The certificate is for this machine's own key, for the address
            // in the line, and signed by the authority that came with it.
            let leaf = ca::check_relay_cert(&grant.cert, &grant.ca, &tls_key.spki_der, *addr)
                .context("the relay's certificate was not accepted")?;
            let cfg = RelayCfg {
                url: relay_url_for(*addr, opts.relay_port),
                token: grant.token.clone(),
                ca: grant.ca.clone(),
            };
            let setup = RelaySetup {
                addr: *addr,
                tls_key,
                cert_chain: grant.cert.clone(),
                leaf,
                download: grant.download.clone(),
            };
            (Role::Relay, cfg, Some(setup))
        }
    };
    relay.validate()?;
    Ok(Plan {
        role,
        user,
        device_key: own.clone(),
        relay,
        root: ticket.root.to_hex(),
        list: verified,
        ssh_keys: decision.ssh_keys.clone(),
        relay_setup,
    })
}

fn relay_url_for(addr: Ipv4Addr, port: Option<u16>) -> String {
    match port {
        Some(port) if port != 443 => format!("https://{addr}:{port}"),
        _ => format!("https://{addr}"),
    }
}

async fn send_result(send: &mut SendStream, conn: &Connection, result: &JoinResult) {
    let _ = wire::write_json(send, result).await;
    let _ = send.finish();
    // Until the laptop has read it and hung up, or a little while.
    let _ = tokio::time::timeout(Duration::from_secs(10), conn.closed()).await;
}

fn failure(e: &anyhow::Error) -> JoinResult {
    JoinResult {
        ok: false,
        error: Some(display_text(&crate::log::scrub(&format!("{e:#}")), 500)),
        continues: false,
    }
}

/// Runs `join`. `line` is what was pasted, the part after `join`.
pub async fn run(line: &str, sys: Arc<dyn System>, opts: JoinerOptions, say: Say) -> Result<()> {
    let line = line.trim();
    crate::log::add_secret(line);
    let ticket = Ticket::decode(line).map_err(|_| {
        anyhow!("this is not a line from Flow, or part of it is missing; copy it again")
    })?;
    if ticket.expired(crate::now_unix()) {
        bail!("this line is too old; make a new one in Flow");
    }
    install::preflight(&*sys)?;
    let arch = sys.arch();
    if !matches!(arch.as_str(), "x86_64" | "aarch64") {
        bail!("Flow needs a 64-bit Intel/AMD or ARM Linux machine");
    }
    let user = install::account(&*sys)?;
    // Looked at here, before the laptop is even answered: nothing is
    // changed, nothing was signed for this machine, and the same line can
    // be run again once the SSH server is up.
    {
        let sys = sys.clone();
        tokio::task::spawn_blocking(move || install::check_sshd(&*sys)).await??;
    }
    let own = match install::existing_device_key(&*sys) {
        Some(key) => key,
        None => SecretKey::from_bytes(&keys::random_32()?),
    };

    let (transport, tls_key, restart_relay) = match &ticket.meet {
        Meet::Machine {
            relay_url,
            relay_token,
            relay_ca,
        } => {
            let cfg = RelayCfg {
                url: relay_url.clone(),
                token: relay_token.clone(),
                ca: ca::cert_pem(relay_ca),
            };
            let relay = RelaySettings::from_config(&cfg).map_err(|_| {
                anyhow!("this is not a line from Flow, or part of it is missing; copy it again")
            })?;
            (Transport::Relay(relay), None, false)
        }
        Meet::Relay { port, .. } => {
            let tls_key = match install::existing_tls_key(&*sys) {
                Some(key) => key,
                None => ca::new_tls_key()?,
            };
            // A relay from an earlier set-up holds the port this needs.
            let had_relay = sys.exists(std::path::Path::new(install::RELAY_UNIT_PATH));
            if had_relay {
                let sys = sys.clone();
                tokio::task::spawn_blocking(move || install::stop_unit(&*sys, install::RELAY_UNIT))
                    .await?;
            }
            (
                Transport::DirectListen(SocketAddr::new(opts.listen_ip, *port)),
                Some(tls_key),
                had_relay,
            )
        }
    };

    let result = join(
        &ticket, &sys, &opts, &say, own, user, arch, transport, tls_key,
    )
    .await;
    if let Err(Outcome::Untouched(_)) = &result
        && restart_relay
    {
        // Nothing was installed: the relay that was running goes back up.
        let sys = sys.clone();
        let _ = tokio::task::spawn_blocking(move || {
            sys.run(
                &["systemctl", "start", install::RELAY_UNIT],
                Duration::from_secs(90),
            )
        })
        .await;
    }
    match result {
        Ok(()) => Ok(()),
        Err(Outcome::Untouched(e)) | Err(Outcome::Failed(e)) => Err(e),
    }
}

/// How a join that did not work out left the machine.
enum Outcome {
    /// Nothing was changed.
    Untouched(anyhow::Error),
    /// The installation had begun.
    Failed(anyhow::Error),
}

#[allow(clippy::too_many_arguments)]
async fn join(
    ticket: &Ticket,
    sys: &Arc<dyn System>,
    opts: &JoinerOptions,
    say: &Say,
    own: SecretKey,
    user: crate::system::User,
    arch: String,
    transport: Transport,
    tls_key: Option<TlsKey>,
) -> Result<(), Outcome> {
    let strikes = Arc::new(Strikes::default());
    let hook = OnlyLaptop::new(ticket.laptop, &transport, &strikes);
    let endpoint = net::bind(
        ticket.join_identity(),
        &transport,
        vec![wire::ALPN_JOIN.to_vec()],
        Some(hook),
        4,
    )
    .await
    .map_err(|e| {
        Outcome::Untouched(e.context("this machine could not start listening for Flow"))
    })?;
    let outcome = exchange(
        ticket, sys, opts, say, &endpoint, &strikes, &own, user, arch, &transport, tls_key,
    )
    .await;
    net::close(&endpoint).await;
    // Closing is not enough: the port stays taken for as long as anything
    // holds the endpoint.
    drop(endpoint);
    let Some(plan) = outcome? else { return Ok(()) };

    // A machine that becomes the relay: the relay listens on the UDP port
    // this was just using, so it must be free before the relay is started.
    if let Transport::DirectListen(addr) = &transport
        && !port_is_free(*addr, Duration::from_secs(15)).await
    {
        return Err(Outcome::Failed(anyhow!(
            "UDP port {} on this machine is still in use, so the relay can't start; free it and run the line again",
            addr.port()
        )));
    }
    // Start everything, then tell the laptop how it went, through the relay.
    let started = {
        let sys = sys.clone();
        let say = say.clone();
        let plan = plan.clone();
        tokio::task::spawn_blocking(move || install::start_units(&*sys, &plan, &|words| say(words)))
            .await
            .map_err(|e| anyhow!("{e}"))
            .and_then(|r| r)
    };
    match started {
        Ok(()) => {
            let result = JoinResult {
                ok: true,
                error: None,
                continues: false,
            };
            report_through_relay(ticket, &plan, opts.resume_wait, &result)
                .await
                .map_err(|e| {
                    Outcome::Failed(e.context(
                        "the relay is running, but Flow on your laptop did not come back to hear it",
                    ))
                })
        }
        Err(e) => {
            // Say why while there is a relay to say it through, then leave
            // nothing running.
            let sys = sys.clone();
            let running = {
                let sys = sys.clone();
                tokio::task::spawn_blocking(move || install::relay_is_running(&*sys))
                    .await
                    .unwrap_or(false)
            };
            if running {
                let wait = opts.resume_wait.min(Duration::from_secs(30));
                let _ = report_through_relay(ticket, &plan, wait, &failure(&e)).await;
            }
            let _ = tokio::task::spawn_blocking(move || install::halt(&*sys, &plan)).await;
            Err(Outcome::Failed(e))
        }
    }
}

/// The exchange on the first connection. Returns the plan when the machine
/// is becoming the relay and the second half is still to come.
#[allow(clippy::too_many_arguments)]
async fn exchange(
    ticket: &Ticket,
    sys: &Arc<dyn System>,
    opts: &JoinerOptions,
    say: &Say,
    endpoint: &Endpoint,
    strikes: &Strikes,
    own: &SecretKey,
    user: crate::system::User,
    arch: String,
    transport: &Transport,
    tls_key: Option<TlsKey>,
) -> Result<Option<Arc<Plan>>, Outcome> {
    let untouched = Outcome::Untouched;
    // Through a relay: say at once when the relay is the problem.
    let _watch = match transport {
        Transport::Relay(relay) => {
            let watch = RelayWatch::start(endpoint, relay);
            if let Err(health) = watch.wait_online(Duration::from_secs(30)).await {
                return Err(untouched(anyhow!(
                    "this machine can't reach the relay: {}",
                    if health.detail.is_empty() {
                        health.state.as_str().to_string()
                    } else {
                        health.detail
                    }
                )));
            }
            Some(watch)
        }
        _ => None,
    };
    say("Waiting for Flow on your laptop…");
    let deadline =
        Instant::now() + Duration::from_secs(ticket.expires.saturating_sub(crate::now_unix()));
    let (conn, mut send, mut reader, open) = accept_laptop(endpoint, strikes, deadline)
        .await
        .map_err(untouched)?;
    if open.v != 1 || open.resume {
        return Err(untouched(anyhow!(
            "Flow on your laptop is a version this machine does not understand"
        )));
    }

    // 2: who this machine is.
    let hello = JoinHello {
        v: 1,
        id: own.public().to_string(),
        hostname: sys.hostname(),
        os: sys.os(),
        arch,
        user: user.name.clone(),
        version: crate::VERSION.to_string(),
        tls_pub: tls_key.as_ref().map(|key| B64.encode(&key.spki_der)),
    };
    wire::write_json(&mut send, &hello)
        .await
        .map_err(|e| untouched(anyhow!("the connection to Flow was lost: {e}")))?;

    // 3: the words.
    let phrase = ticket::phrase(&ticket.code, &ticket.laptop, &own.public());
    say(&format!(
        "\nFlow on your laptop shows five words. Check that they are these:\n\n    {phrase}\n\nThen confirm there."
    ));

    // 4: the decision.
    let limit = deadline + opts.decision_grace;
    let line = tokio::time::timeout_at(limit, reader.read_line(wire::JOIN_LINE_MAX))
        .await
        .map_err(|_| untouched(anyhow!("Flow did not confirm in time; make a new line and run it again")))?
        .map_err(|_| untouched(anyhow!("the connection to Flow was lost before it confirmed; make a new line and run it again")))?;
    let decision: JoinDecision = serde_json::from_slice(&line).map_err(|_| {
        untouched(anyhow!(
            "Flow sent something this machine does not understand"
        ))
    })?;
    if !decision.ok {
        conn.close(wire::close_code(wire::CLOSE_DONE), b"");
        return Err(untouched(anyhow!(
            "Flow did not confirm this machine, so nothing was changed"
        )));
    }

    // 5: check everything, then install.
    let plan = match check_decision(&decision, ticket, own, user, tls_key, opts) {
        Ok(plan) => Arc::new(plan),
        Err(e) => {
            send_result(&mut send, &conn, &failure(&e)).await;
            return Err(untouched(e));
        }
    };
    let relay = plan.relay_setup.is_some();
    let installed = {
        let sys = sys.clone();
        let say = say.clone();
        let plan = plan.clone();
        tokio::task::spawn_blocking(move || {
            install::prepare(&*sys, &plan, &|words| say(words))?;
            if plan.relay_setup.is_none() {
                install::start(&*sys, &plan, &|words| say(words))?;
            }
            Ok::<(), anyhow::Error>(())
        })
        .await
        .map_err(|e| anyhow!("{e}"))
        .and_then(|r| r)
    };
    match installed {
        Err(e) => {
            send_result(&mut send, &conn, &failure(&e)).await;
            Err(Outcome::Failed(e))
        }
        Ok(()) if relay => {
            send_result(
                &mut send,
                &conn,
                &JoinResult {
                    ok: true,
                    error: None,
                    continues: true,
                },
            )
            .await;
            Ok(Some(plan))
        }
        Ok(()) => {
            send_result(
                &mut send,
                &conn,
                &JoinResult {
                    ok: true,
                    error: None,
                    continues: false,
                },
            )
            .await;
            Ok(None)
        }
    }
}

/// The second half for a new relay: answer the laptop's second call, which
/// comes through the relay that was just started.
async fn report_through_relay(
    ticket: &Ticket,
    plan: &Plan,
    wait: Duration,
    result: &JoinResult,
) -> Result<()> {
    let transport = Transport::Relay(RelaySettings::from_config(&plan.relay)?);
    let strikes = Arc::new(Strikes::default());
    let hook = OnlyLaptop::new(ticket.laptop, &transport, &strikes);
    let endpoint = net::bind(
        ticket.join_identity(),
        &transport,
        vec![wire::ALPN_JOIN.to_vec()],
        Some(hook),
        4,
    )
    .await?;
    let deadline = Instant::now() + wait;
    let outcome = async {
        loop {
            let (conn, mut send, _reader, open) =
                accept_laptop(&endpoint, &strikes, deadline).await?;
            if open.v == 1 && open.resume {
                send_result(&mut send, &conn, result).await;
                return Ok(());
            }
            conn.close(wire::close_code(wire::CLOSE_DONE), b"");
        }
    }
    .await;
    net::close(&endpoint).await;
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_so_many_handshakes_have_a_place_at_once() {
        let places = Places::new();
        let mut held: Vec<OwnedSemaphorePermit> = (0..HANDSHAKES_MAX)
            .map(|_| places.take().expect("a place"))
            .collect();
        // Every place is taken: one more gets none, however often it asks.
        assert!(places.take().is_none());
        assert!(places.take().is_none());
        // A handshake that ends gives its place to the next.
        held.pop();
        let next = places.take().expect("the place that was given up");
        assert!(places.take().is_none());
        drop(next);
        drop(held);
        let again: Vec<OwnedSemaphorePermit> = (0..HANDSHAKES_MAX + 3)
            .filter_map(|_| places.take())
            .collect();
        assert_eq!(again.len(), HANDSHAKES_MAX);
    }

    #[test]
    fn strangers_are_counted_only_where_reaching_the_machine_takes_the_line() {
        let laptop = SecretKey::from_bytes(&[7; 32]).public();
        let strikes = Arc::new(Strikes::default());
        let direct = Transport::DirectListen(SocketAddr::from(([127, 0, 0, 1], 7842)));
        assert!(OnlyLaptop::new(laptop, &direct, &strikes).strikes.is_none());
        let relay = RelaySettings {
            url: "https://203.0.113.5".parse().unwrap(),
            token: "invented-token-abcdef".into(),
            ca: Vec::new(),
        };
        let counted = OnlyLaptop::new(laptop, &Transport::Relay(relay), &strikes);
        assert!(counted.strikes.is_some());
    }
}
