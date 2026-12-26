//! What travels between two devices.
//!
//! Every stream starts with one JSON line from the side that opened it. All
//! lines have a size limit and are read under a time limit; anything longer
//! or slower is dropped. Unknown fields are ignored on both sides so a
//! device works with the release before and after it.

use std::time::Duration;

use iroh::endpoint::{RecvStream, SendStream, VarInt};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// The protocol between a laptop and a machine.
pub const ALPN: &[u8] = b"flow-link/1";
/// The protocol a joining machine speaks until it is approved.
pub const ALPN_JOIN: &[u8] = b"flow-link/join/1";

/// A stream's header line is at most 8 KiB.
pub const HEADER_MAX: usize = 8 * 1024;
/// A header line must arrive within 10 seconds.
pub const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
/// A reply line is as small as a header.
pub const REPLY_MAX: usize = 8 * 1024;
/// A line of the joining exchange is at most 64 KiB.
pub const JOIN_LINE_MAX: usize = 64 * 1024;

/// Connection close code: this device is not on the machine's list.
pub const CLOSE_NOT_ALLOWED: u32 = 403;
/// Connection close code: the machine was removed and accepts nobody.
pub const CLOSE_REMOVED: u32 = 410;
/// Connection close code: the joining exchange continues through the relay.
pub const CLOSE_JOIN_CONTINUES: u32 = 100;
/// Connection close code: done, nothing wrong.
pub const CLOSE_DONE: u32 = 0;
/// Stream reset code: the stream was cut off.
pub const STREAM_ABORT: u32 = 1;

pub fn close_code(code: u32) -> VarInt {
    VarInt::from_u32(code)
}

/// The first line of every stream.
#[derive(Debug, Serialize, Deserialize)]
pub struct Header {
    pub svc: String,
}

/// The answer to a header. Fields a service does not use are left out.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Reply {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// With `ok:false`: `refused` when this device is not allowed, else `failed`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// On a relay's own connector: what `iroh-relay --version` printed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay_version: Option<String>,
}

impl Reply {
    pub fn ok() -> Self {
        Reply {
            ok: true,
            ..Default::default()
        }
    }

    pub fn refused(error: &str) -> Self {
        Reply {
            ok: false,
            error: Some(error.to_string()),
            code: Some("refused".into()),
            ..Default::default()
        }
    }

    pub fn failed(error: &str) -> Self {
        Reply {
            ok: false,
            error: Some(error.to_string()),
            code: Some("failed".into()),
            ..Default::default()
        }
    }
}

/// Joining, line 1 (laptop): `{"v":1}`. On the second connection of a relay
/// set-up, `{"v":1,"resume":true}` asks for the outcome.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct JoinOpen {
    pub v: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub resume: bool,
}

/// Joining, line 2 (the joining machine): who it is.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JoinHello {
    pub v: u64,
    /// Its real device id, 64 hex characters.
    pub id: String,
    pub hostname: String,
    pub os: String,
    /// `x86_64` or `aarch64`.
    pub arch: String,
    /// The account Flow will work as.
    pub user: String,
    pub version: String,
    /// When becoming the relay: its TLS public key, base64 of SPKI DER.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tls_pub: Option<String>,
}

/// Where a relay machine gets the relay program.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Download {
    pub url: String,
    pub sha256: String,
}

/// Joining, line 4, for a machine that becomes the relay.
#[derive(Clone, Serialize, Deserialize)]
pub struct RelayGrant {
    pub token: String,
    /// The certificate authority, PEM.
    pub ca: String,
    /// The relay's certificate chain, PEM: leaf, then the authority.
    pub cert: String,
    pub download: Download,
}

/// Joining, line 4 (laptop): the decision.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct JoinDecision {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// The signed list, as an envelope object.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub envelope: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub ssh_keys: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay: Option<RelayGrant>,
}

