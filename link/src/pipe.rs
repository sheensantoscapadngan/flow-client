//! `flow-link pipe`: what ssh runs as its ProxyCommand.
//!
//! It holds no key and opens no network connection. It connects to the
//! connector's socket, asks for a machine, and then copies its own standard
//! input and output to and from that socket until both sides are done.

use std::{
    io::{Read, Write},
    net::Shutdown,
    os::unix::net::UnixStream,
    path::Path,
    time::Duration,
};

use serde::Deserialize;

use crate::{
    codes::{Code, PipeError},
    validate::{self, display_text},
};

/// The connector answers a `pipe` within 20 seconds; this is the backstop.
const ANSWER_LIMIT: Duration = Duration::from_secs(30);
const ANSWER_MAX: usize = 8 * 1024;

#[derive(Deserialize)]
struct Answer {
    ok: bool,
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

/// Asks the connector at `sock` for `host`. On success the stream is ready
/// to carry bytes; `rest` is whatever arrived right after the answer.
pub fn connect(sock: &Path, host: &str) -> Result<(UnixStream, Vec<u8>), PipeError> {
    if !validate::is_host(host) {
        return Err(PipeError::new(
            Code::UnknownHost,
            "this is not a machine's name",
        ));
    }
    let not_running = |e: std::io::Error| {
        PipeError::new(
            Code::NotRunning,
            format!("Flow's remote access is not running ({e})"),
        )
    };
    let mut stream = UnixStream::connect(sock).map_err(not_running)?;
    let request = serde_json::json!({"op": "pipe", "host": host}).to_string() + "\n";
    stream.write_all(request.as_bytes()).map_err(not_running)?;
    stream
        .set_read_timeout(Some(ANSWER_LIMIT))
        .map_err(not_running)?;

    // The answer is one line. Bytes after it already belong to the machine.
    let mut seen: Vec<u8> = Vec::new();
    let mut buf = [0u8; 4096];
    let (line, rest) = loop {
        if let Some(at) = seen.iter().position(|b| *b == b'\n') {
            let rest = seen.split_off(at + 1);
            seen.truncate(at);
            break (seen, rest);
        }
        if seen.len() > ANSWER_MAX {
            return Err(PipeError::new(
                Code::Failed,
                "remote access gave an answer that is too long",
            ));
        }
        match stream.read(&mut buf) {
            Ok(0) => {
                return Err(PipeError::new(
                    Code::NotRunning,
                    "Flow's remote access closed the connection without an answer",
                ));
            }
            Ok(n) => seen.extend_from_slice(buf.get(..n).unwrap_or(&[])),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e)
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                return Err(PipeError::new(
                    Code::Failed,
                    "remote access did not answer in time",
                ));
            }
            Err(e) => {
                return Err(PipeError::new(
                    Code::NotRunning,
                    format!("Flow's remote access closed the connection ({e})"),
                ));
            }
        }
    };
    let answer: Answer = serde_json::from_slice(&line).map_err(|_| {
        PipeError::new(
            Code::Failed,
            "remote access gave an answer that is not readable",
        )
    })?;
    if !answer.ok {
        let code = Code::parse(answer.code.as_deref().unwrap_or("failed"));
        return Err(PipeError::new(
            code,
            display_text(answer.error.as_deref().unwrap_or("no reason given"), 500),
        ));
    }
    stream
        .set_read_timeout(None)
        .map_err(|e| PipeError::new(Code::Failed, e.to_string()))?;
    Ok((stream, rest))
}

/// Copies `input` to the socket and the socket to `output` until both
/// directions have ended. Returns true when the machine's side ended
/// cleanly.
///
/// When the input ends, the socket is told so and the machine's remaining
/// bytes still come through. When the machine's side ends, this returns at
/// once: nothing waits for an input that may never end.
pub fn copy_both_ways<I, O>(stream: UnixStream, rest: Vec<u8>, mut input: I, mut output: O) -> bool
where
    I: Read + Send + 'static,
    O: Write,
{
    let Ok(mut up) = stream.try_clone() else {
        return false;
    };
    // Left to run by itself: it is blocked reading the input, and the caller
    // ends the process when the other direction is done.
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match input.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    if up.write_all(buf.get(..n).unwrap_or(&[])).is_err() {
                        return;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
        // The input ended: say so, and leave the other direction open.
        let _ = up.shutdown(Shutdown::Write);
    });

    let mut down = stream;
    if output.write_all(&rest).is_err() || output.flush().is_err() {
        return false;
    }
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match down.read(&mut buf) {
            Ok(0) => return output.flush().is_ok(),
            Ok(n) => {
                if output.write_all(buf.get(..n).unwrap_or(&[])).is_err() || output.flush().is_err()
                {
                    return false;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
}

/// Runs `pipe` and returns the process's exit code.
pub fn run(sock: &Path, host: &str) -> i32 {
    match connect(sock, host) {
        Ok((stream, rest)) => {
            let clean = copy_both_ways(stream, rest, std::io::stdin(), std::io::stdout().lock());
            if clean { 0 } else { 1 }
        }
        Err(e) => {
            // One line, in the shape the app and the engine read.
            let _ = writeln!(
                std::io::stderr(),
                "flow-link: {}: {}",
                e.code.as_str(),
                e.words
            );
            1
        }
    }
}
