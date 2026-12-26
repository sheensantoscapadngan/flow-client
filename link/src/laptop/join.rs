//! Joining, on the laptop: one pasted line adds a machine.
//!
//! The laptop makes a one-time code and keeps dialling the identity derived
//! from it. When a machine answers under that identity it says who it is;
//! the person sees five words on both sides and says yes or no; on yes the
//! laptop signs a list that names the machine and hands it over. Nothing on
//! the laptop's disk names the machine until it has reported that it is
//! installed and running; until then the laptop only remembers, in
//! `untold.json`, that a machine was sent a list, so that one whose join
//! does not finish is told a later list without it.

use std::{
    collections::BTreeMap,
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex},
    time::Duration,
};

use base64::{
    Engine, engine::general_purpose::STANDARD as B64,
    engine::general_purpose::URL_SAFE_NO_PAD as B64URL,
};
use iroh::{
    Endpoint, EndpointAddr, EndpointId,
    endpoint::{Connection, SendStream},
};
use serde_json::{Value, json};
use tokio::{sync::mpsc, time::Instant};

use super::{Core, Net, OpError, relay_url};
use crate::{
    ca::Ca,
    info, keys,
    list::{self, Device, Kind},
    net::{self, NoHooks, Probe, RelaySettings, Transport},
    state::RelayCfg,
    ticket::{self, Meet, Ticket},
    validate::{self, display_text},
    wire::{self, Download, JoinDecision, JoinHello, JoinOpen, JoinResult, LineReader, RelayGrant},
};

const WAITING: &str = "waiting";
const CANDIDATE: &str = "candidate";
const SIGNING: &str = "signing";
const INSTALLING: &str = "installing";
const JOINED: &str = "joined";
const FAILED: &str = "failed";
const EXPIRED: &str = "expired";
const CANCELLED: &str = "cancelled";

/// One dial of a joining machine gives up after this long; the next one has
/// started by then.
const ATTEMPT_LIMIT: Duration = Duration::from_secs(6);
/// How long a machine may take to say who it is.
const HELLO_LIMIT: Duration = Duration::from_secs(15);
/// How long a machine may take to install.
const INSTALL_LIMIT: Duration = Duration::from_secs(420);
/// How long a new relay's outcome may take to arrive once it is connected.
const RESULT_LIMIT: Duration = Duration::from_secs(30);
/// How much longer than a dial the first list for a new machine may take.
const FIRST_PUSH_EXTRA: Duration = Duration::from_secs(12);

fn terminal(state: &str) -> bool {
    matches!(state, JOINED | FAILED | EXPIRED | CANCELLED)
}

#[derive(Clone)]
struct Candidate {
    id: EndpointId,
    hostname: String,
    os: String,
    arch: String,
    user: String,
    version: String,
    phrase: String,
    name: String,
    /// The relay's TLS public key, when the machine is becoming the relay.
    tls_spki: Option<Vec<u8>>,
}

#[derive(Clone)]
struct View {
    state: &'static str,
    candidate: Option<Candidate>,
    host: Option<String>,
    error: Option<String>,
    code: Option<&'static str>,
    expires: u64,
}

struct Shared {
    view: Mutex<View>,
}

impl Shared {
    fn view(&self) -> Option<View> {
        self.view.lock().ok().map(|v| v.clone())
    }

    fn set(&self, change: impl FnOnce(&mut View)) {
        if let Ok(mut view) = self.view.lock() {
            change(&mut view);
        }
    }

    /// Ends the session, unless it has ended already.
    fn end(&self, end: End) {
        self.set(|view| {
            if !terminal(view.state) {
                view.state = end.state;
                view.error = Some(end.error);
                view.code = end.code;
            }
        });
    }
}

enum Cmd {
    Confirm {
        host: String,
        ssh_keys: Vec<String>,
        download: Option<BTreeMap<String, Download>>,
    },
    Cancel,
}

struct Session {
    shared: Arc<Shared>,
    tx: mpsc::Sender<Cmd>,
    task: tokio::task::AbortHandle,
}

/// The one join that can be open at a time.
#[derive(Default)]
pub(crate) struct Joins {
    current: Mutex<Option<Session>>,
}

