//! Joining: the one-time code in the pasted line, the identity both sides
//! derive from it, and the five words both sides show.
//!
//! The pasted line carries `FLOW1-` followed by a small binary record
//! (postcard, base64url without padding): how to join, a random one-time
//! code, the laptop's device id, the root public key, when it stops being
//! valid, and where to meet (the relay's details, or an address and port
//! when the machine is about to become the relay).

use std::net::Ipv4Addr;

use anyhow::{Result, anyhow, bail};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64URL};
use hkdf::Hkdf;
use iroh::{EndpointId, SecretKey};
use rustls::pki_types::CertificateDer;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{root::RootPub, validate};

pub const PREFIX: &str = "FLOW1-";
/// A ticket is valid for ten minutes.
pub const LIFETIME_SECS: u64 = 600;
/// The UDP port a machine listens on while it is being made the relay. It is
/// the relay's own UDP port, which the person has opened for it.
pub const RELAY_JOIN_PORT: u16 = 7842;
/// After this many failed handshakes a ticket is dead.
pub const MAX_FAILED_HANDSHAKES: u32 = 3;

const MAX_TICKET_CHARS: usize = 8 * 1024;
const JOIN_IDENTITY_INFO: &[u8] = b"flow-link join identity v1";
const PHRASE_PREFIX: &[u8] = b"flow-link phrase v1";
/// How many words the phrase has: 55 bits of the hash.
pub const PHRASE_WORDS: u32 = 5;
const WORDS: &str = include_str!("../data/bip39-english.txt");

/// Where the two sides meet.
#[derive(Clone, PartialEq, Eq)]
pub enum Meet {
    /// Through the relay that is already set up.
    Machine {
        relay_url: String,
        relay_token: String,
        relay_ca: Vec<u8>,
    },
    /// Directly, at the address the person typed: this machine becomes the relay.
    Relay { addr: Ipv4Addr, port: u16 },
}

#[derive(Clone, PartialEq, Eq)]
pub struct Ticket {
    pub meet: Meet,
    pub code: [u8; 32],
    pub laptop: EndpointId,
    pub root: RootPub,
    pub expires: u64,
}

impl std::fmt::Debug for Ticket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        // The code and the relay's token are secrets.
        f.debug_struct("Ticket")
            .field(
                "mode",
                &match self.meet {
                    Meet::Machine { .. } => "machine",
                    Meet::Relay { .. } => "relay",
                },
            )
            .field("laptop", &self.laptop.to_string())
            .field("expires", &self.expires)
            .finish_non_exhaustive()
    }
}

#[derive(Serialize, Deserialize)]
enum WireMode {
    Machine,
    Relay,
}

#[derive(Serialize, Deserialize)]
struct WireHead {
    mode: WireMode,
    code: [u8; 32],
    laptop: [u8; 32],
    /// 33 bytes: the first, then the other 32.
    root: (u8, [u8; 32]),
    expires: u64,
}

#[derive(Serialize, Deserialize)]
struct WireMachine {
    relay_url: String,
    relay_token: String,
    relay_ca: Vec<u8>,
}

#[derive(Serialize, Deserialize)]
struct WireRelay {
    addr: [u8; 4],
    port: u16,
}

impl Ticket {
    pub fn encode(&self) -> Result<String> {
        let root = self.root.to_bytes();
        let (first, rest) = root
            .split_first()
            .ok_or_else(|| anyhow!("empty root key"))?;
        let rest: [u8; 32] = rest.try_into().map_err(|_| anyhow!("bad root key"))?;
        let head = WireHead {
            mode: match self.meet {
                Meet::Machine { .. } => WireMode::Machine,
                Meet::Relay { .. } => WireMode::Relay,
            },
            code: self.code,
            laptop: *self.laptop.as_bytes(),
            root: (*first, rest),
            expires: self.expires,
        };
        let mut bytes = postcard::to_stdvec(&head)?;
        match &self.meet {
            Meet::Machine {
                relay_url,
                relay_token,
                relay_ca,
            } => bytes.extend(postcard::to_stdvec(&WireMachine {
                relay_url: relay_url.clone(),
                relay_token: relay_token.clone(),
                relay_ca: relay_ca.clone(),
            })?),
            Meet::Relay { addr, port } => bytes.extend(postcard::to_stdvec(&WireRelay {
                addr: addr.octets(),
                port: *port,
            })?),
        }
        Ok(format!("{PREFIX}{}", B64URL.encode(bytes)))
    }