/// Joining, line 5 (the joining machine): how it went.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct JoinResult {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// A machine that becomes the relay says this once everything is in
    /// place but not yet started: it lets go of its UDP port, starts the
    /// relay, and gives the outcome through the relay.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continues: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum LineError {
    #[error("the line is longer than {0} bytes")]
    TooLong(usize),
    #[error("the other side closed before finishing a line")]
    Closed,
    #[error("no complete line arrived in time")]
    Timeout,
    #[error("{0}")]
    Io(String),
}

/// Reads `\n`-terminated lines from a stream without losing what follows
/// them: after the last line, [`LineReader::into_parts`] gives back the
/// stream and any bytes that were read past the newline.
pub struct LineReader<R> {
    inner: R,
    buf: Vec<u8>,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    pub fn new(inner: R) -> Self {
        LineReader {
            inner,
            buf: Vec::new(),
        }
    }

    /// The next line, without its newline. At most `max` bytes are accepted
    /// before the newline; a longer line is an error and nothing more is
    /// buffered than `max` plus one read.
    pub async fn read_line(&mut self, max: usize) -> Result<Vec<u8>, LineError> {
        let mut searched = 0;
        loop {
            if let Some(pos) = self
                .buf
                .get(searched..)
                .and_then(|rest| rest.iter().position(|b| *b == b'\n'))
            {
                let end = searched + pos;
                if end > max {
                    return Err(LineError::TooLong(max));
                }
                let rest = self.buf.split_off(end + 1);
                let mut line = std::mem::replace(&mut self.buf, rest);
                line.pop(); // the newline
                return Ok(line);
            }
            searched = self.buf.len();
            if self.buf.len() > max {
                return Err(LineError::TooLong(max));
            }
            let mut chunk = [0u8; 4096];
            let n = self
                .inner
                .read(&mut chunk)
                .await
                .map_err(|e| LineError::Io(e.to_string()))?;
            if n == 0 {
                return Err(LineError::Closed);
            }
            self.buf.extend_from_slice(chunk.get(..n).unwrap_or(&[]));
        }
    }

    /// [`Self::read_line`] under a time limit.
    pub async fn read_line_within(
        &mut self,
        max: usize,
        limit: Duration,
    ) -> Result<Vec<u8>, LineError> {
        match tokio::time::timeout(limit, self.read_line(max)).await {
            Ok(result) => result,
            Err(_) => Err(LineError::Timeout),
        }
    }

    /// The stream, and the bytes already read after the last line.
    pub fn into_parts(self) -> (R, Vec<u8>) {
        (self.inner, self.buf)
    }
}

/// Writes a value as one JSON line.
pub async fn write_json<W: AsyncWrite + Unpin, T: Serialize>(
    w: &mut W,
    value: &T,
) -> std::io::Result<()> {
    let mut line = serde_json::to_vec(value).map_err(std::io::Error::other)?;
    line.push(b'\n');
    w.write_all(&line).await
}

