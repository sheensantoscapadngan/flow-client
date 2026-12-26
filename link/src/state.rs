//! The state folder: where each file is and what is in it.
//!
//! The laptop's folder is `<state>/link/`, mode 0700, every file 0600 unless
//! it has to be executable. A machine's is `/var/lib/flow-link/`. Both hold
//! `device.key`, `config.json`, `list.json` and `state.json`; the laptop's
//! also holds the root key, the relay's certificate authority, `hosts.json`,
//! the pipe scripts, the control socket and the log.

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, anyhow, bail};
use iroh::EndpointId;
use rustls::pki_types::{CertificateDer, pem::PemObject};
use serde::{Deserialize, Serialize};

use crate::{
    fsx, keys,
    list::{self, Kind, Verified},
    root::RootPub,
    validate,
};

/// The paths inside a state folder.
#[derive(Clone, Debug)]
pub struct Dir(PathBuf);

impl Dir {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Dir(path.into())
    }
    pub fn path(&self) -> &Path {
        &self.0
    }
    pub fn device_key(&self) -> PathBuf {
        self.0.join("device.key")
    }
    pub fn config(&self) -> PathBuf {
        self.0.join("config.json")
    }
    pub fn root(&self) -> PathBuf {
        self.0.join("root.json")
    }
    pub fn list(&self) -> PathBuf {
        self.0.join("list.json")
    }
    pub fn state(&self) -> PathBuf {
        self.0.join("state.json")
    }
    pub fn untold(&self) -> PathBuf {
        self.0.join("untold.json")
    }
    pub fn hosts(&self) -> PathBuf {
        self.0.join("hosts.json")
    }
    pub fn pipe_dir(&self) -> PathBuf {
        self.0.join("pipe")
    }
    pub fn pipe(&self, host: &str) -> PathBuf {
        self.pipe_dir().join(host)
    }
    pub fn ca_key(&self) -> PathBuf {
        self.0.join("ca.key")
    }
    pub fn ca_pem(&self) -> PathBuf {
        self.0.join("ca.pem")
    }
    pub fn sock(&self) -> PathBuf {
        self.0.join("link.sock")
    }
    pub fn lock(&self) -> PathBuf {
        self.0.join("link.lock")
    }
    pub fn log(&self) -> PathBuf {
        self.0.join("link.log")
    }
    /// Machines only: what the service last saw of the relay.
    pub fn status(&self) -> PathBuf {
        self.0.join("status.json")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Laptop,
    Machine,
    Relay,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Laptop => "laptop",
            Role::Machine => "machine",
            Role::Relay => "relay",
        }
    }
}

/// The relay a device goes through.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelayCfg {
    /// `https://203.0.113.5`
    pub url: String,
    /// The shared secret the relay asks every device for.
    pub token: String,
    /// The certificate authority that vouches for the relay, PEM.
    pub ca: String,
}

impl std::fmt::Debug for RelayCfg {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The token is a secret: never in a debug print.
        f.debug_struct("RelayCfg")
            .field("url", &self.url)
            .finish_non_exhaustive()
    }
}

impl RelayCfg {
    pub fn validate(&self) -> Result<()> {
        if !validate::is_https_url(&self.url) {
            bail!("the relay's address must start with https://");
        }
        self.url
            .parse::<iroh::RelayUrl>()
            .map_err(|_| anyhow!("the relay's address is not a URL"))?;
        if !validate::is_token(&self.token) {
            bail!("the relay's access token is not valid");
        }
        self.ca_certs()?;
        Ok(())
    }

    /// The certificate authority as DER certificates.
    pub fn ca_certs(&self) -> Result<Vec<CertificateDer<'static>>> {
        parse_pem_certs(&self.ca)
    }
}

/// Reads one or more certificates from PEM text.
pub fn parse_pem_certs(pem: &str) -> Result<Vec<CertificateDer<'static>>> {
    let certs: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(pem.as_bytes())
        .collect::<std::result::Result<_, _>>()
        .map_err(|_| anyhow!("the certificate is not readable"))?;
    if certs.is_empty() {
        bail!("no certificate found");
    }
    Ok(certs)
}

