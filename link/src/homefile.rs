//! One file in a folder of an account's home, read and changed by root.
//!
//! The account owns its home, so it can swap anything in it at any moment: a
//! folder for a link to another folder, a file for a link to a file only
//! root may read. Checking a path and then using the path again is therefore
//! never safe here. Everything in this module is done on open descriptors:
//! the folder is opened once without following a link, the file is opened
//! relative to that folder without following a link, what was opened is
//! checked (not what the name pointed at a moment before), and the bytes are
//! read from that same descriptor. A change is written to a new file made in
//! the same open folder and moved over the old name, which never writes
//! through a link either.

use std::{
    fs::{File, Metadata, Permissions},
    io::{self, Read, Write},
    os::{
        fd::OwnedFd,
        unix::fs::{MetadataExt, PermissionsExt},
    },
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};

use anyhow::{Context, Result, anyhow, bail};
use rustix::{
    fs::{AtFlags, CWD, Dir, Mode, OFlags, mkdirat, openat, renameat, unlinkat},
    io::Errno,
};

use crate::system::Owner;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// Whose files these are.
pub struct Rules<'a> {
    /// Who a new folder or a new file is given to.
    pub owner: Owner,
    /// True for the accounts whose folders and files are taken as the
    /// account's own: the account itself, and root.
    pub trusted: &'a dyn Fn(u32) -> bool,
}

/// Decides a file's new content from what it holds now (`None`: there is
/// no file). Returning `None` leaves everything as it is.
pub type Change<'a> = dyn FnMut(Option<&[u8]>) -> Result<Option<Vec<u8>>> + 'a;

/// What [`edit`] did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Done {
    /// The folder was not there and was made.
    pub made_folder: bool,
    /// The file was not there and was made.
    pub made_file: bool,
    /// The file has new content.
    pub wrote: bool,
}

/// A name that is one step in a path and nothing else.
fn is_plain_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\0'])
}

fn is_link(e: Errno) -> bool {
    // What "the last step is a link" comes back as differs by system.
    e == Errno::LOOP || e == Errno::MLINK
}

