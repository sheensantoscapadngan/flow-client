//! Updating the programs on a machine, with a way back.
//!
//! `update-apply` swaps in a new program and arms a timer. If the laptop can
//! still reach the machine afterwards it runs `update-confirm`, which stops
//! the timer. If it can't, the timer runs `update-undo`, which puts the
//! program from before back. So a broken update never cuts a machine off.
//!
//! A confirmation only counts when it was the new program that carried it:
//! `update-confirm` refuses until the service has been started again since
//! the swap and has stayed up for a moment. Until then its answer is
//! [`NotStarted`], which the laptop takes as "ask again shortly".

use std::{path::Path, time::Duration};

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};

use crate::{
    install::{self, BIN, BIN_PREV, LIB_DIR, LINK_UNIT, RELAY_BIN, RELAY_BIN_PREV, RELAY_UNIT},
    system::{Owner, System},
    validate,
    wire::Download,
};

pub const UPDATE_RECORD: &str = "/usr/local/lib/flow-link/update.json";
/// How long the laptop has to confirm, unless it says otherwise.
pub const DEFAULT_UNDO_AFTER: u64 = 90;

const QUICK: Duration = Duration::from_secs(30);
/// How long the new program must have been running before a confirmation
/// counts. One that ends at once is started again every two seconds, and is
/// "running" for an instant each time.
pub const STEADY: Duration = Duration::from_secs(3);

/// `update-confirm` came before the new program was running. Not a failure:
/// the caller asks again. The command line prints it as `not-started: …`.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct NotStarted(pub String);

/// Which program an update replaces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum What {
    Link,
    Relay,
}

impl What {
    pub fn parse(s: &str) -> Option<What> {
        match s {
            "link" => Some(What::Link),
            "relay" => Some(What::Relay),
            _ => None,
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            What::Link => "link",
            What::Relay => "relay",
        }
    }

    fn target(self) -> &'static str {
        match self {
            What::Link => BIN,
            What::Relay => RELAY_BIN,
        }
    }

    fn prev(self) -> &'static str {
        match self {
            What::Link => BIN_PREV,
            What::Relay => RELAY_BIN_PREV,
        }
    }

    fn unit(self) -> &'static str {
        match self {
            What::Link => LINK_UNIT,
            What::Relay => RELAY_UNIT,
        }
    }
}

const PENDING: &str = "pending";
const UNDONE: &str = "undone";

/// `update.json`: an update that waits to be confirmed, or one that was undone.
#[derive(Serialize, Deserialize)]
struct Record {
    v: u32,
    what: String,
    state: String,
    /// The transient timer that will undo it.
    timer: String,
    at: u64,
    undo_after: u64,
    /// The service's run (systemd's InvocationID) from before the swap. The
    /// update can be confirmed once the service has a different one.
    #[serde(default)]
    before: String,
}

/// What systemd says about a service right now.
#[derive(Debug, Default, PartialEq, Eq)]
struct UnitState {
    /// Names this run of the service; a new one on every start.
    invocation: String,
    active: String,
    sub: String,
    /// When it last became active, in microseconds of the monotonic clock.
    entered: u64,
}

/// Reads a service's state with `systemctl show`. An answer that can't be
/// read is an error, never a guess.
fn unit_state(sys: &dyn System, unit: &str) -> Result<UnitState> {
    let out = sys.must(
        &[
            "systemctl",
            "show",
            unit,
            "--property=InvocationID,ActiveState,SubState,ActiveEnterTimestampMonotonic",
        ],
        QUICK,
        "reading the service's state",
    )?;
    let mut state = UnitState::default();
    let mut seen = 0;
    for line in out.stdout.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        let plain = value.len() <= 64
            && value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-');
        match key {
            "InvocationID" if plain => state.invocation = value.to_string(),
            "ActiveState" if plain => state.active = value.to_string(),
            "SubState" if plain => state.sub = value.to_string(),
            "ActiveEnterTimestampMonotonic" => {
                state.entered = value.parse().map_err(|_| {
                    anyhow!("the service manager's answer about {unit} is not readable")
                })?
            }
            _ => continue,
        }
        seen += 1;
    }
    if seen != 4 {
        bail!("the service manager's answer about {unit} is not readable");
    }
    Ok(state)
}