/// `config.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Config {
    pub v: u32,
    pub role: Role,
    pub relay: Option<RelayCfg>,
    /// Machines and relays: the list-signing public key they trust, hex.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let bytes = fsx::read_secret(path, 256 * 1024)
            .with_context(|| format!("reading {}", path.display()))?;
        let config: Config = serde_json::from_slice(&bytes)
            .with_context(|| format!("{} is not readable", path.display()))?;
        if config.v != 1 {
            bail!(
                "{} has version {}, this program reads version 1",
                path.display(),
                config.v
            );
        }
        if let Some(relay) = &config.relay {
            relay
                .validate()
                .with_context(|| format!("{}", path.display()))?;
        }
        Ok(config)
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let mut text = serde_json::to_string(self)?;
        text.push('\n');
        fsx::write_atomic(path, text.as_bytes(), 0o600)
            .with_context(|| format!("writing {}", path.display()))
    }
}

/// One machine the laptop can reach, as the laptop keeps it in memory.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Host {
    pub id: EndpointId,
    pub kind: Kind,
}

#[derive(Serialize, Deserialize)]
struct HostEntry {
    id: String,
    kind: String,
    pipe: String,
}

#[derive(Serialize, Deserialize)]
struct HostsFile {
    v: u32,
    hosts: BTreeMap<String, HostEntry>,
}

/// Reads `hosts.json`. A missing file is an empty map. Entries that do not
/// pass validation are dropped: the file is only ever a name for a device
/// that the signed list must also allow.
pub fn load_hosts(path: &Path) -> Result<BTreeMap<String, Host>> {
    let bytes = match fsx::read_limited(path, 4 * 1024 * 1024) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let file: HostsFile = serde_json::from_slice(&bytes)
        .with_context(|| format!("{} is not readable", path.display()))?;
    if file.v != 1 {
        bail!("{} has version {}", path.display(), file.v);
    }
    let mut hosts = BTreeMap::new();
    for (name, entry) in file.hosts {
        if !validate::is_host(&name) {
            continue;
        }
        let Some(id) = keys::parse_device_id(&entry.id) else {
            continue;
        };
        let kind = match entry.kind.as_str() {
            "machine" => Kind::Machine,
            "relay" => Kind::Relay,
            _ => continue,
        };
        hosts.insert(name, Host { id, kind });
    }
    Ok(hosts)
}

/// Writes `hosts.json`, the one file the engine and the app read. `pipe` is
/// the absolute path of each host's pipe script.
pub fn save_hosts(dir: &Dir, hosts: &BTreeMap<String, Host>) -> Result<()> {
    let file = HostsFile {
        v: 1,
        hosts: hosts
            .iter()
            .map(|(name, host)| {
                (
                    name.clone(),
                    HostEntry {
                        id: host.id.to_string(),
                        kind: host.kind.as_str().to_string(),
                        pipe: dir.pipe(name).to_string_lossy().into_owned(),
                    },
                )
            })
            .collect(),
    };
    let mut text = serde_json::to_string(&file)?;
    text.push('\n');
    let path = dir.hosts();
    fsx::write_atomic(&path, text.as_bytes(), 0o600)
        .with_context(|| format!("writing {}", path.display()))
}

/// A device that is off the list in force and may not know it: it was
/// removed while it could not be reached, it said it was leaving, or its
/// join did not finish. Until it hears, it still lets the laptop in. It is
/// told one signed list, the same one every time, when it answers again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Untold {
    /// The name it had, for the person.
    pub host: String,
    pub id: EndpointId,
    /// When it was remembered (unix seconds).
    pub since: u64,
    /// Not named to the person: a machine that said it was leaving, or one
    /// whose join did not finish. Told like any other.
    pub quiet: bool,
    /// The device refuses a list unless its serial is higher than this: the
    /// serial in force before it was removed, or the serial of the list a
    /// join sent it.
    pub above: u64,
    /// The envelope of the one list it is ever sent: the list that removed
    /// it. `None` after a join that did not finish, until a list with a
    /// serial above `above` is in force; that one is kept here from then on.
    pub list: Option<String>,
}

