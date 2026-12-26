//! File helpers: atomic writes, private files, bounded reads.
//!
//! Every file in a state folder is written through here, so a crash at any
//! moment leaves either the old content or the new, never half of one, and a
//! secret file never exists with looser permissions than it should have.

use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

use rustix::fs::OFlags;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A name for a temporary file beside `path`. It starts with a dot and holds
/// `.tmp.`, which is how [`remove_stale_temp_files`] recognises leftovers.
fn temp_path(path: &Path) -> io::Result<PathBuf> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no file name"))?;
    let mut tmp = std::ffi::OsString::from(".");
    tmp.push(name);
    tmp.push(format!(
        ".tmp.{}.{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    Ok(path.with_file_name(tmp))
}

fn sync_parent(path: &Path) {
    if let Some(parent) = path.parent()
        && let Ok(dir) = File::open(parent)
    {
        let _ = dir.sync_all();
    }
}

/// Writes a temporary file beside `path` with `mode` from the start, and
/// flushes it to disk. `prepare` runs on the open file before it is closed
/// (the installer uses it to set the owner).
fn write_temp(
    path: &Path,
    bytes: &[u8],
    mode: u32,
    prepare: &dyn Fn(&File) -> io::Result<()>,
) -> io::Result<PathBuf> {
    let tmp = temp_path(path)?;
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(mode)
            .open(&tmp)?;
        // The mode given to open() is cut down by the umask; make it exact.
        // The file is still private at this point (nothing looser than asked).
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        prepare(&file)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    match result {
        Ok(()) => Ok(tmp),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Err(e)
        }
    }
}

/// Replaces `path` with `bytes` atomically: temporary file in the same
/// folder, fsync, rename, fsync of the folder.
pub fn write_atomic(path: &Path, bytes: &[u8], mode: u32) -> io::Result<()> {
    write_atomic_with(path, bytes, mode, &|_| Ok(()))
}

/// Like [`write_atomic`], with a step that runs on the open temporary file.
pub fn write_atomic_with(
    path: &Path,
    bytes: &[u8],
    mode: u32,
    prepare: &dyn Fn(&File) -> io::Result<()>,
) -> io::Result<()> {
    let tmp = write_temp(path, bytes, mode, prepare)?;
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    sync_parent(path);
    Ok(())
}

/// Creates `path` with `bytes` only if it does not exist yet, atomically and
/// with mode 0600 from the start. Used for keys, which are never overwritten.
/// Returns `false` when the file was already there.
pub fn create_new_secret(path: &Path, bytes: &[u8]) -> io::Result<bool> {
    let tmp = write_temp(path, bytes, 0o600, &|_| Ok(()))?;
    // A hard link fails when the target exists, which rename does not.
    let linked = fs::hard_link(&tmp, path);
    let _ = fs::remove_file(&tmp);
    match linked {
        Ok(()) => {
            sync_parent(path);
            Ok(true)
        }
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(e),
    }
}

/// Makes sure `path` is a folder only its owner can enter (0700).
pub fn ensure_private_dir(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if !meta.is_dir() {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("{} is not a folder", path.display()),
                ));
            }
            if meta.permissions().mode() & 0o777 != 0o700 {
                fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
            }
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            if let Some(parent) = path.parent()
                && !parent.as_os_str().is_empty()
            {
                fs::create_dir_all(parent)?;
            }
            match DirBuilder::new().mode(0o700).create(path) {
                Ok(()) => {
                    fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
                    Ok(())
                }
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => ensure_private_dir(path),
                Err(e) => Err(e),
            }
        }
        Err(e) => Err(e),
    }
}

/// Reads a file of at most `max` bytes. A bigger file is an error, not a
/// truncated read.
pub fn read_limited(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut buf = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut buf)?;
    if buf.len() > max {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{} is larger than {max} bytes", path.display()),
        ));
    }
    Ok(buf)
}

/// Like [`read_limited`], for a file in a folder another account can write
/// to: a link under that name is not followed, and only a regular file is
/// read, from the descriptor that was checked.
pub fn read_limited_nofollow(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} is not a regular file", path.display()),
        ));
    }
    let mut buf = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut buf)?;
    if buf.len() > max {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{} is larger than {max} bytes", path.display()),
        ));
    }
    Ok(buf)
}

