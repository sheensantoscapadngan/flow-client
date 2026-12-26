//! What the integration tests share: a relay that runs inside the test, a
//! stand-in for a machine's SSH server, a `System` that keeps its files
//! under a temporary folder, and helpers to set up and talk to a laptop.
//!
//! Everything listens on ports the operating system picks. Nothing leaves
//! this computer. All names and addresses are invented.
//!
//! The test system knows no command that starts or enables an SSH server:
//! a join that ran one would fail on "does not know this command".

#![allow(dead_code)]

use std::{
    collections::{BTreeMap, HashMap},
    io,
    net::{Ipv4Addr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Result, anyhow, bail};
use flow_link::{
    ca::{self, Ca},
    init, install,
    laptop::{self, LaptopHandle, LaptopOptions},
    list::{self, Device, Kind, List, SerialState, Verified},
    machine::{self, MachineHandle, MachineOptions},
    net::{self, NoHooks, RelaySettings, Transport},
    root::RootKey,
    state::{self, Config, Dir, Host, RelayCfg, Role},
    system::{FileInfo, Output, Owner, System, User},
    wire::{self, LineReader},
};
use iroh::{
    Endpoint, EndpointId, SecretKey,
    endpoint::{Connection, RecvStream, SendStream},
};
use iroh_relay::server::{
    Access, AccessControl, CertConfig, ClientRequest, RelayConfig, RelayUrls, Server, ServerConfig,
    TlsConfig,
};
use rustls::pki_types::{PrivateKeyDer, pem::PemObject};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, UnixStream},
};

pub const TOKEN: &str = "test-token-0123456789abcdef";
pub const LONG: Duration = Duration::from_secs(30);

/// A folder with a short path: a Unix socket's path has little room.
pub fn tmp() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("fl")
        .tempdir_in("/tmp")
        .expect("temporary folder")
}