impl Untold {
    /// What tells one entry from another for the same device: a device that
    /// is removed again gets a new entry, and an answer to the old one must
    /// not take the new one away.
    pub fn key(&self) -> (EndpointId, u64, u64) {
        (self.id, self.since, self.above)
    }

    /// The list this device is to be sent, checked like a list from anywhere
    /// else: signed by the root key, without this device on it, and with a
    /// serial the device can take. `Ok(None)` while there is none yet. An
    /// `Err` is a list that must never be sent, and an entry to drop.
    pub fn removal(&self, root: &RootPub) -> Result<Option<Verified>> {
        let Some(envelope) = &self.list else {
            return Ok(None);
        };
        let verified = list::verify(envelope.as_bytes(), root)?;
        if verified.list.device(&self.id).is_some() {
            bail!("the list kept for a removed device still names it");
        }
        if verified.list.serial <= self.above {
            bail!("the list kept for a removed device is one it would refuse");
        }
        Ok(Some(verified))
    }
}

/// A device that stays away longer than this is not coming back, and is no
/// longer tried.
pub const UNTOLD_KEPT_SECS: u64 = 90 * 24 * 3600;
/// The most such devices kept; the oldest go first.
pub const UNTOLD_MAX: usize = 64;
/// The most bytes of lists kept for them, all together; the oldest go first.
pub const UNTOLD_LISTS_MAX: usize = 8 * 1024 * 1024;
/// `untold.json` is at most this large: its lists, each written as a JSON
/// string (which can double it), and the rest of the entries.
const UNTOLD_FILE_MAX: usize = 2 * UNTOLD_LISTS_MAX + 1024 * 1024;
/// The shape of `untold.json`. A file of another version holds nobody.
const UNTOLD_VERSION: u32 = 2;

#[derive(Serialize, Deserialize)]
struct UntoldEntry {
    host: String,
    id: String,
    since: u64,
    quiet: bool,
    above: u64,
    list: Option<String>,
}

#[derive(Serialize)]
struct UntoldFile<'a> {
    v: u32,
    devices: &'a [UntoldEntry],
}

#[derive(Deserialize)]
struct UntoldFileRead {
    v: u32,
    #[serde(default)]
    devices: Vec<serde_json::Value>,
}

/// Keeps who is still to be told within its bounds: [`UNTOLD_MAX`] devices
/// and [`UNTOLD_LISTS_MAX`] bytes of lists. The oldest go first.
pub fn trim_untold(untold: &mut Vec<Untold>) {
    // From the newest back: as many as fit.
    let mut bytes = 0usize;
    let mut keep = 0usize;
    for entry in untold.iter().rev() {
        bytes = bytes.saturating_add(entry.list.as_ref().map_or(0, String::len));
        if bytes > UNTOLD_LISTS_MAX || keep == UNTOLD_MAX {
            break;
        }
        keep += 1;
    }
    let extra = untold.len().saturating_sub(keep);
    untold.drain(..extra);
}

/// Reads `untold.json`. A file that is missing, can't be read or has
/// another version is an empty list. Every entry is checked by itself and
/// dropped when it does not pass: its name, its id, and the list it holds,
/// which must be signed by `root` and be a removal of that very device. A
/// time in the future (the clock was set back) counts as `now`, so that no
/// entry outlives [`UNTOLD_KEPT_SECS`].
pub fn load_untold(path: &Path, root: &RootPub, now: u64) -> Vec<Untold> {
    let Ok(bytes) = fsx::read_limited(path, UNTOLD_FILE_MAX) else {
        return Vec::new();
    };
    let Ok(file) = serde_json::from_slice::<UntoldFileRead>(&bytes) else {
        return Vec::new();
    };
    if file.v != UNTOLD_VERSION {
        return Vec::new();
    }
    let mut untold: Vec<Untold> = Vec::new();
    for entry in file.devices {
        let Ok(entry) = serde_json::from_value::<UntoldEntry>(entry) else {
            continue;
        };
        let Some(id) = keys::parse_device_id(&entry.id) else {
            continue;
        };
        if !validate::is_host(&entry.host) || untold.iter().any(|u| u.id == id) {
            continue;
        }
        let entry = Untold {
            host: entry.host,
            id,
            since: entry.since.min(now),
            quiet: entry.quiet,
            above: entry.above,
            list: entry.list,
        };
        if entry.removal(root).is_err() {
            continue;
        }
        untold.push(entry);
    }
    trim_untold(&mut untold);
    untold
}

