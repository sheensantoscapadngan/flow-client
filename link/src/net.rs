//! Endpoints and the state of the relay.
//!
//! Every endpoint is built here, so the rules of the wire are in one place:
//! the minimal preset (nobody else's relays, no lookup service), the relay
//! with its token and nothing trusted but the private certificate authority,
//! no UDP at all when a relay is configured, relay protocol v3 or newer.

use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow};
use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayConfig, RelayMap, RelayMode, RelayProtocolVersion,
    RelayUrl, SecretKey, TransportAddr, Watcher,
    endpoint::{
        ConnectError, ConnectingError, ConnectionError, EndpointHooks, IdleTimeout,
        NetReportConfig, PortmapperConfig, QuicTransportConfig, TransportErrorCode, VarInt,
        presets,
    },
    tls::CaTlsConfig,
};
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::sync::watch;

use crate::state::RelayCfg;

/// A dial gives up after this long.
pub const DIAL_LIMIT: Duration = Duration::from_secs(15);
/// An idle connection sends something this often, so a quiet hour does not
/// drop it.
const KEEP_ALIVE: Duration = Duration::from_secs(5);
/// A connection whose other side has gone silent is closed after this long.
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

/// A relay, ready to be used by an endpoint.
#[derive(Clone)]
pub struct RelaySettings {
    pub url: RelayUrl,
    pub token: String,
    pub ca: Vec<CertificateDer<'static>>,
}

impl std::fmt::Debug for RelaySettings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RelaySettings")
            .field("url", &self.url.to_string())
            .finish_non_exhaustive()
    }
}

impl RelaySettings {
    pub fn from_config(cfg: &RelayCfg) -> Result<Self> {
        cfg.validate()?;
        crate::log::add_secret(&cfg.token);
        Ok(RelaySettings {
            url: cfg
                .url
                .parse()
                .map_err(|_| anyhow!("the relay's address is not a URL"))?,
            token: cfg.token.clone(),
            ca: cfg.ca_certs()?,
        })
    }

    /// Where a dial for `id` goes: through this relay, nowhere else.
    pub fn addr_of(&self, id: EndpointId) -> EndpointAddr {
        EndpointAddr::from_parts(id, [TransportAddr::Relay(self.url.clone())])
    }
}

/// How an endpoint reaches the world.
#[derive(Clone, Debug)]
pub enum Transport {
    /// Through the relay only. Nothing listens on UDP.
    Relay(RelaySettings),
    /// No relay. Listens on one UDP address (a relay being set up).
    DirectListen(SocketAddr),
    /// No relay. Dials out over UDP from any port (the laptop setting up a relay).
    DirectDial,
}

/// The QUIC settings every endpoint uses. `max_streams` is how many streams
/// the other side may have open at once (zero for a device that only calls).
fn transport_config(max_streams: u32) -> QuicTransportConfig {
    QuicTransportConfig::builder()
        .keep_alive_interval(KEEP_ALIVE)
        .max_idle_timeout(Some(IdleTimeout::from(VarInt::from_u32(
            IDLE_TIMEOUT.as_millis() as u32,
        ))))
        .max_concurrent_bidi_streams(VarInt::from_u32(max_streams))
        .max_concurrent_uni_streams(VarInt::from_u32(0))
        .build()
}

/// The relay as the library is told about it: its address and the token.
fn relay_config(relay: &RelaySettings) -> RelayConfig {
    RelayConfig::from(relay.url.clone()).with_auth_token(relay.token.clone())
}

/// Makes an endpoint look at its relay now.
///
/// An endpoint that could not reach its relay lets go of it, and looks for
/// it again only every 20 to 26 seconds. Giving it the relay's settings
/// again, the very same ones, is the library's own way to change relays and
/// makes it look at once. (It does not shorten the wait of a relay
/// connection that is between two tries of its own, which can be 16 seconds
/// and more: nothing the library offers does.)
async fn look_at_relay_now(endpoint: &Endpoint, relay: &RelaySettings) {
    endpoint
        .insert_relay(relay.url.clone(), Arc::new(relay_config(relay)))
        .await;
}