fn is_empty_folder(folder: &OwnedFd) -> io::Result<bool> {
    for entry in Dir::read_from(folder)? {
        let entry = entry?;
        let name = entry.file_name().to_bytes();
        if name != b"." && name != b".." {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Opens `<home>/<folder>` as the folder it is, never through a link.
/// Returns `None` when it is not there and is not to be made.
fn open_folder(
    home: &File,
    folder: &str,
    shown: &Path,
    create: bool,
    rules: &Rules,
) -> Result<Option<(File, bool)>> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let not_a_folder = || anyhow!("{} is not a folder", shown.display());
    let mut made = false;
    let opened = match openat(home, folder, flags, Mode::empty()) {
        Ok(fd) => fd,
        Err(Errno::NOENT) if create => {
            match mkdirat(home, folder, Mode::from_raw_mode(0o700)) {
                Ok(()) => made = true,
                // Someone made it in this very moment: it is checked like
                // one that was always there.
                Err(Errno::EXIST) => {}
                Err(e) => {
                    return Err(io::Error::from(e))
                        .with_context(|| format!("making {}", shown.display()));
                }
            }
            match openat(home, folder, flags, Mode::empty()) {
                Ok(fd) => fd,
                Err(e) if is_link(e) || e == Errno::NOTDIR => return Err(not_a_folder()),
                Err(e) => {
                    return Err(io::Error::from(e))
                        .with_context(|| format!("opening {}", shown.display()));
                }
            }
        }
        Err(Errno::NOENT) => return Ok(None),
        Err(e) if is_link(e) || e == Errno::NOTDIR => return Err(not_a_folder()),
        Err(e) => {
            return Err(io::Error::from(e)).with_context(|| format!("opening {}", shown.display()));
        }
    };
    // The folder that is open now is the one that is checked. If it was
    // swapped after it was made, it is not "the new one": only an empty
    // folder of this process's own is handed to the account.
    let ours = made
        && rustix::fs::fstat(&opened)
            .map(|stat| stat.st_uid == rustix::process::geteuid().as_raw())
            .unwrap_or(false)
        && is_empty_folder(&opened).unwrap_or(false);
    let opened = File::from(opened);
    let meta = opened
        .metadata()
        .with_context(|| format!("{}", shown.display()))?;
    if !meta.is_dir() {
        return Err(not_a_folder());
    }
    if ours {
        if meta.uid() != rules.owner.uid || meta.gid() != rules.owner.gid {
            std::os::unix::fs::fchown(&opened, Some(rules.owner.uid), Some(rules.owner.gid))
                .with_context(|| format!("{}", shown.display()))?;
        }
        opened
            .set_permissions(Permissions::from_mode(0o700))
            .with_context(|| format!("{}", shown.display()))?;
    } else if !(rules.trusted)(meta.uid()) {
        bail!("{} belongs to another account", shown.display());
    }
    Ok(Some((opened, ours)))
}

/// Opens `name` in the open folder without following a link, checks what
/// was opened, and reads it from that same descriptor.
fn read_existing(
    folder: &File,
    name: &str,
    shown: &Path,
    max: usize,
    rules: &Rules,
) -> Result<Option<(Vec<u8>, Metadata)>> {
    // NONBLOCK: a named pipe put where the file should be must not make
    // root wait for a writer. It is refused below for what it is.
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let file = match openat(folder, name, flags, Mode::empty()) {
        Ok(fd) => File::from(fd),
        Err(Errno::NOENT) => return Ok(None),
        Err(e) if is_link(e) => bail!("{} is not a regular file", shown.display()),
        Err(e) => {
            return Err(io::Error::from(e)).with_context(|| format!("opening {}", shown.display()));
        }
    };
    let meta = file
        .metadata()
        .with_context(|| format!("{}", shown.display()))?;
    if !meta.is_file() {
        bail!("{} is not a regular file", shown.display());
    }
    if !(rules.trusted)(meta.uid()) {
        bail!("{} belongs to another account", shown.display());
    }
    if meta.mode() & 0o022 != 0 {
        bail!("{} can be changed by other accounts", shown.display());
    }
    if meta.nlink() > 1 {
        // A second name for a file that lives somewhere else. (None at all
        // means the name was taken away after the file was opened: it is
        // still the file that was checked.)
        bail!("{} has more than one name", shown.display());
    }
    let mut bytes = Vec::new();
    (&file)
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .with_context(|| format!("reading {}", shown.display()))?;
    if bytes.len() > max {
        bail!("{} is larger than {max} bytes", shown.display());
    }
    Ok(Some((bytes, meta)))
}

/// Puts `bytes` under `name` in the open folder: a new file with its owner
/// and mode set before it has the name, then moved over the old one.
fn replace(folder: &File, name: &str, bytes: &[u8], owner: Owner, mode: u32) -> io::Result<()> {
    let tmp = format!(
        ".{name}.tmp.{}.{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    // EXCL: a link or a file someone put under this name is an error, never
    // something that is written into.
    let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let mut file = File::from(openat(folder, &*tmp, flags, Mode::from_raw_mode(0o600))?);
    let written = (|| {
        let meta = file.metadata()?;
        if meta.uid() != owner.uid || meta.gid() != owner.gid {
            std::os::unix::fs::fchown(&file, Some(owner.uid), Some(owner.gid))?;
        }
        file.set_permissions(Permissions::from_mode(mode & 0o777))?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    let moved =
        written.and_then(|()| renameat(folder, &*tmp, folder, name).map_err(io::Error::from));
    if moved.is_err() {
        let _ = unlinkat(folder, &*tmp, AtFlags::empty());
    }
    moved?;
    let _ = folder.sync_all();
    Ok(())
}

/// Reads `<home>/<folder>/<name>` and lets `change` decide its new content.
///
/// `change` gets the file's bytes, or `None` when there is no file, and
/// returns the new content, or `None` to leave everything as it is. With
/// `create` a missing folder is made (private, the account's own) and a
/// missing file can be made; without it, a missing folder or file means
/// there is nothing to do and `change` is not called.
///
/// A file that is there keeps its owner and its mode.
pub fn edit(
    home: &Path,
    folder: &str,
    name: &str,
    max: usize,
    create: bool,
    rules: &Rules,
    change: &mut Change<'_>,
) -> Result<Done> {
    if !is_plain_name(folder) || !is_plain_name(name) {
        bail!("not a file name");
    }
    let folder_shown = home.join(folder);
    let shown = folder_shown.join(name);
    let mut done = Done::default();

    // The home's own path comes from the account database, which is root's:
    // it is followed the way the SSH server follows it.
    let home_fd = match openat(
        CWD,
        home,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    ) {
        Ok(fd) => File::from(fd),
        // No home, so no file in it; and a home is never made here.
        Err(Errno::NOENT) if !create => return Ok(done),
        Err(e) => {
            return Err(io::Error::from(e)).with_context(|| format!("opening {}", home.display()));
        }
    };
    let home_meta = home_fd
        .metadata()
        .with_context(|| format!("{}", home.display()))?;
    if !(rules.trusted)(home_meta.uid()) {
        bail!("{} belongs to another account", home.display());
    }

    let Some((folder_fd, made_folder)) =
        open_folder(&home_fd, folder, &folder_shown, create, rules)?
    else {
        return Ok(done);
    };
    done.made_folder = made_folder;

    let existing = read_existing(&folder_fd, name, &shown, max, rules)?;
    if existing.is_none() && !create {
        return Ok(done);
    }
    let Some(content) = change(existing.as_ref().map(|(bytes, _)| bytes.as_slice()))? else {
        return Ok(done);
    };
    let (owner, mode) = match &existing {
        Some((_, meta)) => (
            Owner {
                uid: meta.uid(),
                gid: meta.gid(),
            },
            meta.mode() & 0o777,
        ),
        None => (rules.owner, 0o600),
    };
    replace(&folder_fd, name, &content, owner, mode)
        .with_context(|| format!("writing {}", shown.display()))?;
    done.made_file = existing.is_none();
    done.wrote = true;
    Ok(done)
}

#[cfg(test)]
mod tests {
    use std::{
        fs,
        os::unix::fs::symlink,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        time::Duration,
    };

    use super::*;

    const MAX: usize = 1024;

    fn tmp() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("fl")
            .tempdir_in("/tmp")
            .unwrap()
    }

    fn me() -> Owner {
        Owner {
            uid: rustix::process::geteuid().as_raw(),
            gid: rustix::process::getegid().as_raw(),
        }
    }

    fn mine(uid: u32) -> bool {
        uid == me().uid
    }

    fn rules() -> Rules<'static> {
        Rules {
            owner: me(),
            trusted: &mine,
        }
    }

    /// Appends a line, the way a key is added.
    fn append(home: &Path, create: bool) -> Result<Done> {
        edit(
            home,
            ".ssh",
            "authorized_keys",
            MAX,
            create,
            &rules(),
            &mut |old| {
                let mut content = old.unwrap_or_default().to_vec();
                content.extend_from_slice(b"added\n");
                Ok(Some(content))
            },
        )
    }

    /// A file as the account would have it, whatever this process's umask.
    fn put(path: &Path, text: &str) {
        fs::write(path, text).unwrap();
        fs::set_permissions(path, Permissions::from_mode(0o644)).unwrap();
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().mode() & 0o777
    }

    #[test]
    fn a_missing_folder_and_file_are_made_private() {
        let home = tmp();
        let done = append(home.path(), true).unwrap();
        assert_eq!(
            done,
            Done {
                made_folder: true,
                made_file: true,
                wrote: true
            }
        );
        let folder = home.path().join(".ssh");
        let file = folder.join("authorized_keys");
        assert_eq!(mode(&folder), 0o700);
        assert_eq!(mode(&file), 0o600);
        assert_eq!(fs::read(&file).unwrap(), b"added\n");

        // Again: the same folder, the same file, one more line, and no
        // temporary file left beside it.
        let done = append(home.path(), true).unwrap();
        assert_eq!(
            done,
            Done {
                made_folder: false,
                made_file: false,
                wrote: true
            }
        );
        assert_eq!(fs::read(&file).unwrap(), b"added\nadded\n");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    }

    #[test]
    fn without_create_a_missing_folder_or_file_is_left_missing() {
        let home = tmp();
        let mut called = false;
        let mut change = |_: Option<&[u8]>| {
            called = true;
            Ok(Some(b"x".to_vec()))
        };
        let done = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            false,
            &rules(),
            &mut change,
        )
        .unwrap();
        assert_eq!(done, Done::default());
        assert!(!home.path().join(".ssh").exists());

        // The same for a home that is not there: nothing to do, and with
        // `create` it is an error, never a folder made by root.
        let gone = home.path().join("gone");
        let done = edit(
            &gone,
            ".ssh",
            "authorized_keys",
            MAX,
            false,
            &rules(),
            &mut change,
        )
        .unwrap();
        assert_eq!(done, Done::default());
        assert!(
            edit(
                &gone,
                ".ssh",
                "authorized_keys",
                MAX,
                true,
                &rules(),
                &mut change
            )
            .is_err()
        );
        assert!(!gone.exists());

        fs::create_dir(home.path().join(".ssh")).unwrap();
        let done = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            false,
            &rules(),
            &mut change,
        )
        .unwrap();
        assert_eq!(done, Done::default());
        assert!(!called);
        assert!(!home.path().join(".ssh/authorized_keys").exists());
    }

    #[test]
    fn a_file_that_is_there_keeps_its_mode_and_can_be_left_alone() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("authorized_keys");
        put(&file, "mine\n");

        let mut seen = Vec::new();
        let done = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            true,
            &rules(),
            &mut |old| {
                seen = old.unwrap().to_vec();
                Ok(None)
            },
        )
        .unwrap();
        assert_eq!(done, Done::default());
        assert_eq!(seen, b"mine\n");

        append(home.path(), true).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"mine\nadded\n");
        assert_eq!(mode(&file), 0o644);
    }

    #[test]
    fn a_link_where_the_file_should_be_is_never_read_or_written_through() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        let secret = home.path().join("secret");
        put(&secret, "root's own\n");
        symlink(&secret, folder.join("authorized_keys")).unwrap();

        let mut called = false;
        let err = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            true,
            &rules(),
            &mut |_| {
                called = true;
                Ok(Some(b"x".to_vec()))
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err:#}");
        assert!(!called, "what the link points at was read");
        assert_eq!(fs::read(&secret).unwrap(), b"root's own\n");

        // A link that points nowhere is a link all the same.
        fs::remove_file(folder.join("authorized_keys")).unwrap();
        symlink(home.path().join("nowhere"), folder.join("authorized_keys")).unwrap();
        assert!(append(home.path(), true).is_err());
        assert!(!home.path().join("nowhere").exists());
    }

    #[test]
    fn a_link_where_the_folder_should_be_is_refused() {
        let home = tmp();
        let elsewhere = tmp();
        put(&elsewhere.path().join("authorized_keys"), "theirs\n");
        symlink(elsewhere.path(), home.path().join(".ssh")).unwrap();
        for create in [true, false] {
            let err = append(home.path(), create).unwrap_err();
            assert!(err.to_string().contains("not a folder"), "{err:#}");
        }
        assert_eq!(
            fs::read(elsewhere.path().join("authorized_keys")).unwrap(),
            b"theirs\n"
        );
        assert_eq!(fs::read_dir(elsewhere.path()).unwrap().count(), 1);

        // A file where the folder should be.
        let home = tmp();
        fs::write(home.path().join(".ssh"), "").unwrap();
        let err = append(home.path(), true).unwrap_err();
        assert!(err.to_string().contains("not a folder"), "{err:#}");
    }

    #[test]
    fn a_second_name_for_another_file_is_refused() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        let other = home.path().join("other");
        put(&other, "elsewhere\n");
        fs::hard_link(&other, folder.join("authorized_keys")).unwrap();
        let err = append(home.path(), true).unwrap_err();
        assert!(err.to_string().contains("more than one name"), "{err:#}");
        assert_eq!(fs::read(&other).unwrap(), b"elsewhere\n");
    }

    #[test]
    fn a_file_others_can_change_or_own_is_refused() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        let file = folder.join("authorized_keys");
        put(&file, "mine\n");
        for loose in [0o664, 0o646, 0o666] {
            fs::set_permissions(&file, Permissions::from_mode(loose)).unwrap();
            let err = append(home.path(), true).unwrap_err();
            assert!(
                err.to_string().contains("changed by other accounts"),
                "{err:#}"
            );
        }
        fs::set_permissions(&file, Permissions::from_mode(0o600)).unwrap();

        // The same file, when its owner is not the account and not root.
        let nobody = Rules {
            owner: me(),
            trusted: &|_| false,
        };
        let err = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            true,
            &nobody,
            &mut |_| Ok(Some(b"x".to_vec())),
        )
        .unwrap_err();
        assert!(err.to_string().contains("another account"), "{err:#}");

        // A folder of another account's, with the home and the file fine.
        let home_only = |uid: u32| uid == me().uid;
        let calls = std::cell::Cell::new(0);
        let folder_is_foreign = Rules {
            owner: me(),
            trusted: &|uid| {
                calls.set(calls.get() + 1);
                // First question: the home. Second: the folder.
                calls.get() == 1 && home_only(uid)
            },
        };
        let err = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            true,
            &folder_is_foreign,
            &mut |_| Ok(Some(b"x".to_vec())),
        )
        .unwrap_err();
        assert!(
            err.to_string().contains(".ssh belongs to another"),
            "{err:#}"
        );
        assert_eq!(fs::read(&file).unwrap(), b"mine\n");
    }

    #[test]
    fn a_pipe_or_a_folder_where_the_file_should_be_does_not_hang_or_pass() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        rustix::fs::mknodat(
            CWD,
            folder.join("authorized_keys"),
            rustix::fs::FileType::Fifo,
            Mode::from_raw_mode(0o600),
            0,
        )
        .unwrap();
        let err = append(home.path(), true).unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err:#}");

        fs::remove_file(folder.join("authorized_keys")).unwrap();
        fs::create_dir(folder.join("authorized_keys")).unwrap();
        let err = append(home.path(), true).unwrap_err();
        assert!(err.to_string().contains("not a regular file"), "{err:#}");
    }

    #[test]
    fn a_file_that_is_too_big_is_not_read_and_names_are_plain() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        put(&folder.join("authorized_keys"), &"a".repeat(MAX + 1));
        let err = append(home.path(), true).unwrap_err();
        assert!(err.to_string().contains("larger than"), "{err:#}");

        for (folder, name) in [
            ("..", "authorized_keys"),
            (".ssh", "../x"),
            (".ssh/sub", "x"),
            ("", "x"),
            (".ssh", "."),
        ] {
            let result = edit(home.path(), folder, name, MAX, true, &rules(), &mut |_| {
                Ok(Some(b"x".to_vec()))
            });
            assert!(result.is_err(), "{folder:?} {name:?}");
        }
    }

    #[test]
    fn a_failing_change_leaves_the_file_and_no_leftovers() {
        let home = tmp();
        append(home.path(), true).unwrap();
        let err = edit(
            home.path(),
            ".ssh",
            "authorized_keys",
            MAX,
            true,
            &rules(),
            &mut |_| bail!("not text"),
        )
        .unwrap_err();
        assert_eq!(err.to_string(), "not text");
        let folder = home.path().join(".ssh");
        assert_eq!(
            fs::read(folder.join("authorized_keys")).unwrap(),
            b"added\n"
        );
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
    }

    /// The account swaps the file for a link to a secret, back and forth, as
    /// fast as it can, while the file is read again and again. Whatever the
    /// timing, the secret's bytes are never what was read, and the secret is
    /// never written to.
    #[test]
    fn swapping_the_file_for_a_link_while_it_is_read_never_reaches_the_target() {
        let home = tmp();
        let folder = home.path().join(".ssh");
        fs::create_dir(&folder).unwrap();
        let secret = home.path().join("secret");
        put(&secret, "SECRET\n");
        let file = folder.join("authorized_keys");
        put(&file, "mine\n");

        let stop = Arc::new(AtomicBool::new(false));
        let swapper = {
            let (stop, folder, secret, file) =
                (stop.clone(), folder.clone(), secret.clone(), file.clone());
            std::thread::spawn(move || {
                let link = folder.join("link");
                let plain = folder.join("plain");
                while !stop.load(Ordering::Relaxed) {
                    // A link takes the name, then a plain file takes it
                    // back; each swap is one rename, so the name is always
                    // one or the other.
                    let _ = fs::remove_file(&link);
                    symlink(&secret, &link).unwrap();
                    fs::rename(&link, &file).unwrap();
                    put(&plain, "mine\n");
                    fs::rename(&plain, &file).unwrap();
                }
            })
        };

        // Until both sides of the race were met many times over; how long
        // that takes depends on the machine, not on luck in the outcome.
        let (mut read, mut refused) = (0u32, 0u32);
        let started = std::time::Instant::now();
        while (read < 500 || refused < 500) && started.elapsed() < Duration::from_secs(60) {
            let mut seen = None;
            let result = edit(
                home.path(),
                ".ssh",
                "authorized_keys",
                MAX,
                false,
                &rules(),
                &mut |old| {
                    seen = old.map(<[u8]>::to_vec);
                    Ok(None)
                },
            );
            match result {
                Ok(_) => {
                    if let Some(seen) = seen {
                        assert_eq!(seen, b"mine\n", "the link's target was read");
                        read += 1;
                    }
                }
                Err(e) => {
                    assert!(e.to_string().contains("not a regular file"), "{e:#}");
                    refused += 1;
                }
            }
            if (read + refused) % 64 == 0 {
                std::thread::yield_now();
            }
        }
        stop.store(true, Ordering::Relaxed);
        swapper.join().unwrap();
        assert_eq!(fs::read(&secret).unwrap(), b"SECRET\n");
        // Both sides of the race were met, or the test proved nothing.
        assert!(
            read >= 500 && refused >= 500,
            "read {read}, refused {refused}"
        );
    }
}