    /// Reads a ticket. Everything in it is checked: a ticket is typed or
    /// pasted by a person, and nothing in it is trusted to be well-formed.
    pub fn decode(text: &str) -> Result<Ticket> {
        let text = text.trim();
        if text.len() > MAX_TICKET_CHARS {
            bail!("that is too long to be a line from Flow");
        }
        let body = text.strip_prefix(PREFIX).ok_or_else(|| {
            anyhow!("that is not a line from Flow (it should start with {PREFIX})")
        })?;
        let bytes = B64URL
            .decode(body)
            .map_err(|_| anyhow!("the line is damaged; copy it again from Flow"))?;
        let damaged = || anyhow!("the line is damaged; copy it again from Flow");
        let (head, rest): (WireHead, &[u8]) =
            postcard::take_from_bytes(&bytes).map_err(|_| damaged())?;
        let laptop = EndpointId::from_bytes(&head.laptop).map_err(|_| damaged())?;
        let mut root = [0u8; 33];
        if let Some((first, tail)) = root.split_first_mut() {
            *first = head.root.0;
            tail.copy_from_slice(&head.root.1);
        }
        let root = RootPub::from_bytes(&root).map_err(|_| damaged())?;
        let meet = match head.mode {
            WireMode::Machine => {
                let (tail, rest): (WireMachine, &[u8]) =
                    postcard::take_from_bytes(rest).map_err(|_| damaged())?;
                if !rest.is_empty() {
                    return Err(damaged());
                }
                if !validate::is_https_url(&tail.relay_url)
                    || tail.relay_url.parse::<iroh::RelayUrl>().is_err()
                    || !validate::is_token(&tail.relay_token)
                    || tail.relay_ca.is_empty()
                    || tail.relay_ca.len() > 4096
                {
                    return Err(damaged());
                }
                let mut store = rustls::RootCertStore::empty();
                store
                    .add(CertificateDer::from(tail.relay_ca.clone()))
                    .map_err(|_| damaged())?;
                Meet::Machine {
                    relay_url: tail.relay_url,
                    relay_token: tail.relay_token,
                    relay_ca: tail.relay_ca,
                }
            }
            WireMode::Relay => {
                let (tail, rest): (WireRelay, &[u8]) =
                    postcard::take_from_bytes(rest).map_err(|_| damaged())?;
                if !rest.is_empty() || tail.port == 0 {
                    return Err(damaged());
                }
                let addr = Ipv4Addr::from(tail.addr);
                if validate::parse_relay_addr(&addr.to_string()).is_none() {
                    return Err(damaged());
                }
                Meet::Relay {
                    addr,
                    port: tail.port,
                }
            }
        };
        Ok(Ticket {
            meet,
            code: head.code,
            laptop,
            root,
            expires: head.expires,
        })
    }

    pub fn expired(&self, now: u64) -> bool {
        now >= self.expires
    }

    /// The identity the joining machine answers under until it is approved.
    pub fn join_identity(&self) -> SecretKey {
        join_identity(&self.code)
    }
}

/// `HKDF-SHA256(ikm = code, salt = none, info = "flow-link join identity v1")`,
/// 32 bytes, used as an Ed25519 secret key.
pub fn join_secret(code: &[u8; 32]) -> [u8; 32] {
    let mut out = [0u8; 32];
    // 32 bytes is always a valid output length for SHA-256.
    let _ = Hkdf::<Sha256>::new(None, code).expand(JOIN_IDENTITY_INFO, &mut out);
    out
}

pub fn join_identity(code: &[u8; 32]) -> SecretKey {
    SecretKey::from_bytes(&join_secret(code))
}

/// The five words both sides show, so the person can see that the machine in
/// front of them is the one Flow is about to approve.
pub fn phrase(code: &[u8; 32], laptop: &EndpointId, joiner: &EndpointId) -> String {
    phrase_raw(code, laptop.as_bytes(), joiner.as_bytes())
}