/// How a session ended, when it did not end with a machine joined.
struct End {
    state: &'static str,
    error: String,
    code: Option<&'static str>,
}

impl End {
    fn failed(words: impl Into<String>) -> Self {
        End {
            state: FAILED,
            error: crate::log::scrub(&words.into()),
            code: None,
        }
    }

    fn coded(code: &'static str, words: impl Into<String>) -> Self {
        End {
            state: FAILED,
            error: crate::log::scrub(&words.into()),
            code: Some(code),
        }
    }

    fn cancelled() -> Self {
        End {
            state: CANCELLED,
            error: "cancelled".into(),
            code: None,
        }
    }

    fn expired() -> Self {
        End {
            state: EXPIRED,
            error: "the line was not used in time".into(),
            code: None,
        }
    }

    /// Signing that did not happen. The person saying no at the prompt is
    /// its own outcome, not a failure.
    fn from_op(e: OpError) -> Self {
        match e.code {
            Some("cancelled") => End {
                state: CANCELLED,
                error: e.words,
                code: Some("sign-cancelled"),
            },
            Some("unavailable") => End::coded("sign-unavailable", e.words),
            Some("busy") => End::coded("busy", e.words),
            _ => End::coded("sign-failed", e.words),
        }
    }
}

enum Mode {
    Machine,
    Relay {
        addr: Ipv4Addr,
        download: Option<BTreeMap<String, Download>>,
    },
}

fn check_download(download: &Option<BTreeMap<String, Download>>) -> Result<(), OpError> {
    let Some(map) = download else { return Ok(()) };
    for (arch, d) in map {
        if !matches!(arch.as_str(), "x86_64" | "aarch64")
            || !validate::is_https_url(&d.url)
            || !validate::is_sha256_hex(&d.sha256)
        {
            return Err(OpError::new("the relay program's download is not valid"));
        }
    }
    Ok(())
}

impl Joins {
    /// `join-state`.
    pub fn state(&self) -> Value {
        let view = self
            .current
            .lock()
            .ok()
            .and_then(|c| c.as_ref().and_then(|s| s.shared.view()));
        let Some(view) = view else {
            return json!({"ok": true, "state": "none"});
        };
        let mut out = json!({"ok": true, "state": view.state, "expires": view.expires});
        if let Some(map) = out.as_object_mut() {
            if let Some(c) = &view.candidate {
                map.insert(
                    "candidate".into(),
                    json!({
                        "id": c.id.to_string(),
                        "hostname": c.hostname,
                        "os": c.os,
                        "arch": c.arch,
                        "user": c.user,
                        "version": c.version,
                        "phrase": c.phrase,
                        "name": c.name,
                    }),
                );
            }
            if let Some(host) = &view.host {
                map.insert("host".into(), json!(host));
            }
            if let Some(error) = &view.error {
                map.insert("error".into(), json!(error));
            }
            if let Some(code) = view.code {
                map.insert("code".into(), json!(code));
            }
        }
        out
    }

    /// `join-cancel`. A candidate that is waiting is told `declined`.
    pub fn cancel(&self) -> Result<(), OpError> {
        let Ok(current) = self.current.lock() else {
            return Ok(());
        };
        let Some(session) = current.as_ref() else {
            return Ok(());
        };
        let Ok(mut view) = session.shared.view.lock() else {
            return Ok(());
        };
        match view.state {
            WAITING | CANDIDATE => {
                view.state = CANCELLED;
                view.error = Some("cancelled".into());
                let _ = session.tx.try_send(Cmd::Cancel);
                Ok(())
            }
            SIGNING | INSTALLING => Err(OpError::coded(
                "too-late",
                "the machine is already being added",
            )),
            _ => Ok(()),
        }
    }

    /// Ends whatever is open, for a connector that is stopping.
    pub fn shutdown(&self) {
        if let Ok(mut current) = self.current.lock()
            && let Some(session) = current.take()
        {
            session.shared.end(End::cancelled());
            session.task.abort();
        }
    }
}