/// Writes `untold.json`; with nobody left to tell, the file goes.
pub fn save_untold(dir: &Dir, untold: &[Untold]) -> Result<()> {
    let path = dir.untold();
    if untold.is_empty() {
        return match std::fs::remove_file(&path) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(e).with_context(|| format!("removing {}", path.display()))
            }
            _ => Ok(()),
        };
    }
    let devices: Vec<UntoldEntry> = untold
        .iter()
        .map(|u| UntoldEntry {
            host: u.host.clone(),
            id: u.id.to_string(),
            since: u.since,
            quiet: u.quiet,
            above: u.above,
            list: u.list.clone(),
        })
        .collect();
    let mut text = serde_json::to_string(&UntoldFile {
        v: UNTOLD_VERSION,
        devices: &devices,
    })?;
    text.push('\n');
    // A file that could not be read back would be an empty list.
    if text.len() > UNTOLD_FILE_MAX {
        bail!("{} would be larger than it may be", path.display());
    }
    fsx::write_atomic(&path, text.as_bytes(), 0o600)
        .with_context(|| format!("writing {}", path.display()))
}

/// `'text'` for /bin/sh, whatever is in `text`.
fn sh_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

/// The pipe script for `host`: what ssh runs as its ProxyCommand.
pub fn pipe_script(exe: &Path, sock: &Path, host: &str) -> String {
    format!(
        "#!/bin/sh\nexec {} pipe --sock {} --host {}\n",
        sh_quote(&exe.to_string_lossy()),
        sh_quote(&sock.to_string_lossy()),
        sh_quote(host)
    )
}