/// `SHA-256("flow-link phrase v1" ‖ code ‖ laptop id ‖ joiner id)`, the first
/// 55 bits as five 11-bit numbers, each a word of the BIP-39 English list.
///
/// Five words, not four: someone who saw both the line and the words could
/// otherwise search offline for a device id that gives the same words.
fn phrase_raw(code: &[u8; 32], laptop: &[u8; 32], joiner: &[u8; 32]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(PHRASE_PREFIX);
    hasher.update(code);
    hasher.update(laptop);
    hasher.update(joiner);
    let digest = hasher.finalize();
    let mut top = [0u8; 8];
    if let (Some(dst), Some(src)) = (top.get_mut(1..8), digest.get(..7)) {
        dst.copy_from_slice(src);
    }
    let bits = u64::from_be_bytes(top) >> 1; // the first 55 bits
    let mut words = Vec::with_capacity(PHRASE_WORDS as usize);
    for i in 0..PHRASE_WORDS {
        let index = ((bits >> (11 * (PHRASE_WORDS - 1 - i))) & 0x7ff) as usize;
        words.push(WORDS.lines().nth(index).unwrap_or("?"));
    }
    words.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> RootPub {
        let key = p256::ecdsa::SigningKey::from_slice(&[5u8; 32]).unwrap();
        RootPub::from_bytes(key.verifying_key().to_encoded_point(true).as_bytes()).unwrap()
    }

    fn laptop() -> EndpointId {
        SecretKey::from_bytes(&[1u8; 32]).public()
    }

    fn test_ca_der() -> Vec<u8> {
        let dir = tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap();
        let ca =
            crate::ca::Ca::load_or_create(&dir.path().join("ca.key"), &dir.path().join("ca.pem"))
                .unwrap();
        crate::state::parse_pem_certs(ca.pem()).unwrap()[0].to_vec()
    }

    fn machine_ticket() -> Ticket {
        Ticket {
            meet: Meet::Machine {
                relay_url: "https://203.0.113.5".into(),
                relay_token: "invented-token-0123456789".into(),
                relay_ca: test_ca_der(),
            },
            code: [7u8; 32],
            laptop: laptop(),
            root: root(),
            expires: 1_800_000_600,
        }
    }

    fn relay_ticket() -> Ticket {
        Ticket {
            meet: Meet::Relay {
                addr: Ipv4Addr::new(203, 0, 113, 5),
                port: RELAY_JOIN_PORT,
            },
            code: [9u8; 32],
            laptop: laptop(),
            root: root(),
            expires: 1_800_000_600,
        }
    }

    #[test]
    fn the_word_list_is_the_bip39_english_list() {
        let words: Vec<&str> = WORDS.lines().collect();
        assert_eq!(words.len(), 2048);
        assert_eq!(words[0], "abandon");
        assert_eq!(words[2047], "zoo");
        assert!(words.windows(2).all(|w| w[0] < w[1]), "sorted, no repeats");
        assert_eq!(
            hex::encode(Sha256::digest(WORDS.as_bytes())),
            "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda"
        );
    }

    #[test]
    fn tickets_round_trip() {
        for ticket in [machine_ticket(), relay_ticket()] {
            let text = ticket.encode().unwrap();
            assert!(text.starts_with("FLOW1-"));
            assert!(
                text.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'),
                "safe to paste in a shell"
            );
            assert_eq!(Ticket::decode(&text).unwrap(), ticket);
            assert_eq!(Ticket::decode(&format!("  {text}\n")).unwrap(), ticket);
        }
    }

    #[test]
    fn a_relay_ticket_is_short() {
        // It is typed into a terminal as part of one line.
        assert!(relay_ticket().encode().unwrap().len() < 160);
    }

    #[test]
    fn a_tampered_ticket_is_refused_or_changes_the_identity() {
        let ticket = relay_ticket();
        let text = ticket.encode().unwrap();
        // Cut short, extended, wrong prefix, not base64.
        assert!(Ticket::decode(&text[..text.len() - 4]).is_err());
        assert!(Ticket::decode(&format!("{text}AAAA")).is_err());
        assert!(Ticket::decode(&text.replace("FLOW1-", "FLOW2-")).is_err());
        assert!(Ticket::decode("FLOW1-!!!").is_err());
        assert!(Ticket::decode("").is_err());
        assert!(Ticket::decode(&format!("FLOW1-{}", "A".repeat(10_000))).is_err());

        // Flip every byte in turn: the ticket is refused, or it decodes to
        // something that no longer matches (a different code derives a
        // different identity, a different laptop id is never let in).
        let raw = B64URL.decode(text.strip_prefix(PREFIX).unwrap()).unwrap();
        for i in 0..raw.len() {
            let mut changed = raw.clone();
            changed[i] ^= 0x01;
            let text = format!("{PREFIX}{}", B64URL.encode(&changed));
            if let Ok(decoded) = Ticket::decode(&text) {
                assert_ne!(decoded, ticket, "byte {i}");
            }
        }
    }

    #[test]
    fn a_ticket_with_bad_contents_is_refused() {
        let mut t = machine_ticket();
        t.meet = Meet::Machine {
            relay_url: "http://203.0.113.5".into(),
            relay_token: "invented-token-0123456789".into(),
            relay_ca: test_ca_der(),
        };
        assert!(Ticket::decode(&t.encode().unwrap()).is_err(), "plain http");
        t.meet = Meet::Machine {
            relay_url: "https://203.0.113.5".into(),
            relay_token: "a b".into(),
            relay_ca: test_ca_der(),
        };
        assert!(Ticket::decode(&t.encode().unwrap()).is_err(), "bad token");
        t.meet = Meet::Machine {
            relay_url: "https://203.0.113.5".into(),
            relay_token: "invented-token-0123456789".into(),
            relay_ca: vec![1, 2, 3],
        };
        assert!(
            Ticket::decode(&t.encode().unwrap()).is_err(),
            "bad certificate"
        );
        let mut r = relay_ticket();
        r.meet = Meet::Relay {
            addr: Ipv4Addr::new(203, 0, 113, 5),
            port: 0,
        };
        assert!(Ticket::decode(&r.encode().unwrap()).is_err(), "port 0");
        r.meet = Meet::Relay {
            addr: Ipv4Addr::new(0, 0, 0, 0),
            port: 7842,
        };
        assert!(Ticket::decode(&r.encode().unwrap()).is_err(), "no address");
    }

    #[test]
    fn tickets_expire() {
        let t = relay_ticket();
        assert!(!t.expired(t.expires - 1));
        assert!(t.expired(t.expires));
    }

    #[test]
    fn the_ticket_does_not_print_its_secrets() {
        let t = machine_ticket();
        let shown = format!("{t:?}");
        assert!(!shown.contains("invented-token"));
        assert!(!shown.contains("0707"));
    }

    #[test]
    fn join_identity_vectors() {
        // Computed independently with HMAC-SHA256 (RFC 5869).
        let mut counting = [0u8; 32];
        for (i, b) in counting.iter_mut().enumerate() {
            *b = i as u8;
        }
        for (code, expected) in [
            (
                [0u8; 32],
                "339ad182da0f477cc7b5a9851122770b0e279d30a15e169a8aa31591918b86b5",
            ),
            (
                counting,
                "f6f33a2d3a22fb2d6e105a5e0f9cc690ea5e42ad207f198e575fa0aae1001aff",
            ),
            (
                [0xffu8; 32],
                "264e147a3bc5f4da970410a6e74568f2332757bf2eddfa7f3ffceaed1d5818fd",
            ),
        ] {
            assert_eq!(hex::encode(join_secret(&code)), expected);
            let mut secret = [0u8; 32];
            hex::decode_to_slice(expected, &mut secret).unwrap();
            assert_eq!(
                join_identity(&code).public(),
                SecretKey::from_bytes(&secret).public()
            );
        }
        // Both sides derive the same identity from the same code, and a
        // different one from a different code.
        assert_eq!(
            join_identity(&[3u8; 32]).public(),
            join_identity(&[3u8; 32]).public()
        );
        assert_ne!(
            join_identity(&[3u8; 32]).public(),
            join_identity(&[4u8; 32]).public()
        );
    }

    #[test]
    fn phrase_vectors() {
        // Computed independently with SHA-256 and the published word list.
        let mut counting = [0u8; 32];
        let mut second = [0u8; 32];
        let mut third = [0u8; 32];
        for i in 0..32 {
            counting[i] = i as u8;
            second[i] = 32 + i as u8;
            third[i] = 64 + i as u8;
        }
        assert_eq!(
            phrase_raw(&[0u8; 32], &[1u8; 32], &[2u8; 32]),
            "blind penalty lava soul what"
        );
        assert_eq!(
            phrase_raw(&counting, &[1u8; 32], &[2u8; 32]),
            "when net hero crew beef"
        );
        // The two ids are not interchangeable.
        assert_eq!(
            phrase_raw(&counting, &[2u8; 32], &[1u8; 32]),
            "clean tooth door kitten zone"
        );
        assert_eq!(
            phrase_raw(&[0xffu8; 32], &second, &third),
            "nephew fault lawn wall double"
        );
    }

    #[test]
    fn the_phrase_is_five_lower_case_words() {
        let a = SecretKey::from_bytes(&[1u8; 32]).public();
        let b = SecretKey::from_bytes(&[2u8; 32]).public();
        let p = phrase(&[7u8; 32], &a, &b);
        let words: Vec<&str> = p.split(' ').collect();
        assert_eq!(words.len(), 5);
        assert!(
            words
                .iter()
                .all(|w| !w.is_empty() && w.bytes().all(|c| c.is_ascii_lowercase()))
        );
        assert_ne!(p, phrase(&[8u8; 32], &a, &b));
    }
}
