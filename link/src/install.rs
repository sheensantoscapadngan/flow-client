//! What joining does to a machine, and what `leave` undoes.
//!
//! Every change goes through [`System`]. Everything here can be run again:
//! joining a second time replaces the configuration, the list and the units,
//! and keeps the machine's identity.

use std::{
    io::{Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    path::{Component, Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail};
use iroh::SecretKey;
use rustls::pki_types::{CertificateDer, ServerName};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    ca::{self, TlsKey},
    keys,
    list::{SerialState, Verified},
    state::{Config, RelayCfg, Role, parse_pem_certs},
    system::{Owner, System, User},
    validate,
    wire::Download,
};

pub const LIB_DIR: &str = "/usr/local/lib/flow-link";
pub const BIN: &str = "/usr/local/lib/flow-link/flow-link";
pub const BIN_PREV: &str = "/usr/local/lib/flow-link/flow-link.prev";
pub const RELAY_BIN: &str = crate::machine::RELAY_BINARY;
pub const RELAY_BIN_PREV: &str = "/usr/local/lib/flow-link/iroh-relay.prev";
pub const INSTALL_RECORD: &str = "/usr/local/lib/flow-link/install.json";
pub const STATE_DIR: &str = "/var/lib/flow-link";
pub const ETC_DIR: &str = "/etc/flow-link";
pub const RELAY_TOML: &str = "/etc/flow-link/relay.toml";
pub const RELAY_KEY: &str = "/etc/flow-link/relay.key";
pub const RELAY_PEM: &str = "/etc/flow-link/relay.pem";
pub const LINK_UNIT: &str = "flow-link.service";
pub const RELAY_UNIT: &str = "flow-relay.service";
pub const LINK_UNIT_PATH: &str = "/etc/systemd/system/flow-link.service";
pub const RELAY_UNIT_PATH: &str = "/etc/systemd/system/flow-relay.service";
pub const LINK_USER: &str = "flow-link";
pub const RELAY_USER: &str = "flow-relay";

/// A download is at most this large.
pub const DOWNLOAD_MAX: usize = 200 * 1024 * 1024;
/// The relay program, unpacked, is at most this large.
pub const RELAY_MAX: u64 = 100 * 1024 * 1024;

const QUICK: Duration = Duration::from_secs(30);
const SLOW: Duration = Duration::from_secs(90);

/// The hardening both units share.
const HARDENING: &str = "\
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictNamespaces=true
LockPersonality=true
MemoryDenyWriteExecute=true
RestrictSUIDSGID=true
SystemCallArchitectures=native
";

/// `flow-link.service`. The connector watches the machine's network through
/// a netlink socket, so that family is allowed next to the internet ones.
pub fn link_unit() -> String {
    format!(
        "[Unit]\n\
         Description=Flow remote access\n\
         After=network-online.target\n\
         Wants=network-online.target\n\
         StartLimitIntervalSec=0\n\
         \n\
         [Service]\n\
         Type=simple\n\
         User={LINK_USER}\n\
         Group={LINK_USER}\n\
         ExecStart={BIN} run --dir {STATE_DIR}\n\
         Restart=always\n\
         RestartSec=2\n\
         {HARDENING}\
         RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX AF_NETLINK\n\
         CapabilityBoundingSet=\n\
         ReadWritePaths={STATE_DIR}\n\
         \n\
         [Install]\n\
         WantedBy=multi-user.target\n"
    )
}

/// `flow-relay.service`. The one capability it has lets it listen on 443.
pub fn relay_unit() -> String {
    format!(
        "[Unit]\n\
         Description=Flow relay\n\
         After=network-online.target\n\
         Wants=network-online.target\n\
         StartLimitIntervalSec=0\n\
         \n\
         [Service]\n\
         Type=simple\n\
         User={RELAY_USER}\n\
         Group={RELAY_USER}\n\
         ExecStart={RELAY_BIN} --config-path {RELAY_TOML}\n\
         Restart=always\n\
         RestartSec=2\n\
         {HARDENING}\
         RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX\n\
         AmbientCapabilities=CAP_NET_BIND_SERVICE\n\
         CapabilityBoundingSet=CAP_NET_BIND_SERVICE\n\
         \n\
         [Install]\n\
         WantedBy=multi-user.target\n"
    )
}

/// `relay.toml`. `relay_urls` is the relay's own address: the relay refuses
/// to start with protocol v3 as its minimum unless it knows it.
pub fn relay_toml(url: &str, token: &str) -> Result<String> {
    if !validate::is_https_url(url) || !validate::is_token(token) {
        bail!("the relay's settings are not valid");
    }
    // Both values are checked above to hold nothing that needs escaping.
    Ok(format!(
        "enable_relay = true\n\
         http_bind_addr = \"127.0.0.1:8480\"\n\
         enable_quic_addr_discovery = true\n\
         enable_metrics = false\n\
         access.shared_token = [\"{token}\"]\n\
         min_protocol_version = \"iroh-relay-v3\"\n\
         relay_urls = [\"{url}/\"]\n\
         \n\
         [tls]\n\
         https_bind_addr = \"0.0.0.0:443\"\n\
         quic_bind_addr = \"0.0.0.0:7842\"\n\
         cert_mode = \"Manual\"\n\
         manual_cert_path = \"{RELAY_PEM}\"\n\
         manual_key_path = \"{RELAY_KEY}\"\n"
    ))
}

/// What a machine that becomes the relay needs on top of a machine's plan.
pub struct RelaySetup {
    /// The address the person typed on the laptop.
    pub addr: Ipv4Addr,
    pub tls_key: TlsKey,
    /// The certificate chain: the relay's own, then the authority's. PEM.
    pub cert_chain: String,
    /// The relay's own certificate.
    pub leaf: CertificateDer<'static>,
    pub download: Download,
}

/// Everything the installer needs, already checked.
pub struct Plan {
    pub role: Role,
    /// The account Flow works as.
    pub user: User,
    pub device_key: SecretKey,
    /// The relay this machine's connector uses.
    pub relay: RelayCfg,
    /// The list-signing public key it trusts, hex.
    pub root: String,
    pub list: Verified,
    pub ssh_keys: Vec<String>,
    pub relay_setup: Option<RelaySetup>,
}

/// `install.json`: what joining added that `leave` must take away again.
#[derive(Serialize, Deserialize, Default)]
struct InstallRecord {
    v: u32,
    user: String,
    /// The exact lines added to the account's `authorized_keys`.
    #[serde(default)]
    keys: Vec<String>,
}

/// Joining changes the system, so it needs root, and it sets up services,
/// so it needs systemd.
pub fn preflight(sys: &dyn System) -> Result<()> {
    if !sys.is_root() {
        bail!("this needs root: run the line again with sudo in front of it");
    }
    if !sys.has_systemd() {
        bail!(
            "this machine is not run by systemd; Flow's remote access needs a Linux machine with systemd"
        );
    }
    Ok(())
}

/// Step 1: the account Flow works as.
pub fn account(sys: &dyn System) -> Result<User> {
    let name = match sys.sudo_user().filter(|name| name != "root") {
        Some(name) => name,
        None => sys
            .current_user()
            .ok_or_else(|| anyhow!("can't tell which account this is"))?,
    };
    sys.user(&name)?
        .ok_or_else(|| anyhow!("the account {name} does not exist on this machine"))
}

/// The machine's identity from an earlier join, when there is one.
pub fn existing_device_key(sys: &dyn System) -> Option<SecretKey> {
    let bytes = sys
        .read(&Path::new(STATE_DIR).join("device.key"), 256)
        .ok()?;
    let text = std::str::from_utf8(&bytes).ok()?.trim();
    let mut raw = [0u8; 32];
    (text.len() == 64).then_some(())?;
    hex::decode_to_slice(text, &mut raw).ok()?;
    Some(SecretKey::from_bytes(&raw))
}

/// The relay's TLS key from an earlier set-up, when there is a usable one.
pub fn existing_tls_key(sys: &dyn System) -> Option<TlsKey> {
    let bytes = sys.read(Path::new(RELAY_KEY), 16 * 1024).ok()?;
    ca::tls_key_from_pem(std::str::from_utf8(&bytes).ok()?).ok()
}

fn systemctl(sys: &dyn System, args: &[&str], what: &str) -> Result<()> {
    let mut argv = vec!["systemctl"];
    argv.extend_from_slice(args);
    sys.must(&argv, SLOW, what).map(|_| ())
}

/// Stops a unit if it is there. Failing to stop something that is not
/// running is not a failure.
pub fn stop_unit(sys: &dyn System, unit: &str) {
    let _ = sys.run(&["systemctl", "stop", unit], SLOW);
}

fn ensure_user(sys: &dyn System, name: &str) -> Result<User> {
    if let Some(user) = sys.user(name)? {
        return Ok(user);
    }
    let shell = ["/usr/sbin/nologin", "/sbin/nologin", "/bin/false"]
        .into_iter()
        .find(|path| sys.exists(Path::new(path)))
        .unwrap_or("/bin/false");
    sys.must(
        &[
            "useradd",
            "--system",
            "--user-group",
            "--no-create-home",
            "--home-dir",
            "/nonexistent",
            "--shell",
            shell,
            name,
        ],
        QUICK,
        &format!("making the account {name}"),
    )?;
    sys.user(name)?
        .ok_or_else(|| anyhow!("the account {name} was made but can't be found"))
}

/// True when `content` already lets this exact key in, whatever options or
/// comment its line carries.
fn has_key(content: &str, kind: &str, blob: &str) -> bool {
    let wanted = format!("{kind} {blob}");
    content.lines().any(|line| {
        let line = line.trim();
        if line.starts_with('#') {
            return false;
        }
        line.match_indices(&wanted).any(|(at, _)| {
            let before = line.get(..at).unwrap_or("");
            let after = line.get(at + wanted.len()..).unwrap_or("");
            (before.is_empty() || before.ends_with([' ', '\t']))
                && (after.is_empty() || after.starts_with([' ', '\t']))
        })
    })
}

/// At most this much of an `authorized_keys` file is read.
const KEYS_FILE_MAX: usize = 4 * 1024 * 1024;

/// Step 5: lets Flow's keys in, from this machine itself only. Existing
/// lines are never removed or reordered. Returns the lines that were added.
///
/// The file is in the account's home, where the account can put a link at
/// any moment, so it is read and replaced through [`System::edit_home_file`]
/// and never by its path.
pub fn add_ssh_keys(sys: &dyn System, user: &User, keys: &[String]) -> Result<Vec<String>> {
    if keys.is_empty() {
        return Ok(Vec::new());
    }
    let mut wanted = Vec::new();
    for key in keys {
        if !validate::is_ssh_key(key) {
            bail!("an ssh key is not valid");
        }
        let Some((kind, blob)) = validate::ssh_key_identity(key) else {
            bail!("an ssh key is not valid")
        };
        wanted.push((key, kind, blob));
    }
    let mut added = Vec::new();
    sys.edit_home_file(
        user,
        ".ssh",
        "authorized_keys",
        KEYS_FILE_MAX,
        true,
        &mut |existing| {
            let mut content = match existing {
                Some(bytes) => std::str::from_utf8(bytes)
                    .map_err(|_| anyhow!("the account's authorized_keys file is not text"))?
                    .to_string(),
                None => String::new(),
            };
            added.clear();
            for (key, kind, blob) in &wanted {
                if has_key(&content, kind, blob) {
                    continue;
                }
                let line = format!("from=\"127.0.0.1,::1\" {key}");
                if !content.is_empty() && !content.ends_with('\n') {
                    content.push('\n');
                }
                content.push_str(&line);
                content.push('\n');
                added.push(line);
            }
            Ok((!added.is_empty()).then(|| content.into_bytes()))
        },
    )?;
    Ok(added)
}

/// True when something that speaks SSH answers at `addr`.
fn ssh_answers(addr: SocketAddr) -> bool {
    let Ok(mut tcp) = TcpStream::connect_timeout(&addr, Duration::from_secs(3)) else {
        return false;
    };
    let _ = tcp.set_read_timeout(Some(Duration::from_secs(5)));
    let mut seen = Vec::new();
    let mut buf = [0u8; 64];
    while seen.len() < 8 {
        match tcp.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => seen.extend_from_slice(buf.get(..n).unwrap_or(&[])),
        }
    }
    seen.starts_with(b"SSH-2.0-") || seen.starts_with(b"SSH-1.99-")
}