/// `join-open`: makes the one-time code and starts dialling. Opening a join
/// cancels the one before it.
pub(crate) async fn open(
    core: &Arc<Core>,
    mode: Option<&str>,
    addr: Option<&str>,
    download: Option<BTreeMap<String, Download>>,
) -> Result<(String, u64), OpError> {
    check_download(&download)?;
    let book = core.book();
    let (mode, meet) = match mode {
        Some("machine") => {
            let cfg = book
                .config
                .relay
                .as_ref()
                .ok_or_else(|| OpError::coded("no-relay", "set up the relay first"))?;
            if core.net().is_none() {
                return Err(OpError::coded("no-relay", "set up the relay first"));
            }
            let ca = cfg
                .ca_certs()
                .ok()
                .and_then(|certs| certs.into_iter().next())
                .ok_or_else(|| OpError::new("the relay's certificate authority is not readable"))?;
            (
                Mode::Machine,
                Meet::Machine {
                    relay_url: cfg.url.clone(),
                    relay_token: cfg.token.clone(),
                    relay_ca: ca.as_ref().to_vec(),
                },
            )
        }
        Some("relay") => {
            let addr = addr.and_then(validate::parse_relay_addr).ok_or_else(|| {
                OpError::coded(
                    "bad-address",
                    "the relay's address must be an IPv4 address, like 203.0.113.5",
                )
            })?;
            // A relay at another address would cut off every machine that
            // uses the one that is set up.
            if let Some(cfg) = &book.config.relay
                && cfg.url != relay_url(addr, core.opts.relay_port)
            {
                return Err(OpError::coded(
                    "relay-exists",
                    "a relay is already set up at another address; turn remote access off first",
                ));
            }
            (
                Mode::Relay { addr, download },
                Meet::Relay {
                    addr,
                    port: core.opts.join_port,
                },
            )
        }
        _ => return Err(OpError::new("mode must be machine or relay")),
    };
    let code = keys::random_32().map_err(|e| OpError::new(format!("{e:#}")))?;
    let expires = crate::now_unix() + core.opts.join_lifetime.as_secs();
    let ticket = Ticket {
        meet,
        code,
        laptop: core.id,
        root: core.root.public().clone(),
        expires,
    };
    let text = ticket
        .encode()
        .map_err(|e| OpError::new(format!("{e:#}")))?;
    crate::log::add_secret(&text);

    let Ok(mut current) = core.joins.current.lock() else {
        return Err(OpError::new("joining is not available"));
    };
    if let Some(old) = current.as_ref() {
        if old
            .shared
            .view()
            .is_some_and(|v| matches!(v.state, SIGNING | INSTALLING))
        {
            return Err(OpError::coded("busy", "a machine is being added right now"));
        }
        old.shared.end(End::cancelled());
        let _ = old.tx.try_send(Cmd::Cancel);
    }
    let shared = Arc::new(Shared {
        view: Mutex::new(View {
            state: WAITING,
            candidate: None,
            host: None,
            error: None,
            code: None,
            expires,
        }),
    });
    let (tx, rx) = mpsc::channel(4);
    let task = tokio::spawn(session(core.clone(), ticket, mode, shared.clone(), rx));
    *current = Some(Session {
        shared,
        tx,
        task: task.abort_handle(),
    });
    info!(
        "a join was opened; it can be used until {}",
        crate::log::timestamp(expires)
    );
    Ok((text, expires))
}

/// `join-confirm`: the person said yes. Answers at once; the rest shows in
/// `join-state`.
pub(crate) fn confirm(
    core: &Arc<Core>,
    host: &str,
    ssh_keys: Option<Vec<String>>,
    download: Option<BTreeMap<String, Download>>,
) -> Result<(), OpError> {
    check_download(&download)?;
    if !validate::is_host(host) {
        return Err(OpError::coded(
            "bad-host",
            "this is not a usable name for a machine",
        ));
    }
    let ssh_keys = match ssh_keys {
        Some(keys) => {
            if keys.len() > 20 || !keys.iter().all(|k| validate::is_ssh_key(k)) {
                return Err(OpError::new("an ssh key is not valid"));
            }
            keys
        }
        None => core.default_ssh_keys(),
    };
    let Ok(current) = core.joins.current.lock() else {
        return Err(OpError::new("joining is not available"));
    };
    let Some(session) = current.as_ref() else {
        return Err(OpError::coded(
            "no-candidate",
            "no machine is waiting to be confirmed",
        ));
    };
    let Ok(mut view) = session.shared.view.lock() else {
        return Err(OpError::new("joining is not available"));
    };
    let Some(candidate) = view.candidate.as_ref().filter(|_| view.state == CANDIDATE) else {
        return Err(OpError::coded(
            "no-candidate",
            "no machine is waiting to be confirmed",
        ));
    };
    let book = core.book();
    if book
        .hosts
        .iter()
        .any(|(name, h)| name.eq_ignore_ascii_case(host) && h.id != candidate.id)
    {
        return Err(OpError::coded(
            "host-taken",
            "this name already belongs to another machine",
        ));
    }
    session
        .tx
        .try_send(Cmd::Confirm {
            host: host.to_string(),
            ssh_keys,
            download,
        })
        .map_err(|_| OpError::new("joining is not available"))?;
    view.state = SIGNING;
    view.host = Some(host.to_string());
    Ok(())
}