/// Polls `check` until it holds. A test that needs a state waits for it
/// rather than sleeping for a fixed time.
pub async fn wait_for<F, Fut>(what: &str, mut check: F)
where
    F: FnMut() -> Fut,
    Fut: Future<Output = bool>,
{
    let started = tokio::time::Instant::now();
    loop {
        if check().await {
            return;
        }
        if started.elapsed() > LONG {
            panic!("timed out waiting for: {what}");
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

// ---------------------------------------------------------------- the relay

/// Lets in only clients that present the shared token, like the relay
/// program does with `access.shared_token`.
#[derive(Debug)]
struct TokenAccess(String);

impl AccessControl for TokenAccess {
    async fn on_connect(&self, request: &ClientRequest) -> Access {
        if request.auth_token().as_deref() == Some(self.0.as_str()) {
            Access::Allow
        } else {
            Access::Deny { reason: None }
        }
    }
}

/// Starts a relay on `listener` with this certificate chain, key and token.
pub async fn spawn_relay(
    cert_chain_pem: &str,
    key_pem: &str,
    token: &str,
    listener: std::net::TcpListener,
) -> Result<Server> {
    let certs = state::parse_pem_certs(cert_chain_pem)?;
    let key = PrivateKeyDer::from_pem_slice(key_pem.as_bytes())
        .map_err(|_| anyhow!("the key is not readable"))?;
    let server_config = rustls::ServerConfig::builder_with_provider(iroh::tls::default_provider())
        .with_safe_default_protocol_versions()?
        .with_no_client_auth()
        .with_single_cert(certs, key)?;
    let tls = TlsConfig::from_https_listener(listener, CertConfig::Manual { server_config })?;
    let url = format!("https://{}", tls.https_bind_addr);
    let mut relay = RelayConfig::new((Ipv4Addr::LOCALHOST, 0));
    relay.tls = Some(tls);
    relay.key_cache_capacity = Some(1024);
    relay.access = Arc::new(TokenAccess(token.to_string()));
    relay.min_protocol_version = iroh_relay::http::ProtocolVersion::V3;
    relay.relay_urls = Some(RelayUrls::new([url.parse()?]).map_err(|e| anyhow!("{e}"))?);
    let mut config = ServerConfig::default();
    config.relay = Some(relay);
    Ok(Server::spawn(config).await?)
}

/// A relay with its own certificate authority, as a laptop would have set
/// it up.
pub struct TestRelay {
    pub cfg: RelayCfg,
    pub addr: SocketAddr,
    server: Option<Server>,
    cert_chain: String,
    key_pem: String,
    _dir: tempfile::TempDir,
}

impl TestRelay {
    pub async fn start() -> TestRelay {
        Self::start_with_token(TOKEN).await
    }

    pub async fn start_with_token(token: &str) -> TestRelay {
        let dir = tmp();
        let authority =
            Ca::load_or_create(&dir.path().join("ca.key"), &dir.path().join("ca.pem")).unwrap();
        let key = ca::new_tls_key().unwrap();
        let leaf = authority
            .issue_relay_cert(&key.spki_der, Ipv4Addr::LOCALHOST)
            .unwrap();
        let cert_chain = format!("{leaf}{}", authority.pem());
        let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let addr = listener.local_addr().unwrap();
        let server = spawn_relay(&cert_chain, &key.private_pem, token, listener)
            .await
            .unwrap();
        let cfg = RelayCfg {
            url: format!("https://{addr}"),
            token: token.to_string(),
            ca: authority.pem().to_string(),
        };
        TestRelay {
            cfg,
            addr,
            server: Some(server),
            cert_chain,
            key_pem: key.private_pem,
            _dir: dir,
        }
    }

    pub fn settings(&self) -> RelaySettings {
        RelaySettings::from_config(&self.cfg).unwrap()
    }

    /// The same relay's settings with another access token.
    pub fn cfg_with_token(&self, token: &str) -> RelayCfg {
        RelayCfg {
            token: token.to_string(),
            ..self.cfg.clone()
        }
    }

    /// The same relay's settings, trusting an authority that did not sign
    /// its certificate.
    pub fn cfg_with_other_authority(&self) -> RelayCfg {
        let dir = tmp();
        let other =
            Ca::load_or_create(&dir.path().join("ca.key"), &dir.path().join("ca.pem")).unwrap();
        RelayCfg {
            ca: other.pem().to_string(),
            ..self.cfg.clone()
        }
    }

    pub async fn stop(&mut self) {
        if let Some(server) = self.server.take() {
            let _ = server.shutdown().await;
        }
    }

    /// Starts the relay again on the address it had.
    pub async fn restart(&mut self) {
        self.stop().await;
        let mut listener = None;
        for _ in 0..200 {
            match std::net::TcpListener::bind(self.addr) {
                Ok(l) => {
                    listener = Some(l);
                    break;
                }
                Err(_) => tokio::time::sleep(Duration::from_millis(25)).await,
            }
        }
        let listener = listener.expect("the relay's port is free again");
        self.server = Some(
            spawn_relay(&self.cert_chain, &self.key_pem, &self.cfg.token, listener)
                .await
                .unwrap(),
        );
    }
}

// ------------------------------------------------- a machine's SSH server

/// Stands in for sshd: greets with a banner, sends back whatever it is
/// sent, and when the other side stops sending it writes a last line that
/// says how many bytes it got, then closes.
pub struct FakeSshd {
    pub addr: SocketAddr,
    pub connections: Arc<std::sync::atomic::AtomicUsize>,
    task: tokio::task::JoinHandle<()>,
}

pub const BANNER: &[u8] = b"SSH-2.0-FakeSshd_1.0\r\n";

impl FakeSshd {
    pub async fn start() -> FakeSshd {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let connections = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = connections.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    return;
                };
                count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                tokio::spawn(async move {
                    if stream.write_all(BANNER).await.is_err() {
                        return;
                    }
                    let mut total = 0usize;
                    let mut buf = vec![0u8; 16 * 1024];
                    loop {
                        match stream.read(&mut buf).await {
                            Ok(0) => break,
                            Ok(n) => {
                                total += n;
                                if stream.write_all(&buf[..n]).await.is_err() {
                                    return;
                                }
                            }
                            Err(_) => return,
                        }
                    }
                    let _ = stream
                        .write_all(format!("\nEOF:{total}\n").as_bytes())
                        .await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        FakeSshd {
            addr,
            connections,
            task,
        }
    }
}

impl Drop for FakeSshd {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Something that greets whoever connects with `banner` and hangs up: an
/// SSH server as far as the installer's check looks, or with another
/// greeting, something that is none.
pub fn banner_server(banner: &'static [u8]) -> SocketAddr {
    use std::io::Write;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let _ = stream.write_all(banner);
        }
    });
    addr
}

// -------------------------------------------------------------- the laptop

/// A laptop's state folder and, once started, its connector.
pub struct Laptop {
    pub tmp: tempfile::TempDir,
    pub dir: Dir,
    pub id: EndpointId,
    pub handle: Option<LaptopHandle>,
}

pub fn laptop_options() -> LaptopOptions {
    LaptopOptions {
        signer: None,
        // The program is built for the integration tests. The tests inside
        // the crate have none, and start none: there the path is only
        // written into the pipe scripts.
        exe: PathBuf::from(
            option_env!("CARGO_BIN_EXE_flow-link").unwrap_or("/nonexistent/flow-link"),
        ),
        ssh_dir: None,
        dial_limit: Duration::from_secs(5),
        pipe_limit: Duration::from_secs(8),
        join_retry: Duration::from_millis(100),
        join_lifetime: Duration::from_secs(600),
        join_port: 0,
        relay_port: None,
        sign_limit: Duration::from_secs(10),
        resume_limit: Duration::from_secs(30),
        // No wait between two tries to tell a removed device, unless a test
        // is about that wait.
        untold_wait: Duration::ZERO,
    }
}

impl Laptop {
    /// `init`, then the relay written into `config.json`. Not started.
    pub async fn new(relay: Option<&RelayCfg>) -> Laptop {
        let tmp = tmp();
        let dir = Dir::new(tmp.path().join("link"));
        let done = init::init(&dir, None).await.unwrap();
        if let Some(relay) = relay {
            let mut config = Config::load(&dir.config()).unwrap();
            config.relay = Some(relay.clone());
            config.save(&dir.config()).unwrap();
        }
        Laptop {
            tmp,
            dir,
            id: done.id,
            handle: None,
        }
    }

    pub fn root(&self) -> RootKey {
        RootKey::load(&self.dir.root(), None).unwrap()
    }

    pub fn list(&self) -> Verified {
        list::load(&self.dir.list(), &self.dir.state(), self.root().public()).unwrap()
    }

    /// Signs a list with these devices added and writes it, with their host
    /// names, the way a join would have. Only while the laptop is stopped.
    pub async fn enroll(&self, devices: &[(&str, EndpointId, Kind)]) -> Verified {
        assert!(
            self.handle.is_none(),
            "enroll only while the laptop is stopped"
        );
        let current = self.list();
        let mut serials = SerialState::load(&self.dir.state()).unwrap();
        let mut all = current.list.devices.clone();
        let mut hosts = state::load_hosts(&self.dir.hosts()).unwrap();
        for (name, id, kind) in devices {
            all.retain(|d| d.id != *id);
            all.push(Device {
                id: *id,
                kind: kind.clone(),
                name: (*name).to_string(),
            });
            if kind.may_answer() {
                hosts.insert(
                    (*name).to_string(),
                    Host {
                        id: *id,
                        kind: kind.clone(),
                    },
                );
            }
        }
        let next = List {
            serial: serials.next_serial(),
            issued: flow_link::now_unix(),
            devices: all,
        };
        let verified = list::sign(&next, &self.root()).await.unwrap();
        list::store(&self.dir.list(), &verified).unwrap();
        serials.record(&verified);
        serials.save(&self.dir.state()).unwrap();
        state::save_hosts(&self.dir, &hosts).unwrap();
        verified
    }

    pub async fn start(&mut self) {
        self.start_with(laptop_options()).await;
    }

    pub async fn start_with(&mut self, opts: LaptopOptions) {
        self.handle = Some(laptop::start(self.dir.clone(), opts).await.unwrap());
    }

    pub async fn stop(&mut self) {
        if let Some(handle) = self.handle.take() {
            handle.stop().await;
        }
    }

    pub fn sock(&self) -> PathBuf {
        self.dir.sock()
    }

    /// One request on the control socket, one answer.
    pub async fn ctl(&self, request: Value) -> Value {
        ctl(&self.sock(), request).await
    }

    /// A `pipe` to `host`: the stream once the connector said yes, or its
    /// answer when it said no.
    pub async fn pipe(&self, host: &str) -> Result<UnixStream, Value> {
        pipe(&self.sock(), host).await
    }
}

/// `untold.json` as it is on disk; `null` when there is no such file.
pub fn untold_file(laptop: &Laptop) -> Value {
    match std::fs::read(laptop.dir.path().join("untold.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap(),
        Err(_) => Value::Null,
    }
}

pub async fn ctl(sock: &Path, request: Value) -> Value {
    let mut stream = UnixStream::connect(sock).await.expect("the control socket");
    stream
        .write_all(format!("{request}\n").as_bytes())
        .await
        .unwrap();
    let mut reader = LineReader::new(stream);
    let line = tokio::time::timeout(Duration::from_secs(120), reader.read_line(1024 * 1024))
        .await
        .expect("an answer in time")
        .expect("an answer");
    serde_json::from_slice(&line).expect("JSON")
}

pub async fn pipe(sock: &Path, host: &str) -> Result<UnixStream, Value> {
    let mut stream = UnixStream::connect(sock).await.expect("the control socket");
    stream
        .write_all(format!("{}\n", json!({"op": "pipe", "host": host})).as_bytes())
        .await
        .unwrap();
    // Byte by byte: what follows the answer belongs to the machine.
    let mut line = Vec::new();
    loop {
        let mut byte = [0u8; 1];
        let n = tokio::time::timeout(LONG, stream.read(&mut byte))
            .await
            .expect("an answer in time")
            .unwrap();
        if n == 0 || byte[0] == b'\n' {
            break;
        }
        line.push(byte[0]);
    }
    let answer: Value = serde_json::from_slice(&line).expect("JSON");
    if answer["ok"] == true {
        Ok(stream)
    } else {
        Err(answer)
    }
}

/// Reads exactly `n` bytes.
pub async fn read_n(stream: &mut (impl tokio::io::AsyncRead + Unpin), n: usize) -> Vec<u8> {
    let mut buf = vec![0u8; n];
    tokio::time::timeout(LONG, stream.read_exact(&mut buf))
        .await
        .expect("bytes in time")
        .expect("bytes");
    buf
}

/// Reads until the other side is done.
pub async fn read_all(stream: &mut (impl tokio::io::AsyncRead + Unpin)) -> Vec<u8> {
    let mut buf = Vec::new();
    tokio::time::timeout(LONG, stream.read_to_end(&mut buf))
        .await
        .expect("the end in time")
        .expect("the end");
    buf
}

// ------------------------------------------------------------- a machine

/// A machine's state folder and, once started, its connector.
pub struct Machine {
    pub tmp: tempfile::TempDir,
    pub dir: Dir,
    pub key: SecretKey,
    pub id: EndpointId,
    pub handle: Option<MachineHandle>,
    pub ssh: SocketAddr,
}

pub fn machine_options(ssh: SocketAddr) -> MachineOptions {
    MachineOptions {
        ssh_target: ssh,
        header_timeout: Duration::from_millis(600),
        relay_binary: PathBuf::from("/nonexistent/iroh-relay"),
    }
}

impl Machine {
    /// A machine's folder as joining would leave it, without a list yet.
    pub fn new(role: Role, relay: &RelayCfg, root: &RootKey, ssh: SocketAddr) -> Machine {
        let tmp = tmp();
        let dir = Dir::new(tmp.path().join("state"));
        flow_link::fsx::ensure_private_dir(dir.path()).unwrap();
        let key = flow_link::keys::load_or_create_device_key(&dir.device_key()).unwrap();
        Config {
            v: 1,
            role,
            relay: Some(relay.clone()),
            root: Some(root.public().to_hex()),
        }
        .save(&dir.config())
        .unwrap();
        Machine {
            tmp,
            dir,
            id: key.public(),
            key,
            handle: None,
            ssh,
        }
    }

    /// Puts a list in the machine's folder, as joining does.
    pub fn give_list(&self, verified: &Verified) {
        list::store(&self.dir.list(), verified).unwrap();
        let mut serials = SerialState {
            v: 1,
            ..Default::default()
        };
        serials.record(verified);
        serials.signed = 0;
        serials.save(&self.dir.state()).unwrap();
    }

    pub async fn start(&mut self) {
        self.start_with(machine_options(self.ssh)).await;
    }

    /// Starts the connector and does not wait for the relay.
    pub async fn start_without_relay(&mut self) {
        let opts = machine_options(self.ssh);
        self.handle = Some(machine::start(self.dir.clone(), opts).await.unwrap());
    }

    pub async fn start_with(&mut self, opts: MachineOptions) {
        let handle = machine::start(self.dir.clone(), opts).await.unwrap();
        handle
            .wait_online(LONG)
            .await
            .expect("the machine reaches the relay");
        self.handle = Some(handle);
    }

    pub async fn stop(&mut self) {
        if let Some(handle) = self.handle.take() {
            handle.stop().await;
        }
    }

    pub fn handle(&self) -> &MachineHandle {
        self.handle.as_ref().expect("the machine is running")
    }
}

// ------------------------------------------- a machine played by the test

struct StandInState {
    lists: Mutex<Vec<String>>,
    takes_lists: std::sync::atomic::AtomicBool,
    hold: tokio::sync::watch::Sender<bool>,
    open: std::sync::atomic::AtomicUsize,
}

/// A device that is reached like a machine and is none: it keeps every list
/// it is sent, word for word, and answers the way the test tells it to. It
/// never hangs up by itself, so a connection that ends was ended by the
/// laptop. For what a real connector would never do: saying no to every
/// list, or taking its time with an answer.
pub struct StandIn {
    pub id: EndpointId,
    state: Arc<StandInState>,
    endpoint: Endpoint,
    task: tokio::task::JoinHandle<()>,
}

impl StandIn {
    /// Starts it and waits until it is on the relay.
    pub async fn start(key: SecretKey, relay: &RelayCfg) -> StandIn {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let id = key.public();
        let settings = RelaySettings::from_config(relay).unwrap();
        let endpoint = net::bind(
            key,
            &Transport::Relay(settings.clone()),
            vec![wire::ALPN.to_vec()],
            None::<NoHooks>,
            64,
        )
        .await
        .unwrap();
        net::RelayWatch::start(&endpoint, &settings)
            .wait_online(LONG)
            .await
            .expect("the stand-in reaches the relay");
        let state = Arc::new(StandInState {
            lists: Mutex::new(Vec::new()),
            takes_lists: AtomicBool::new(true),
            hold: tokio::sync::watch::channel(false).0,
            open: AtomicUsize::new(0),
        });
        let task = tokio::spawn({
            let endpoint = endpoint.clone();
            let state = state.clone();
            async move {
                while let Some(incoming) = endpoint.accept().await {
                    let state = state.clone();
                    tokio::spawn(async move {
                        let Ok(conn) = incoming.await else { return };
                        state.open.fetch_add(1, Ordering::SeqCst);
                        while let Ok((send, recv)) = conn.accept_bi().await {
                            tokio::spawn(Self::answer(state.clone(), conn.clone(), send, recv));
                        }
                        state.open.fetch_sub(1, Ordering::SeqCst);
                    });
                }
            }
        });
        StandIn {
            id,
            state,
            endpoint,
            task,
        }
    }

    async fn answer(
        state: Arc<StandInState>,
        conn: Connection,
        mut send: SendStream,
        recv: RecvStream,
    ) {
        use std::sync::atomic::Ordering;
        let mut reader = LineReader::new(recv);
        let Ok(header) = reader.read_line(wire::HEADER_MAX).await else {
            return;
        };
        let svc = serde_json::from_slice::<Value>(&header)
            .ok()
            .and_then(|h| h["svc"].as_str().map(str::to_string));
        match svc.as_deref() {
            Some("list") => {
                let Ok(envelope) = reader.read_line(list::MAX_ENVELOPE).await else {
                    return;
                };
                state
                    .lists
                    .lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&envelope).into_owned());
                // The answer waits for as long as the test holds it back.
                let mut held = state.hold.subscribe();
                if held.wait_for(|held| !held).await.is_err() {
                    return;
                }
                let reply = if state.takes_lists.load(Ordering::SeqCst) {
                    json!({"ok": true})
                } else {
                    json!({"ok": false, "error": "no"})
                };
                let _ = send.write_all(format!("{reply}\n").as_bytes()).await;
                let _ = send.finish();
            }
            Some("ssh") => {
                let _ = send.write_all(b"{\"ok\":true}\n").await;
                let _ = send.write_all(BANNER).await;
                // Open for as long as the laptop keeps the connection.
                conn.closed().await;
            }
            _ => {}
        }
    }

    /// Every list it was sent so far, as it arrived.
    pub fn lists(&self) -> Vec<String> {
        self.state.lists.lock().unwrap().clone()
    }

    /// From now on it says no to every list.
    pub fn refuse_lists(&self) {
        self.state
            .takes_lists
            .store(false, std::sync::atomic::Ordering::SeqCst);
    }

    /// From now on it takes a list and does not answer, until `release`.
    pub fn hold_answers(&self) {
        self.state.hold.send_replace(true);
    }

    pub fn release(&self) {
        self.state.hold.send_replace(false);
    }

    /// How many connections to it are open right now.
    pub fn open(&self) -> usize {
        self.state.open.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub async fn stop(self) {
        self.task.abort();
        net::close(&self.endpoint).await;
    }
}

// -------------------------------------------------- a bare device, for dials

/// An endpoint with a key of its own choosing, to play a device that the
/// connector's own code would never be.
pub async fn bare_endpoint(key: SecretKey, relay: &RelayCfg) -> Endpoint {
    let settings = RelaySettings::from_config(relay).unwrap();
    net::bind(
        key,
        &Transport::Relay(settings),
        Vec::new(),
        None::<NoHooks>,
        0,
    )
    .await
    .unwrap()
}

pub fn new_key() -> SecretKey {
    SecretKey::from_bytes(&flow_link::keys::random_32().unwrap())
}

/// Dials `id` with the connector's protocol.
pub async fn dial(
    endpoint: &Endpoint,
    relay: &RelayCfg,
    id: EndpointId,
) -> Result<Connection, net::DialError> {
    let settings = RelaySettings::from_config(relay).unwrap();
    net::dial(
        endpoint,
        settings.addr_of(id),
        wire::ALPN,
        Duration::from_secs(10),
    )
    .await
}

/// Dials `id` as a device its list does not name, and checks that the
/// machine turned the attempt down before any handshake.
pub async fn dial_refused(endpoint: &Endpoint, relay: &RelayCfg, id: EndpointId) {
    match dial(endpoint, relay, id).await {
        Err(net::DialError::Refused) => {}
        Err(other) => panic!("the dial failed, but was not refused: {other}"),
        Ok(_) => panic!("a device that is not on the list got a connection"),
    }
}

/// Opens a stream and sends `header` as its first line.
pub async fn open_stream(
    conn: &Connection,
    header: &[u8],
) -> Result<(SendStream, LineReader<RecvStream>)> {
    let (mut send, recv) = conn.open_bi().await?;
    send.write_all(header).await?;
    Ok((send, LineReader::new(recv)))
}

/// One line of answer, as JSON.
pub async fn read_reply(reader: &mut LineReader<RecvStream>) -> Result<Value> {
    let line = tokio::time::timeout(LONG, reader.read_line(64 * 1024)).await??;
    Ok(serde_json::from_slice(&line)?)
}

/// Sends `envelope` on a `list` stream and returns the machine's answer.
pub async fn push_list(conn: &Connection, envelope: &str) -> Result<Value> {
    let (mut send, mut reader) = open_stream(conn, b"{\"svc\":\"list\"}\n").await?;
    send.write_all(envelope.as_bytes()).await?;
    send.write_all(b"\n").await?;
    read_reply(&mut reader).await
}

/// The close code and reason a connection ended with, once it has ended.
pub async fn closed_with(conn: &Connection) -> (u64, String) {
    let reason = tokio::time::timeout(LONG, conn.closed())
        .await
        .expect("the connection ends");
    net::peer_close_code(&reason).unwrap_or((u64::MAX, reason.to_string()))
}

// ---------------------------------------------------- the System for tests

/// What a command did, for a test to look at afterwards.
pub type Commands = Arc<Mutex<Vec<Vec<String>>>>;

/// A `System` whose files live under a temporary folder, whose accounts are
/// a table, and whose commands are recorded and acted out: starting the
/// connector's unit starts a connector inside the test, starting the
/// relay's unit starts a relay inside the test.
pub struct TestSystem {
    pub root: tempfile::TempDir,
    pub is_root: bool,
    pub systemd: bool,
    pub sudo_user: Option<String>,
    pub arch: String,
    pub users: Mutex<BTreeMap<String, User>>,
    pub owners: Mutex<HashMap<PathBuf, Owner>>,
    pub commands: Commands,
    /// What `curl` finds at each address.
    pub downloads: Mutex<HashMap<String, Vec<u8>>>,
    /// Units that are running.
    pub active: Mutex<Vec<String>>,
    /// Units that were told to stop and are still on their way down.
    pub stopping: Mutex<Vec<String>>,
    /// Every unit that was ever started: which run it is on, and when that
    /// run began on the machine's clock.
    runs: Mutex<HashMap<String, (u64, u64)>>,
    /// The machine's monotonic clock, in microseconds. It moves only when a
    /// test moves it.
    clock: std::sync::atomic::AtomicU64,
    /// Commands that fail, by their first two words.
    pub failing: Mutex<Vec<String>>,
    /// How long the relay's unit takes before it listens, as a real machine
    /// that has to start a program does.
    pub relay_start_takes: Mutex<Duration>,
    /// What `<program> --version` prints, by the program's file name.
    pub versions: Mutex<HashMap<String, Option<String>>>,
    pub ssh: SocketAddr,
    /// Where the relay's unit listens: 127.0.0.1 and this port.
    pub relay_port: u16,
    relay_listener: Mutex<Option<std::net::TcpListener>>,
    runtime: Option<tokio::runtime::Handle>,
    connector: Mutex<Option<MachineHandle>>,
    relay: Mutex<Option<Server>>,
}

pub const EXE: &str = "/tmp/download/flow-link";
pub const EXE_BYTES: &[u8] = b"the flow-link program, version under test";

impl TestSystem {
    /// A machine with an account `tester` that ran `sudo`.
    pub fn new(ssh: SocketAddr) -> TestSystem {
        let relay_listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let relay_port = relay_listener.local_addr().unwrap().port();
        let sys = TestSystem {
            root: tmp(),
            is_root: true,
            systemd: true,
            sudo_user: Some("tester".into()),
            arch: "x86_64".into(),
            users: Mutex::new(BTreeMap::new()),
            owners: Mutex::new(HashMap::new()),
            commands: Arc::new(Mutex::new(Vec::new())),
            downloads: Mutex::new(HashMap::new()),
            active: Mutex::new(Vec::new()),
            stopping: Mutex::new(Vec::new()),
            runs: Mutex::new(HashMap::new()),
            clock: std::sync::atomic::AtomicU64::new(1_000_000_000),
            failing: Mutex::new(Vec::new()),
            relay_start_takes: Mutex::new(Duration::ZERO),
            versions: Mutex::new(HashMap::new()),
            ssh,
            relay_port,
            relay_listener: Mutex::new(Some(relay_listener)),
            runtime: tokio::runtime::Handle::try_current().ok(),
            connector: Mutex::new(None),
            relay: Mutex::new(None),
        };
        sys.add_user("root", 0, "/root");
        sys.add_user("tester", 1000, "/home/tester");
        std::fs::create_dir_all(sys.map(Path::new("/home/tester"))).unwrap();
        std::fs::create_dir_all(sys.map(Path::new("/root"))).unwrap();
        std::fs::create_dir_all(sys.map(Path::new("/etc/systemd/system"))).unwrap();
        std::fs::create_dir_all(sys.map(Path::new("/usr/sbin"))).unwrap();
        std::fs::write(sys.map(Path::new("/usr/sbin/nologin")), b"").unwrap();
        std::fs::create_dir_all(sys.map(Path::new("/tmp/download"))).unwrap();
        std::fs::write(sys.map(Path::new(EXE)), EXE_BYTES).unwrap();
        sys.versions
            .lock()
            .unwrap()
            .insert("iroh-relay".into(), Some("iroh-relay 1.7.0".into()));
        sys.versions
            .lock()
            .unwrap()
            .insert("flow-link.new".into(), Some("flow-link 9.9.9".into()));
        sys.versions
            .lock()
            .unwrap()
            .insert("iroh-relay.new".into(), Some("iroh-relay 9.9.9".into()));
        sys
    }

    pub fn add_user(&self, name: &str, uid: u32, home: &str) {
        self.users.lock().unwrap().insert(
            name.into(),
            User {
                name: name.into(),
                uid,
                gid: uid,
                home: PathBuf::from(home),
            },
        );
    }

    /// Where a path of the machine really is.
    pub fn map(&self, path: &Path) -> PathBuf {
        let relative = path.strip_prefix("/").unwrap_or(path);
        self.root.path().join(relative)
    }

    /// Puts a file there the way the account itself would have: readable
    /// by all, writable by its owner only, whatever the umask of whoever
    /// runs the tests.
    pub fn put(&self, path: &str, text: &str) {
        use std::os::unix::fs::PermissionsExt;
        let real = self.map(Path::new(path));
        std::fs::create_dir_all(real.parent().unwrap()).unwrap();
        std::fs::write(&real, text).unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o644)).unwrap();
    }

    pub fn text(&self, path: &str) -> String {
        String::from_utf8(
            std::fs::read(self.map(Path::new(path))).unwrap_or_else(|e| panic!("{path}: {e}")),
        )
        .unwrap()
    }

    pub fn has(&self, path: &str) -> bool {
        self.map(Path::new(path)).exists()
    }

    pub fn mode(&self, path: &str) -> u32 {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(self.map(Path::new(path)))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777
    }

    pub fn owner(&self, path: &str) -> Owner {
        self.owners
            .lock()
            .unwrap()
            .get(Path::new(path))
            .copied()
            .unwrap_or(Owner::ROOT)
    }

    pub fn owner_name(&self, path: &str) -> String {
        let owner = self.owner(path);
        self.users
            .lock()
            .unwrap()
            .values()
            .find(|u| u.uid == owner.uid)
            .map(|u| u.name.clone())
            .unwrap_or_else(|| owner.uid.to_string())
    }

    /// The commands that were run, each as one line.
    pub fn ran(&self) -> Vec<String> {
        self.commands
            .lock()
            .unwrap()
            .iter()
            .map(|argv| argv.join(" "))
            .collect()
    }

    pub fn ran_matching(&self, part: &str) -> Vec<String> {
        self.ran()
            .into_iter()
            .filter(|line| line.contains(part))
            .collect()
    }

    pub fn is_active(&self, unit: &str) -> bool {
        self.active.lock().unwrap().iter().any(|u| u == unit)
    }

    /// Makes commands that start with `prefix` fail.
    pub fn fail(&self, prefix: &str) {
        self.failing.lock().unwrap().push(prefix.to_string());
    }

    /// The connector that the unit started, when it runs inside the test.
    pub fn connector_id(&self) -> Option<EndpointId> {
        self.connector.lock().unwrap().as_ref().map(|h| h.id())
    }

    pub fn state_dir(&self) -> Dir {
        Dir::new(self.map(Path::new(install::STATE_DIR)))
    }

    /// Stops what the units started.
    pub async fn shutdown(&self) {
        let connector = self.connector.lock().unwrap().take();
        if let Some(handle) = connector {
            handle.stop().await;
        }
        let relay = self.relay.lock().unwrap().take();
        if let Some(server) = relay {
            let _ = server.shutdown().await;
        }
    }

    fn set_active(&self, unit: &str, active: bool) {
        let mut list = self.active.lock().unwrap();
        list.retain(|u| u != unit);
        if active {
            list.push(unit.to_string());
            let now = self.clock.load(std::sync::atomic::Ordering::SeqCst);
            let mut runs = self.runs.lock().unwrap();
            let run = runs.entry(unit.to_string()).or_insert((0, 0));
            *run = (run.0 + 1, now);
        }
    }

    /// Lets time pass on the machine's clock.
    pub fn advance(&self, by: Duration) {
        self.clock
            .fetch_add(by.as_micros() as u64, std::sync::atomic::Ordering::SeqCst);
    }

    /// What the timer that `update-apply` arms does two seconds later.
    pub fn restart_fires(&self, unit: &str) {
        self.start_unit(unit).unwrap();
    }

    /// A unit whose program ends at once: systemd is about to start it again.
    pub fn crashes(&self, unit: &str) {
        self.set_active(unit, false);
    }

    /// What `systemctl show` prints for a unit.
    fn show(&self, unit: &str) -> String {
        let run = self.runs.lock().unwrap().get(unit).copied();
        let active = self.is_active(unit);
        let (invocation, entered) = match run {
            Some((n, at)) => (format!("{n:032x}"), at),
            None => (String::new(), 0),
        };
        let (state, sub) = match (active, run) {
            (true, _) => ("active", "running"),
            (false, Some(_)) => ("activating", "auto-restart"),
            (false, None) => ("inactive", "dead"),
        };
        format!(
            "ActiveState={state}\nSubState={sub}\nActiveEnterTimestampMonotonic={entered}\nInvocationID={invocation}\n"
        )
    }

    fn stop_unit(&self, unit: &str) {
        self.set_active(unit, false);
        let Some(rt) = &self.runtime else { return };
        if unit == install::LINK_UNIT {
            let handle = self.connector.lock().unwrap().take();
            if let Some(handle) = handle {
                rt.block_on(handle.stop());
            }
        }
        if unit == install::RELAY_UNIT {
            let server = self.relay.lock().unwrap().take();
            if let Some(server) = server {
                let _ = rt.block_on(server.shutdown());
            }
        }
    }

    fn start_unit(&self, unit: &str) -> Result<()> {
        if !self.has(&format!("/etc/systemd/system/{unit}")) {
            bail!("Unit {unit} not found.");
        }
        self.stop_unit(unit);
        if let Some(rt) = &self.runtime {
            if unit == install::LINK_UNIT {
                let opts = machine_options(self.ssh);
                let opts = MachineOptions {
                    relay_binary: self.map(Path::new(install::RELAY_BIN)),
                    ..opts
                };
                // A connector that can't start is a unit that is not active.
                let handle = rt.block_on(machine::start(self.state_dir(), opts))?;
                *self.connector.lock().unwrap() = Some(handle);
            }
            if unit == install::RELAY_UNIT {
                std::thread::sleep(*self.relay_start_takes.lock().unwrap());
                let cert = self.text(install::RELAY_PEM);
                let key = self.text(install::RELAY_KEY);
                let toml = self.text(install::RELAY_TOML);
                let token = toml
                    .lines()
                    .find_map(|l| l.strip_prefix("access.shared_token = [\""))
                    .and_then(|rest| rest.strip_suffix("\"]"))
                    .ok_or_else(|| anyhow!("no token in relay.toml"))?
                    .to_string();
                let listener = match self.relay_listener.lock().unwrap().take() {
                    Some(listener) => listener,
                    None => std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, self.relay_port))?,
                };
                let server = rt.block_on(spawn_relay(&cert, &key, &token, listener))?;
                *self.relay.lock().unwrap() = Some(server);
            }
        }
        self.set_active(unit, true);
        Ok(())
    }

    fn ok() -> Output {
        Output {
            code: Some(0),
            ..Default::default()
        }
    }

    fn failed(code: i32, stderr: &str) -> Output {
        Output {
            code: Some(code),
            stdout: String::new(),
            stderr: stderr.to_string(),
        }
    }

    fn act(&self, argv: &[&str]) -> Result<Output> {
        let line = argv.join(" ");
        if self
            .failing
            .lock()
            .unwrap()
            .iter()
            .any(|prefix| line.starts_with(prefix.as_str()))
        {
            return Ok(Self::failed(1, "this command was made to fail"));
        }
        match argv {
            ["systemctl", "daemon-reload"] => Ok(Self::ok()),
            ["systemctl", "enable", unit] => {
                Ok(if self.has(&format!("/etc/systemd/system/{unit}")) {
                    Self::ok()
                } else {
                    Self::failed(1, "unit not found")
                })
            }
            ["systemctl", "restart", unit]
            | ["systemctl", "start", unit]
            | ["systemctl", "--no-block", "restart", unit] => match self.start_unit(unit) {
                Ok(()) => Ok(Self::ok()),
                Err(e) => Ok(Self::failed(1, &format!("{e:#}"))),
            },
            ["systemctl", "stop", unit] => {
                self.stop_unit(unit);
                Ok(Self::ok())
            }
            ["systemctl", "disable", "--now", unit] => {
                self.stop_unit(unit);
                Ok(Self::ok())
            }
            ["systemctl", "show", unit, properties] if properties.starts_with("--property=") => {
                Ok(Output {
                    code: Some(0),
                    stdout: self.show(unit),
                    stderr: String::new(),
                })
            }
            ["systemctl", "is-active", "--quiet", unit] => Ok(if self.is_active(unit) {
                Self::ok()
            } else {
                Self::failed(3, "")
            }),
            // The state in a word, as systemd prints it. A unit that does
            // not exist is "inactive" too.
            ["systemctl", "is-active", unit] => {
                let stopping = self.stopping.lock().unwrap().iter().any(|u| u == unit);
                let (code, word) = match (self.is_active(unit), stopping) {
                    (true, _) => (0, "active"),
                    (false, true) => (3, "deactivating"),
                    (false, false) => (3, "inactive"),
                };
                Ok(Output {
                    code: Some(code),
                    stdout: format!("{word}\n"),
                    stderr: String::new(),
                })
            }
            ["useradd", .., name] => {
                let uid = 990 - self.users.lock().unwrap().len() as u32;
                self.add_user(name, uid, "/nonexistent");
                Ok(Self::ok())
            }
            ["userdel", name] => {
                self.users.lock().unwrap().remove(*name);
                Ok(Self::ok())
            }
            ["curl", .., "-o", to, url] => match self.downloads.lock().unwrap().get(*url) {
                Some(bytes) => {
                    std::fs::write(self.map(Path::new(to)), bytes)?;
                    Ok(Self::ok())
                }
                None => Ok(Self::failed(
                    22,
                    "curl: (22) The requested URL returned error: 404",
                )),
            },
            ["systemd-run", ..] => Ok(Self::ok()),
            [program, "--version"] => {
                let name = Path::new(program)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("");
                if !self.has(program) {
                    bail!("can't run {program}: not found");
                }
                match self.versions.lock().unwrap().get(name).cloned().flatten() {
                    Some(version) => Ok(Output {
                        code: Some(0),
                        stdout: format!("{version}\n"),
                        stderr: String::new(),
                    }),
                    None => Ok(Self::failed(1, "this program does not start")),
                }
            }
            _ => bail!("the test system does not know this command: {line}"),
        }
    }
}