/// Carries bytes both ways between a local stream (a socket) and a QUIC
/// stream until both directions have ended.
///
/// Each direction ends cleanly by itself: when the local side stops sending,
/// the QUIC stream is finished; when the remote side finishes, the local
/// stream's write half is shut down. The other direction keeps going until
/// it ends too. If either direction fails, both are cut off at once so
/// neither side is left waiting on a dead stream.
///
/// `to_local` and `to_remote` are bytes that were already read from the
/// other side while reading a header or a reply; they go first.
pub async fn bridge<LR, LW>(
    local_read: LR,
    mut local_write: LW,
    mut send: SendStream,
    mut recv: RecvStream,
    to_local: Vec<u8>,
    to_remote: Vec<u8>,
) where
    LR: AsyncRead + Unpin,
    LW: AsyncWrite + Unpin,
{
    let clean = {
        let up = async {
            send.write_all(&to_remote)
                .await
                .map_err(std::io::Error::other)?;
            let mut reader = tokio::io::BufReader::with_capacity(64 * 1024, local_read);
            tokio::io::copy_buf(&mut reader, &mut send).await?;
            send.finish().map_err(std::io::Error::other)
        };
        let down = async {
            local_write.write_all(&to_local).await?;
            let mut reader = tokio::io::BufReader::with_capacity(64 * 1024, &mut recv);
            tokio::io::copy_buf(&mut reader, &mut local_write).await?;
            local_write.shutdown().await
        };
        tokio::pin!(up);
        tokio::pin!(down);
        tokio::select! {
            result = &mut up => match result {
                Ok(()) => down.await.is_ok(),
                Err(_) => false,
            },
            result = &mut down => match result {
                Ok(()) => up.await.is_ok(),
                Err(_) => false,
            },
        }
    };
    if !clean {
        // Dropping a send stream would finish it, which reads as a clean
        // end on the other side. Say that it was cut off instead.
        let _ = send.reset(VarInt::from_u32(STREAM_ABORT));
        let _ = recv.stop(VarInt::from_u32(STREAM_ABORT));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn lines_are_split_and_the_rest_is_kept() {
        let data = b"{\"svc\":\"ssh\"}\nSSH-2.0-client\r\nmore".to_vec();
        let mut reader = LineReader::new(&data[..]);
        assert_eq!(
            reader.read_line(HEADER_MAX).await.unwrap(),
            b"{\"svc\":\"ssh\"}"
        );
        let (_, rest) = reader.into_parts();
        assert_eq!(rest, b"SSH-2.0-client\r\nmore");
    }

    #[tokio::test]
    async fn two_lines_in_one_read() {
        let data = b"one\ntwo\n".to_vec();
        let mut reader = LineReader::new(&data[..]);
        assert_eq!(reader.read_line(10).await.unwrap(), b"one");
        assert_eq!(reader.read_line(10).await.unwrap(), b"two");
        assert!(matches!(reader.read_line(10).await, Err(LineError::Closed)));
    }

    #[tokio::test]
    async fn a_line_at_the_limit_is_taken_and_one_over_is_not() {
        let mut exact = vec![b'a'; 16];
        exact.push(b'\n');
        assert_eq!(
            LineReader::new(&exact[..])
                .read_line(16)
                .await
                .unwrap()
                .len(),
            16
        );
        let mut over = vec![b'a'; 17];
        over.push(b'\n');
        assert!(matches!(
            LineReader::new(&over[..]).read_line(16).await,
            Err(LineError::TooLong(16))
        ));
    }

    #[tokio::test]
    async fn an_endless_line_is_cut_off_without_buffering_it_all() {
        // A reader that never sends a newline.
        let endless = tokio::io::repeat(b'x');
        let mut reader = LineReader::new(endless);
        assert!(matches!(
            reader.read_line(HEADER_MAX).await,
            Err(LineError::TooLong(_))
        ));
        let (_, buffered) = reader.into_parts();
        assert!(buffered.len() <= HEADER_MAX + 4096);
    }

    #[tokio::test]
    async fn a_line_that_never_finishes_times_out() {
        let (mut tx, rx) = tokio::io::duplex(64);
        tx.write_all(b"{\"svc\":").await.unwrap();
        let mut reader = LineReader::new(rx);
        let result = reader
            .read_line_within(HEADER_MAX, Duration::from_millis(50))
            .await;
        assert!(matches!(result, Err(LineError::Timeout)));
        drop(tx);
    }

    #[test]
    fn unknown_fields_are_ignored_and_unused_ones_left_out() {
        let header: Header = serde_json::from_str(r#"{"svc":"ssh","later":true}"#).unwrap();
        assert_eq!(header.svc, "ssh");
        let reply: Reply =
            serde_json::from_str(r#"{"ok":true,"serial":4,"something":[1]}"#).unwrap();
        assert_eq!(reply.serial, Some(4));
        assert_eq!(
            serde_json::to_string(&Reply::ok()).unwrap(),
            r#"{"ok":true}"#
        );
    }
}
