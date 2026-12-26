//! The command line.
//!
//! Every command the program has is here, with every flag. Nothing here can
//! set where an `ssh` stream goes, or any other setting that exists for
//! tests: the options of each part are always its `production()` ones.

use std::{
    io::{BufRead, Read, Write},
    path::PathBuf,
    sync::Arc,
};

use anyhow::{Context, Result, anyhow};
use clap::{Parser, Subcommand};

use crate::{
    init, install, join,
    laptop::{self, LaptopOptions},
    machine::{self, MachineOptions},
    pipe,
    state::{Config, Dir, Role},
    system::RealSystem,
    update,
};

#[derive(Parser)]
#[command(
    name = "flow-link",
    version,
    about = "Reaches a remote machine through a relay, with no open ports on the machine"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Make this laptop's keys and its first list. Changes nothing that is already there.
    Init {
        /// The state folder.
        #[arg(long)]
        dir: PathBuf,
        /// The program that signs with a key in the Secure Enclave.
        #[arg(long)]
        signer: Option<PathBuf>,
    },
    /// Run the connector for a state folder, as a laptop or as a machine.
    Run {
        /// The state folder.
        #[arg(long)]
        dir: PathBuf,
        /// The program that signs with a key in the Secure Enclave.
        #[arg(long)]
        signer: Option<PathBuf>,
        /// Stop when standard input ends (the app that started this is gone).
        #[arg(long)]
        watch_stdin: bool,
    },
    /// Carry one ssh connection: what ssh runs as its ProxyCommand.
    Pipe {
        /// The connector's socket.
        #[arg(long)]
        sock: PathBuf,
        /// The machine, as ssh names it.
        #[arg(long)]
        host: String,
    },
    /// Link this machine to Flow: run the line Flow shows, which ends in `flow-link join -` (needs root).
    #[command(override_usage = "flow-link join -")]
    Join {
        /// Always `-`: the line's secret is read from standard input, never from the command line.
        #[arg(
            value_name = "-",
            num_args = 0..,
            trailing_var_arg = true,
            allow_hyphen_values = true
        )]
        how: Vec<String>,
    },
    /// Take Flow's remote access off this machine (needs root).
    Leave,
    /// Replace a program on this machine; undone unless confirmed (needs root).
    UpdateApply {
        /// Where the new program is. Must start with https://.
        #[arg(long)]
        url: String,
        /// The SHA-256 of the download, 64 hex characters.
        #[arg(long)]
        sha256: String,
        /// Which program: `link` (this one) or `relay`.
        #[arg(long, default_value = "link")]
        what: String,
        /// Seconds until the update is undone unless it was confirmed.
        #[arg(long, default_value_t = update::DEFAULT_UNDO_AFTER)]
        undo_after: u64,
    },
    /// Keep an update that was applied (needs root).
    UpdateConfirm,
    /// Put back the program from before an update, unless it was confirmed (needs root).
    UpdateUndo,
}

/// Prints to standard output and never fails: the terminal may be gone.
fn say(words: &str) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{words}");
    let _ = out.flush();
}

fn runtime() -> Result<tokio::runtime::Runtime> {
    // At least two threads, so a slow step never starves the connection.
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1)
        .clamp(2, 8);
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(threads)
        .enable_all()
        .build()
        .context("starting")
}

