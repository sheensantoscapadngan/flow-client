//! The signed list: which devices exist and what each one is.
//!
//! The list is JSON. It travels and is stored inside an envelope,
//! `{"list":"<the list as a JSON string>","sig":"<base64>"}`, so that the
//! signature can be checked over the exact bytes that were signed. The order
//! is always: check the size, check the signature over those exact bytes,
//! and only then parse them. Nothing is serialised again before verifying.

use std::path::Path;

use anyhow::{Context, Result};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use iroh::EndpointId;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    fsx, keys,
    root::{RootKey, RootPub, SignError},
};

/// What is signed is this prefix followed by the list's exact bytes.
pub const SIGN_PREFIX: &[u8] = b"flow-link list v1\n";
/// Rule 5: the envelope is at most 1 MiB.
pub const MAX_ENVELOPE: usize = 1024 * 1024;
/// Rule 5: at most 1000 devices.
pub const MAX_DEVICES: usize = 1000;
/// Rule 5: a name is at most 64 bytes.
pub const MAX_NAME: usize = 64;

/// What a device is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Kind {
    Laptop,
    Machine,
    Relay,
    /// A kind this version does not know. Kept, never accepted, never dialled.
    Unknown(String),
}

impl Kind {
    pub fn as_str(&self) -> &str {
        match self {
            Kind::Laptop => "laptop",
            Kind::Machine => "machine",
            Kind::Relay => "relay",
            Kind::Unknown(s) => s,
        }
    }

    fn parse(s: &str) -> Kind {
        match s {
            "laptop" => Kind::Laptop,
            "machine" => Kind::Machine,
            "relay" => Kind::Relay,
            other => Kind::Unknown(other.to_string()),
        }
    }

    /// A device a machine lets in: a laptop.
    pub fn may_call(&self) -> bool {
        matches!(self, Kind::Laptop)
    }

    /// A device the laptop dials: a machine or a relay's own connector.
    pub fn may_answer(&self) -> bool {
        matches!(self, Kind::Machine | Kind::Relay)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Device {
    pub id: EndpointId,
    pub kind: Kind,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct List {
    pub serial: u64,
    pub issued: u64,
    pub devices: Vec<Device>,
}

impl List {
    pub fn device(&self, id: &EndpointId) -> Option<&Device> {
        self.devices.iter().find(|d| &d.id == id)
    }

    /// True when `id` is a laptop on this list.
    pub fn may_call(&self, id: &EndpointId) -> bool {
        self.device(id).is_some_and(|d| d.kind.may_call())
    }

    /// True when `id` is a machine or a relay on this list.
    pub fn may_answer(&self, id: &EndpointId) -> bool {
        self.device(id).is_some_and(|d| d.kind.may_answer())
    }
}

#[derive(Serialize, Deserialize)]
struct WireDevice {
    id: String,
    kind: String,
    name: String,
}

#[derive(Serialize, Deserialize)]
struct WireList {
    v: u64,
    serial: u64,
    issued: u64,
    devices: Vec<WireDevice>,
}

#[derive(Serialize, Deserialize)]
struct WireEnvelope {
    list: String,
    sig: String,
}

/// Why a list was refused. Each variant is one of the rules.
#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ListError {
    #[error("the list is larger than 1 MiB")]
    TooLarge,
    #[error("the list is not readable")]
    Malformed,
    #[error("the list is not signed by the key this device trusts")]
    BadSignature,
    #[error("the list has version {0}, this device reads version 1")]
    Version(u64),
    #[error("the list has more than 1000 devices")]
    TooManyDevices,
    #[error("a name in the list is longer than 64 bytes")]
    NameTooLong,
    #[error("a device id in the list is not valid")]
    BadDeviceId,
    #[error("a device is in the list twice")]
    DuplicateDevice,
    #[error("the list is older than the one this device already has")]
    Older,
    #[error("the list has the same number as the one this device has, but different content")]
    SameSerialDifferentContent,
    #[error("the list names this device as something other than a machine")]
    WrongKind,
}

/// The highest serial a device has accepted, with the hash of that list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Accepted {
    pub serial: u64,
    /// SHA-256 of the accepted list's bytes, hex.
    pub sha256: String,
}

/// A list whose signature and shape were checked (rules 1, 2 and 5).
#[derive(Clone, Debug)]
pub struct Verified {
    pub list: List,
    /// The exact bytes that were signed.
    pub list_bytes: String,
    /// The exact envelope, as stored and sent (one line, no newline).
    pub envelope: String,
}

impl Verified {
    pub fn sha256(&self) -> String {
        hex::encode(Sha256::digest(self.list_bytes.as_bytes()))
    }