fn is_unit_name(s: &str) -> bool {
    !s.is_empty() && s.len() <= 80 && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn read_record(sys: &dyn System) -> Option<Record> {
    let bytes = sys.read(Path::new(UPDATE_RECORD), 16 * 1024).ok()?;
    let record: Record = serde_json::from_slice(&bytes).ok()?;
    (record.v == 1 && What::parse(&record.what).is_some() && is_unit_name(&record.timer))
        .then_some(record)
}

fn write_record(sys: &dyn System, record: &Record) -> Result<()> {
    let mut text = serde_json::to_string(record)?;
    text.push('\n');
    sys.write(
        Path::new(UPDATE_RECORD),
        text.as_bytes(),
        Owner::ROOT,
        0o600,
    )
}

fn need_root(sys: &dyn System) -> Result<()> {
    if !sys.is_root() {
        bail!("this needs root");
    }
    Ok(())
}

/// Stops the timer of an update that waits to be confirmed, if there is one.
pub fn stop_pending_timer(sys: &dyn System) {
    if let Some(record) = read_record(sys).filter(|r| r.state == PENDING) {
        let _ = sys.run(
            &["systemctl", "stop", &format!("{}.timer", record.timer)],
            QUICK,
        );
    }
}

/// `update-apply`. Returns the version line the new program printed.
pub fn apply(
    sys: &dyn System,
    url: &str,
    sha256: &str,
    what: What,
    undo_after: u64,
    say: &dyn Fn(&str),
) -> Result<String> {
    need_root(sys)?;
    if !validate::is_https_url(url) {
        bail!("the address of the update must start with https://");
    }
    if !validate::is_sha256_hex(sha256) {
        bail!("the checksum of the update must be 64 hex characters");
    }
    if !(10..=3600).contains(&undo_after) {
        bail!("the time to confirm must be between 10 and 3600 seconds");
    }
    let target = Path::new(what.target());
    if !sys.exists(target) {
        bail!("{} is not installed on this machine", target.display());
    }
    if read_record(sys).is_some_and(|r| r.state == PENDING) {
        bail!("an update is still waiting to be confirmed");
    }

    // Download and check. Nothing on the machine has changed yet.
    let download = Download {
        url: url.to_string(),
        sha256: sha256.to_string(),
    };
    let bytes = install::fetch(sys, &download)?;
    let program = match what {
        What::Link => bytes,
        What::Relay => install::extract_relay(&bytes)?,
    };
    let new = target.with_extension("new");
    let new_text = new.to_string_lossy().into_owned();
    sys.write(&new, &program, Owner::ROOT, 0o755)?;
    let version = (|| {
        let out = sys.must(&[&new_text, "--version"], QUICK, "starting the new program")?;
        let line = validate::display_text(out.stdout.lines().next().unwrap_or("").trim(), 100);
        if what == What::Link && !line.starts_with("flow-link ") {
            bail!("the new program is not flow-link");
        }
        if line.is_empty() {
            bail!("the new program did not say its version");
        }
        Ok(line)
    })();
    let version = match version {
        Ok(version) => version,
        Err(e) => {
            let _ = sys.remove_file(&new);
            return Err(e);
        }
    };

    // Which run of the service this is, so that a confirmation can tell
    // whether the new program has been started since.
    let before = unit_state(sys, what.unit())
        .inspect_err(|_| {
            let _ = sys.remove_file(&new);
        })?
        .invocation;

    // Keep the program that works, then arm the way back, then swap.
    let prev = Path::new(what.prev());
    let current = sys
        .read(target, install::DOWNLOAD_MAX)
        .with_context(|| format!("reading {}", target.display()))?;
    sys.write(prev, &current, Owner::ROOT, 0o755)?;
    let now = crate::now_unix();
    let timer = format!("flow-link-undo-{now}-{}", std::process::id());
    write_record(
        sys,
        &Record {
            v: 1,
            what: what.as_str().into(),
            state: PENDING.into(),
            timer: timer.clone(),
            at: now,
            undo_after,
            before,
        },
    )?;
    // The way back is run by the program from before the update: when it is
    // flow-link itself that is replaced, the new one may be the broken part.
    let undo_program = match what {
        What::Link => BIN_PREV,
        What::Relay => BIN,
    };
    let armed = sys.must(
        &[
            "systemd-run",
            "--unit",
            &timer,
            &format!("--on-active={undo_after}"),
            "--timer-property=AccuracySec=1s",
            undo_program,
            "update-undo",
        ],
        QUICK,
        "arming the timer that undoes the update",
    );
    if let Err(e) = armed {
        let _ = sys.remove_file(Path::new(UPDATE_RECORD));
        let _ = sys.remove_file(&new);
        return Err(e);
    }
    sys.rename(&new, target)?;

    // Restart a moment from now, from outside this session: the session
    // that runs this command travels through the program being restarted.
    let restart = format!("flow-link-restart-{now}-{}", std::process::id());
    let scheduled = sys
        .run(
            &[
                "systemd-run",
                "--unit",
                &restart,
                "--on-active=2",
                // Without this a timer may fire up to a minute late, which
                // could be after the update was undone.
                "--timer-property=AccuracySec=1s",
                "systemctl",
                "restart",
                what.unit(),
            ],
            QUICK,
        )
        .is_ok_and(|out| out.ok());
    if !scheduled {
        sys.must(
            &["systemctl", "--no-block", "restart", what.unit()],
            QUICK,
            "restarting",
        )?;
    }
    say(&format!(
        "updated to {version}; it is undone in {undo_after} seconds unless it is confirmed"
    ));
    Ok(version)
}

/// `update-confirm`: the update is good. An update that was already undone
/// can't be confirmed, and says so. Neither can one whose new program has not
/// been started yet, or has only just been: that is [`NotStarted`], and
/// nothing is changed, so the timer that undoes the update stays armed.
pub fn confirm(sys: &dyn System, say: &dyn Fn(&str)) -> Result<()> {
    need_root(sys)?;
    let Some(record) = read_record(sys) else {
        say("no update is waiting to be confirmed");
        return Ok(());
    };
    if record.state != PENDING {
        bail!("the update was undone before it was confirmed");
    }
    let what =
        What::parse(&record.what).ok_or_else(|| anyhow!("the update's record is not readable"))?;
    let now = unit_state(sys, what.unit())?;
    if now.invocation.is_empty() || now.invocation == record.before {
        return Err(NotStarted("the new version has not been started yet".into()).into());
    }
    if now.active != "active" || now.sub != "running" {
        return Err(NotStarted(format!(
            "the new version is not running (the service is {})",
            now.active
        ))
        .into());
    }
    // By the clock that never jumps, the same one systemd's answer uses.
    let clock = sys
        .monotonic_micros()
        .ok_or_else(|| anyhow!("this machine's clock can't be read"))?;
    let steady = u64::try_from(STEADY.as_micros()).unwrap_or(u64::MAX);
    if now.entered == 0 || clock.saturating_sub(now.entered) < steady {
        return Err(NotStarted(format!(
            "the new version started less than {} seconds ago",
            STEADY.as_secs()
        ))
        .into());
    }
    // The record first: without it, an undo that starts now does nothing.
    sys.remove_file(Path::new(UPDATE_RECORD))?;
    let _ = sys.run(
        &["systemctl", "stop", &format!("{}.timer", record.timer)],
        QUICK,
    );
    say("the update is confirmed");
    Ok(())
}

/// `update-undo`: puts back the program from before, unless the update was
/// confirmed.
pub fn undo(sys: &dyn System, say: &dyn Fn(&str)) -> Result<()> {
    need_root(sys)?;
    let Some(mut record) = read_record(sys).filter(|r| r.state == PENDING) else {
        say("no update is waiting to be confirmed; nothing was undone");
        return Ok(());
    };
    let what =
        What::parse(&record.what).ok_or_else(|| anyhow!("the update's record is not readable"))?;
    let prev = Path::new(what.prev());
    let bytes = sys
        .read(prev, install::DOWNLOAD_MAX)
        .with_context(|| format!("reading {}", prev.display()))?;
    if bytes.is_empty() {
        bail!("{} is empty", prev.display());
    }
    sys.make_dir(Path::new(LIB_DIR), Owner::ROOT, 0o755)?;
    sys.write(Path::new(what.target()), &bytes, Owner::ROOT, 0o755)?;
    record.state = UNDONE.into();
    write_record(sys, &record)?;
    sys.must(
        &["systemctl", "--no-block", "restart", what.unit()],
        QUICK,
        "restarting",
    )?;
    say("the update was undone");
    Ok(())
}
