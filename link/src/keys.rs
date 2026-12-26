//! The device key: an Ed25519 key that is this device's identity.
//!
//! Its public half is the device id, the 64 hex characters that appear in
//! the list. The private half lives in `device.key` and nowhere else.

use std::path::Path;

use anyhow::{Context, Result, anyhow, bail};
use iroh::{EndpointId, SecretKey};

use crate::fsx;

/// A device id from its 64 hex characters. Anything else is refused, so a
/// device id in a file or on the wire has exactly one spelling.
pub fn parse_device_id(s: &str) -> Option<EndpointId> {
    if s.len() != 64
        || !s
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    let mut bytes = [0u8; 32];
    hex::decode_to_slice(s, &mut bytes).ok()?;
    EndpointId::from_bytes(&bytes).ok()
}

/// 32 bytes from the operating system's random source.
pub fn random_32() -> Result<[u8; 32]> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("no random numbers available: {e}"))?;
    Ok(bytes)
}

fn parse_key_file(bytes: &[u8]) -> Result<SecretKey> {
    let text = std::str::from_utf8(bytes).map_err(|_| anyhow!("not text"))?;
    let text = text.trim();
    if text.len() != 64 {
        bail!("expected 64 hex characters");
    }
    let mut raw = [0u8; 32];
    hex::decode_to_slice(text, &mut raw).map_err(|_| anyhow!("expected 64 hex characters"))?;
    Ok(SecretKey::from_bytes(&raw))
}

/// Reads `device.key`. The file must be private.
pub fn load_device_key(path: &Path) -> Result<SecretKey> {
    let bytes =
        fsx::read_secret(path, 256).with_context(|| format!("reading {}", path.display()))?;
    parse_key_file(&bytes).with_context(|| format!("{} is not a device key", path.display()))
}

/// Reads `device.key`, making it first if it does not exist. An existing key
/// is never replaced.
pub fn load_or_create_device_key(path: &Path) -> Result<SecretKey> {
    if !path.exists() {
        let key = SecretKey::from_bytes(&random_32()?);
        let line = format!("{}\n", hex::encode(key.to_bytes()));
        fsx::create_new_secret(path, line.as_bytes())
            .with_context(|| format!("writing {}", path.display()))?;
    }
    load_device_key(path)
}

/// The content of a `device.key` file for `key`.
pub fn device_key_file(key: &SecretKey) -> String {
    format!("{}\n", hex::encode(key.to_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_device_key_is_made_once_and_kept() {
        let dir = tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap();
        let path = dir.path().join("device.key");
        let first = load_or_create_device_key(&path).unwrap();
        let second = load_or_create_device_key(&path).unwrap();
        assert_eq!(first.public(), second.public());
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.len(), 65);
        assert!(text.ends_with('\n'));
    }

    #[test]
    fn a_damaged_key_file_is_refused() {
        let dir = tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap();
        let path = dir.path().join("device.key");
        crate::fsx::write_atomic(&path, b"not a key\n", 0o600).unwrap();
        assert!(load_device_key(&path).is_err());
    }

    #[test]
    fn device_ids_have_one_spelling() {
        let key = SecretKey::from_bytes(&[7u8; 32]);
        let id = key.public().to_string();
        assert_eq!(parse_device_id(&id), Some(key.public()));
        assert_eq!(parse_device_id(&id.to_uppercase()), None);
        assert_eq!(parse_device_id(&id[..63]), None);
        assert_eq!(parse_device_id(&format!("{id}0")), None);
        assert_eq!(parse_device_id(&"zz".repeat(32)), None);
    }
}
