//! flow-link: reaches a remote machine through a relay, with no open ports on
//! the machine.
//!
//! One binary plays every role. On the laptop it is a long-running connector
//! that owns the device key and the connections, plus a tiny `pipe` helper
//! that ssh starts as its ProxyCommand. On a machine it is a service that only
//! answers. The modules are small on purpose; each owns one concern.

#![forbid(unsafe_code)]

// The tests inside this crate use the helpers of the integration tests,
// which name the crate the way everything outside it does.
#[cfg(test)]
extern crate self as flow_link;

pub mod ca;
pub mod cli;
pub mod codes;
pub mod fsx;
pub mod homefile;
pub mod init;
pub mod install;
pub mod join;
pub mod keys;
pub mod laptop;
pub mod list;
pub mod log;
pub mod machine;
pub mod net;
pub mod pipe;
pub mod root;
pub mod state;
pub mod system;
pub mod ticket;
pub mod update;
pub mod validate;
pub mod wire;

/// The version of this program, as `flow-link --version` prints it.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Seconds since the Unix epoch.
pub fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