async fn session(
    core: Arc<Core>,
    ticket: Ticket,
    mode: Mode,
    shared: Arc<Shared>,
    mut rx: mpsc::Receiver<Cmd>,
) {
    match drive(&core, &ticket, &mode, &shared, &mut rx).await {
        Ok(host) => {
            info!("a machine joined as {}", display_text(&host, 200));
            shared.set(|view| {
                view.state = JOINED;
                view.host = Some(host);
                view.error = None;
                view.code = None;
            });
        }
        Err(end) => {
            info!("the join ended: {} ({})", end.state, end.error);
            shared.end(end);
        }
    }
}

async fn drive(
    core: &Arc<Core>,
    ticket: &Ticket,
    mode: &Mode,
    shared: &Shared,
    rx: &mut mpsc::Receiver<Cmd>,
) -> Result<String, End> {
    let join_id = ticket.join_identity().public();
    let deadline =
        Instant::now() + Duration::from_secs(ticket.expires.saturating_sub(crate::now_unix()));
    match mode {
        Mode::Machine => {
            let net = core
                .net()
                .ok_or_else(|| End::coded("no-relay", "no relay is set up"))?;
            let addr = net.relay.addr_of(join_id);
            exchange(
                core,
                ticket,
                mode,
                shared,
                rx,
                &net.endpoint,
                addr,
                deadline,
            )
            .await
        }
        Mode::Relay { addr, .. } => {
            // The machine that becomes the relay can't be reached through a
            // relay yet. This endpoint exists for this one join only.
            let temp = net::bind(
                core.key.clone(),
                &Transport::DirectDial,
                Vec::new(),
                None::<NoHooks>,
                0,
            )
            .await
            .map_err(|e| End::failed(format!("{e:#}")))?;
            let target = net::direct_addr(join_id, IpAddr::V4(*addr), core.opts.join_port);
            let result = exchange(core, ticket, mode, shared, rx, &temp, target, deadline).await;
            net::close(&temp).await;
            result
        }
    }
}

/// Dials `addr` again and again until it answers. Each dial is given longer
/// than the gap between dials, so a slow answer is not thrown away.
async fn dial_join(
    endpoint: &Endpoint,
    addr: EndpointAddr,
    every: Duration,
    deadline: Instant,
    mut rx: Option<&mut mpsc::Receiver<Cmd>>,
) -> Result<Connection, End> {
    let mut attempts = tokio::task::JoinSet::new();
    let mut tick = tokio::time::interval(every);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = tick.tick() => {
                if attempts.len() < 4 {
                    let endpoint = endpoint.clone();
                    let addr = addr.clone();
                    attempts.spawn(async move { net::dial(&endpoint, addr, wire::ALPN_JOIN, ATTEMPT_LIMIT).await });
                }
            }
            Some(done) = attempts.join_next(), if !attempts.is_empty() => {
                if let Ok(Ok(conn)) = done {
                    attempts.abort_all();
                    return Ok(conn);
                }
            }
            _ = tokio::time::sleep_until(deadline) => return Err(End::expired()),
            cmd = next_cmd(&mut rx) => {
                if !matches!(cmd, Some(Cmd::Confirm { .. })) {
                    return Err(End::cancelled());
                }
            }
        }
    }
}

/// The next command, or never when nobody can send one.
async fn next_cmd(rx: &mut Option<&mut mpsc::Receiver<Cmd>>) -> Option<Cmd> {
    match rx {
        Some(rx) => rx.recv().await,
        None => std::future::pending().await,
    }
}

