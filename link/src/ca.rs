//! The private certificate authority that vouches for the relay.
//!
//! The relay is known by its IP address only, so no public authority will
//! give it a certificate. The laptop makes its own authority (Ed25519), and
//! every device trusts that one and nothing else. The relay's TLS key is
//! made on the relay and never leaves it: the laptop is sent the public half
//! and signs a certificate for it, for exactly the address the person typed.

use std::{
    net::{IpAddr, Ipv4Addr},
    path::Path,
};

use anyhow::{Context, Result, anyhow, bail};
use p256::{elliptic_curve::sec1::ToEncodedPoint, pkcs8::DecodePublicKey};
use rcgen::{
    BasicConstraints, CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa,
    Issuer, KeyPair, KeyUsagePurpose, PublicKeyData, SanType, SerialNumber, SignatureAlgorithm,
};
use rustls::{
    RootCertStore,
    client::{verify_server_cert_signed_by_trust_anchor, verify_server_name},
    pki_types::{CertificateDer, ServerName, UnixTime},
    server::ParsedCertificate,
};

use crate::{fsx, keys, state::parse_pem_certs};

/// The authority's name. An issued certificate names its issuer by this, so
/// it must never change: a certificate made by one version has to chain to
/// the authority as another version writes it.
const CA_NAME: &str = "Flow relay authority";
const LEAF_NAME: &str = "Flow relay";
const CA_YEARS: u64 = 20;
const LEAF_YEARS: u64 = 10;
const DAY: u64 = 86_400;

fn date(unix: u64) -> time_shim::Date {
    time_shim::from_unix(unix)
}

/// rcgen wants calendar dates; this keeps the one conversion in one place.
mod time_shim {
    pub type Date = (i32, u8, u8);

    pub fn from_unix(unix: u64) -> Date {
        let stamp = crate::log::timestamp(unix);
        let year = stamp.get(0..4).and_then(|s| s.parse().ok()).unwrap_or(1970);
        let month = stamp.get(5..7).and_then(|s| s.parse().ok()).unwrap_or(1);
        let day = stamp.get(8..10).and_then(|s| s.parse().ok()).unwrap_or(1);
        (year, month, day)
    }
}

fn ca_params(now: u64) -> CertificateParams {
    let mut params = CertificateParams::default();
    let mut name = DistinguishedName::new();
    name.push(DnType::CommonName, CA_NAME);
    params.distinguished_name = name;
    params.is_ca = IsCa::Ca(BasicConstraints::Constrained(0));
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let (y, m, d) = date(now.saturating_sub(DAY));
    params.not_before = rcgen::date_time_ymd(y, m, d);
    let (y, m, d) = date(now + CA_YEARS * 365 * DAY);
    params.not_after = rcgen::date_time_ymd(y, m, d);
    params
}

/// The laptop's certificate authority.
pub struct Ca {
    key: KeyPair,
    pem: String,
}

