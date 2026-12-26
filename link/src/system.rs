//! Everything the installer does to a machine goes through [`System`].
//!
//! There are two implementations: the real one here, and one for tests that
//! keeps its files under a temporary folder and records the commands it is
//! asked to run. Commands are argument vectors, never a line for a shell, so
//! no text from the network is ever interpreted.

use std::{
    io::{self, Read},
    net::SocketAddr,
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, PermissionsExt},
        process::CommandExt,
    },
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use anyhow::{Context, Result, anyhow, bail};

use rustix::fs::OFlags;

use crate::{fsx, homefile, validate};

/// What a command left behind.
#[derive(Clone, Debug, Default)]
pub struct Output {
    /// The exit code; `None` when the command was stopped by a signal.
    pub code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.code == Some(0)
    }

    /// The last line the command wrote, for an error message.
    pub fn last_words(&self) -> String {
        let text = if self.stderr.trim().is_empty() {
            &self.stdout
        } else {
            &self.stderr
        };
        validate::display_text(
            text.lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("")
                .trim(),
            300,
        )
    }
}

/// An account on the machine.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct User {
    pub name: String,
    pub uid: u32,
    pub gid: u32,
    pub home: PathBuf,
}

/// Who a file belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Owner {
    pub uid: u32,
    pub gid: u32,
}

impl Owner {
    pub const ROOT: Owner = Owner { uid: 0, gid: 0 };

    pub fn of(user: &User) -> Owner {
        Owner {
            uid: user.uid,
            gid: user.gid,
        }
    }
}

/// What is known about a file that exists.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileInfo {
    pub owner: Owner,
    pub mode: u32,
    pub is_file: bool,
    pub is_dir: bool,
    pub is_symlink: bool,
}

pub trait System: Send + Sync {
    /// True when this process may change the system.
    fn is_root(&self) -> bool;
    /// True on a Linux machine that is run by systemd.
    fn has_systemd(&self) -> bool;
    /// The account that ran `sudo`, when there is one.
    fn sudo_user(&self) -> Option<String>;
    /// The account this process runs as.
    fn current_user(&self) -> Option<String>;
    fn user(&self, name: &str) -> Result<Option<User>>;
    fn hostname(&self) -> String;
    /// The operating system's name, as a person would say it.
    fn os(&self) -> String;
    /// `x86_64`, `aarch64`, or whatever else this was built for.
    fn arch(&self) -> String;
    /// The path of the running program.
    fn current_exe(&self) -> Result<PathBuf>;

    /// Runs a command to its end, or stops it at `limit`.
    fn run(&self, argv: &[&str], limit: Duration) -> Result<Output>;

    fn read(&self, path: &Path, max: usize) -> io::Result<Vec<u8>>;
    fn info(&self, path: &Path) -> Option<FileInfo>;
    /// Replaces `path` with `bytes`, atomically, with its owner and mode set
    /// before the file has its name.
    fn write(&self, path: &Path, bytes: &[u8], owner: Owner, mode: u32) -> Result<()>;
    /// Makes `path` a folder with this owner and mode. Parents are made as
    /// root's, readable by all.
    fn make_dir(&self, path: &Path, owner: Owner, mode: u32) -> Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> Result<()>;
    /// Removes a file. A file that is not there is not an error.
    fn remove_file(&self, path: &Path) -> Result<()>;
    /// Removes a folder and everything in it. Missing is not an error.
    fn remove_dir_all(&self, path: &Path) -> Result<()>;
    /// Reads `<home>/<folder>/<name>` of an account and lets `change` decide
    /// its new content, the way [`homefile::edit`] does it: nothing in the
    /// account's home is ever reached through a link, and what is read is
    /// what was checked.
    fn edit_home_file(
        &self,
        user: &User,
        folder: &str,
        name: &str,
        max: usize,
        create: bool,
        change: &mut homefile::Change<'_>,
    ) -> Result<()>;

    /// The clock that only goes forward (CLOCK_MONOTONIC), in microseconds:
    /// the one systemd's `…TimestampMonotonic` values are on.
    fn monotonic_micros(&self) -> Option<u64>;

    /// Where this machine's SSH server answers.
    fn ssh_addr(&self) -> SocketAddr;
    /// Where this machine's relay answers HTTPS, seen from the machine.
    fn relay_https_addr(&self) -> SocketAddr;
}