/// Tells a waiting machine no, and gives the answer a moment to arrive.
async fn decline(send: &mut SendStream, conn: &Connection) {
    let _ = wire::write_json(
        send,
        &JoinDecision {
            ok: false,
            error: Some("declined".into()),
            ..Default::default()
        },
    )
    .await;
    let _ = send.finish();
    let _ = tokio::time::timeout(Duration::from_secs(2), send.stopped()).await;
    conn.close(wire::close_code(wire::CLOSE_DONE), b"declined");
}

/// What the machine said about itself, checked. Nothing in it is trusted
/// beyond being shown to the person, except the device id, which the list
/// will name, and the TLS key, which the certificate will be for.
fn check_hello(
    core: &Core,
    ticket: &Ticket,
    mode: &Mode,
    hello: &JoinHello,
) -> Result<Candidate, End> {
    let bad = || End::failed("the machine sent something this version does not understand");
    if hello.v != 1 {
        return Err(bad());
    }
    let id = keys::parse_device_id(&hello.id).ok_or_else(bad)?;
    if id == core.id || id == ticket.join_identity().public() {
        return Err(bad());
    }
    let book = core.book();
    if book
        .list
        .list
        .device(&id)
        .is_some_and(|d| !d.kind.may_answer())
    {
        return Err(End::failed(
            "this device is already on the list as something other than a machine",
        ));
    }
    if !matches!(hello.arch.as_str(), "x86_64" | "aarch64") || !validate::is_user_name(&hello.user)
    {
        return Err(bad());
    }
    let tls_spki = match mode {
        Mode::Machine => None,
        Mode::Relay { .. } => {
            let text = hello.tls_pub.as_deref().ok_or_else(bad)?;
            let der = B64.decode(text.as_bytes()).map_err(|_| bad())?;
            if der.is_empty() || der.len() > 1024 {
                return Err(bad());
            }
            Some(der)
        }
    };
    // A machine that joins again keeps the name it has.
    let known = book
        .hosts
        .iter()
        .find(|(_, h)| h.id == id)
        .map(|(name, _)| name.rsplit('@').next().unwrap_or(name).to_string());
    let name = known.unwrap_or_else(|| {
        validate::suggested_name(&hello.hostname, &|name| {
            book.hosts.keys().any(|host| {
                host.eq_ignore_ascii_case(name)
                    || host
                        .rsplit('@')
                        .next()
                        .is_some_and(|n| n.eq_ignore_ascii_case(name))
            })
        })
    });
    Ok(Candidate {
        id,
        hostname: display_text(&hello.hostname, 64),
        os: display_text(&hello.os, 80),
        arch: hello.arch.clone(),
        user: hello.user.clone(),
        version: display_text(&hello.version, 40),
        phrase: ticket::phrase(&ticket.code, &ticket.laptop, &id),
        name,
        tls_spki,
    })
}

fn random_token() -> Result<String, End> {
    let bytes = keys::random_32().map_err(|e| End::failed(format!("{e:#}")))?;
    let token = B64URL.encode(bytes);
    crate::log::add_secret(&token);
    Ok(token)
}