impl Ca {
    /// Reads `ca.key` and `ca.pem`, making them first if they are missing.
    /// An existing key is never replaced.
    pub fn load_or_create(key_path: &Path, pem_path: &Path) -> Result<Self> {
        if !key_path.exists() {
            let key = KeyPair::generate_for(&rcgen::PKCS_ED25519)
                .map_err(|e| anyhow!("making the authority's key: {e}"))?;
            fsx::create_new_secret(key_path, key.serialize_pem().as_bytes())
                .with_context(|| format!("writing {}", key_path.display()))?;
        }
        let key_pem = fsx::read_secret(key_path, 16 * 1024)
            .with_context(|| format!("reading {}", key_path.display()))?;
        let key_pem = String::from_utf8(key_pem)
            .map_err(|_| anyhow!("{} is not text", key_path.display()))?;
        let key = KeyPair::from_pem(&key_pem)
            .map_err(|_| anyhow!("{} is not a key", key_path.display()))?;

        let pem = match fsx::read_limited(pem_path, 64 * 1024) {
            Ok(bytes) => {
                let pem = String::from_utf8(bytes)
                    .map_err(|_| anyhow!("{} is not text", pem_path.display()))?;
                // The certificate on disk must be this key's.
                let certs =
                    parse_pem_certs(&pem).with_context(|| format!("{}", pem_path.display()))?;
                let cert = certs
                    .first()
                    .ok_or_else(|| anyhow!("{} holds no certificate", pem_path.display()))?;
                let parsed = ParsedCertificate::try_from(cert)
                    .map_err(|_| anyhow!("{} is not a certificate", pem_path.display()))?;
                if parsed.subject_public_key_info().as_ref()
                    != key.subject_public_key_info().as_slice()
                {
                    bail!(
                        "{} does not belong to {}",
                        pem_path.display(),
                        key_path.display()
                    );
                }
                pem
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let cert = ca_params(crate::now_unix())
                    .self_signed(&key)
                    .map_err(|e| anyhow!("making the authority's certificate: {e}"))?;
                let pem = cert.pem();
                fsx::write_atomic(pem_path, pem.as_bytes(), 0o600)
                    .with_context(|| format!("writing {}", pem_path.display()))?;
                pem
            }
            Err(e) => return Err(e).with_context(|| format!("reading {}", pem_path.display())),
        };
        Ok(Ca { key, pem })
    }

    /// The authority's certificate, PEM.
    pub fn pem(&self) -> &str {
        &self.pem
    }

    /// Signs a certificate for the relay's public key, valid for `addr` and
    /// nothing else. `spki_der` is what the joining relay sent; only a P-256
    /// key is accepted. Returns the certificate as PEM.
    ///
    /// The address is the one the person typed on the laptop. Nothing the
    /// joining machine says about names or addresses reaches the certificate.
    pub fn issue_relay_cert(&self, spki_der: &[u8], addr: Ipv4Addr) -> Result<String> {
        let subject = P256Public::from_spki(spki_der)?;
        let now = crate::now_unix();
        let mut params = CertificateParams::default();
        let mut name = DistinguishedName::new();
        name.push(DnType::CommonName, LEAF_NAME);
        params.distinguished_name = name;
        params.subject_alt_names = vec![SanType::IpAddress(IpAddr::V4(addr))];
        params.is_ca = IsCa::NoCa;
        params.key_usages = vec![KeyUsagePurpose::DigitalSignature];
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.use_authority_key_identifier_extension = true;
        let mut serial = keys::random_32()?
            .get(..16)
            .map(<[u8]>::to_vec)
            .unwrap_or_default();
        if let Some(first) = serial.first_mut() {
            *first &= 0x7f; // a positive number
        }
        params.serial_number = Some(SerialNumber::from(serial));
        let (y, m, d) = date(now.saturating_sub(DAY));
        params.not_before = rcgen::date_time_ymd(y, m, d);
        let (y, m, d) = date(now + LEAF_YEARS * 365 * DAY);
        params.not_after = rcgen::date_time_ymd(y, m, d);

        let issuer = Issuer::new(ca_params(now), &self.key);
        let cert = params
            .signed_by(&subject, &issuer)
            .map_err(|e| anyhow!("signing the relay's certificate: {e}"))?;
        Ok(cert.pem())
    }
}

/// A P-256 public key taken from a SubjectPublicKeyInfo.
struct P256Public {
    point: Vec<u8>,
}

impl P256Public {
    fn from_spki(spki_der: &[u8]) -> Result<Self> {
        if spki_der.len() > 1024 {
            bail!("the relay's public key is too large");
        }
        let key = p256::PublicKey::from_public_key_der(spki_der)
            .map_err(|_| anyhow!("the relay's public key is not a P-256 key"))?;
        Ok(P256Public {
            point: key.to_encoded_point(false).as_bytes().to_vec(),
        })
    }
}

impl PublicKeyData for P256Public {
    fn der_bytes(&self) -> &[u8] {
        &self.point
    }

    fn algorithm(&self) -> &'static SignatureAlgorithm {
        &rcgen::PKCS_ECDSA_P256_SHA256
    }
}