fn wait_until(limit: Duration, mut check: impl FnMut() -> bool) -> bool {
    let started = Instant::now();
    loop {
        if check() {
            return true;
        }
        if started.elapsed() >= limit {
            return false;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// The SSH server answers on this machine. This only looks: a machine's SSH
/// server, its ports and its firewall are the person's, and Flow never
/// starts, enables or changes any of them. Without one, joining stops here
/// and says what to do.
pub fn check_sshd(sys: &dyn System) -> Result<()> {
    if ssh_answers(sys.ssh_addr()) {
        return Ok(());
    }
    bail!(
        "this machine's SSH server isn't running, and Flow reaches a machine through it; start it (on most systems: sudo systemctl enable --now ssh), then run the line again"
    )
}

/// Downloads `download.url` and checks it against its SHA-256.
pub fn fetch(sys: &dyn System, download: &Download) -> Result<Vec<u8>> {
    if !validate::is_https_url(&download.url) || !validate::is_sha256_hex(&download.sha256) {
        bail!("the download is not valid");
    }
    sys.make_dir(Path::new(LIB_DIR), Owner::ROOT, 0o755)?;
    // In a folder only root can write, so nobody can put a link in the way.
    let tmp = Path::new(LIB_DIR).join(format!(".download.{}", std::process::id()));
    let tmp_text = tmp.to_string_lossy().into_owned();
    let max = DOWNLOAD_MAX.to_string();
    let result = (|| {
        sys.remove_file(&tmp)?;
        sys.must(
            &[
                "curl",
                // First, or it does nothing: root's own `.curlrc` is not
                // read, so nothing in it can change where this goes or what
                // it trusts.
                "-q",
                "-fsSL",
                // The address is used as it is: no braces or brackets in it
                // are taken as a pattern for more addresses.
                "--globoff",
                "--proto",
                "=https",
                "--proto-redir",
                "=https",
                "--max-time",
                "600",
                "--max-filesize",
                &max,
                "-o",
                &tmp_text,
                &download.url,
            ],
            Duration::from_secs(660),
            "the download",
        )?;
        let bytes = sys
            .read(&tmp, DOWNLOAD_MAX)
            .context("reading the download")?;
        let digest = hex::encode(Sha256::digest(&bytes));
        if !digest.eq_ignore_ascii_case(&download.sha256) {
            bail!("the download is not the file that was expected (its checksum is different)");
        }
        Ok(bytes)
    })();
    let _ = sys.remove_file(&tmp);
    result
}

/// Takes the relay program out of upstream's release archive: a gzipped tar
/// that holds one regular file named `iroh-relay`. Nothing else is taken
/// out, and an archive with a link, an absolute path or `..` in it is
/// refused whole.
pub fn extract_relay(archive: &[u8]) -> Result<Vec<u8>> {
    // An archive can unpack to far more than its size: stop reading early.
    let unpacked = flate2::read::GzDecoder::new(archive).take(RELAY_MAX + 16 * 1024 * 1024);
    let mut tar = tar::Archive::new(unpacked);
    let mut found: Option<Vec<u8>> = None;
    let bad = || anyhow!("the relay's archive is not what was expected");
    for entry in tar.entries().map_err(|_| bad())? {
        let mut entry = entry.map_err(|_| bad())?;
        let kind = entry.header().entry_type();
        let path: PathBuf = entry.path().map_err(|_| bad())?.into_owned();
        let mut names = Vec::new();
        for part in path.components() {
            match part {
                Component::CurDir => {}
                Component::Normal(name) => names.push(name.to_owned()),
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    bail!("the relay's archive holds a path that leaves it")
                }
            }
        }
        if kind.is_dir() {
            continue;
        }
        if kind != tar::EntryType::Regular {
            bail!("the relay's archive holds something that is not a plain file");
        }
        if names.len() != 1
            || names.first().map(|n| n.as_os_str()) != Some(std::ffi::OsStr::new("iroh-relay"))
        {
            continue;
        }
        if found.is_some() {
            bail!("the relay's archive holds the relay twice");
        }
        if entry.header().size().map_err(|_| bad())? > RELAY_MAX {
            bail!("the relay program is larger than expected");
        }
        let mut bytes = Vec::new();
        (&mut entry)
            .take(RELAY_MAX + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| bad())?;
        if bytes.len() as u64 > RELAY_MAX {
            bail!("the relay program is larger than expected");
        }
        found = Some(bytes);
    }
    found
        .filter(|bytes| !bytes.is_empty())
        .ok_or_else(|| anyhow!("the relay's archive does not hold the relay"))
}

/// Completes a TLS handshake with the relay at `at`, trusting only the
/// authority, for the address the laptop will use, and checks that the
/// certificate it presents is the one just installed and that it answers
/// HTTP.
pub fn check_relay_answers(
    at: SocketAddr,
    addr: Ipv4Addr,
    ca_pem: &str,
    leaf: &CertificateDer<'_>,
) -> Result<()> {
    let roots = parse_pem_certs(ca_pem)?;
    let config = iroh::tls::CaTlsConfig::custom_roots(roots)
        .client_config(iroh::tls::default_provider())
        .map_err(|e| anyhow!("{e}"))?;
    let name = ServerName::IpAddress(std::net::IpAddr::V4(addr).into());
    let mut tls =
        rustls::ClientConnection::new(Arc::new(config), name).map_err(|e| anyhow!("{e}"))?;
    let mut tcp = TcpStream::connect_timeout(&at, Duration::from_secs(3))
        .map_err(|e| anyhow!("nothing answers on port {}: {e}", at.port()))?;
    tcp.set_read_timeout(Some(Duration::from_secs(5)))?;
    tcp.set_write_timeout(Some(Duration::from_secs(5)))?;
    while tls.is_handshaking() {
        tls.complete_io(&mut tcp)
            .map_err(|e| anyhow!("the relay's certificate was not accepted: {e}"))?;
    }
    let presented = tls.peer_certificates().and_then(|certs| certs.first());
    if presented.map(|c| c.as_ref()) != Some(leaf.as_ref()) {
        bail!("the relay answers with another certificate than the one that was installed");
    }
    let mut stream = rustls::Stream::new(&mut tls, &mut tcp);
    stream.write_all(
        format!("GET / HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n").as_bytes(),
    )?;
    let mut seen = Vec::new();
    let mut buf = [0u8; 256];
    while seen.len() < 7 {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => seen.extend_from_slice(buf.get(..n).unwrap_or(&[])),
        }
    }
    if !seen.starts_with(b"HTTP/1.") {
        bail!("the relay accepted the connection but did not answer");
    }
    Ok(())
}

fn unit_active(sys: &dyn System, unit: &str) -> bool {
    sys.run(&["systemctl", "is-active", "--quiet", unit], QUICK)
        .is_ok_and(|out| out.ok())
}

/// True unless the unit is down for good: it runs, it is starting, or it is
/// still on its way down. A unit that does not exist is not running.
fn unit_still_up(sys: &dyn System, unit: &str) -> bool {
    sys.run(&["systemctl", "is-active", unit], QUICK)
        .is_ok_and(|out| {
            out.ok()
                || matches!(
                    out.stdout.trim(),
                    "activating" | "deactivating" | "reloading" | "refreshing"
                )
        })
}

/// A unit that is active now and still active a moment later: one that
/// starts and falls over is not counted as running.
fn wait_active(sys: &dyn System, unit: &str) -> bool {
    wait_until(Duration::from_secs(15), || {
        if !unit_active(sys, unit) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(500));
        unit_active(sys, unit)
    })
}

