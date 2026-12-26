//! The root key: the ECDSA P-256 key that signs the list of devices.
//!
//! Its public half is what every machine trusts. The private half is either
//! in the Secure Enclave, reached through an external signer program
//! (provider `enclave`), or in `root.json` (provider `file`).
//!
//! A signature is the raw 64 bytes `r‖s` over SHA-256 of the message. Every
//! signature is checked against the public key before it is used, whichever
//! provider made it.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use p256::ecdsa::{
    Signature, SigningKey, VerifyingKey,
    signature::{Signer, Verifier},
};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::{fsx, keys};

/// How long the signer may take (the person may be asked for a fingerprint).
pub const SIGN_LIMIT: Duration = Duration::from_secs(120);
/// How long the signer gets to leave after being asked to stop.
const STOP_GRACE: Duration = Duration::from_secs(3);
/// How long `available` and `create` may take.
const QUICK_LIMIT: Duration = Duration::from_secs(30);

/// The public half of a root key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RootPub(VerifyingKey);

impl RootPub {
    /// From the 33 bytes of a compressed SEC1 point.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        if bytes.len() != 33 || !matches!(bytes.first(), Some(2 | 3)) {
            bail!("a root key is 33 bytes of compressed P-256");
        }
        let key =
            VerifyingKey::from_sec1_bytes(bytes).map_err(|_| anyhow!("not a P-256 public key"))?;
        Ok(RootPub(key))
    }

    /// From 66 hex characters.
    pub fn from_hex(s: &str) -> Result<Self> {
        let bytes =
            hex::decode(s.trim()).map_err(|_| anyhow!("a root key is 66 hex characters"))?;
        Self::from_bytes(&bytes)
    }

    pub fn to_bytes(&self) -> [u8; 33] {
        let point = self.0.to_encoded_point(true);
        let mut out = [0u8; 33];
        // A compressed P-256 point is always 33 bytes.
        if point.as_bytes().len() == 33 {
            out.copy_from_slice(point.as_bytes());
        }
        out
    }

    pub fn to_hex(&self) -> String {
        hex::encode(self.to_bytes())
    }

    /// Checks a raw 64-byte signature over `message`.
    pub fn verify(&self, message: &[u8], signature: &[u8]) -> bool {
        match Signature::from_slice(signature) {
            Ok(sig) => self.0.verify(message, &sig).is_ok(),
            Err(_) => false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    File,
    Enclave,
}

impl Provider {
    pub fn as_str(self) -> &'static str {
        match self {
            Provider::File => "file",
            Provider::Enclave => "enclave",
        }
    }
}

/// `root.json`.
#[derive(Serialize, Deserialize)]
struct RootFile {
    v: u32,
    provider: Provider,
    #[serde(rename = "pub")]
    public: String,
    key: String,
}

/// Why a signature could not be made.
#[derive(Debug, thiserror::Error, Clone, PartialEq, Eq)]
pub enum SignError {
    /// The person said no, or the signer was stopped.
    #[error("cancelled")]
    Cancelled,
    /// The key can't be used on this Mac right now.
    #[error("the signing key can't be used here: {0}")]
    Unavailable(String),
    #[error("{0}")]
    Failed(String),
}

impl SignError {
    /// The short word the app keys its sentence on.
    pub fn code(&self) -> &'static str {
        match self {
            SignError::Cancelled => "cancelled",
            SignError::Unavailable(_) => "unavailable",
            SignError::Failed(_) => "failed",
        }
    }

    /// The sentence for a person.
    pub fn words(&self) -> String {
        match self {
            SignError::Cancelled => "the approval was cancelled".to_string(),
            other => other.to_string(),
        }
    }
}

/// A root key that can sign.
pub struct RootKey {
    public: RootPub,
    provider: Provider,
    key: String,
    signer: Option<PathBuf>,
    sign_limit: Duration,
}

impl std::fmt::Debug for RootKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // Never the key itself.
        f.debug_struct("RootKey")
            .field("provider", &self.provider)
            .field("public", &self.public.to_hex())
            .finish()
    }
}

impl RootKey {
    /// Reads `root.json`. `signer` is the external signer program, needed
    /// only by the `enclave` provider.
    pub fn load(path: &Path, signer: Option<PathBuf>) -> Result<Self> {
        let bytes = fsx::read_secret(path, 64 * 1024)
            .with_context(|| format!("reading {}", path.display()))?;
        let file: RootFile = serde_json::from_slice(&bytes)
            .with_context(|| format!("{} is not a root key file", path.display()))?;
        if file.v != 1 {
            bail!(
                "{} has version {}, this program reads version 1",
                path.display(),
                file.v
            );
        }
        let public = RootPub::from_hex(&file.public)?;
        if file.provider == Provider::File {
            // Fail now rather than at the first signature.
            let key = file_signing_key(&file.key)?;
            if RootPub(*key.verifying_key()) != public {
                bail!("{}: the key does not match its public half", path.display());
            }
        }
        Ok(RootKey {
            public,
            provider: file.provider,
            key: file.key,
            signer,
            sign_limit: SIGN_LIMIT,
        })
    }