impl dyn System + '_ {
    pub fn exists(&self, path: &Path) -> bool {
        self.info(path).is_some()
    }

    /// Runs a command that must succeed.
    pub fn must(&self, argv: &[&str], limit: Duration, what: &str) -> Result<Output> {
        let out = self.run(argv, limit).with_context(|| what.to_string())?;
        if !out.ok() {
            let words = out.last_words();
            if words.is_empty() {
                bail!("{what} failed");
            }
            bail!("{what} failed: {words}");
        }
        Ok(out)
    }
}

/// The machine this program runs on.
#[derive(Debug, Default)]
pub struct RealSystem;

/// The search path for every command. Nothing is taken from the environment
/// of whoever started this program.
const PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
/// At most this much of a command's output is kept.
const OUTPUT_MAX: u64 = 256 * 1024;

fn parse_passwd_line(line: &str) -> Option<User> {
    // name:password:uid:gid:gecos:home:shell
    let mut parts = line.trim_end().split(':');
    let name = parts.next()?;
    let _password = parts.next()?;
    let uid: u32 = parts.next()?.parse().ok()?;
    let gid: u32 = parts.next()?.parse().ok()?;
    let _gecos = parts.next()?;
    let home = parts.next()?;
    if !validate::is_user_name(name) || !home.starts_with('/') {
        return None;
    }
    Some(User {
        name: name.to_string(),
        uid,
        gid,
        home: PathBuf::from(home),
    })
}

fn read_capped(mut from: impl Read + Send + 'static) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        let _ = (&mut from).take(OUTPUT_MAX).read_to_end(&mut kept);
        // Keep reading so the command is never blocked on a full pipe.
        let _ = io::copy(&mut from, &mut io::sink());
        String::from_utf8_lossy(&kept).into_owned()
    })
}

impl RealSystem {
    fn chown(file: &std::fs::File, owner: Owner) -> io::Result<()> {
        std::os::unix::fs::fchown(file, Some(owner.uid), Some(owner.gid))
    }
}

impl System for RealSystem {
    fn is_root(&self) -> bool {
        rustix::process::geteuid().is_root()
    }

    fn has_systemd(&self) -> bool {
        cfg!(target_os = "linux") && Path::new("/run/systemd/system").is_dir()
    }

    fn sudo_user(&self) -> Option<String> {
        std::env::var("SUDO_USER")
            .ok()
            .filter(|name| validate::is_user_name(name))
    }

    fn current_user(&self) -> Option<String> {
        let uid = rustix::process::geteuid().as_raw().to_string();
        let out = self
            .run(&["getent", "passwd", &uid], Duration::from_secs(10))
            .ok()?;
        out.ok()
            .then(|| parse_passwd_line(out.stdout.lines().next()?))
            .flatten()
            .map(|user| user.name)
    }

    fn user(&self, name: &str) -> Result<Option<User>> {
        if !validate::is_user_name(name) {
            bail!("not an account name");
        }
        let out = self.run(&["getent", "passwd", name], Duration::from_secs(10))?;
        match out.code {
            Some(0) => Ok(out
                .stdout
                .lines()
                .next()
                .and_then(parse_passwd_line)
                .filter(|user| user.name == name)),
            // getent: 2 means the key was not found.
            Some(2) => Ok(None),
            _ => bail!("looking up the account {name} failed: {}", out.last_words()),
        }
    }

    fn hostname(&self) -> String {
        let name = std::fs::read_to_string("/proc/sys/kernel/hostname")
            .or_else(|_| std::fs::read_to_string("/etc/hostname"))
            .unwrap_or_default();
        validate::display_text(name.trim(), 64)
    }

    fn os(&self) -> String {
        let release = std::fs::read_to_string("/etc/os-release").unwrap_or_default();
        let pretty = release
            .lines()
            .find_map(|line| line.strip_prefix("PRETTY_NAME="))
            .map(|value| value.trim().trim_matches('"').to_string())
            .filter(|value| !value.is_empty());
        validate::display_text(
            &pretty.unwrap_or_else(|| std::env::consts::OS.to_string()),
            80,
        )
    }

    fn arch(&self) -> String {
        std::env::consts::ARCH.to_string()
    }

    fn current_exe(&self) -> Result<PathBuf> {
        std::env::current_exe().context("finding this program's own path")
    }

