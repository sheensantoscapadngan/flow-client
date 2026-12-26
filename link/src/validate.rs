//! Strict checks for every piece of text that reaches a file or a command.
//!
//! Anything that arrives from the network, the control socket or the command
//! line and ends up in a file name, a file's content or a command's arguments
//! passes one of these first. They are written by hand rather than with a
//! pattern library so each rule can be read in one place.

use std::net::Ipv4Addr;

/// The same rule the engine applies to an ssh host string:
/// `^(?!-)[A-Za-z0-9_.@:\[\]-]{1,200}$`, with no trailing newline.
///
/// `.` and `..` are refused as well: the host is also the name of its pipe
/// script, and those two are not file names.
pub fn is_host(s: &str) -> bool {
    if s.is_empty() || s.len() > 200 || s.starts_with('-') || s == "." || s == ".." {
        return false;
    }
    s.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'@' | b':' | b'[' | b']' | b'-')
    })
}

/// One public key line as ssh writes it:
/// `^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(256|384|521)|sk-[a-z0-9@.-]+) [A-Za-z0-9+/=]+( [\x20-\x7e]{0,100})?$`
pub fn is_ssh_key(s: &str) -> bool {
    if s.len() > 8192 {
        return false;
    }
    let Some((kind, rest)) = s.split_once(' ') else {
        return false;
    };
    let kind_ok = matches!(
        kind,
        "ssh-ed25519"
            | "ssh-rsa"
            | "ecdsa-sha2-nistp256"
            | "ecdsa-sha2-nistp384"
            | "ecdsa-sha2-nistp521"
    ) || kind.strip_prefix("sk-").is_some_and(|tail| {
        !tail.is_empty()
            && tail.bytes().all(|b| {
                b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'@' | b'.' | b'-')
            })
    });
    if !kind_ok {
        return false;
    }
    let (blob, comment) = match rest.split_once(' ') {
        Some((blob, comment)) => (blob, Some(comment)),
        None => (rest, None),
    };
    if blob.is_empty()
        || !blob
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return false;
    }
    match comment {
        None => true,
        Some(c) => c.len() <= 100 && c.bytes().all(|b| (0x20..=0x7e).contains(&b)),
    }
}

/// The type and key data of a public key line, without its comment. Two
/// lines with the same pair are the same key.
pub fn ssh_key_identity(line: &str) -> Option<(&str, &str)> {
    let mut parts = line.split(' ');
    let kind = parts.next()?;
    let blob = parts.next()?;
    Some((kind, blob))
}

/// An `https://` URL with a host and nothing that a shell, a config file or
/// a log line could trip over.
pub fn is_https_url(s: &str) -> bool {
    if s.len() > 2048 || !s.starts_with("https://") {
        return false;
    }
    if !s
        .bytes()
        .all(|b| (0x21..=0x7e).contains(&b) && !matches!(b, b'"' | b'\'' | b'\\' | b'`'))
    {
        return false;
    }
    match url::Url::parse(s) {
        Ok(u) => {
            u.scheme() == "https"
                && u.host_str().is_some_and(|h| !h.is_empty())
                && u.username().is_empty()
                && u.password().is_none()
        }
        Err(_) => false,
    }
}

/// A SHA-256 as 64 hex characters.
pub fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// The relay's shared secret: made by the laptop from random bytes, so it
/// only ever holds URL-safe base64 characters.
pub fn is_token(s: &str) -> bool {
    (16..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// An account name on a Unix machine.
pub fn is_user_name(s: &str) -> bool {
    let mut bytes = s.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    if s.len() > 32 || !(first.is_ascii_alphanumeric() || first == b'_') {
        return false;
    }
    bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
}

/// The address of a relay as the person typed it: a plain IPv4 address that
/// a machine can be reached at.
pub fn parse_relay_addr(s: &str) -> Option<Ipv4Addr> {
    let addr: Ipv4Addr = s.parse().ok()?;
    // Parsing accepts nothing but four decimal numbers; make sure the text is
    // exactly the canonical form, so "010.0.0.1" is not read as 10.0.0.1.
    if addr.to_string() != s {
        return None;
    }
    if addr.is_unspecified() || addr.is_broadcast() || addr.is_multicast() {
        return None;
    }
    Some(addr)
}

/// Text from another device that is only ever shown to a person: cut to
/// `max` bytes, control characters dropped.
pub fn display_text(s: &str, max: usize) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_control() {
            continue;
        }
        if out.len() + c.len_utf8() > max {
            break;
        }
        out.push(c);
    }
    out
}

