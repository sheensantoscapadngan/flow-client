//! The short codes a failed `pipe` is reported with.
//!
//! The app and the engine turn each code into a plain sentence; the words
//! that follow a code are for the Details fold only.

use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    /// The connector is not running.
    NotRunning,
    /// The host is not one remote access knows.
    UnknownHost,
    /// The relay can't be reached.
    RelayUnreachable,
    /// The relay refused this device (wrong or missing access token).
    RelayRefused,
    /// The relay's certificate is not the one this device trusts.
    RelayUntrusted,
    /// The relay is fine, the machine does not answer.
    MachineUnreachable,
    /// The machine answered and said no.
    MachineRefused,
    /// Anything else.
    Failed,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Code::NotRunning => "not-running",
            Code::UnknownHost => "unknown-host",
            Code::RelayUnreachable => "relay-unreachable",
            Code::RelayRefused => "relay-refused",
            Code::RelayUntrusted => "relay-untrusted",
            Code::MachineUnreachable => "machine-unreachable",
            Code::MachineRefused => "machine-refused",
            Code::Failed => "failed",
        }
    }

    pub fn parse(s: &str) -> Code {
        match s {
            "not-running" => Code::NotRunning,
            "unknown-host" => Code::UnknownHost,
            "relay-unreachable" => Code::RelayUnreachable,
            "relay-refused" => Code::RelayRefused,
            "relay-untrusted" => Code::RelayUntrusted,
            "machine-unreachable" => Code::MachineUnreachable,
            "machine-refused" => Code::MachineRefused,
            _ => Code::Failed,
        }
    }
}

/// A failed attempt to reach a machine: a code and words for Details.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PipeError {
    pub code: Code,
    pub words: String,
}

impl PipeError {
    pub fn new(code: Code, words: impl Into<String>) -> Self {
        PipeError {
            code,
            words: crate::log::scrub(&words.into()),
        }
    }
}

impl fmt::Display for PipeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code.as_str(), self.words)
    }
}

impl std::error::Error for PipeError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_code_round_trips() {
        for code in [
            Code::NotRunning,
            Code::UnknownHost,
            Code::RelayUnreachable,
            Code::RelayRefused,
            Code::RelayUntrusted,
            Code::MachineUnreachable,
            Code::MachineRefused,
            Code::Failed,
        ] {
            assert_eq!(Code::parse(code.as_str()), code);
        }
        assert_eq!(Code::parse("something-new"), Code::Failed);
    }
}