/// Builds and binds an endpoint.
pub async fn bind(
    key: SecretKey,
    transport: &Transport,
    alpns: Vec<Vec<u8>>,
    hooks: Option<impl EndpointHooks + 'static>,
    max_streams: u32,
) -> Result<Endpoint> {
    let mut net_report = NetReportConfig::default();
    // The check asks the relay for a page over plain HTTP on port 80, which
    // a relay set up by Flow does not serve.
    net_report.captive_portal_check = false;

    let mut builder = Endpoint::builder(presets::Minimal)
        .secret_key(key)
        .alpns(alpns)
        .transport_config(transport_config(max_streams))
        .portmapper_config(PortmapperConfig::Disabled)
        .net_report_config(net_report)
        .clear_address_lookup()
        .clear_ip_transports();
    builder = match transport {
        Transport::Relay(relay) => builder
            .relay_mode(RelayMode::Custom(RelayMap::from(relay_config(relay))))
            .ca_tls_config(CaTlsConfig::custom_roots(relay.ca.clone()))
            .min_relay_protocol_version(RelayProtocolVersion::V3),
        Transport::DirectListen(addr) => builder
            .relay_mode(RelayMode::Disabled)
            .bind_addr(*addr)
            .map_err(|e| anyhow!("can't listen on {addr}: {e}"))?,
        Transport::DirectDial => builder
            .relay_mode(RelayMode::Disabled)
            .bind_addr(SocketAddr::from(([0, 0, 0, 0], 0)))
            .map_err(|e| anyhow!("can't open a UDP port: {e}"))?,
    };
    if let Some(hooks) = hooks {
        builder = builder.hooks(hooks);
    }
    builder
        .bind()
        .await
        .map_err(|e| anyhow!("can't start the connection: {e:#}"))
}

/// Hooks for an endpoint that needs none. Lets callers pass `None::<NoHooks>`.
#[derive(Debug)]
pub struct NoHooks;
impl EndpointHooks for NoHooks {}

/// How many callers of a device that only calls are told no in one second;
/// the rest of a flood gets no answer. The same number a machine uses.
const CALLERS_REFUSED_PER_SECOND: u32 = 20;

/// Turns away whoever calls an endpoint that only calls, for as long as this
/// value lives or until the endpoint is closed.
pub struct NoCallers {
    task: tokio::task::JoinHandle<()>,
}

impl Drop for NoCallers {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// An endpoint that offers no protocol still has every connection attempt
/// put in its queue, and an attempt nobody takes out stays there with what
/// it sent. Any device that has the relay's token can make such attempts.
/// This takes each one out the moment it arrives and refuses it before any
/// handshake: the first few in a second with a short answer, the rest with
/// none.
pub fn turn_callers_away(endpoint: &Endpoint) -> NoCallers {
    let endpoint = endpoint.clone();
    let task = tokio::spawn(async move {
        let mut second = Instant::now();
        let mut answered = 0u32;
        while let Some(incoming) = endpoint.accept().await {
            if second.elapsed() >= Duration::from_secs(1) {
                second = Instant::now();
                answered = 0;
            }
            if answered < CALLERS_REFUSED_PER_SECOND {
                answered += 1;
                incoming.refuse();
            } else {
                incoming.ignore();
            }
        }
    });
    NoCallers { task }
}

/// What a device last saw of its relay.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelayState {
    Connected,
    Connecting,
    /// The relay refused this device (its access token is wrong or missing).
    Refused,
    /// The relay's certificate is not signed by the authority this device trusts.
    Untrusted,
    Unreachable,
}

