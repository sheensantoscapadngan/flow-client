//! `flow-link init`: the laptop's keys and its first list.

use std::path::PathBuf;

use anyhow::{Context, Result, bail};

use crate::{
    fsx, keys,
    list::{self, Device, Kind, List, SerialState},
    root::{RootKey, SignError},
    state::{Config, Dir, Role},
};

/// The first list was not signed: the approval was cancelled, the signing
/// key can't be used, or signing failed. The command line says which, with
/// the code a join uses for the same thing.
#[derive(Debug, thiserror::Error)]
#[error("{}", .0.words())]
pub struct FirstListNotSigned(pub SignError);

impl FirstListNotSigned {
    /// `sign-cancelled`, `sign-unavailable` or `sign-failed`.
    pub fn code(&self) -> String {
        format!("sign-{}", self.0.code())
    }
}

/// What `init` made or found.
pub struct Initialised {
    pub id: iroh::EndpointId,
    pub provider: crate::root::Provider,
    pub root: String,
    pub serial: u64,
}

/// Makes the device key, the root key, `config.json` and a first signed
/// list naming this laptop. Whatever is already there is kept: run twice,
/// the second run changes nothing.
pub async fn init(dir: &Dir, signer: Option<PathBuf>) -> Result<Initialised> {
    fsx::ensure_private_dir(dir.path()).with_context(|| format!("{}", dir.path().display()))?;
    let config_path = dir.config();
    let config = if config_path.exists() {
        let config = Config::load(&config_path)?;
        if config.role != Role::Laptop {
            bail!(
                "{} belongs to a machine, not a laptop",
                dir.path().display()
            );
        }
        config
    } else {
        Config {
            v: 1,
            role: Role::Laptop,
            relay: None,
            root: None,
        }
    };
    let key = keys::load_or_create_device_key(&dir.device_key())?;
    let id = key.public();
    let root = RootKey::load_or_create(&dir.root(), signer).await?;
    if !config_path.exists() {
        config.save(&config_path)?;
    }

    let verified = if dir.list().exists() {
        let verified = list::load(&dir.list(), &dir.state(), root.public())?;
        if !verified.list.may_call(&id) {
            bail!("{} does not name this laptop", dir.list().display());
        }
        verified
    } else {
        let mut serials = SerialState::load(&dir.state())?;
        let serial = serials.next_serial();
        serials.v = 1;
        serials.signed = serial;
        serials.save(&dir.state())?;
        let first = List {
            serial,
            issued: crate::now_unix(),
            devices: vec![Device {
                id,
                kind: Kind::Laptop,
                name: "laptop".into(),
            }],
        };
        let verified = list::sign(&first, &root)
            .await
            .map_err(FirstListNotSigned)?;
        list::store(&dir.list(), &verified)?;
        serials.record(&verified);
        serials.save(&dir.state())?;
        verified
    };
    Ok(Initialised {
        id,
        provider: root.provider(),
        root: root.public().to_hex(),
        serial: verified.list.serial,
    })
}