impl System for TestSystem {
    fn is_root(&self) -> bool {
        self.is_root
    }

    fn has_systemd(&self) -> bool {
        self.systemd
    }

    fn sudo_user(&self) -> Option<String> {
        self.sudo_user.clone()
    }

    fn current_user(&self) -> Option<String> {
        Some("root".into())
    }

    fn user(&self, name: &str) -> Result<Option<User>> {
        Ok(self.users.lock().unwrap().get(name).cloned())
    }

    fn hostname(&self) -> String {
        "Build-Box.example.com".into()
    }

    fn os(&self) -> String {
        "Test Linux 1.0".into()
    }

    fn arch(&self) -> String {
        self.arch.clone()
    }

    fn current_exe(&self) -> Result<PathBuf> {
        Ok(PathBuf::from(EXE))
    }

    fn run(&self, argv: &[&str], _limit: Duration) -> Result<Output> {
        self.commands
            .lock()
            .unwrap()
            .push(argv.iter().map(|s| s.to_string()).collect());
        self.act(argv)
    }

    fn read(&self, path: &Path, max: usize) -> io::Result<Vec<u8>> {
        flow_link::fsx::read_limited(&self.map(path), max)
    }

    fn monotonic_micros(&self) -> Option<u64> {
        Some(self.clock.load(std::sync::atomic::Ordering::SeqCst))
    }