/// Writes the pipe script of every host and removes every other file in the
/// pipe folder, so the folder always mirrors the hosts.
pub fn sync_pipe_scripts(dir: &Dir, exe: &Path, hosts: &BTreeMap<String, Host>) -> Result<()> {
    let pipe_dir = dir.pipe_dir();
    fsx::ensure_private_dir(&pipe_dir).with_context(|| format!("making {}", pipe_dir.display()))?;
    for name in hosts.keys() {
        if !validate::is_host(name) {
            continue;
        }
        let path = dir.pipe(name);
        let script = pipe_script(exe, &dir.sock(), name);
        if std::fs::read(&path).ok().as_deref() == Some(script.as_bytes()) {
            continue;
        }
        fsx::write_atomic(&path, script.as_bytes(), 0o700)
            .with_context(|| format!("writing {}", path.display()))?;
    }
    if let Ok(entries) = std::fs::read_dir(&pipe_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            let known = name.to_str().is_some_and(|n| hosts.contains_key(n));
            if !known {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use iroh::SecretKey;

    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap()
    }

    fn host(n: u8, kind: Kind) -> Host {
        Host {
            id: SecretKey::from_bytes(&[n; 32]).public(),
            kind,
        }
    }

    #[test]
    fn the_laptop_config_has_the_documented_shape() {
        let dir = tmp();
        let path = dir.path().join("config.json");
        Config {
            v: 1,
            role: Role::Laptop,
            relay: None,
            root: None,
        }
        .save(&path)
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "{\"v\":1,\"role\":\"laptop\",\"relay\":null}\n"
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(Config::load(&path).unwrap().role, Role::Laptop);
    }

    #[test]
    fn a_config_with_a_bad_relay_is_refused() {
        let dir = tmp();
        let path = dir.path().join("config.json");
        let text = r#"{"v":1,"role":"machine","relay":{"url":"http://203.0.113.5","token":"abcdefghijklmnopqrstuv","ca":""},"root":"00"}"#;
        fsx::write_atomic(&path, text.as_bytes(), 0o600).unwrap();
        assert!(Config::load(&path).is_err());
        fsx::write_atomic(&path, br#"{"v":2,"role":"laptop","relay":null}"#, 0o600).unwrap();
        assert!(Config::load(&path).is_err());
    }

    #[test]
    fn the_token_is_not_in_a_debug_print() {
        let relay = RelayCfg {
            url: "https://203.0.113.5".into(),
            token: "invented-token-abcdef".into(),
            ca: String::new(),
        };
        assert!(!format!("{relay:?}").contains("invented-token"));
    }

    #[test]
    fn hosts_round_trip_with_their_pipe_paths() {
        let tmp = tmp();
        let dir = Dir::new(tmp.path());
        let mut hosts = BTreeMap::new();
        hosts.insert("tester@build-box".to_string(), host(2, Kind::Machine));
        hosts.insert("relay".to_string(), host(3, Kind::Relay));
        save_hosts(&dir, &hosts).unwrap();
        let v: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.hosts()).unwrap()).unwrap();
        assert_eq!(v["v"], 1);
        assert_eq!(v["hosts"]["tester@build-box"]["kind"], "machine");
        assert_eq!(
            v["hosts"]["tester@build-box"]["pipe"],
            dir.pipe("tester@build-box").to_string_lossy().as_ref()
        );
        assert_eq!(load_hosts(&dir.hosts()).unwrap(), hosts);
        assert_eq!(
            std::fs::metadata(dir.hosts()).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn bad_host_entries_are_dropped() {
        let tmp = tmp();
        let dir = Dir::new(tmp.path());
        let good = SecretKey::from_bytes(&[2; 32]).public();
        let text = format!(
            r#"{{"v":1,"hosts":{{"-oProxyCommand=x":{{"id":"{good}","kind":"machine","pipe":"/x"}},"ok":{{"id":"{good}","kind":"machine","pipe":"/x"}},"bad-id":{{"id":"zz","kind":"machine","pipe":"/x"}},"laptop":{{"id":"{good}","kind":"laptop","pipe":"/x"}}}}}}"#
        );
        std::fs::write(dir.hosts(), text).unwrap();
        let hosts = load_hosts(&dir.hosts()).unwrap();
        assert_eq!(hosts.keys().collect::<Vec<_>>(), vec!["ok"]);
        assert!(
            load_hosts(&tmp.path().join("missing.json"))
                .unwrap()
                .is_empty()
        );
    }

    /// A root key, and a list signed by it that names the devices `on`.
    fn signed(dir: &Path, serial: u64, on: &[u8]) -> (crate::root::RootKey, Verified) {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let root = crate::root::RootKey::load_or_create(&dir.join("root.json"), None)
                .await
                .unwrap();
            let devices = on
                .iter()
                .map(|n| list::Device {
                    id: host(*n, Kind::Machine).id,
                    kind: Kind::Machine,
                    name: format!("tester@box-{n}"),
                })
                .collect();
            let list = list::List {
                serial,
                issued: 1_800_000_000,
                devices,
            };
            let verified = list::sign(&list, &root).await.unwrap();
            (root, verified)
        })
    }

    fn untold_file(dir: &Dir, devices: serde_json::Value) {
        let text = serde_json::json!({"v": 2, "devices": devices}).to_string();
        std::fs::write(dir.untold(), text).unwrap();
    }

    #[test]
    fn who_is_still_to_be_told_round_trips_and_bad_entries_are_dropped() {
        let tmp = tmp();
        let dir = Dir::new(tmp.path());
        // Device 1 was removed by list 6, which still names device 2.
        let (root, removal) = signed(tmp.path(), 6, &[2]);
        let root = root.public();
        let now = 1_800_000_000;
        assert!(load_untold(&dir.untold(), root, now).is_empty());
        let one = Untold {
            host: "tester@build-box".into(),
            id: host(1, Kind::Machine).id,
            since: 1_700_000_000,
            quiet: false,
            above: 5,
            list: Some(removal.envelope.clone()),
        };
        // A join that did not finish: nothing to send it yet.
        let two = Untold {
            host: "tester@other-box".into(),
            id: host(3, Kind::Machine).id,
            since: 1_700_000_001,
            quiet: true,
            above: 6,
            list: None,
        };
        save_untold(&dir, &[one.clone(), two.clone()]).unwrap();
        assert_eq!(
            std::fs::metadata(dir.untold())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        assert_eq!(
            load_untold(&dir.untold(), root, now),
            [one.clone(), two.clone()]
        );
        // The shape on disk.
        let on_disk: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.untold()).unwrap()).unwrap();
        assert_eq!(
            on_disk,
            serde_json::json!({"v": 2, "devices": [
                {"host": "tester@build-box", "id": one.id.to_string(), "since": 1_700_000_000u64,
                 "quiet": false, "above": 5, "list": removal.envelope},
                {"host": "tester@other-box", "id": two.id.to_string(), "since": 1_700_000_001u64,
                 "quiet": true, "above": 6, "list": null},
            ]})
        );

        // A name that is no host, an id that is no id, an entry that lacks a
        // field, the same device twice: each is dropped by itself.
        let id = one.id.to_string();
        let good = |host: &str, since: u64| serde_json::json!({"host": host, "id": id, "since": since, "quiet": false, "above": 5, "list": removal.envelope});
        let mut no_id = good("tester@a", 1);
        no_id["id"] = "nope".into();
        let mut lacking = good("tester@b", 1);
        lacking.as_object_mut().unwrap().remove("above");
        untold_file(
            &dir,
            serde_json::json!([
                good("-oProxyCommand=x", 1),
                no_id,
                lacking,
                "not an entry",
                good("tester@build-box", 2),
                good("tester@again", 3),
            ]),
        );
        assert_eq!(
            load_untold(&dir.untold(), root, now),
            [Untold {
                since: 2,
                ..one.clone()
            }]
        );

        // A time in the future is `now`: no entry is kept longer than any other.
        untold_file(
            &dir,
            serde_json::json!([good("tester@build-box", now + 999)]),
        );
        assert_eq!(
            load_untold(&dir.untold(), root, now),
            [Untold {
                since: now,
                ..one.clone()
            }]
        );

        // Another version (the one before had no lists), or not JSON: nobody
        // to tell, and no failure.
        std::fs::write(
            dir.untold(),
            format!(r#"{{"v":1,"devices":[{{"host":"tester@build-box","id":"{id}","since":1}}]}}"#),
        )
        .unwrap();
        assert!(load_untold(&dir.untold(), root, now).is_empty());
        std::fs::write(dir.untold(), r#"{"v":3,"devices":[]}"#).unwrap();
        assert!(load_untold(&dir.untold(), root, now).is_empty());
        for junk in [
            "{",
            "",
            "[]",
            "null",
            r#"{"v":2}"#,
            r#"{"v":2,"devices":7}"#,
        ] {
            std::fs::write(dir.untold(), junk).unwrap();
            assert!(load_untold(&dir.untold(), root, now).is_empty(), "{junk}");
        }

        // With nobody left, the file goes; twice is fine.
        save_untold(&dir, &[]).unwrap();
        assert!(!dir.untold().exists());
        save_untold(&dir, &[]).unwrap();
    }

    #[test]
    fn a_kept_list_that_is_not_a_removal_of_that_device_is_never_sent() {
        let other_dir = tmp();
        let tmp = tmp();
        let dir = Dir::new(tmp.path());
        let (root, removal) = signed(tmp.path(), 6, &[2]);
        let entry = |n: u8, above: u64, list: &str| Untold {
            host: "tester@build-box".into(),
            id: host(n, Kind::Machine).id,
            since: 1_700_000_000,
            quiet: false,
            above,
            list: Some(list.to_string()),
        };
        let load = |entry: &Untold| {
            save_untold(&dir, std::slice::from_ref(entry)).unwrap();
            load_untold(&dir.untold(), root.public(), 1_800_000_000)
        };

        // The removal of device 1: kept, and what is sent is that very list.
        let good = entry(1, 5, &removal.envelope);
        assert_eq!(load(&good), std::slice::from_ref(&good));
        let sent = good.removal(root.public()).unwrap().unwrap();
        assert_eq!(sent.envelope, removal.envelope);

        // A list that names the device is no removal of it.
        let names_it = entry(2, 5, &removal.envelope);
        assert!(names_it.removal(root.public()).is_err());
        assert!(load(&names_it).is_empty());
        // A list the device would refuse: its serial is not above what it has.
        let too_old = entry(1, 6, &removal.envelope);
        assert!(too_old.removal(root.public()).is_err());
        assert!(load(&too_old).is_empty());
        // A list signed by another key, one that was changed, one that is
        // no list at all.
        let (_, foreign) = signed(other_dir.path(), 6, &[2]);
        let changed = removal.envelope.replace("box-2", "box-9");
        for bad in [
            foreign.envelope.as_str(),
            changed.as_str(),
            "{}",
            "",
            "\u{0}",
        ] {
            let bad = entry(1, 5, bad);
            assert!(bad.removal(root.public()).is_err());
            assert!(load(&bad).is_empty());
        }
        // Nothing kept yet is nothing to send, and no reason to drop.
        let waiting = Untold {
            list: None,
            ..good.clone()
        };
        assert!(waiting.removal(root.public()).unwrap().is_none());
        assert_eq!(load(&waiting), std::slice::from_ref(&waiting));
    }

    #[test]
    fn who_is_still_to_be_told_stays_within_its_bounds() {
        let entry = |n: usize, list: Option<String>| Untold {
            host: format!("tester@box-{n}"),
            id: SecretKey::from_bytes(&[(n % 251) as u8 + 1; 32]).public(),
            since: n as u64,
            quiet: false,
            above: 1,
            list,
        };
        // More devices than are kept: the oldest go.
        let mut many: Vec<Untold> = (0..UNTOLD_MAX + 5).map(|n| entry(n, None)).collect();
        trim_untold(&mut many);
        assert_eq!(many.len(), UNTOLD_MAX);
        assert_eq!(many.first().unwrap().since, 5);
        // More bytes of lists than are kept: the oldest go, the newest stays.
        let big = "x".repeat(UNTOLD_LISTS_MAX / 2 - 1);
        let mut heavy: Vec<Untold> = (0..3).map(|n| entry(n, Some(big.clone()))).collect();
        trim_untold(&mut heavy);
        assert_eq!(heavy.iter().map(|u| u.since).collect::<Vec<_>>(), [1, 2]);
        // One list larger than everything that may be kept is not kept.
        let mut huge = vec![
            entry(0, None),
            entry(1, Some("x".repeat(UNTOLD_LISTS_MAX + 1))),
        ];
        trim_untold(&mut huge);
        assert!(huge.is_empty());
        // Nothing to trim, nothing changed.
        let mut few = vec![entry(0, None), entry(1, Some("x".into()))];
        trim_untold(&mut few);
        assert_eq!(few.len(), 2);
    }

    #[test]
    fn pipe_scripts_quote_their_paths() {
        let script = pipe_script(
            Path::new("/Applications/Flow's.app/flow-link"),
            Path::new("/tmp/a b/link.sock"),
            "tester@build-box",
        );
        assert_eq!(
            script,
            "#!/bin/sh\nexec '/Applications/Flow'\\''s.app/flow-link' pipe --sock '/tmp/a b/link.sock' --host 'tester@build-box'\n"
        );
    }

    #[test]
    fn the_pipe_folder_mirrors_the_hosts() {
        let tmp = tmp();
        let dir = Dir::new(tmp.path());
        let mut hosts = BTreeMap::new();
        hosts.insert("build-box".to_string(), host(2, Kind::Machine));
        hosts.insert("other".to_string(), host(3, Kind::Machine));
        sync_pipe_scripts(&dir, Path::new("/usr/local/bin/flow-link"), &hosts).unwrap();
        assert_eq!(
            std::fs::metadata(dir.pipe("build-box"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(dir.pipe_dir())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        hosts.remove("other");
        sync_pipe_scripts(&dir, Path::new("/usr/local/bin/flow-link"), &hosts).unwrap();
        assert!(dir.pipe("build-box").exists());
        assert!(!dir.pipe("other").exists());
    }
}