    fn run(&self, argv: &[&str], limit: Duration) -> Result<Output> {
        let (program, args) = argv.split_first().ok_or_else(|| anyhow!("no command"))?;
        let mut child = Command::new(program)
            .args(args)
            .env_clear()
            .env("PATH", PATH)
            .env("LC_ALL", "C")
            // A group of its own: when the terminal this program was started
            // from hangs up (an ssh session that ends because this very
            // command stopped the connector it came through), the hang-up
            // goes to the terminal's foreground group, and a `systemctl` in
            // the middle of its work must not be ended by it.
            .process_group(0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| anyhow!("can't run {program}: {e}"))?;
        let stdout = child.stdout.take().map(read_capped);
        let stderr = child.stderr.take().map(read_capped);
        let started = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Some(status),
                Ok(None) if started.elapsed() >= limit => {
                    // This child, by its own handle; nothing else is touched.
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(anyhow!("waiting for {program}: {e}"));
                }
            }
        };
        let stdout = stdout.and_then(|t| t.join().ok()).unwrap_or_default();
        let stderr = stderr.and_then(|t| t.join().ok()).unwrap_or_default();
        match status {
            Some(status) => Ok(Output {
                code: status.code(),
                stdout,
                stderr,
            }),
            None => bail!(
                "{program} did not finish within {} seconds",
                limit.as_secs()
            ),
        }
    }

    fn read(&self, path: &Path, max: usize) -> io::Result<Vec<u8>> {
        // No file this program reads as root is a link. The state folder
        // belongs to the connector's account, which must not be able to
        // point root at another file by putting a link there.
        fsx::read_limited_nofollow(path, max)
    }

    fn info(&self, path: &Path) -> Option<FileInfo> {
        let meta = std::fs::symlink_metadata(path).ok()?;
        Some(FileInfo {
            owner: Owner {
                uid: meta.uid(),
                gid: meta.gid(),
            },
            mode: meta.mode() & 0o7777,
            is_file: meta.is_file(),
            is_dir: meta.is_dir(),
            is_symlink: meta.file_type().is_symlink(),
        })
    }

    fn write(&self, path: &Path, bytes: &[u8], owner: Owner, mode: u32) -> Result<()> {
        fsx::write_atomic_with(path, bytes, mode, &|file| Self::chown(file, owner))
            .with_context(|| format!("writing {}", path.display()))
    }

    fn make_dir(&self, path: &Path, owner: Owner, mode: u32) -> Result<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("making {}", parent.display()))?;
        }
        match std::fs::DirBuilder::new().mode(mode).create(path) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                let meta = std::fs::symlink_metadata(path)
                    .with_context(|| format!("{}", path.display()))?;
                if !meta.is_dir() {
                    bail!("{} is not a folder", path.display());
                }
            }
            Err(e) => return Err(e).with_context(|| format!("making {}", path.display())),
        }
        // Opened as the folder it is, never through a link, and changed by
        // that descriptor.
        let dir = rustix::fs::openat(
            rustix::fs::CWD,
            path,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            rustix::fs::Mode::empty(),
        )
        .map(std::fs::File::from)
        .map_err(io::Error::from)
        .with_context(|| format!("{}", path.display()))?;
        Self::chown(&dir, owner).with_context(|| format!("{}", path.display()))?;
        dir.set_permissions(std::fs::Permissions::from_mode(mode))
            .with_context(|| format!("{}", path.display()))?;
        Ok(())
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<()> {
        std::fs::rename(from, to)
            .with_context(|| format!("moving {} to {}", from.display(), to.display()))
    }

    fn remove_file(&self, path: &Path) -> Result<()> {
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e).with_context(|| format!("removing {}", path.display())),
        }
    }

    fn remove_dir_all(&self, path: &Path) -> Result<()> {
        match std::fs::remove_dir_all(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e).with_context(|| format!("removing {}", path.display())),
        }
    }

    fn edit_home_file(
        &self,
        user: &User,
        folder: &str,
        name: &str,
        max: usize,
        create: bool,
        change: &mut homefile::Change<'_>,
    ) -> Result<()> {
        let rules = homefile::Rules {
            owner: Owner::of(user),
            trusted: &|uid| uid == user.uid || uid == 0,
        };
        homefile::edit(&user.home, folder, name, max, create, &rules, change).map(|_| ())
    }

    fn monotonic_micros(&self) -> Option<u64> {
        let now = rustix::time::clock_gettime(rustix::time::ClockId::Monotonic);
        let secs = u64::try_from(now.tv_sec).ok()?;
        let micros = u64::try_from(now.tv_nsec).ok()? / 1000;
        secs.checked_mul(1_000_000)?.checked_add(micros)
    }

    fn ssh_addr(&self) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], 22))
    }

    fn relay_https_addr(&self) -> SocketAddr {
        SocketAddr::from(([127, 0, 0, 1], 443))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passwd_lines() {
        let user =
            parse_passwd_line("tester:x:1000:1000:Tester,,,:/home/tester:/bin/bash\n").unwrap();
        assert_eq!(
            user,
            User {
                name: "tester".into(),
                uid: 1000,
                gid: 1000,
                home: PathBuf::from("/home/tester")
            }
        );
        assert!(parse_passwd_line("tester:x:abc:1000::/home/tester:/bin/sh").is_none());
        assert!(parse_passwd_line("tester:x:1000:1000::relative:/bin/sh").is_none());
        assert!(parse_passwd_line("-rf:x:1000:1000::/home/x:/bin/sh").is_none());
        assert!(parse_passwd_line("short").is_none());
    }

    #[test]
    fn commands_run_as_argument_vectors_with_a_time_limit() {
        let sys = RealSystem;
        let out = sys
            .run(
                &["sh", "-c", "echo out; echo err >&2; exit 3"],
                Duration::from_secs(10),
            )
            .unwrap();
        assert_eq!(out.code, Some(3));
        assert_eq!(out.stdout, "out\n");
        assert_eq!(out.stderr, "err\n");
        assert_eq!(out.last_words(), "err");

        // Text that a shell would interpret is one plain argument.
        let out = sys
            .run(&["echo", "$(id); `id`; 'x'"], Duration::from_secs(10))
            .unwrap();
        assert_eq!(out.stdout, "$(id); `id`; 'x'\n");

        let started = Instant::now();
        let err = sys
            .run(&["sleep", "30"], Duration::from_millis(200))
            .unwrap_err();
        assert!(err.to_string().contains("did not finish"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(10));

        assert!(
            sys.run(
                &["/nonexistent/flow-link-test-command"],
                Duration::from_secs(1)
            )
            .is_err()
        );
        assert!(sys.run(&[], Duration::from_secs(1)).is_err());
    }

    #[test]
    fn commands_run_in_a_group_of_their_own() {
        // A hang-up of the terminal goes to this program's group. What it
        // runs is not in it, so a command in the middle of its work goes on.
        let out = RealSystem
            .run(&["sh", "-c", "ps -o pgid= -p $$"], Duration::from_secs(10))
            .unwrap();
        let theirs: i32 = out.stdout.trim().parse().unwrap();
        let ours = rustix::process::getpgrp().as_raw_nonzero().get();
        assert_ne!(theirs, ours, "{out:?}");
    }

    #[test]
    fn the_environment_is_not_passed_on() {
        let sys = RealSystem;
        let out = sys.run(&["env"], Duration::from_secs(10)).unwrap();
        let names: Vec<&str> = out
            .stdout
            .lines()
            .filter_map(|l| l.split('=').next())
            .collect();
        assert!(names.contains(&"PATH"));
        assert!(!names.contains(&"HOME"), "{names:?}");
        assert!(!names.contains(&"SUDO_USER"), "{names:?}");
    }

    #[test]
    fn files_are_written_whole_with_their_mode() {
        let tmp = tempfile::tempdir().unwrap();
        let sys = RealSystem;
        let me = Owner {
            uid: rustix::process::geteuid().as_raw(),
            gid: rustix::process::getegid().as_raw(),
        };
        let dir = tmp.path().join("a/b");
        sys.make_dir(&dir, me, 0o700).unwrap();
        assert_eq!(sys.info(&dir).unwrap().mode, 0o700);
        let file = dir.join("unit");
        sys.write(&file, b"one", me, 0o644).unwrap();
        sys.write(&file, b"two", me, 0o600).unwrap();
        assert_eq!(sys.read(&file, 10).unwrap(), b"two");
        let info = sys.info(&file).unwrap();
        assert_eq!((info.mode, info.is_file, info.owner), (0o600, true, me));
        sys.remove_file(&file).unwrap();
        sys.remove_file(&file).unwrap();
        sys.remove_dir_all(&dir).unwrap();
        sys.remove_dir_all(&dir).unwrap();
        assert!(sys.info(&dir).is_none());
    }
}