    /// Makes a root key and writes `root.json`, unless one is already there
    /// (then that one is loaded and nothing is written).
    ///
    /// The provider is `enclave` when the signer says it is available, else
    /// `file`. Once `enclave` is chosen an error from the signer is an
    /// error: nothing falls back to `file` behind the person's back.
    pub async fn load_or_create(path: &Path, signer: Option<PathBuf>) -> Result<Self> {
        if path.exists() {
            return Self::load(path, signer);
        }
        let use_enclave = match &signer {
            Some(program) => signer_available(program).await,
            None => false,
        };
        let file = if use_enclave {
            let program = signer.as_deref().ok_or_else(|| anyhow!("no signer"))?;
            let out = run_signer(program, &["create"], b"", QUICK_LIMIT)
                .await
                .map_err(|e| anyhow!("the Secure Enclave could not make a key: {e}"))?;
            #[derive(Deserialize)]
            struct Created {
                key: String,
                #[serde(rename = "pub")]
                public: String,
            }
            let created: Created = serde_json::from_slice(&out)
                .map_err(|_| anyhow!("the signer answered `create` with something unreadable"))?;
            if created.key.is_empty() || B64.decode(created.key.trim()).is_err() {
                bail!("the signer answered `create` with a key that is not base64");
            }
            let public = RootPub::from_hex(&created.public)?;
            RootFile {
                v: 1,
                provider: Provider::Enclave,
                public: public.to_hex(),
                key: created.key.trim().to_string(),
            }
        } else {
            let key = new_file_key()?;
            RootFile {
                v: 1,
                provider: Provider::File,
                public: RootPub(*key.verifying_key()).to_hex(),
                key: hex::encode(key.to_bytes()),
            }
        };
        let mut text = serde_json::to_string(&file)?;
        text.push('\n');
        fsx::create_new_secret(path, text.as_bytes())
            .with_context(|| format!("writing {}", path.display()))?;
        Self::load(path, signer)
    }

    pub fn public(&self) -> &RootPub {
        &self.public
    }

    pub fn provider(&self) -> Provider {
        self.provider
    }

    /// For tests of the time limit only.
    pub fn with_sign_limit(mut self, limit: Duration) -> Self {
        self.sign_limit = limit;
        self
    }

    /// Signs `message`. The result is checked against the public key first:
    /// a signer that answers with anything else is an error.
    pub async fn sign(&self, message: &[u8]) -> Result<[u8; 64], SignError> {
        let raw: Vec<u8> = match self.provider {
            Provider::File => {
                let key =
                    file_signing_key(&self.key).map_err(|e| SignError::Failed(e.to_string()))?;
                let sig: Signature = key.sign(message);
                sig.to_bytes().to_vec()
            }
            Provider::Enclave => {
                let program = self.signer.as_deref().ok_or_else(|| {
                    SignError::Unavailable(
                        "this key lives in the Secure Enclave and no signer program was given"
                            .into(),
                    )
                })?;
                let out = run_signer(
                    program,
                    &["sign", "--key", &self.key],
                    message,
                    self.sign_limit,
                )
                .await?;
                let text = String::from_utf8_lossy(&out);
                B64.decode(text.trim())
                    .map_err(|_| SignError::Failed("the signer's answer is not base64".into()))?
            }
        };
        let sig: [u8; 64] = raw
            .as_slice()
            .try_into()
            .map_err(|_| SignError::Failed("the signature is not 64 bytes".into()))?;
        if !self.public.verify(message, &sig) {
            return Err(SignError::Failed(
                "the signature does not match the root key".into(),
            ));
        }
        Ok(sig)
    }
}

fn file_signing_key(hex_scalar: &str) -> Result<SigningKey> {
    let bytes = hex::decode(hex_scalar.trim()).map_err(|_| anyhow!("the root key is not hex"))?;
    SigningKey::from_slice(&bytes).map_err(|_| anyhow!("the root key is not a P-256 key"))
}

fn new_file_key() -> Result<SigningKey> {
    // A random 32-byte string is a valid scalar except with negligible
    // probability; try again in that case rather than fail.
    for _ in 0..16 {
        if let Ok(key) = SigningKey::from_slice(&keys::random_32()?) {
            return Ok(key);
        }
    }
    bail!("could not make a root key")
}

/// True when `<signer> available` exits 0 in good time.
pub async fn signer_available(program: &Path) -> bool {
    run_signer(program, &["available"], b"", QUICK_LIMIT)
        .await
        .is_ok()
}