    pub fn accepted(&self) -> Accepted {
        Accepted {
            serial: self.list.serial,
            sha256: self.sha256(),
        }
    }
}

fn signed_message(list_bytes: &[u8]) -> Vec<u8> {
    let mut message = Vec::with_capacity(SIGN_PREFIX.len() + list_bytes.len());
    message.extend_from_slice(SIGN_PREFIX);
    message.extend_from_slice(list_bytes);
    message
}

/// Rules 1, 2 and 5 on an envelope as received: size, signature over the
/// exact bytes, then shape.
pub fn verify(envelope: &[u8], root: &RootPub) -> Result<Verified, ListError> {
    if envelope.len() > MAX_ENVELOPE {
        return Err(ListError::TooLarge);
    }
    let text = std::str::from_utf8(envelope).map_err(|_| ListError::Malformed)?;
    let wire: WireEnvelope = serde_json::from_str(text).map_err(|_| ListError::Malformed)?;
    let sig = B64
        .decode(wire.sig.as_bytes())
        .map_err(|_| ListError::BadSignature)?;
    // The signature first, over the list exactly as it arrived.
    if !root.verify(&signed_message(wire.list.as_bytes()), &sig) {
        return Err(ListError::BadSignature);
    }
    let list = parse_list(&wire.list)?;
    Ok(Verified {
        list,
        list_bytes: wire.list,
        envelope: text.trim_end_matches(['\r', '\n']).to_string(),
    })
}

fn parse_list(bytes: &str) -> Result<List, ListError> {
    let wire: WireList = serde_json::from_str(bytes).map_err(|_| ListError::Malformed)?;
    if wire.v != 1 {
        return Err(ListError::Version(wire.v));
    }
    if wire.devices.len() > MAX_DEVICES {
        return Err(ListError::TooManyDevices);
    }
    let mut devices: Vec<Device> = Vec::with_capacity(wire.devices.len());
    for d in wire.devices {
        if d.name.len() > MAX_NAME {
            return Err(ListError::NameTooLong);
        }
        let id = keys::parse_device_id(&d.id).ok_or(ListError::BadDeviceId)?;
        if devices.iter().any(|known| known.id == id) {
            return Err(ListError::DuplicateDevice);
        }
        devices.push(Device {
            id,
            kind: Kind::parse(&d.kind),
            name: d.name,
        });
    }
    Ok(List {
        serial: wire.serial,
        issued: wire.issued,
        devices,
    })
}

/// Whether a verified list is new to this device or the one it already has.
#[derive(Debug, PartialEq, Eq)]
pub enum Freshness {
    Newer,
    Same,
}

/// Rule 3: the serial is strictly greater than the highest accepted one, or
/// equal with byte-identical content. A lower one is never accepted.
pub fn check_serial(
    verified: &Verified,
    accepted: Option<&Accepted>,
) -> Result<Freshness, ListError> {
    let Some(accepted) = accepted else {
        return Ok(Freshness::Newer);
    };
    if verified.list.serial > accepted.serial {
        Ok(Freshness::Newer)
    } else if verified.list.serial == accepted.serial {
        if verified.sha256() == accepted.sha256 {
            Ok(Freshness::Same)
        } else {
            Err(ListError::SameSerialDifferentContent)
        }
    } else {
        Err(ListError::Older)
    }
}

/// What a list means for the machine that receives it.
#[derive(Debug, PartialEq, Eq)]
pub enum Membership {
    /// This machine is on the list as a machine or a relay.
    Member,
    /// This machine is not on the list: it was removed.
    Removed,
}

/// Rule 4: a machine accepts a list only if its own id is in it as a
/// machine or a relay, or the list is a removal (its id is absent).
pub fn check_membership(list: &List, own: &EndpointId) -> Result<Membership, ListError> {
    match list.device(own) {
        None => Ok(Membership::Removed),
        Some(d) if d.kind.may_answer() => Ok(Membership::Member),
        Some(_) => Err(ListError::WrongKind),
    }
}

/// Serialises `list`, signs it, and returns it verified against the
/// signer's own public key.
pub async fn sign(list: &List, root: &RootKey) -> Result<Verified, SignError> {
    if list.devices.len() > MAX_DEVICES {
        return Err(SignError::Failed(ListError::TooManyDevices.to_string()));
    }
    let wire = WireList {
        v: 1,
        serial: list.serial,
        issued: list.issued,
        devices: list
            .devices
            .iter()
            .map(|d| WireDevice {
                id: d.id.to_string(),
                kind: d.kind.as_str().to_string(),
                name: d.name.clone(),
            })
            .collect(),
    };
    let list_bytes = serde_json::to_string(&wire).map_err(|e| SignError::Failed(e.to_string()))?;
    let sig = root.sign(&signed_message(list_bytes.as_bytes())).await?;
    let envelope = serde_json::to_string(&WireEnvelope {
        list: list_bytes,
        sig: B64.encode(sig),
    })
    .map_err(|e| SignError::Failed(e.to_string()))?;
    verify(envelope.as_bytes(), root.public()).map_err(|e| SignError::Failed(e.to_string()))
}

/// A device name for the list: `text` when it fits in 64 bytes, else its
/// first bytes followed by an ellipsis.
pub fn list_name(text: &str) -> String {
    if text.len() <= MAX_NAME {
        return text.to_string();
    }
    let mut out = String::new();
    for c in text.chars() {
        if out.len() + c.len_utf8() > MAX_NAME - 3 {
            break;
        }
        out.push(c);
    }
    out.push('\u{2026}');
    out
}

/// `state.json`: what this device has accepted so far, and on the laptop the
/// highest serial it has ever signed.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SerialState {
    pub v: u32,
    /// Highest serial accepted. `None` before the first list.
    #[serde(default)]
    pub serial: Option<u64>,
    #[serde(default)]
    pub sha256: Option<String>,
    /// Laptop only: the highest serial ever put in a signed list, whether or
    /// not that list was kept. A serial is never used twice.
    #[serde(default)]
    pub signed: u64,
}