/// A TLS key made on the relay.
pub struct TlsKey {
    /// PKCS#8, PEM. Goes to `relay.key` and nowhere else.
    pub private_pem: String,
    /// SubjectPublicKeyInfo, DER. Sent to the laptop.
    pub spki_der: Vec<u8>,
}

pub fn new_tls_key() -> Result<TlsKey> {
    let key = KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256)
        .map_err(|e| anyhow!("making the relay's key: {e}"))?;
    Ok(TlsKey {
        private_pem: key.serialize_pem(),
        spki_der: key.subject_public_key_info(),
    })
}

/// Reads a relay TLS key that was made earlier. Only a P-256 key is taken.
pub fn tls_key_from_pem(pem: &str) -> Result<TlsKey> {
    if pem.len() > 16 * 1024 {
        bail!("the relay's key is too large");
    }
    let key = KeyPair::from_pem(pem).map_err(|_| anyhow!("the relay's key is not readable"))?;
    if !key.is_compatible(&rcgen::PKCS_ECDSA_P256_SHA256) {
        bail!("the relay's key is not a P-256 key");
    }
    let spki_der = key.subject_public_key_info();
    // The same check the laptop makes before it signs a certificate.
    P256Public::from_spki(&spki_der)?;
    Ok(TlsKey {
        private_pem: key.serialize_pem(),
        spki_der,
    })
}

/// One certificate as PEM.
pub fn cert_pem(der: &[u8]) -> String {
    use base64::Engine;
    let text = base64::engine::general_purpose::STANDARD.encode(der);
    let mut out = String::from("-----BEGIN CERTIFICATE-----\n");
    let mut rest = text.as_str();
    while !rest.is_empty() {
        let (line, tail) = rest.split_at(rest.len().min(64));
        out.push_str(line);
        out.push('\n');
        rest = tail;
    }
    out.push_str("-----END CERTIFICATE-----\n");
    out
}