impl RelayState {
    pub fn as_str(self) -> &'static str {
        match self {
            RelayState::Connected => "connected",
            RelayState::Connecting => "connecting",
            RelayState::Refused => "refused",
            RelayState::Untrusted => "untrusted",
            RelayState::Unreachable => "unreachable",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelayHealth {
    pub state: RelayState,
    pub detail: String,
}

impl RelayHealth {
    fn new(state: RelayState, detail: impl Into<String>) -> Self {
        RelayHealth {
            state,
            detail: crate::log::scrub(&detail.into()),
        }
    }
}

/// Follows an endpoint's relay connection and says, in one of five words,
/// how it is doing. Stops when the endpoint is closed, or when the watch
/// itself is dropped.
pub struct RelayWatch {
    rx: watch::Receiver<RelayHealth>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for RelayWatch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl RelayWatch {
    pub fn start(endpoint: &Endpoint, relay: &RelaySettings) -> Self {
        let (tx, rx) = watch::channel(RelayHealth::new(RelayState::Connecting, "starting"));
        let mut watcher = endpoint.home_relay_status();
        let closed = endpoint.closed();
        let relay = relay.clone();
        // This handle lives as long as the task: until the endpoint is
        // closed, or the watch is dropped.
        let endpoint = endpoint.clone();
        let task = tokio::spawn(async move {
            let follow = async {
                let mut last_probe: Option<(Instant, RelayHealth)> = None;
                let mut down_since: Option<Instant> = None;
                let mut last_look: Option<Instant> = None;
                loop {
                    let statuses = watcher.get();
                    let connected = statuses.iter().any(|s| s.is_connected());
                    let health = if connected {
                        down_since = None;
                        last_probe = None;
                        RelayHealth::new(RelayState::Connected, "")
                    } else if let Some(reason) =
                        statuses.iter().find_map(|s| s.auth_denied_reason())
                    {
                        let reason = if reason.is_empty() {
                            "no reason given"
                        } else {
                            reason
                        };
                        RelayHealth::new(
                            RelayState::Refused,
                            format!("the relay refused this device: {reason}"),
                        )
                    } else if statuses.iter().any(|s| s.is_protocol_incompatible()) {
                        RelayHealth::new(
                            RelayState::Unreachable,
                            "the relay and this device have no version of their protocol in common",
                        )
                    } else {
                        // The library does not say when the trouble is the
                        // relay's certificate, and may not report a failure
                        // at all before it has chosen the relay. Find out by
                        // trying the TLS handshake ourselves, with the same
                        // trusted roots: after a moment's grace, then every
                        // few seconds while the relay stays down.
                        let since = *down_since.get_or_insert_with(Instant::now);
                        let error = statuses
                            .iter()
                            .find_map(|s| s.last_error())
                            .map(|e| format!("{e:#}"));
                        let fresh = last_probe
                            .as_ref()
                            .filter(|(at, _)| at.elapsed() < PROBE_EVERY)
                            .map(|(_, health)| health.clone());
                        match fresh {
                            Some(health) => health,
                            None if since.elapsed() < PROBE_GRACE => {
                                RelayHealth::new(RelayState::Connecting, "")
                            }
                            None => {
                                let health = match probe_relay(&relay).await {
                                    Probe::Untrusted(why) => {
                                        RelayHealth::new(RelayState::Untrusted, why)
                                    }
                                    Probe::Unreachable(why) => {
                                        RelayHealth::new(RelayState::Unreachable, why)
                                    }
                                    Probe::Reachable => {
                                        // The relay is there and this
                                        // device is not on it: don't wait
                                        // for the endpoint's next look.
                                        if last_look.is_none_or(|at| at.elapsed() >= LOOK_EVERY) {
                                            last_look = Some(Instant::now());
                                            look_at_relay_now(&endpoint, &relay).await;
                                        }
                                        match error {
                                            Some(error) => RelayHealth::new(
                                                RelayState::Unreachable,
                                                format!(
                                                    "the relay answers, but connecting failed: {error}"
                                                ),
                                            ),
                                            None => RelayHealth::new(RelayState::Connecting, ""),
                                        }
                                    }
                                };
                                last_probe = Some((Instant::now(), health.clone()));
                                health
                            }
                        }
                    };
                    tx.send_if_modified(|current| {
                        if *current == health {
                            false
                        } else {
                            *current = health.clone();
                            true
                        }
                    });
                    if connected {
                        if watcher.updated().await.is_err() {
                            break;
                        }
                    } else {
                        // Look again soon even when the library has nothing
                        // new to say.
                        tokio::select! {
                            changed = watcher.updated() => {
                                if changed.is_err() {
                                    break;
                                }
                            }
                            _ = tokio::time::sleep(PROBE_GRACE) => {}
                        }
                    }
                }
            };
            tokio::select! {
                _ = follow => {}
                _ = closed => {}
            }
        });
        RelayWatch { rx, task }
    }

    pub fn current(&self) -> RelayHealth {
        self.rx.borrow().clone()
    }

    pub fn subscribe(&self) -> watch::Receiver<RelayHealth> {
        self.rx.clone()
    }

    /// Waits until the relay is connected, or says why it is not after
    /// `limit`. A refusal or an untrusted certificate is reported at once:
    /// waiting does not fix either.
    pub async fn wait_online(&self, limit: Duration) -> Result<(), RelayHealth> {
        let mut rx = self.rx.clone();
        let wait = async {
            loop {
                let health = rx.borrow_and_update().clone();
                match health.state {
                    RelayState::Connected => return Ok(()),
                    RelayState::Refused | RelayState::Untrusted => return Err(health),
                    _ => {}
                }
                if rx.changed().await.is_err() {
                    return Err(health);
                }
            }
        };
        match tokio::time::timeout(limit, wait).await {
            Ok(result) => result,
            Err(_) => {
                let health = self.current();
                Err(if health.state == RelayState::Connecting {
                    RelayHealth::new(RelayState::Unreachable, "the relay did not answer in time")
                } else {
                    health
                })
            }
        }
    }
}

/// The result of trying the relay's TLS ourselves.
#[derive(Debug, PartialEq, Eq)]
pub enum Probe {
    Reachable,
    Untrusted(String),
    Unreachable(String),
}

const PROBE_LIMIT: Duration = Duration::from_secs(6);
/// A relay that is down is tried this often.
const PROBE_EVERY: Duration = Duration::from_secs(5);
/// And is given this long before the first try.
const PROBE_GRACE: Duration = Duration::from_secs(1);
/// While the relay answers and this device is not on it, the endpoint is
/// made to look at its relay at most this often.
const LOOK_EVERY: Duration = Duration::from_secs(10);

/// Where a relay URL points: address (or name) and port.
fn relay_host_port(url: &RelayUrl) -> Option<(String, u16)> {
    let host = url
        .host_str()?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let port = url.port_or_known_default()?;
    Some((host, port))
}

/// Connects to the relay and completes a TLS handshake that trusts only the
/// configured certificate authority.
pub async fn probe_relay(relay: &RelaySettings) -> Probe {
    let Some((host, port)) = relay_host_port(&relay.url) else {
        return Probe::Unreachable("the relay's address has no host".into());
    };
    let name = match ServerName::try_from(host.clone()) {
        Ok(name) => name,
        Err(_) => return Probe::Unreachable("the relay's address is not a valid name".into()),
    };
    match tokio::time::timeout(
        PROBE_LIMIT,
        tls_handshake((host.as_str(), port), name, &relay.ca),
    )
    .await
    {
        Ok(Ok(_)) => Probe::Reachable,
        Ok(Err(HandshakeError::Certificate(why))) => Probe::Untrusted(format!(
            "the relay's certificate is not the one this device trusts: {why}"
        )),
        Ok(Err(HandshakeError::Other(why))) => {
            Probe::Unreachable(format!("can't reach the relay at {host}:{port}: {why}"))
        }
        Err(_) => Probe::Unreachable(format!("the relay at {host}:{port} did not answer in time")),
    }
}

#[derive(Debug)]
pub enum HandshakeError {
    /// The server's certificate was not accepted.
    Certificate(String),
    Other(String),
}

/// Completes a TLS handshake with `addr`, trusting only `roots`, checking
/// the certificate against `name`. Returns the server's certificates.
pub async fn tls_handshake(
    addr: impl tokio::net::ToSocketAddrs,
    name: ServerName<'static>,
    roots: &[CertificateDer<'static>],
) -> Result<Vec<CertificateDer<'static>>, HandshakeError> {
    let config = CaTlsConfig::custom_roots(roots.iter().cloned())
        .client_config(iroh::tls::default_provider())
        .map_err(|e| HandshakeError::Other(e.to_string()))?;
    let tcp = tokio::net::TcpStream::connect(addr)
        .await
        .map_err(|e| HandshakeError::Other(e.to_string()))?;
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    match connector.connect(name, tcp).await {
        Ok(stream) => {
            let (_, session) = stream.get_ref();
            Ok(session
                .peer_certificates()
                .map(|certs| certs.iter().map(|c| c.clone().into_owned()).collect())
                .unwrap_or_default())
        }
        Err(e) => {
            let certificate = e
                .get_ref()
                .and_then(|inner| inner.downcast_ref::<rustls::Error>())
                .is_some_and(|tls| {
                    matches!(
                        tls,
                        rustls::Error::InvalidCertificate(_)
                            | rustls::Error::NoCertificatesPresented
                    )
                });
            if certificate {
                Err(HandshakeError::Certificate(e.to_string()))
            } else {
                Err(HandshakeError::Other(e.to_string()))
            }
        }
    }
}

/// Why a dial did not give a connection.
#[derive(Debug, thiserror::Error)]
pub enum DialError {
    /// The other side turned the connection down before any handshake.
    /// A machine does that to a device that is not on its list.
    #[error("the connection was refused")]
    Refused,
    #[error("{0}")]
    Failed(String),
}

/// True when the other side answered a connection attempt with QUIC's
/// "connection refused" instead of a handshake.
fn is_refusal(e: &ConnectError) -> bool {
    let closed = match e {
        ConnectError::Connecting {
            source: ConnectingError::ConnectionError { source, .. },
            ..
        } => source,
        ConnectError::Connection { source, .. } => source,
        _ => return false,
    };
    matches!(
        closed,
        ConnectionError::ConnectionClosed(close)
            if close.error_code == TransportErrorCode::CONNECTION_REFUSED
    )
}

/// Dials `addr` and checks that whoever answered is the device asked for.
pub async fn dial(
    endpoint: &Endpoint,
    addr: EndpointAddr,
    alpn: &[u8],
    limit: Duration,
) -> Result<iroh::endpoint::Connection, DialError> {
    let want = addr.id;
    let conn = tokio::time::timeout(limit, endpoint.connect(addr, alpn))
        .await
        .map_err(|_| DialError::Failed(format!("no answer after {} seconds", limit.as_secs())))?
        .map_err(|e| {
            if is_refusal(&e) {
                DialError::Refused
            } else {
                DialError::Failed(format!("{e:#}"))
            }
        })?;
    if conn.remote_id() != want {
        conn.close(
            crate::wire::close_code(crate::wire::CLOSE_NOT_ALLOWED),
            b"wrong device",
        );
        return Err(DialError::Failed(
            "the device that answered is not the one that was asked for".into(),
        ));
    }
    Ok(conn)
}

/// The close code the other side gave, when it closed the connection itself.
pub fn peer_close_code(err: &ConnectionError) -> Option<(u64, String)> {
    match err {
        ConnectionError::ApplicationClosed(close) => Some((
            close.error_code.into_inner(),
            String::from_utf8_lossy(&close.reason).into_owned(),
        )),
        _ => None,
    }
}

/// An IPv4 address and port as a direct dial target for `id`.
pub fn direct_addr(id: EndpointId, ip: IpAddr, port: u16) -> EndpointAddr {
    EndpointAddr::from_parts(id, [TransportAddr::Ip(SocketAddr::new(ip, port))])
}

/// Closes an endpoint, waiting a bounded time for the other sides to hear.
pub async fn close(endpoint: &Endpoint) {
    let _ = tokio::time::timeout(Duration::from_secs(3), endpoint.close()).await;
}

/// The context every bind error gets.
pub fn bind_context<T>(result: Result<T>, what: &str) -> Result<T> {
    result.with_context(|| what.to_string())
}