/// Resolves on SIGTERM or SIGINT, or when standard input ends and
/// `watch_stdin` is set.
///
/// The signals are caught from the moment this is called, not from when its
/// answer is first waited for: a signal that arrives while the connector is
/// still starting stops it the same clean way.
fn shutdown(
    rt: &tokio::runtime::Runtime,
    watch_stdin: bool,
) -> impl Future<Output = ()> + Send + 'static {
    use tokio::signal::unix::{SignalKind, signal};
    let _guard = rt.enter();
    let mut term = signal(SignalKind::terminate()).ok();
    let mut int = signal(SignalKind::interrupt()).ok();
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    if watch_stdin {
        // A thread of its own: a read of standard input can't be cancelled,
        // and nothing may wait for it when the program stops.
        std::thread::spawn(move || {
            let mut sink = [0u8; 1024];
            let mut stdin = std::io::stdin().lock();
            loop {
                match stdin.read(&mut sink) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
            let _ = tx.send(());
        });
    } else {
        // Never resolves, and never drops the sender.
        std::mem::forget(tx);
    }
    async move {
        let term = async {
            match term.as_mut() {
                Some(s) => {
                    s.recv().await;
                }
                None => std::future::pending().await,
            }
        };
        let int = async {
            match int.as_mut() {
                Some(s) => {
                    s.recv().await;
                }
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = term => {}
            _ = int => {}
            _ = rx => {}
        }
    }
}

fn run(dir: PathBuf, signer: Option<PathBuf>, watch_stdin: bool) -> Result<()> {
    let dir = Dir::new(dir);
    let config = Config::load(&dir.config())?;
    let rt = runtime()?;
    match config.role {
        Role::Laptop => {
            // The laptop's log is a file beside its state.
            crate::log::init_file(&dir.log())
                .with_context(|| format!("opening {}", dir.log().display()))?;
            let opts = LaptopOptions::production(signer)?;
            let stop = shutdown(&rt, watch_stdin);
            let result = rt.block_on(laptop::run(dir, opts, stop));
            if let Err(e) = &result {
                crate::warn!("could not run: {e:#}");
            }
            result
        }
        Role::Machine | Role::Relay => {
            // A machine's log goes to the journal.
            crate::log::init_stderr();
            let stop = shutdown(&rt, watch_stdin);
            let result = rt.block_on(machine::run(dir, MachineOptions::production(), stop));
            if let Err(e) = &result {
                crate::warn!("could not run: {e:#}");
            }
            result
        }
    }
}

/// Keeps a command that changes the machine going when the session it was
/// started from ends: stopping or restarting the connector ends an ssh
/// session that came in through it, in the middle of the command.
///
/// What ends with a session: the terminal hangs up (SIGHUP to this program,
/// passed on by `sudo`), and where the machine is set to end a session's
/// programs, a SIGTERM follows. With `finish` both are ignored, for the
/// commands that are short and must not stop half-way (`leave`, the
/// updates); without it only the hang-up is, so that `join` can still be
/// stopped while it waits. Writing to the terminal that is gone is harmless:
/// SIGPIPE is ignored from the start (Rust does that), and every write to
/// standard output and standard error drops its error.
pub fn outlive_the_session(rt: &tokio::runtime::Runtime, finish: bool) {
    use tokio::signal::unix::{SignalKind, signal};
    let _guard = rt.enter();
    // Once a handler is installed the signal no longer ends the process,
    // and the handler stays for as long as the process does.
    if let Ok(hangup) = signal(SignalKind::hangup()) {
        std::mem::forget(hangup);
    }
    if finish && let Ok(terminate) = signal(SignalKind::terminate()) {
        std::mem::forget(terminate);
    }
}

/// What `join` says to anything but `-`. Whatever was typed there may be
/// the line itself, so it is not repeated.
const JOIN_ONLY_FROM_STDIN: &str = "the line from Flow is never given as an argument, where every program on this machine could read it; run the line exactly as Flow shows it (it ends in `flow-link join -` and hands the rest over on standard input)";

/// `join` takes the line from standard input and from nowhere else: an
/// argument can be read by every account on the machine for as long as the
/// command runs, and stays in the shell's history.
fn join_reads_stdin(how: &[String]) -> Result<()> {
    match how {
        [only] if only == "-" => Ok(()),
        _ => Err(anyhow!(JOIN_ONLY_FROM_STDIN)),
    }
}

fn read_line_from_stdin() -> Result<String> {
    let mut line = String::new();
    std::io::stdin()
        .lock()
        .take(16 * 1024)
        .read_line(&mut line)
        .context("reading the line")?;
    Ok(line)
}

fn dispatch(cli: Cli) -> Result<()> {
    match cli.command {
        Command::Pipe { sock, host } => {
            let code = pipe::run(&sock, &host);
            // At once: a thread may still be blocked reading standard input.
            std::process::exit(code);
        }
        Command::Init { dir, signer } => {
            let rt = runtime()?;
            let done = rt.block_on(init::init(&Dir::new(dir), signer))?;
            say(&serde_json::json!({
                "ok": true,
                "id": done.id.to_string(),
                "provider": done.provider.as_str(),
                "root": done.root,
                "serial": done.serial,
            })
            .to_string());
            Ok(())
        }
        Command::Run {
            dir,
            signer,
            watch_stdin,
        } => run(dir, signer, watch_stdin),
        Command::Join { how } => {
            join_reads_stdin(&how)?;
            let line = read_line_from_stdin()?;
            let rt = runtime()?;
            outlive_the_session(&rt, false);
            let said: join::Say = Arc::new(say);
            rt.block_on(join::run(
                &line,
                Arc::new(RealSystem),
                join::JoinerOptions::production(),
                said,
            ))?;
            say("\nThis machine is linked to Flow.");
            Ok(())
        }
        Command::Leave => {
            let rt = runtime()?;
            outlive_the_session(&rt, true);
            install::leave(&RealSystem, &say, install::LEAVING_TRAVEL)
        }
        Command::UpdateApply {
            url,
            sha256,
            what,
            undo_after,
        } => {
            let what = update::What::parse(&what)
                .ok_or_else(|| anyhow!("--what must be link or relay"))?;
            let rt = runtime()?;
            outlive_the_session(&rt, true);
            update::apply(&RealSystem, &url, &sha256, what, undo_after, &say).map(|_| ())
        }
        Command::UpdateConfirm => update::confirm(&RealSystem, &say),
        Command::UpdateUndo => {
            let rt = runtime()?;
            outlive_the_session(&rt, true);
            update::undo(&RealSystem, &say)
        }
    }
}

/// The exit code of `update-confirm` when the new version is not running yet.
pub const EXIT_NOT_STARTED: i32 = 3;

/// Says how a command ended, on `err`, and returns the exit code.
fn finish(result: Result<()>, mut err: impl Write) -> i32 {
    match result {
        Ok(()) => 0,
        // Not a failure: the caller asks again in a moment. Its own first
        // word and its own exit code, so it is never taken for one.
        Err(e) if e.downcast_ref::<update::NotStarted>().is_some() => {
            let _ = writeln!(err, "not-started: {e}");
            EXIT_NOT_STARTED
        }
        Err(e) => {
            // `init` whose first list was not signed says so with the code
            // a join uses for the same thing, in the shape of the pipe's
            // error line. Every other failure is words only.
            let line = match e.downcast_ref::<init::FirstListNotSigned>() {
                Some(unsigned) => format!("{}: {unsigned}", unsigned.code()),
                None => format!("{e:#}"),
            };
            let _ = writeln!(err, "flow-link: {}", crate::log::scrub(&line));
            1
        }
    }
}

/// Runs the program and returns its exit code.
pub fn main() -> i32 {
    // Whatever this program creates is private unless it says otherwise.
    rustix::process::umask(rustix::fs::Mode::from_bits_truncate(0o077));
    let cli = Cli::parse();
    finish(dispatch(cli), std::io::stderr())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn not_started_has_its_own_first_word_and_exit_code() {
        let mut said = Vec::new();
        let waiting = update::NotStarted("the new version has not been started yet".into());
        assert_eq!(finish(Err(waiting.into()), &mut said), 3);
        assert_eq!(
            String::from_utf8(said).unwrap(),
            "not-started: the new version has not been started yet\n"
        );

        // Every other failure keeps the usual shape and exit code.
        let mut said = Vec::new();
        let failed = anyhow!("the update was undone before it was confirmed");
        assert_eq!(finish(Err(failed), &mut said), 1);
        assert_eq!(
            String::from_utf8(said).unwrap(),
            "flow-link: the update was undone before it was confirmed\n"
        );
        let mut said = Vec::new();
        assert_eq!(finish(Ok(()), &mut said), 0);
        assert!(said.is_empty());
    }

    #[test]
    fn a_first_list_that_was_not_signed_says_which_way_with_the_joins_code() {
        use crate::root::SignError;
        for (error, line) in [
            (
                SignError::Cancelled,
                "flow-link: sign-cancelled: the approval was cancelled\n",
            ),
            (
                SignError::Unavailable("no passcode is set".into()),
                "flow-link: sign-unavailable: the signing key can't be used here: no passcode is set\n",
            ),
            (
                SignError::Failed("the signature is not 64 bytes".into()),
                "flow-link: sign-failed: the signature is not 64 bytes\n",
            ),
        ] {
            let mut said = Vec::new();
            let unsigned = init::FirstListNotSigned(error);
            assert_eq!(finish(Err(unsigned.into()), &mut said), 1);
            assert_eq!(String::from_utf8(said).unwrap(), line);
        }
    }

    #[test]
    fn join_takes_the_line_from_standard_input_only() {
        let parse = |args: &[&str]| match Cli::try_parse_from(args) {
            Ok(Cli {
                command: Command::Join { how },
            }) => how,
            Ok(_) => panic!("{args:?} is not a join"),
            Err(e) => {
                panic!("{args:?} was refused by the parser, which names what it refuses: {e}")
            }
        };
        assert!(join_reads_stdin(&parse(&["flow-link", "join", "-"])).is_ok());
        // The line itself, the line after the dash, nothing, an option: all
        // refused here, in words that hold nothing of what was typed.
        for args in [
            &["flow-link", "join", "FLOW1-invented-line"][..],
            &["flow-link", "join", "-", "FLOW1-invented-line"],
            &["flow-link", "join", "FLOW1-invented-line", "-"],
            &["flow-link", "join", "--line", "FLOW1-invented-line"],
            &["flow-link", "join", "--", "FLOW1-invented-line"],
            &["flow-link", "join"],
        ] {
            let err = join_reads_stdin(&parse(args)).unwrap_err().to_string();
            assert!(err.contains("flow-link join -"), "{err}");
            assert!(!err.contains("invented"), "{err}");
        }
    }

    #[test]
    fn the_command_line_is_well_formed() {
        use clap::CommandFactory;
        Cli::command().debug_assert();
    }
}
