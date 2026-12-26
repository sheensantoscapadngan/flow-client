//! The commands that change a machine must finish when the session they
//! were started from ends under them.
//!
//! This file holds one test and nothing else, on purpose: it sends its own
//! process the signals that end a session, and a regression here ends the
//! whole test program.

use std::io::Write;

use flow_link::cli::outlive_the_session;
use rustix::process::{Signal, getpid, kill_process};

/// Runs a short command to its end: time for a signal that was sent to this
/// process to arrive, if it is going to.
fn a_moment() {
    let status = std::process::Command::new("true").status().unwrap();
    assert!(status.success());
}

#[test]
fn a_session_that_ends_does_not_end_the_command() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let me = getpid();

    // `join`: the terminal hanging up does not stop it.
    outlive_the_session(&rt, false);
    kill_process(me, Signal::HUP).unwrap();
    a_moment();

    // `leave` and the updates: neither does being told to end, which is
    // what follows on a machine that ends a session's programs.
    outlive_the_session(&rt, true);
    for _ in 0..3 {
        kill_process(me, Signal::HUP).unwrap();
        kill_process(me, Signal::TERM).unwrap();
        a_moment();
    }

    // The handlers outlast the runtime they were made in: the commands make
    // one only for this.
    drop(rt);
    kill_process(me, Signal::HUP).unwrap();
    kill_process(me, Signal::TERM).unwrap();
    a_moment();

    // And writing to a terminal that is gone is an error to drop, not the
    // end of the program.
    let (read, write) = std::io::pipe().unwrap();
    drop(read);
    let mut gone = write;
    assert!(writeln!(gone, "nobody is reading this").is_err());
}