#[allow(clippy::too_many_arguments)]
async fn exchange(
    core: &Arc<Core>,
    ticket: &Ticket,
    mode: &Mode,
    shared: &Shared,
    rx: &mut mpsc::Receiver<Cmd>,
    endpoint: &Endpoint,
    addr: EndpointAddr,
    deadline: Instant,
) -> Result<String, End> {
    let join_id = addr.id;
    let conn = dial_join(endpoint, addr, core.opts.join_retry, deadline, Some(rx)).await?;
    let gone = || End::failed("the machine went away before it was confirmed");

    // 1 and 2: hello.
    let (mut send, recv) = conn.open_bi().await.map_err(|_| gone())?;
    wire::write_json(
        &mut send,
        &JoinOpen {
            v: 1,
            resume: false,
        },
    )
    .await
    .map_err(|_| gone())?;
    let mut reader = LineReader::new(recv);
    let line = reader
        .read_line_within(wire::JOIN_LINE_MAX, HELLO_LIMIT)
        .await
        .map_err(|_| gone())?;
    let hello: JoinHello = serde_json::from_slice(&line)
        .map_err(|_| End::failed("the machine sent something this version does not understand"))?;
    let candidate = match check_hello(core, ticket, mode, &hello) {
        Ok(candidate) => candidate,
        Err(end) => {
            decline(&mut send, &conn).await;
            return Err(end);
        }
    };
    info!("a machine answered the join: {}", candidate.id);

    // 3: the person looks at the words.
    shared.set(|view| {
        if view.state == WAITING {
            view.state = CANDIDATE;
            view.candidate = Some(candidate.clone());
        }
    });
    let (host, ssh_keys, confirm_download) = tokio::select! {
        cmd = rx.recv() => match cmd {
            Some(Cmd::Confirm { host, ssh_keys, download }) => (host, ssh_keys, download),
            Some(Cmd::Cancel) | None => {
                decline(&mut send, &conn).await;
                return Err(End::cancelled());
            }
        },
        _ = tokio::time::sleep_until(deadline) => {
            decline(&mut send, &conn).await;
            return Err(End::expired());
        }
        _ = conn.closed() => return Err(gone()),
    };

    // 4: sign a list that names the machine. From here until the last file
    // is written nothing else may change the list.
    let guard = match core.changing().await {
        Ok(guard) => guard,
        Err(e) => {
            decline(&mut send, &conn).await;
            return Err(End::from_op(e));
        }
    };
    let book = core.book();
    if book
        .hosts
        .iter()
        .any(|(name, h)| name.eq_ignore_ascii_case(&host) && h.id != candidate.id)
    {
        decline(&mut send, &conn).await;
        return Err(End::coded(
            "host-taken",
            "this name already belongs to another machine",
        ));
    }
    let kind = match mode {
        Mode::Machine => Kind::Machine,
        Mode::Relay { .. } => Kind::Relay,
    };
    // There is one relay: a machine that becomes it replaces the one before.
    let mut devices: Vec<Device> = book
        .list
        .list
        .devices
        .iter()
        .filter(|d| d.id != candidate.id && !(kind == Kind::Relay && d.kind == Kind::Relay))
        .cloned()
        .collect();
    devices.push(Device {
        id: candidate.id,
        kind,
        name: list::list_name(&host),
    });

    let relay = match mode {
        Mode::Machine => None,
        Mode::Relay { addr, download } => {
            let prepared = (|| -> Result<(RelayGrant, RelayCfg), End> {
                let arch_download = confirm_download
                    .as_ref()
                    .or(download.as_ref())
                    .and_then(|map| map.get(&candidate.arch))
                    .cloned()
                    .ok_or_else(|| {
                        End::failed("no relay program was given for this kind of machine")
                    })?;
                let spki = candidate
                    .tls_spki
                    .as_deref()
                    .ok_or_else(|| End::failed("the machine sent no TLS key"))?;
                let ca = Ca::load_or_create(&core.dir.ca_key(), &core.dir.ca_pem())
                    .map_err(|e| End::failed(format!("{e:#}")))?;
                // The certificate is for the address the person typed here.
                let leaf = ca
                    .issue_relay_cert(spki, *addr)
                    .map_err(|e| End::failed(format!("{e:#}")))?;
                let url = relay_url(*addr, core.opts.relay_port);
                let token = match &book.config.relay {
                    Some(cfg) if cfg.url == url => cfg.token.clone(),
                    _ => random_token()?,
                };
                let cfg = RelayCfg {
                    url,
                    token: token.clone(),
                    ca: ca.pem().to_string(),
                };
                let grant = RelayGrant {
                    token,
                    ca: ca.pem().to_string(),
                    cert: format!("{leaf}{}", ca.pem()),
                    download: arch_download,
                };
                Ok((grant, cfg))
            })();
            match prepared {
                Ok(prepared) => Some(prepared),
                Err(end) => {
                    decline(&mut send, &conn).await;
                    return Err(end);
                }
            }
        }
    };

    let (verified, serials) = match core.sign_next(&book, devices).await {
        Ok(signed) => signed,
        Err(e) => {
            decline(&mut send, &conn).await;
            return Err(End::from_op(e));
        }
    };
    let envelope: Value = serde_json::from_str(&verified.envelope)
        .map_err(|_| End::failed("the signed list is not readable"))?;
    let decision = JoinDecision {
        ok: true,
        error: None,
        host: Some(host.clone()),
        envelope: Some(envelope),
        ssh_keys,
        relay: relay.as_ref().map(|(grant, _)| grant.clone()),
    };
    // From the moment this list leaves, the machine may install itself and
    // let this laptop in, while nothing here names it until it has said
    // that it runs. If the join ends before that (the connection is lost,
    // the machine reports a failure after it began, this connector stops),
    // it would stay linked with nobody to tell it otherwise. So it is
    // remembered before the list is sent, and forgotten when it is on the
    // list in force. A machine that is on that list already needs no such
    // thing: the next list reaches it like any other.
    if book.list.list.device(&candidate.id).is_none() {
        core.expect_join(&host, candidate.id, verified.list.serial);
    }
    wire::write_json(&mut send, &decision)
        .await
        .map_err(|_| gone())?;
    shared.set(|view| view.state = INSTALLING);

    // 5: the machine installs and says how it went.
    let lost = || {
        End::coded(
            "connection-lost",
            "the connection to the machine was lost while it was installing",
        )
    };
    let line = reader
        .read_line_within(wire::JOIN_LINE_MAX, INSTALL_LIMIT)
        .await
        .map_err(|_| lost())?;
    let result: JoinResult = serde_json::from_slice(&line).map_err(|_| lost())?;
    if !result.ok {
        conn.close(wire::close_code(wire::CLOSE_DONE), b"");
        return Err(End::coded(
            "machine-failed",
            display_text(
                result
                    .error
                    .as_deref()
                    .unwrap_or("the machine could not be set up"),
                500,
            ),
        ));
    }

    // 6: only now does anything change on this laptop.
    match relay {
        None => {
            if result.continues {
                return Err(End::failed(
                    "the machine sent something this version does not understand",
                ));
            }
            core.commit_join(&book, verified, serials, &host, candidate.id, None)
                .await
                .map_err(|e| {
                    End::failed(format!(
                        "the machine is set up, but this laptop could not save it: {e:#}"
                    ))
                })?;
            conn.close(wire::close_code(wire::CLOSE_DONE), b"done");
        }
        Some((_, cfg)) => {
            if !result.continues {
                return Err(End::failed(
                    "the machine sent something this version does not understand",
                ));
            }
            // The machine lets go of its UDP port, starts the relay and its
            // own connector, and gives the outcome through the new relay.
            conn.close(wire::close_code(wire::CLOSE_DONE), b"continues");
            let deadline = Instant::now() + core.opts.resume_limit;
            let (net, restore) = match core.net() {
                Some(net) if net.cfg == cfg => (net, None),
                existing => {
                    let restore = existing.as_ref().map(|old| old.cfg.clone());
                    if let Some(old) = existing {
                        core.set_net(None);
                        old.close().await;
                    }
                    // Not before the relay answers. A connection that is
                    // opened while there is no relay yet finds none, and
                    // does not look again for a good while: the laptop
                    // would have a relay it is not on.
                    let opened = match relay_answers(&cfg, core.opts.join_retry, deadline).await {
                        Ok(()) => Net::open(core.key.clone(), &cfg, core.opts.dial_limit)
                            .await
                            .map_err(|e| End::failed(format!("{e:#}"))),
                        Err(end) => Err(end),
                    };
                    match opened {
                        Ok(net) => (net, Some(restore)),
                        Err(end) => {
                            if let Some(old) = restore
                                && let Ok(old) =
                                    Net::open(core.key.clone(), &old, core.opts.dial_limit).await
                            {
                                core.set_net(Some(old));
                            }
                            return Err(end);
                        }
                    }
                }
            };
            let outcome = resume(core, &net, join_id, deadline).await;
            let outcome = match outcome {
                Ok(()) => core
                    .commit_join(
                        &book,
                        verified,
                        serials,
                        &host,
                        candidate.id,
                        Some((cfg, net.clone())),
                    )
                    .await
                    .map_err(|e| {
                        End::failed(format!(
                            "the relay is set up, but this laptop could not save it: {e:#}"
                        ))
                    }),
                Err(end) => Err(end),
            };
            if let Err(end) = outcome {
                if let Some(restore) = restore {
                    // The endpoint was made for this join: take it down, and
                    // put back the one that was there.
                    net.close().await;
                    if let Some(old) = restore
                        && let Ok(old) =
                            Net::open(core.key.clone(), &old, core.opts.dial_limit).await
                    {
                        core.set_net(Some(old));
                    }
                }
                return Err(end);
            }
        }
    }
    drop(guard);

    // The new machine is told the list it is on before the join is called
    // done, so what `status` says about it in the next moment is what just
    // happened: it answered, through the relay, and has this list.
    if let Some(net) = core.net() {
        let book = core.book();
        let told = tokio::time::timeout(
            core.opts.dial_limit + FIRST_PUSH_EXTRA,
            net.conns.push(candidate.id, &book.list),
        )
        .await;
        if !matches!(told, Ok(Ok(ref reply)) if reply.ok) {
            info!(
                "{} joined, but has not answered through the relay yet",
                display_text(&host, 200)
            );
        }
        // Removed again in this very moment: no connection to it is kept.
        core.forget_unlisted(&net, [candidate.id]);
    }

    // The list changed: every machine is told.
    let core = core.clone();
    tokio::spawn(async move {
        let book = core.book();
        let pending = core.push_all(&book, None).await;
        if !pending.is_empty() {
            info!(
                "{} machine(s) have not been told about list {} yet",
                pending.len(),
                book.list.list.serial
            );
        }
        // And a device that waited for a list with a higher serial.
        core.tell_untold();
    });
    Ok(host)
}

