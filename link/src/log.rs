//! The connector's own log.
//!
//! On the laptop it goes to `link.log`, rotated at 1 MiB with one old file
//! kept. On a machine it goes to stderr, which systemd puts in the journal.
//!
//! Nothing secret may reach a log line. Callers never pass keys, tokens,
//! tickets or codes; as a second guard every line is scrubbed of the secrets
//! registered with [`add_secret`] before it is written.

use std::{
    fs::{File, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock, RwLock},
};

/// Size at which `link.log` is rotated.
pub const ROTATE_AT: u64 = 1024 * 1024;

enum Sink {
    Stderr,
    File(FileLog),
}

static SINK: OnceLock<Mutex<Sink>> = OnceLock::new();
static SECRETS: RwLock<Vec<String>> = RwLock::new(Vec::new());

/// Sends log lines to stderr (machines: systemd keeps them in the journal).
pub fn init_stderr() {
    let _ = SINK.set(Mutex::new(Sink::Stderr));
}

/// Sends log lines to `path`, rotated at [`ROTATE_AT`].
pub fn init_file(path: &Path) -> std::io::Result<()> {
    let log = FileLog::open(path, ROTATE_AT)?;
    let _ = SINK.set(Mutex::new(Sink::File(log)));
    Ok(())
}

/// Registers a value that must never appear in a log line or an error text.
pub fn add_secret(secret: &str) {
    // Short strings would blank out ordinary words.
    if secret.len() < 8 {
        return;
    }
    if let Ok(mut list) = SECRETS.write()
        && !list.iter().any(|s| s == secret)
    {
        list.push(secret.to_string());
    }
}

/// Replaces every registered secret in `text` and turns control characters
/// into spaces, so a line stays one line.
pub fn scrub(text: &str) -> String {
    let mut out: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if let Ok(list) = SECRETS.read() {
        for secret in list.iter() {
            if out.contains(secret.as_str()) {
                out = out.replace(secret.as_str(), "[hidden]");
            }
        }
    }
    out
}

/// Writes one line. Does nothing when no sink was set (library use, tests).
pub fn write(level: &str, text: &str) {
    let Some(sink) = SINK.get() else { return };
    let line = format!("{} {level} {}\n", timestamp(crate::now_unix()), scrub(text));
    let Ok(mut sink) = sink.lock() else { return };
    match &mut *sink {
        Sink::Stderr => {
            let _ = std::io::stderr().write_all(line.as_bytes());
        }
        Sink::File(f) => f.write_line(&line),
    }
}

#[macro_export]
macro_rules! info {
    ($($arg:tt)*) => { $crate::log::write("info", &format!($($arg)*)) };
}

#[macro_export]
macro_rules! warn {
    ($($arg:tt)*) => { $crate::log::write("warn", &format!($($arg)*)) };
}

/// A log file that renames itself to `<name>.1` when it grows past a limit.
pub struct FileLog {
    path: PathBuf,
    old: PathBuf,
    limit: u64,
    file: Option<File>,
    size: u64,
}

impl FileLog {
    pub fn open(path: &Path, limit: u64) -> std::io::Result<Self> {
        let mut old = path.as_os_str().to_owned();
        old.push(".1");
        let mut log = FileLog {
            path: path.to_path_buf(),
            old: PathBuf::from(old),
            limit,
            file: None,
            size: 0,
        };
        log.reopen()?;
        Ok(log)
    }

    fn reopen(&mut self) -> std::io::Result<()> {
        let file = OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .open(&self.path)?;
        self.size = file.metadata()?.len();
        self.file = Some(file);
        Ok(())
    }

    /// Appends a line, rotating first when the file is full. A log that can't
    /// be written must never stop the connector, so failures are swallowed.
    pub fn write_line(&mut self, line: &str) {
        if self.size.saturating_add(line.len() as u64) > self.limit && self.size > 0 {
            self.file = None;
            let _ = std::fs::rename(&self.path, &self.old);
            if self.reopen().is_err() {
                return;
            }
        }
        if self.file.is_none() && self.reopen().is_err() {
            return;
        }
        if let Some(file) = &mut self.file
            && file.write_all(line.as_bytes()).is_ok()
        {
            self.size = self.size.saturating_add(line.len() as u64);
        }
    }
}

/// `2026-01-31T12:00:00Z` for a Unix time, without a date library.
pub fn timestamp(unix: u64) -> String {
    let days = unix / 86_400;
    let rem = unix % 86_400;
    let (y, m, d) = civil_from_days(days as i64);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

/// Days since 1970-01-01 to (year, month, day), proleptic Gregorian.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_are_calendar_dates() {
        assert_eq!(timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(timestamp(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(timestamp(1_798_761_599), "2026-12-31T23:59:59Z");
        assert_eq!(timestamp(1_798_761_600), "2027-01-01T00:00:00Z");
    }

    #[test]
    fn the_log_rotates_and_keeps_one_old_file() {
        let dir = tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap();
        let path = dir.path().join("link.log");
        let mut log = FileLog::open(&path, 100).unwrap();
        let line = format!("{}\n", "a".repeat(59));
        log.write_line(&line); // 60
        log.write_line(&line); // would be 120: rotates, then 60
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 60);
        assert_eq!(
            std::fs::metadata(dir.path().join("link.log.1"))
                .unwrap()
                .len(),
            60
        );
        log.write_line(&line); // rotates again, replacing the old file
        log.write_line(&"b".repeat(30));
        assert_eq!(std::fs::metadata(&path).unwrap().len(), 90);
        assert_eq!(
            std::fs::metadata(dir.path().join("link.log.1"))
                .unwrap()
                .len(),
            60
        );
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(names.len(), 2, "only the log and one old file");
    }

    #[test]
    fn the_log_file_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap();
        let path = dir.path().join("link.log");
        let mut log = FileLog::open(&path, 1000).unwrap();
        log.write_line("hello\n");
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn registered_secrets_never_reach_a_line() {
        add_secret("invented-token-0123456789");
        let line = scrub("refused: Bearer invented-token-0123456789\nnext");
        assert!(!line.contains("invented-token"));
        assert!(!line.contains('\n'));
        assert!(line.contains("[hidden]"));
    }
}