impl SerialState {
    pub fn load(path: &Path) -> Result<Self> {
        match fsx::read_limited(path, 4096) {
            Ok(bytes) => {
                let state: SerialState = serde_json::from_slice(&bytes)
                    .with_context(|| format!("{} is not readable", path.display()))?;
                anyhow::ensure!(state.v == 1, "{} has version {}", path.display(), state.v);
                Ok(state)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(SerialState {
                v: 1,
                ..Default::default()
            }),
            Err(e) => Err(e).with_context(|| format!("reading {}", path.display())),
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let mut text = serde_json::to_string(self)?;
        text.push('\n');
        fsx::write_atomic(path, text.as_bytes(), 0o600)
            .with_context(|| format!("writing {}", path.display()))
    }

    pub fn accepted(&self) -> Option<Accepted> {
        match (&self.serial, &self.sha256) {
            (Some(serial), Some(sha256)) => Some(Accepted {
                serial: *serial,
                sha256: sha256.clone(),
            }),
            // A serial with no hash can only be matched by a higher one.
            (Some(serial), None) => Some(Accepted {
                serial: *serial,
                sha256: String::new(),
            }),
            _ => None,
        }
    }

    pub fn record(&mut self, verified: &Verified) {
        self.v = 1;
        self.serial = Some(verified.list.serial);
        self.sha256 = Some(verified.sha256());
        self.signed = self.signed.max(verified.list.serial);
    }

    /// The next serial to sign: one more than anything signed or accepted.
    pub fn next_serial(&self) -> u64 {
        self.signed.max(self.serial.unwrap_or(0)).saturating_add(1)
    }
}

/// Writes the envelope to `list.json`, atomically.
pub fn store(path: &Path, verified: &Verified) -> Result<()> {
    let mut text = verified.envelope.clone();
    text.push('\n');
    fsx::write_atomic(path, text.as_bytes(), 0o600)
        .with_context(|| format!("writing {}", path.display()))
}

/// Reads `list.json` and applies rules 1, 2, 3 and 5 to it, the same way a
/// list from the network is checked. When the stored list is newer than
/// `state` says (a crash between the two writes), the state is brought up
/// to date before the list is returned.
pub fn load(list_path: &Path, state_path: &Path, root: &RootPub) -> Result<Verified> {
    let bytes = fsx::read_limited(list_path, MAX_ENVELOPE + 2)
        .with_context(|| format!("reading {}", list_path.display()))?;
    let trimmed = trim_newline(&bytes);
    let verified = verify(trimmed, root).with_context(|| format!("{}", list_path.display()))?;
    let mut state = SerialState::load(state_path)?;
    match check_serial(&verified, state.accepted().as_ref())
        .with_context(|| format!("{}", list_path.display()))?
    {
        Freshness::Same => {}
        Freshness::Newer => {
            state.record(&verified);
            state.save(state_path)?;
        }
    }
    Ok(verified)
}

fn trim_newline(bytes: &[u8]) -> &[u8] {
    let mut end = bytes.len();
    while end > 0 && matches!(bytes.get(end - 1), Some(b'\n' | b'\r')) {
        end -= 1;
    }
    bytes.get(..end).unwrap_or(bytes)
}

#[cfg(test)]
mod tests {
    use iroh::SecretKey;

    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap()
    }

    async fn root(dir: &Path, name: &str) -> RootKey {
        RootKey::load_or_create(&dir.join(name), None)
            .await
            .unwrap()
    }

    fn id(n: u8) -> EndpointId {
        SecretKey::from_bytes(&[n; 32]).public()
    }

    fn sample(serial: u64) -> List {
        List {
            serial,
            issued: 1_800_000_000,
            devices: vec![
                Device {
                    id: id(1),
                    kind: Kind::Laptop,
                    name: "tester's laptop".into(),
                },
                Device {
                    id: id(2),
                    kind: Kind::Machine,
                    name: "tester@build-box".into(),
                },
            ],
        }
    }

    /// Signs arbitrary list bytes, for building lists the real signer would
    /// never produce.
    async fn envelope_of(list_bytes: &str, root: &RootKey) -> String {
        let sig = root
            .sign(&signed_message(list_bytes.as_bytes()))
            .await
            .unwrap();
        serde_json::to_string(&WireEnvelope {
            list: list_bytes.to_string(),
            sig: B64.encode(sig),
        })
        .unwrap()
    }

    #[tokio::test]
    async fn a_signed_list_verifies_and_round_trips() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let v = sign(&sample(1), &root).await.unwrap();
        let again = verify(v.envelope.as_bytes(), root.public()).unwrap();
        assert_eq!(again.list, sample(1));
        assert_eq!(again.list_bytes, v.list_bytes);
        let shape: serde_json::Value = serde_json::from_str(&v.envelope).unwrap();
        assert!(shape["list"].is_string());
        assert_eq!(
            B64.decode(shape["sig"].as_str().unwrap()).unwrap().len(),
            64
        );
        let inner: serde_json::Value =
            serde_json::from_str(shape["list"].as_str().unwrap()).unwrap();
        assert_eq!(inner["v"], 1);
        assert_eq!(inner["devices"][1]["kind"], "machine");
        assert_eq!(inner["devices"][1]["id"].as_str().unwrap().len(), 64);
    }