/// The name Flow suggests for a machine: its hostname in lower case, with
/// everything outside `[a-z0-9-]` turned into `-`, trimmed, at most 40
/// characters, and made unique against `taken` with `-2`, `-3`, and so on.
pub fn suggested_name(hostname: &str, taken: &dyn Fn(&str) -> bool) -> String {
    let mut base: String = hostname
        .to_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    base = base.trim_matches('-').to_string();
    base.truncate(40);
    base = base.trim_matches('-').to_string();
    if base.is_empty() {
        base = "machine".to_string();
    }
    if !taken(&base) {
        return base;
    }
    for n in 2u32.. {
        let suffix = format!("-{n}");
        let mut candidate = base.clone();
        candidate.truncate(40 - suffix.len());
        let candidate = format!("{}{suffix}", candidate.trim_end_matches('-'));
        if !taken(&candidate) {
            return candidate;
        }
    }
    base
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts_follow_the_engines_rule() {
        for ok in [
            "build-box",
            "tester@build-box",
            "tester@203.0.113.5",
            "[2001:db8::1]:22",
            "a",
            &"a".repeat(200),
        ] {
            assert!(is_host(ok), "{ok}");
        }
        for bad in [
            "",
            "-oProxyCommand=x",
            "build box",
            "build-box\n",
            "build/box",
            "build;box",
            "$(id)",
            ".",
            "..",
            "tester@build-box'",
            "b\u{fc}ild",
            &"a".repeat(201),
        ] {
            assert!(!is_host(bad), "{bad:?}");
        }
    }

    #[test]
    fn ssh_keys_are_one_strict_line() {
        for ok in [
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowInventedKeyData flow",
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFlowInventedKeyData",
            "ssh-rsa AAAAB3NzaC1yc2E= tester@example.com",
            "ecdsa-sha2-nistp256 AAAAE2VjZHNh two words",
            "ecdsa-sha2-nistp521 AAAAE2VjZHNh",
            "sk-ssh-ed25519@openssh.com AAAAGnNr key",
        ] {
            assert!(is_ssh_key(ok), "{ok}");
        }
        for bad in [
            "",
            "ssh-ed25519",
            "ssh-ed25519 ",
            "ssh-dss AAAAB3NzaC1kc3M=",
            "ecdsa-sha2-nistp999 AAAA",
            "sk- AAAA",
            "ssh-ed25519 AAAA\nssh-ed25519 BBBB",
            "ssh-ed25519 AAAA flow\n",
            "command=\"id\" ssh-ed25519 AAAA",
            "ssh-ed25519 AA$A",
            "ssh-ed25519 AAAA caf\u{e9}",
            &format!("ssh-ed25519 AAAA {}", "c".repeat(101)),
        ] {
            assert!(!is_ssh_key(bad), "{bad:?}");
        }
        assert!(is_ssh_key(&format!("ssh-ed25519 AAAA {}", "c".repeat(100))));
    }

    #[test]
    fn urls_must_be_https() {
        assert!(is_https_url(
            "https://example.com/releases/flow-link-linux-x86_64"
        ));
        for bad in [
            "http://example.com/x",
            "https://",
            "file:///etc/passwd",
            "https://example.com/a b",
            "https://example.com/'x'",
            "https://tester:secret@example.com/x",
            "-o/etc/passwd",
            "https://example.com/\nx",
        ] {
            assert!(!is_https_url(bad), "{bad:?}");
        }
    }

    #[test]
    fn checksums_are_64_hex() {
        assert!(is_sha256_hex(&"a1".repeat(32)));
        assert!(!is_sha256_hex(&"a1".repeat(31)));
        assert!(!is_sha256_hex(&"g1".repeat(32)));
    }

    #[test]
    fn tokens_and_users() {
        assert!(is_token("abcdefghijklmnop"));
        assert!(!is_token("short"));
        assert!(!is_token("abcdefghijklmnop\""));
        assert!(is_user_name("tester"));
        assert!(is_user_name("_svc.build-1"));
        assert!(!is_user_name("-tester"));
        assert!(!is_user_name("te ster"));
        assert!(!is_user_name(""));
        assert!(!is_user_name(&"a".repeat(33)));
    }

    #[test]
    fn relay_addresses_are_plain_ipv4() {
        assert_eq!(
            parse_relay_addr("203.0.113.5"),
            Some(Ipv4Addr::new(203, 0, 113, 5))
        );
        for bad in [
            "0.0.0.0",
            "255.255.255.255",
            "224.0.0.1",
            "example.com",
            "203.0.113.5:443",
            "203.0.113",
            "::1",
            " 203.0.113.5",
            "203.0.113.05",
        ] {
            assert_eq!(parse_relay_addr(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn names_are_suggested_from_the_hostname() {
        let none = |_: &str| false;
        assert_eq!(
            suggested_name("Build-Box.example.com", &none),
            "build-box-example-com"
        );
        assert_eq!(suggested_name("__", &none), "machine");
        assert_eq!(suggested_name(&"x".repeat(60), &none).len(), 40);
        let taken = |n: &str| n == "build-box" || n == "build-box-2";
        assert_eq!(suggested_name("build-box", &taken), "build-box-3");
        let long = "y".repeat(40);
        let taken_long = |n: &str| n == long;
        let next = suggested_name(&long, &taken_long);
        assert_eq!(next.len(), 40);
        assert!(next.ends_with("-2"));
    }

    #[test]
    fn shown_text_loses_control_characters() {
        assert_eq!(display_text("build\u{1b}[31m-box\n", 64), "build[31m-box");
        assert_eq!(display_text("abcdef", 3), "abc");
    }
}