    fn info(&self, path: &Path) -> Option<FileInfo> {
        use std::os::unix::fs::PermissionsExt;
        let meta = std::fs::symlink_metadata(self.map(path)).ok()?;
        Some(FileInfo {
            owner: self
                .owners
                .lock()
                .unwrap()
                .get(path)
                .copied()
                .unwrap_or(Owner::ROOT),
            mode: meta.permissions().mode() & 0o7777,
            is_file: meta.is_file(),
            is_dir: meta.is_dir(),
            is_symlink: meta.file_type().is_symlink(),
        })
    }

    fn write(&self, path: &Path, bytes: &[u8], owner: Owner, mode: u32) -> Result<()> {
        flow_link::fsx::write_atomic(&self.map(path), bytes, mode)?;
        self.owners
            .lock()
            .unwrap()
            .insert(path.to_path_buf(), owner);
        Ok(())
    }

    fn make_dir(&self, path: &Path, owner: Owner, mode: u32) -> Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let real = self.map(path);
        std::fs::create_dir_all(&real)?;
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(mode))?;
        self.owners
            .lock()
            .unwrap()
            .insert(path.to_path_buf(), owner);
        Ok(())
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<()> {
        std::fs::rename(self.map(from), self.map(to))?;
        let mut owners = self.owners.lock().unwrap();
        if let Some(owner) = owners.remove(from) {
            owners.insert(to.to_path_buf(), owner);
        }
        Ok(())
    }

    fn remove_file(&self, path: &Path) -> Result<()> {
        match std::fs::remove_file(self.map(path)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    fn remove_dir_all(&self, path: &Path) -> Result<()> {
        match std::fs::remove_dir_all(self.map(path)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    fn edit_home_file(
        &self,
        user: &User,
        folder: &str,
        name: &str,
        max: usize,
        create: bool,
        change: &mut flow_link::homefile::Change<'_>,
    ) -> Result<()> {
        // The real code on the test's own folder. The test process stands in
        // for both root and the account: what it owns is "the account's".
        let me = Owner {
            uid: rustix::process::geteuid().as_raw(),
            gid: rustix::process::getegid().as_raw(),
        };
        let rules = flow_link::homefile::Rules {
            owner: me,
            trusted: &|uid| uid == me.uid,
        };
        let home = self.map(&user.home);
        std::fs::create_dir_all(&home)?;
        let done = flow_link::homefile::edit(&home, folder, name, max, create, &rules, change)?;
        let mut owners = self.owners.lock().unwrap();
        if done.made_folder {
            owners.insert(user.home.join(folder), Owner::of(user));
        }
        if done.made_file {
            owners.insert(user.home.join(folder).join(name), Owner::of(user));
        }
        Ok(())
    }

    fn ssh_addr(&self) -> SocketAddr {
        self.ssh
    }

    fn relay_https_addr(&self) -> SocketAddr {
        SocketAddr::from((Ipv4Addr::LOCALHOST, self.relay_port))
    }
}

/// The relay's release archive, as upstream ships it: a gzipped tar that
/// holds `./iroh-relay`.
pub fn relay_archive(program: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut builder = tar::Builder::new(Vec::new());
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Regular);
    header.set_path("./iroh-relay").unwrap();
    header.set_mode(0o755);
    header.set_size(program.len() as u64);
    header.set_cksum();
    builder.append(&header, program).unwrap();
    let tar = builder.into_inner().unwrap();
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    gz.write_all(&tar).unwrap();
    gz.finish().unwrap()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::Digest;
    hex::encode(sha2::Sha256::digest(bytes))
}