/// What the relay checks before it installs a certificate: the first
/// certificate of `chain_pem` is for the relay's own key, is valid for
/// `addr`, and chains to `ca_pem`. Returns the leaf certificate.
pub fn check_relay_cert(
    chain_pem: &str,
    ca_pem: &str,
    own_spki_der: &[u8],
    addr: Ipv4Addr,
) -> Result<CertificateDer<'static>> {
    if chain_pem.len() > 64 * 1024 || ca_pem.len() > 64 * 1024 {
        bail!("the certificate is too large");
    }
    let chain = parse_pem_certs(chain_pem).context("the relay's certificate")?;
    if chain.len() > 4 {
        bail!("the relay's certificate chain is too long");
    }
    let roots = parse_pem_certs(ca_pem).context("the certificate authority")?;
    let (leaf, rest) = chain
        .split_first()
        .ok_or_else(|| anyhow!("no certificate was sent"))?;

    let parsed = ParsedCertificate::try_from(leaf)
        .map_err(|_| anyhow!("the relay's certificate is not readable"))?;
    let theirs = p256::PublicKey::from_public_key_der(parsed.subject_public_key_info().as_ref())
        .map_err(|_| anyhow!("the relay's certificate is not for a P-256 key"))?;
    let ours = p256::PublicKey::from_public_key_der(own_spki_der)
        .map_err(|_| anyhow!("this machine's key is not readable"))?;
    if theirs != ours {
        bail!("the certificate is for another key, not this machine's");
    }

    let mut store = RootCertStore::empty();
    let (added, _) = store.add_parsable_certificates(roots);
    if added == 0 {
        bail!("the certificate authority is not readable");
    }
    let provider = iroh::tls::default_provider();
    verify_server_cert_signed_by_trust_anchor(
        &parsed,
        &store,
        rest,
        UnixTime::now(),
        provider.signature_verification_algorithms.all,
    )
    .map_err(|e| anyhow!("the certificate is not signed by the laptop's authority: {e}"))?;
    verify_server_name(&parsed, &ServerName::IpAddress(IpAddr::V4(addr).into()))
        .map_err(|e| anyhow!("the certificate is not for {addr}: {e}"))?;
    Ok(leaf.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap()
    }

    fn ca(dir: &Path) -> Ca {
        Ca::load_or_create(&dir.join("ca.key"), &dir.join("ca.pem")).unwrap()
    }

    const ADDR: Ipv4Addr = Ipv4Addr::new(203, 0, 113, 5);

    #[test]
    fn the_authority_is_made_once_and_kept() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp();
        let first = ca(dir.path());
        let second = ca(dir.path());
        assert_eq!(first.pem(), second.pem());
        for name in ["ca.key", "ca.pem"] {
            let mode = std::fs::metadata(dir.path().join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "{name}");
        }
    }

    #[test]
    fn an_issued_certificate_passes_the_relays_checks() {
        let dir = tmp();
        let ca = ca(dir.path());
        let key = new_tls_key().unwrap();
        let cert = ca.issue_relay_cert(&key.spki_der, ADDR).unwrap();
        let chain = format!("{cert}{}", ca.pem());
        check_relay_cert(&chain, ca.pem(), &key.spki_der, ADDR).unwrap();
        // The leaf alone is enough too: the authority is the trust anchor.
        check_relay_cert(&cert, ca.pem(), &key.spki_der, ADDR).unwrap();
    }

    #[test]
    fn a_certificate_issued_after_a_restart_still_chains() {
        let dir = tmp();
        let key = new_tls_key().unwrap();
        let pem_before = ca(dir.path()).pem().to_string();
        // A new process loads the authority from disk and issues.
        let cert = ca(dir.path())
            .issue_relay_cert(&key.spki_der, ADDR)
            .unwrap();
        check_relay_cert(&cert, &pem_before, &key.spki_der, ADDR).unwrap();
    }

    #[test]
    fn a_certificate_for_another_address_is_refused() {
        let dir = tmp();
        let ca = ca(dir.path());
        let key = new_tls_key().unwrap();
        let cert = ca
            .issue_relay_cert(&key.spki_der, Ipv4Addr::new(198, 51, 100, 7))
            .unwrap();
        let err = check_relay_cert(&cert, ca.pem(), &key.spki_der, ADDR).unwrap_err();
        assert!(err.to_string().contains("not for 203.0.113.5"), "{err}");
    }

    #[test]
    fn a_certificate_for_another_key_is_refused() {
        let dir = tmp();
        let ca = ca(dir.path());
        let ours = new_tls_key().unwrap();
        let theirs = new_tls_key().unwrap();
        let cert = ca.issue_relay_cert(&theirs.spki_der, ADDR).unwrap();
        let err = check_relay_cert(&cert, ca.pem(), &ours.spki_der, ADDR).unwrap_err();
        assert!(err.to_string().contains("another key"), "{err}");
    }

    #[test]
    fn a_certificate_from_another_authority_is_refused() {
        let ours = tmp();
        let theirs = tmp();
        let key = new_tls_key().unwrap();
        let cert = ca(theirs.path())
            .issue_relay_cert(&key.spki_der, ADDR)
            .unwrap();
        let err = check_relay_cert(&cert, ca(ours.path()).pem(), &key.spki_der, ADDR).unwrap_err();
        assert!(err.to_string().contains("not signed by"), "{err}");
    }

    #[test]
    fn only_a_p256_key_gets_a_certificate() {
        let dir = tmp();
        let ca = ca(dir.path());
        assert!(ca.issue_relay_cert(b"not a key", ADDR).is_err());
        let ed = KeyPair::generate_for(&rcgen::PKCS_ED25519).unwrap();
        assert!(
            ca.issue_relay_cert(&ed.subject_public_key_info(), ADDR)
                .is_err()
        );
        assert!(ca.issue_relay_cert(&vec![0x30; 2000], ADDR).is_err());
    }

    #[test]
    fn a_certificate_file_that_is_not_the_keys_is_refused() {
        let a = tmp();
        let b = tmp();
        ca(a.path());
        ca(b.path());
        std::fs::copy(b.path().join("ca.pem"), a.path().join("ca.pem")).unwrap();
        assert!(Ca::load_or_create(&a.path().join("ca.key"), &a.path().join("ca.pem")).is_err());
    }
}