#[derive(Deserialize)]
struct StatusFile {
    relay: String,
    #[serde(default)]
    detail: String,
}

fn connector_status(sys: &dyn System) -> Option<StatusFile> {
    let bytes = sys
        .read(&Path::new(STATE_DIR).join("status.json"), 16 * 1024)
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Steps 2 to 7, up to but not including starting anything: accounts, the
/// program, the state folder, the ssh keys, and for a relay its program,
/// key, certificate, settings and unit. Before any of it, the checks that
/// change nothing, the SSH server among them.
pub fn prepare(sys: &dyn System, plan: &Plan, say: &dyn Fn(&str)) -> Result<()> {
    preflight(sys)?;
    if !matches!(plan.role, Role::Machine | Role::Relay)
        || (plan.role == Role::Relay) != plan.relay_setup.is_some()
    {
        bail!("the plan does not fit this machine's role");
    }
    plan.relay.validate()?;
    // Before anything is stopped, made or written: without an SSH server
    // there is nothing for remote access to reach.
    check_sshd(sys)?;

    // A connector from an earlier join must not start in the middle of this.
    stop_unit(sys, LINK_UNIT);

    say("Setting up Flow's remote access on this machine…");
    let link_user = ensure_user(sys, LINK_USER)?;
    let relay_user = match plan.relay_setup {
        Some(_) => Some(ensure_user(sys, RELAY_USER)?),
        None => None,
    };

    // The program itself.
    sys.make_dir(Path::new(LIB_DIR), Owner::ROOT, 0o755)?;
    let exe = sys.current_exe()?;
    if exe != Path::new(BIN) {
        let bytes = sys
            .read(&exe, DOWNLOAD_MAX)
            .with_context(|| format!("reading {}", exe.display()))?;
        sys.write(Path::new(BIN), &bytes, Owner::ROOT, 0o755)?;
    }

    // Its state. The identity is kept when there is one.
    let owner = Owner::of(&link_user);
    let state = Path::new(STATE_DIR);
    sys.make_dir(state, owner, 0o700)?;
    sys.remove_file(&state.join("status.json"))?;
    sys.write(
        &state.join("device.key"),
        keys::device_key_file(&plan.device_key).as_bytes(),
        owner,
        0o600,
    )?;
    let config = Config {
        v: 1,
        role: plan.role,
        relay: Some(plan.relay.clone()),
        root: Some(plan.root.clone()),
    };
    let mut config_text = serde_json::to_string(&config)?;
    config_text.push('\n');
    sys.write(
        &state.join("config.json"),
        config_text.as_bytes(),
        owner,
        0o600,
    )?;
    sys.write(
        &state.join("list.json"),
        format!("{}\n", plan.list.envelope).as_bytes(),
        owner,
        0o600,
    )?;
    // Joining is root on this machine saying: trust this list from here on.
    let mut serials = SerialState {
        v: 1,
        ..Default::default()
    };
    serials.record(&plan.list);
    serials.signed = 0;
    let mut serials_text = serde_json::to_string(&serials)?;
    serials_text.push('\n');
    sys.write(
        &state.join("state.json"),
        serials_text.as_bytes(),
        owner,
        0o600,
    )?;

    // Flow's keys.
    let added = add_ssh_keys(sys, &plan.user, &plan.ssh_keys)?;
    let mut record: InstallRecord = sys
        .read(Path::new(INSTALL_RECORD), 1024 * 1024)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(|record: &InstallRecord| record.v == 1 && record.user == plan.user.name)
        .unwrap_or_default();
    record.v = 1;
    record.user = plan.user.name.clone();
    for line in added {
        if !record.keys.contains(&line) {
            record.keys.push(line);
        }
    }
    let mut record_text = serde_json::to_string(&record)?;
    record_text.push('\n');
    sys.write(
        Path::new(INSTALL_RECORD),
        record_text.as_bytes(),
        Owner::ROOT,
        0o600,
    )?;

    if let (Some(setup), Some(relay_user)) = (&plan.relay_setup, &relay_user) {
        say("Downloading the relay…");
        let archive = fetch(sys, &setup.download)?;
        let program = extract_relay(&archive)?;
        sys.write(Path::new(RELAY_BIN), &program, Owner::ROOT, 0o755)?;
        sys.must(
            &[RELAY_BIN, "--version"],
            QUICK,
            "starting the relay program",
        )?;

        let owner = Owner::of(relay_user);
        sys.make_dir(Path::new(ETC_DIR), Owner::ROOT, 0o755)?;
        sys.write(
            Path::new(RELAY_KEY),
            setup.tls_key.private_pem.as_bytes(),
            owner,
            0o600,
        )?;
        sys.write(
            Path::new(RELAY_PEM),
            setup.cert_chain.as_bytes(),
            owner,
            0o600,
        )?;
        sys.write(
            Path::new(RELAY_TOML),
            relay_toml(&plan.relay.url, &plan.relay.token)?.as_bytes(),
            owner,
            0o600,
        )?;
        sys.write(
            Path::new(RELAY_UNIT_PATH),
            relay_unit().as_bytes(),
            Owner::ROOT,
            0o644,
        )?;
    }
    sys.write(
        Path::new(LINK_UNIT_PATH),
        link_unit().as_bytes(),
        Owner::ROOT,
        0o644,
    )?;
    systemctl(sys, &["daemon-reload"], "reloading the service manager")?;
    Ok(())
}

/// Steps 7 and 8, the starting half: the relay (when this machine is it),
/// then the connector, each checked to be running and answering.
pub fn start(sys: &dyn System, plan: &Plan, say: &dyn Fn(&str)) -> Result<()> {
    let started = start_units(sys, plan, say);
    if started.is_err() {
        halt(sys, plan);
    }
    started
}

/// Stops what [`start_units`] started, and keeps it from starting with the
/// machine. A join that failed leaves nothing running: a service that could
/// not come up would otherwise be started again every two seconds, for a
/// laptop that is not going to call.
pub fn halt(sys: &dyn System, plan: &Plan) {
    let _ = sys.run(&["systemctl", "disable", "--now", LINK_UNIT], SLOW);
    if plan.relay_setup.is_some() {
        let _ = sys.run(&["systemctl", "disable", "--now", RELAY_UNIT], SLOW);
    }
}

/// Whether the relay's service is running right now.
pub fn relay_is_running(sys: &dyn System) -> bool {
    sys.run(&["systemctl", "is-active", "--quiet", RELAY_UNIT], QUICK)
        .is_ok_and(|out| out.ok())
}

/// [`start`] without the stopping: for a caller that still has something to
/// say through the relay when it failed, and calls [`halt`] afterwards.
pub fn start_units(sys: &dyn System, plan: &Plan, say: &dyn Fn(&str)) -> Result<()> {
    if let Some(setup) = &plan.relay_setup {
        say("Starting the relay…");
        systemctl(sys, &["enable", RELAY_UNIT], "enabling the relay")?;
        systemctl(sys, &["restart", RELAY_UNIT], "starting the relay")?;
        if !wait_active(sys, RELAY_UNIT) {
            bail!("the relay did not stay running; `journalctl -u {RELAY_UNIT}` says why");
        }
        let at = sys.relay_https_addr();
        let mut last = String::new();
        let answers = wait_until(Duration::from_secs(20), || {
            match check_relay_answers(at, setup.addr, &plan.relay.ca, &setup.leaf) {
                Ok(()) => true,
                Err(e) => {
                    last = format!("{e:#}");
                    false
                }
            }
        });
        if !answers {
            bail!("the relay is running but does not answer: {last}");
        }
    }
    say("Starting Flow's remote access…");
    sys.remove_file(&Path::new(STATE_DIR).join("status.json"))?;
    systemctl(sys, &["enable", LINK_UNIT], "enabling remote access")?;
    systemctl(sys, &["restart", LINK_UNIT], "starting remote access")?;
    if !wait_active(sys, LINK_UNIT) {
        bail!("remote access did not stay running; `journalctl -u {LINK_UNIT}` says why");
    }
    let online = wait_until(Duration::from_secs(45), || {
        connector_status(sys).is_some_and(|s| s.relay == "connected")
    });
    if !online {
        let why = match connector_status(sys) {
            Some(status) if !status.detail.is_empty() => {
                validate::display_text(&status.detail, 300)
            }
            Some(status) => validate::display_text(&status.relay, 40),
            None => "it did not report".to_string(),
        };
        bail!("remote access is running but can't reach the relay: {why}");
    }
    Ok(())
}

/// What `leave` says first, on a line of its own: from here the removal
/// runs, and ends by itself. Asked over a session that came in through this
/// machine's own remote access, these are the last words that arrive
/// (stopping the connector cuts that session, and the exit code with it), so
/// whoever asked reads this line to know that it ran.
pub const LEAVING: &str = "flow-link: leaving";

/// How long `LEAVING` gets to arrive before the connection it may travel
/// on is cut.
pub const LEAVING_TRAVEL: Duration = Duration::from_secs(1);

/// `flow-link leave`: takes Flow's remote access off this machine. `travel`
/// is the moment between saying so and starting (`LEAVING_TRAVEL`). Its
/// services are stopped first, and only when they are down is anything
/// removed.
pub fn leave(sys: &dyn System, say: &dyn Fn(&str), travel: Duration) -> Result<()> {
    if !sys.is_root() {
        bail!("this needs root: run it again with sudo in front of it");
    }
    say(LEAVING);
    std::thread::sleep(travel);
    // Stop and disable. A unit that is not there is not a failure.
    for unit in [LINK_UNIT, RELAY_UNIT] {
        let _ = sys.run(&["systemctl", "disable", "--now", unit], SLOW);
    }
    // A service that did not stop would go on answering with its files
    // taken from under it, and with nothing left here to stop it by. So
    // nothing is removed, this says so, and it can be run again.
    for unit in [LINK_UNIT, RELAY_UNIT] {
        if unit_still_up(sys, unit) {
            bail!(
                "{unit} did not stop, so nothing was removed and Flow's remote access is still on this machine; run this again, and if it does not stop then either, `journalctl -u {unit}` says why"
            );
        }
    }
    crate::update::stop_pending_timer(sys);

    // The key lines joining added, and only those.
    let record: Option<InstallRecord> = sys
        .read(Path::new(INSTALL_RECORD), 1024 * 1024)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    if let Some(record) = record.filter(|r| r.v == 1 && validate::is_user_name(&r.user))
        && let Ok(Some(user)) = sys.user(&record.user)
    {
        // Through the open folder and the open file, like the lines were
        // added: the account may have put a link there since. A file that
        // can't be changed safely is left as it is, and the rest of leaving
        // goes on.
        let edited = sys.edit_home_file(
            &user,
            ".ssh",
            "authorized_keys",
            KEYS_FILE_MAX,
            false,
            &mut |existing| {
                let Some(text) = existing.and_then(|bytes| std::str::from_utf8(bytes).ok()) else {
                    return Ok(None);
                };
                let kept: Vec<&str> = text
                    .lines()
                    .filter(|line| !record.keys.iter().any(|added| added == line))
                    .collect();
                if kept.len() == text.lines().count() {
                    return Ok(None);
                }
                let mut content = kept.join("\n");
                if !content.is_empty() {
                    content.push('\n');
                }
                Ok(Some(content.into_bytes()))
            },
        );
        if let Err(e) = edited {
            say(&format!(
                "Flow's lines in {}'s authorized_keys were left in place: {}",
                user.name,
                validate::display_text(&format!("{e:#}"), 300)
            ));
        }
    }

    sys.remove_dir_all(Path::new(STATE_DIR))?;
    sys.remove_dir_all(Path::new(ETC_DIR))?;
    sys.remove_file(Path::new(LINK_UNIT_PATH))?;
    sys.remove_file(Path::new(RELAY_UNIT_PATH))?;
    let _ = sys.run(&["systemctl", "daemon-reload"], SLOW);
    for name in [LINK_USER, RELAY_USER] {
        if sys.user(name).ok().flatten().is_some() {
            let _ = sys.run(&["userdel", name], QUICK);
        }
    }
    // The program's own folder goes last: this is the program running.
    sys.remove_dir_all(Path::new(LIB_DIR))?;
    say("Flow's remote access is off this machine.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn tar_gz(entries: &[(&str, tar::EntryType, &[u8])]) -> Vec<u8> {
        let mut builder = tar::Builder::new(Vec::new());
        for (name, kind, data) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(*kind);
            header.set_mode(0o755);
            header.set_size(data.len() as u64);
            // Written by hand so that names a careful archiver would refuse
            // still get in.
            let field = &mut header.as_old_mut().name;
            field[..name.len()].copy_from_slice(name.as_bytes());
            if kind.is_symlink() || kind.is_hard_link() {
                header.set_link_name("iroh-relay").unwrap();
            }
            header.set_cksum();
            builder.append(&header, *data).unwrap();
        }
        let tar = builder.into_inner().unwrap();
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&tar).unwrap();
        gz.finish().unwrap()
    }

    const FILE: tar::EntryType = tar::EntryType::Regular;

    #[test]
    fn the_relay_is_taken_out_of_its_archive() {
        let archive = tar_gz(&[
            ("./", tar::EntryType::Directory, b""),
            ("./iroh-relay", FILE, b"relay program"),
        ]);
        assert_eq!(extract_relay(&archive).unwrap(), b"relay program");
        let archive = tar_gz(&[("iroh-relay", FILE, b"relay program")]);
        assert_eq!(extract_relay(&archive).unwrap(), b"relay program");
        // Another plain file beside it is left alone.
        let archive = tar_gz(&[
            ("./README", FILE, b"words"),
            ("./iroh-relay", FILE, b"relay program"),
        ]);
        assert_eq!(extract_relay(&archive).unwrap(), b"relay program");
    }

    #[test]
    fn archives_that_are_not_what_was_expected_are_refused() {
        // No relay in it, or only one in a folder.
        assert!(extract_relay(&tar_gz(&[("./other", FILE, b"x")])).is_err());
        assert!(extract_relay(&tar_gz(&[("./bin/iroh-relay", FILE, b"x")])).is_err());
        assert!(extract_relay(&tar_gz(&[("./iroh-relay", FILE, b"")])).is_err());
        // Twice.
        assert!(
            extract_relay(&tar_gz(&[
                ("./iroh-relay", FILE, b"x"),
                ("iroh-relay", FILE, b"y")
            ]))
            .is_err()
        );
        // Links, whatever they are called.
        assert!(extract_relay(&tar_gz(&[("./iroh-relay", tar::EntryType::Symlink, b"")])).is_err());
        assert!(
            extract_relay(&tar_gz(&[
                ("./iroh-relay", FILE, b"x"),
                ("./also", tar::EntryType::Link, b"")
            ]))
            .is_err()
        );
        // Paths that leave the archive.
        assert!(extract_relay(&tar_gz(&[("/iroh-relay", FILE, b"x")])).is_err());
        assert!(extract_relay(&tar_gz(&[("../iroh-relay", FILE, b"x")])).is_err());
        assert!(
            extract_relay(&tar_gz(&[
                ("./iroh-relay", FILE, b"x"),
                ("a/../../b", FILE, b"y")
            ]))
            .is_err()
        );
        // Devices and pipes.
        assert!(extract_relay(&tar_gz(&[("./iroh-relay", tar::EntryType::Fifo, b"")])).is_err());
        // Not an archive at all.
        assert!(extract_relay(b"not gzip").is_err());
        assert!(extract_relay(&[]).is_err());
    }

    #[test]
    fn a_relay_larger_than_the_limit_is_refused() {
        // The header claims more than the limit; the data need not be there.
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(FILE);
        header.set_path("iroh-relay").unwrap();
        header.set_size(RELAY_MAX + 1);
        header.set_cksum();
        let mut tar = header.as_bytes().to_vec();
        tar.extend_from_slice(&[0u8; 1024]);
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gz.write_all(&tar).unwrap();
        assert!(extract_relay(&gz.finish().unwrap()).is_err());
    }

    #[test]
    fn a_key_that_is_already_let_in_is_found() {
        let content = "# ssh-ed25519 AAAAone commented\nfrom=\"127.0.0.1,::1\" ssh-ed25519 AAAAtwo flow\nssh-rsa AAAAthree tester@example.com\n";
        assert!(has_key(content, "ssh-ed25519", "AAAAtwo"));
        assert!(has_key(content, "ssh-rsa", "AAAAthree"));
        assert!(!has_key(content, "ssh-ed25519", "AAAAone"));
        // A key that only starts the same is another key.
        assert!(!has_key(content, "ssh-ed25519", "AAAAtw"));
        assert!(!has_key(content, "ssh-rsa", "AAAAthreeX"));
    }

    #[test]
    fn the_units_carry_the_hardening() {
        for unit in [link_unit(), relay_unit()] {
            for line in [
                "NoNewPrivileges=true",
                "ProtectSystem=strict",
                "ProtectHome=true",
                "PrivateTmp=true",
                "PrivateDevices=true",
                "ProtectKernelTunables=true",
                "ProtectKernelModules=true",
                "ProtectControlGroups=true",
                "RestrictNamespaces=true",
                "LockPersonality=true",
                "MemoryDenyWriteExecute=true",
                "RestrictSUIDSGID=true",
                "SystemCallArchitectures=native",
                "Restart=always",
                "RestartSec=2",
            ] {
                assert!(
                    unit.lines().any(|l| l == line),
                    "{line} is missing from\n{unit}"
                );
            }
        }
        let link = link_unit();
        assert!(link.lines().any(|l| l == "User=flow-link"));
        assert!(
            link.lines().any(|l| l
                == "ExecStart=/usr/local/lib/flow-link/flow-link run --dir /var/lib/flow-link")
        );
        assert!(link.lines().any(|l| l == "CapabilityBoundingSet="));
        assert!(
            link.lines()
                .any(|l| l == "ReadWritePaths=/var/lib/flow-link")
        );
        assert!(!link.contains("AmbientCapabilities"));
        let relay = relay_unit();
        assert!(relay.lines().any(|l| l == "User=flow-relay"));
        assert!(
            relay
                .lines()
                .any(|l| l == "AmbientCapabilities=CAP_NET_BIND_SERVICE")
        );
        assert!(
            relay
                .lines()
                .any(|l| l == "CapabilityBoundingSet=CAP_NET_BIND_SERVICE")
        );
        assert!(
            relay
                .lines()
                .any(|l| l == "RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX")
        );
        assert!(!relay.contains("ReadWritePaths"));
    }

    #[test]
    fn the_relay_settings_hold_only_checked_values() {
        let toml = relay_toml("https://203.0.113.5", "abcdefghijklmnopqrstuvwxyz012345").unwrap();
        assert!(toml.contains("access.shared_token = [\"abcdefghijklmnopqrstuvwxyz012345\"]"));
        assert!(toml.contains("relay_urls = [\"https://203.0.113.5/\"]"));
        assert!(toml.contains("min_protocol_version = \"iroh-relay-v3\""));
        assert!(toml.contains("cert_mode = \"Manual\""));
        assert!(relay_toml("https://203.0.113.5", "short").is_err());
        assert!(
            relay_toml(
                "https://203.0.113.5",
                "abcdefghijklmnop\"]\nenable_relay = false"
            )
            .is_err()
        );
        assert!(relay_toml("http://203.0.113.5", "abcdefghijklmnopqrstuvwxyz012345").is_err());
    }
}