/// Reads a file that holds a secret. Refuses one that other accounts can
/// read or write, the way ssh refuses a key file with loose permissions.
pub fn read_secret(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} is not a regular file", path.display()),
        ));
    }
    if meta.mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!(
                "{} can be read by other accounts; it must be private (mode 600)",
                path.display()
            ),
        ));
    }
    read_limited(path, max)
}

/// Removes temporary files a crash left behind in `dir`.
pub fn remove_stale_temp_files(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') && name.contains(".tmp.") {
            let _ = fs::remove_file(entry.path());
        }
    }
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

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    #[test]
    fn atomic_write_replaces_and_sets_the_mode() {
        let dir = tmp();
        let path = dir.path().join("config.json");
        write_atomic(&path, b"one", 0o600).unwrap();
        assert_eq!(mode(&path), 0o600);
        write_atomic(&path, b"two", 0o600).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"two");
        let left: Vec<_> = fs::read_dir(dir.path()).unwrap().flatten().collect();
        assert_eq!(left.len(), 1, "no temporary file is left behind");
    }

    #[test]
    fn executable_files_get_their_exact_mode() {
        let dir = tmp();
        let path = dir.path().join("script");
        write_atomic(&path, b"#!/bin/sh\n", 0o700).unwrap();
        assert_eq!(mode(&path), 0o700);
    }

    #[test]
    fn a_secret_is_never_overwritten() {
        let dir = tmp();
        let path = dir.path().join("device.key");
        assert!(create_new_secret(&path, b"first").unwrap());
        assert!(!create_new_secret(&path, b"second").unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"first");
        assert_eq!(mode(&path), 0o600);
        let left: Vec<_> = fs::read_dir(dir.path()).unwrap().flatten().collect();
        assert_eq!(left.len(), 1);
    }

    #[test]
    fn a_secret_readable_by_others_is_refused() {
        let dir = tmp();
        let path = dir.path().join("device.key");
        write_atomic(&path, b"secret", 0o644).unwrap();
        let err = read_secret(&path, 100).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(read_secret(&path, 100).unwrap(), b"secret");
    }

    #[test]
    fn a_symlink_is_not_read_as_a_secret() {
        let dir = tmp();
        let real = dir.path().join("real");
        write_atomic(&real, b"secret", 0o600).unwrap();
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(read_secret(&link, 100).is_err());
    }

    #[test]
    fn reads_are_bounded() {
        let dir = tmp();
        let path = dir.path().join("big");
        write_atomic(&path, &[0u8; 11], 0o600).unwrap();
        assert!(read_limited(&path, 10).is_err());
        assert_eq!(read_limited(&path, 11).unwrap().len(), 11);
    }

    #[test]
    fn a_link_or_a_pipe_is_not_read_where_another_account_can_write() {
        let dir = tmp();
        let real = dir.path().join("real");
        write_atomic(&real, b"elsewhere", 0o600).unwrap();
        let link = dir.path().join("status.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(read_limited_nofollow(&link, 100).is_err());
        assert_eq!(read_limited_nofollow(&real, 100).unwrap(), b"elsewhere");
        assert!(read_limited_nofollow(&real, 8).is_err());
        assert!(read_limited_nofollow(dir.path(), 100).is_err());

        let pipe = dir.path().join("pipe");
        rustix::fs::mknodat(
            rustix::fs::CWD,
            &pipe,
            rustix::fs::FileType::Fifo,
            rustix::fs::Mode::from_raw_mode(0o600),
            0,
        )
        .unwrap();
        let err = read_limited_nofollow(&pipe, 100).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidInput, "{err}");
    }

    #[test]
    fn private_dirs_are_made_and_tightened() {
        let dir = tmp();
        let path = dir.path().join("a").join("link");
        ensure_private_dir(&path).unwrap();
        assert_eq!(mode(&path), 0o700);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        ensure_private_dir(&path).unwrap();
        assert_eq!(mode(&path), 0o700);
    }

    #[test]
    fn stale_temp_files_are_removed() {
        let dir = tmp();
        fs::write(dir.path().join(".list.json.tmp.1.2"), b"x").unwrap();
        fs::write(dir.path().join("list.json"), b"y").unwrap();
        remove_stale_temp_files(dir.path());
        let left: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert_eq!(left, vec![std::ffi::OsString::from("list.json")]);
    }
}