/// Runs the signer with `input` on its stdin and returns its stdout.
///
/// The signer's contract: exit 0 ok, 1 failed, 2 cancelled, 3 unavailable,
/// 64 usage, with one line on stderr. At the time limit it is asked to stop
/// (SIGTERM), and killed if it is still there three seconds later. It is
/// never left running.
async fn run_signer(
    program: &Path,
    args: &[&str],
    input: &[u8],
    limit: Duration,
) -> Result<Vec<u8>, SignError> {
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| SignError::Unavailable(format!("can't start {}: {e}", program.display())))?;

    let mut stdin = child.stdin.take();
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let input = input.to_vec();

    let talk = async {
        let feed = async {
            if let Some(mut pipe) = stdin.take() {
                // A signer that does not read its input (`available`) closes
                // the pipe; that is not an error.
                let _ = pipe.write_all(&input).await;
                let _ = pipe.shutdown().await;
            }
        };
        let read_out = async {
            let mut buf = Vec::new();
            if let Some(pipe) = stdout.as_mut() {
                let _ = pipe.take(64 * 1024).read_to_end(&mut buf).await;
            }
            buf
        };
        let read_err = async {
            let mut buf = Vec::new();
            if let Some(pipe) = stderr.as_mut() {
                let _ = pipe.take(4 * 1024).read_to_end(&mut buf).await;
            }
            buf
        };
        let ((), out, err) = tokio::join!(feed, read_out, read_err);
        (out, err)
    };

    let outcome = tokio::time::timeout(limit, async {
        let (out, err) = talk.await;
        let status = child.wait().await;
        (out, err, status)
    })
    .await;

    match outcome {
        Ok((out, err, Ok(status))) => {
            if status.success() {
                return Ok(out);
            }
            let line = first_line(&err);
            Err(match status.code() {
                Some(2) => SignError::Cancelled,
                Some(3) => SignError::Unavailable(line),
                Some(code) => SignError::Failed(if line.is_empty() {
                    format!("the signer ended with status {code}")
                } else {
                    line
                }),
                None => SignError::Cancelled, // stopped by a signal
            })
        }
        Ok((_, _, Err(e))) => Err(SignError::Failed(format!("waiting for the signer: {e}"))),
        Err(_) => {
            stop_child(&mut child).await;
            Err(SignError::Failed(format!(
                "no answer from the signer after {} seconds",
                limit.as_secs()
            )))
        }
    }
}

/// Asks the child to stop, and kills it if it has not gone after the grace
/// period. Only ever signals the process this program started.
async fn stop_child(child: &mut tokio::process::Child) {
    if let Some(pid) = child
        .id()
        .and_then(|id| i32::try_from(id).ok())
        .and_then(rustix::process::Pid::from_raw)
    {
        let _ = rustix::process::kill_process(pid, rustix::process::Signal::TERM);
    }
    if tokio::time::timeout(STOP_GRACE, child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
}

fn first_line(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let line = text.lines().next().unwrap_or("").trim();
    crate::validate::display_text(line, 200)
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

    #[tokio::test]
    async fn a_file_key_signs_and_its_public_half_verifies() {
        let dir = tmp();
        let path = dir.path().join("root.json");
        let key = RootKey::load_or_create(&path, None).await.unwrap();
        assert_eq!(key.provider(), Provider::File);
        let sig = key.sign(b"message").await.unwrap();
        assert!(key.public().verify(b"message", &sig));
        assert!(!key.public().verify(b"another message", &sig));
        let mut bad = sig;
        bad[10] ^= 1;
        assert!(!key.public().verify(b"message", &bad));
        assert!(!key.public().verify(b"message", &sig[..63]));
    }

    #[tokio::test]
    async fn an_existing_root_key_is_kept() {
        let dir = tmp();
        let path = dir.path().join("root.json");
        let first = RootKey::load_or_create(&path, None).await.unwrap();
        let second = RootKey::load_or_create(&path, None).await.unwrap();
        assert_eq!(first.public(), second.public());
    }

    #[tokio::test]
    async fn the_file_has_the_documented_shape() {
        let dir = tmp();
        let path = dir.path().join("root.json");
        RootKey::load_or_create(&path, None).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(v["v"], 1);
        assert_eq!(v["provider"], "file");
        assert_eq!(v["pub"].as_str().unwrap().len(), 66);
        assert_eq!(v["key"].as_str().unwrap().len(), 64);
    }

    #[test]
    fn public_keys_round_trip_and_reject_junk() {
        let key = SigningKey::from_slice(&[9u8; 32]).unwrap();
        let public = RootPub(*key.verifying_key());
        assert_eq!(RootPub::from_hex(&public.to_hex()).unwrap(), public);
        assert_eq!(RootPub::from_bytes(&public.to_bytes()).unwrap(), public);
        assert!(RootPub::from_hex("00").is_err());
        assert!(RootPub::from_bytes(&[4u8; 33]).is_err());
        assert!(RootPub::from_bytes(&[0u8; 65]).is_err());
    }

    #[tokio::test]
    async fn a_key_that_does_not_match_its_public_half_is_refused() {
        let dir = tmp();
        let path = dir.path().join("root.json");
        let other = SigningKey::from_slice(&[9u8; 32]).unwrap();
        let file = RootFile {
            v: 1,
            provider: Provider::File,
            public: RootPub(*other.verifying_key()).to_hex(),
            key: hex::encode([8u8; 32]),
        };
        fsx::write_atomic(
            &path,
            serde_json::to_string(&file).unwrap().as_bytes(),
            0o600,
        )
        .unwrap();
        assert!(RootKey::load(&path, None).is_err());
    }
}