/// Waits until the relay that is being set up completes a TLS handshake
/// with the certificate this laptop made for it.
async fn relay_answers(cfg: &RelayCfg, every: Duration, deadline: Instant) -> Result<(), End> {
    let settings = RelaySettings::from_config(cfg).map_err(|e| End::failed(format!("{e:#}")))?;
    let mut why = "it did not answer".to_string();
    loop {
        match tokio::time::timeout_at(deadline, net::probe_relay(&settings)).await {
            Ok(Probe::Reachable) => return Ok(()),
            Ok(Probe::Untrusted(words) | Probe::Unreachable(words)) => why = words,
            Err(_) => {}
        }
        if Instant::now() + every >= deadline {
            return Err(End::coded(
                "relay-down",
                format!("the relay did not come up: {}", display_text(&why, 300)),
            ));
        }
        tokio::time::sleep(every).await;
    }
}

/// The second half of setting up a relay: wait for it to answer, find the
/// machine through it, and read how the installation went.
async fn resume(core: &Core, net: &Net, join_id: EndpointId, deadline: Instant) -> Result<(), End> {
    let down = |net: &Net| {
        let health = net.watch.current();
        let detail = if health.detail.is_empty() {
            "it did not answer".to_string()
        } else {
            health.detail
        };
        End::coded("relay-down", format!("the relay did not come up: {detail}"))
    };
    let conn = match dial_join(
        &net.endpoint,
        net.relay.addr_of(join_id),
        core.opts.join_retry,
        deadline,
        None,
    )
    .await
    {
        Ok(conn) => conn,
        Err(_) => return Err(down(net)),
    };
    let lost = || {
        End::coded(
            "connection-lost",
            "the relay is up, but the machine did not say how its set-up went",
        )
    };
    let work = async {
        let (mut send, recv) = conn.open_bi().await.map_err(|_| lost())?;
        wire::write_json(&mut send, &JoinOpen { v: 1, resume: true })
            .await
            .map_err(|_| lost())?;
        let mut reader = LineReader::new(recv);
        let line = reader
            .read_line(wire::JOIN_LINE_MAX)
            .await
            .map_err(|_| lost())?;
        serde_json::from_slice::<JoinResult>(&line).map_err(|_| lost())
    };
    let result = tokio::time::timeout(RESULT_LIMIT, work)
        .await
        .map_err(|_| lost())??;
    conn.close(wire::close_code(wire::CLOSE_DONE), b"done");
    if result.ok && !result.continues {
        Ok(())
    } else {
        Err(End::coded(
            "machine-failed",
            display_text(
                result
                    .error
                    .as_deref()
                    .unwrap_or("the relay could not be set up"),
                500,
            ),
        ))
    }
}