    #[tokio::test]
    async fn rule_1_a_list_signed_by_another_key_is_refused() {
        let dir = tmp();
        let ours = root(dir.path(), "a.json").await;
        let theirs = root(dir.path(), "b.json").await;
        let v = sign(&sample(1), &theirs).await.unwrap();
        assert_eq!(
            verify(v.envelope.as_bytes(), ours.public()).unwrap_err(),
            ListError::BadSignature
        );
    }

    #[tokio::test]
    async fn rule_1_a_changed_list_is_refused_even_when_it_still_parses() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let v = sign(&sample(1), &root).await.unwrap();
        // Turn the machine into a laptop without touching the signature.
        let tampered = v.envelope.replace("machine", "laptop");
        assert_ne!(tampered, v.envelope);
        assert_eq!(
            verify(tampered.as_bytes(), root.public()).unwrap_err(),
            ListError::BadSignature
        );
        // A different spelling of the same list is different bytes: refused.
        let respelled = v.envelope.replace("\\\"serial\\\":1", "\\\"serial\\\": 1");
        assert_ne!(respelled, v.envelope);
        assert_eq!(
            verify(respelled.as_bytes(), root.public()).unwrap_err(),
            ListError::BadSignature
        );
        // A missing or damaged signature.
        let mut wire: WireEnvelope = serde_json::from_str(&v.envelope).unwrap();
        wire.sig = "AAAA".into();
        let bad = serde_json::to_string(&wire).unwrap();
        assert_eq!(
            verify(bad.as_bytes(), root.public()).unwrap_err(),
            ListError::BadSignature
        );
        assert_eq!(
            verify(b"{\"list\":\"{}\"}", root.public()).unwrap_err(),
            ListError::Malformed
        );
        assert_eq!(
            verify(b"not json", root.public()).unwrap_err(),
            ListError::Malformed
        );
    }

    #[tokio::test]
    async fn rule_6_a_list_does_not_expire() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        // Issued in 1970, and issued far in the future: the date is for
        // people, the serial decides.
        for issued in [0u64, 1, u64::from(u32::MAX) * 4] {
            let v = sign(
                &List {
                    issued,
                    ..sample(7)
                },
                &root,
            )
            .await
            .unwrap();
            let checked = verify(v.envelope.as_bytes(), root.public()).unwrap();
            assert_eq!((checked.list.serial, checked.list.issued), (7, issued));
            assert_eq!(
                check_serial(
                    &checked,
                    Some(&Accepted {
                        serial: 6,
                        sha256: "00".repeat(32)
                    })
                ),
                Ok(Freshness::Newer)
            );
        }
    }

    #[tokio::test]
    async fn rule_2_only_version_1_and_unknown_fields_are_ignored() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let v2 = envelope_of(r#"{"v":2,"serial":1,"issued":1,"devices":[]}"#, &root).await;
        assert_eq!(
            verify(v2.as_bytes(), root.public()).unwrap_err(),
            ListError::Version(2)
        );

        let extra = format!(
            r#"{{"v":1,"serial":3,"issued":1,"later":{{"a":1}},"devices":[{{"id":"{}","kind":"machine","name":"m","port":22}}]}}"#,
            id(2)
        );
        let v = verify(envelope_of(&extra, &root).await.as_bytes(), root.public()).unwrap();
        assert_eq!(v.list.serial, 3);
        assert_eq!(v.list.devices.len(), 1);
    }

    #[tokio::test]
    async fn rule_2_an_unknown_kind_is_kept_but_never_accepted_or_dialled() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let text = format!(
            r#"{{"v":1,"serial":1,"issued":1,"devices":[{{"id":"{}","kind":"toaster","name":"t"}}]}}"#,
            id(3)
        );
        let v = verify(envelope_of(&text, &root).await.as_bytes(), root.public()).unwrap();
        assert_eq!(v.list.devices[0].kind, Kind::Unknown("toaster".into()));
        assert!(!v.list.may_call(&id(3)));
        assert!(!v.list.may_answer(&id(3)));
        // And a machine named with an unknown kind does not take the list.
        assert_eq!(
            check_membership(&v.list, &id(3)).unwrap_err(),
            ListError::WrongKind
        );
    }

    #[tokio::test]
    async fn rule_3_serials_only_go_up() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let five = sign(&sample(5), &root).await.unwrap();
        let accepted = five.accepted();

        let four = sign(&sample(4), &root).await.unwrap();
        assert_eq!(
            check_serial(&four, Some(&accepted)).unwrap_err(),
            ListError::Older
        );

        assert_eq!(
            check_serial(&five, Some(&accepted)).unwrap(),
            Freshness::Same
        );

        let mut other = sample(5);
        other.devices.pop();
        let other = sign(&other, &root).await.unwrap();
        assert_eq!(
            check_serial(&other, Some(&accepted)).unwrap_err(),
            ListError::SameSerialDifferentContent
        );

        let six = sign(&sample(6), &root).await.unwrap();
        assert_eq!(
            check_serial(&six, Some(&accepted)).unwrap(),
            Freshness::Newer
        );
        assert_eq!(check_serial(&four, None).unwrap(), Freshness::Newer);
    }

    #[tokio::test]
    async fn rule_3_the_stored_list_is_checked_against_the_stored_serial() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let list_path = dir.path().join("list.json");
        let state_path = dir.path().join("state.json");

        let two = sign(&sample(2), &root).await.unwrap();
        store(&list_path, &two).unwrap();
        // No state yet: the list is taken and the serial is written down.
        assert_eq!(
            load(&list_path, &state_path, root.public())
                .unwrap()
                .list
                .serial,
            2
        );
        assert_eq!(SerialState::load(&state_path).unwrap().serial, Some(2));

        // Someone puts an older, validly signed list back.
        let one = sign(&sample(1), &root).await.unwrap();
        store(&list_path, &one).unwrap();
        let err = load(&list_path, &state_path, root.public()).unwrap_err();
        assert!(format!("{err:#}").contains("older"), "{err:#}");
    }

    #[tokio::test]
    async fn rule_4_a_machine_takes_a_list_that_names_it_or_removes_it() {
        let list = sample(1);
        assert_eq!(check_membership(&list, &id(2)).unwrap(), Membership::Member);
        assert_eq!(
            check_membership(&list, &id(9)).unwrap(),
            Membership::Removed
        );
        // Named, but as a laptop: refused.
        assert_eq!(
            check_membership(&list, &id(1)).unwrap_err(),
            ListError::WrongKind
        );
        let mut relay = sample(1);
        relay.devices[1].kind = Kind::Relay;
        assert_eq!(
            check_membership(&relay, &id(2)).unwrap(),
            Membership::Member
        );
    }

    #[tokio::test]
    async fn rule_5_size_limits() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;

        // 1001 devices.
        let devices: Vec<String> = (0..1001u32)
            .map(|n| {
                let mut seed = [0u8; 32];
                seed[..4].copy_from_slice(&n.to_be_bytes());
                seed[31] = 1;
                format!(
                    r#"{{"id":"{}","kind":"machine","name":"m"}}"#,
                    SecretKey::from_bytes(&seed).public()
                )
            })
            .collect();
        let many = format!(
            r#"{{"v":1,"serial":1,"issued":1,"devices":[{}]}}"#,
            devices.join(",")
        );
        assert_eq!(
            verify(envelope_of(&many, &root).await.as_bytes(), root.public()).unwrap_err(),
            ListError::TooManyDevices
        );
        let exactly = format!(
            r#"{{"v":1,"serial":1,"issued":1,"devices":[{}]}}"#,
            devices[..1000].join(",")
        );
        assert_eq!(
            verify(envelope_of(&exactly, &root).await.as_bytes(), root.public())
                .unwrap()
                .list
                .devices
                .len(),
            1000
        );

        // A 65-byte name.
        let long = format!(
            r#"{{"v":1,"serial":1,"issued":1,"devices":[{{"id":"{}","kind":"machine","name":"{}"}}]}}"#,
            id(2),
            "n".repeat(65)
        );
        assert_eq!(
            verify(envelope_of(&long, &root).await.as_bytes(), root.public()).unwrap_err(),
            ListError::NameTooLong
        );

        // An envelope over 1 MiB is refused before anything is parsed.
        let huge = format!(r#"{{"list":"{}","sig":""}}"#, "x".repeat(MAX_ENVELOPE));
        assert_eq!(
            verify(huge.as_bytes(), root.public()).unwrap_err(),
            ListError::TooLarge
        );
    }

    #[tokio::test]
    async fn device_ids_must_be_valid_and_unique() {
        let dir = tmp();
        let root = root(dir.path(), "root.json").await;
        let bad =
            r#"{"v":1,"serial":1,"issued":1,"devices":[{"id":"abc","kind":"machine","name":"m"}]}"#;
        assert_eq!(
            verify(envelope_of(bad, &root).await.as_bytes(), root.public()).unwrap_err(),
            ListError::BadDeviceId
        );
        let twice = format!(
            r#"{{"v":1,"serial":1,"issued":1,"devices":[{{"id":"{0}","kind":"machine","name":"m"}},{{"id":"{0}","kind":"laptop","name":"l"}}]}}"#,
            id(2)
        );
        assert_eq!(
            verify(envelope_of(&twice, &root).await.as_bytes(), root.public()).unwrap_err(),
            ListError::DuplicateDevice
        );
    }

    #[test]
    fn serials_are_never_reused() {
        let mut state = SerialState {
            v: 1,
            ..Default::default()
        };
        assert_eq!(state.next_serial(), 1);
        state.signed = 4;
        state.serial = Some(2);
        assert_eq!(state.next_serial(), 5);
        state.serial = Some(9);
        assert_eq!(state.next_serial(), 10);
    }

    #[test]
    fn long_names_are_cut_with_an_ellipsis() {
        assert_eq!(list_name("tester@build-box"), "tester@build-box");
        let long = "h".repeat(100);
        let cut = list_name(&long);
        assert_eq!(cut.len(), 64);
        assert!(cut.ends_with('\u{2026}'));
        assert!(!crate::validate::is_host(&cut));
    }
}
