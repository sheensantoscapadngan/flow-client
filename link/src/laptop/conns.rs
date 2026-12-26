//! The laptop's connections to its machines.
//!
//! One long-lived connection per machine, opened on first use and shared by
//! every stream. A connection carries nothing until the machine has been sent
//! the current list on it, and is sent the list again whenever the list has
//! changed since. When a stream can't be opened on a connection that was
//! already there, the laptop connects once more and tries again before it
//! reports a failure.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use iroh::{
    Endpoint, EndpointId,
    endpoint::{Connection, RecvStream, SendStream},
};

use crate::{
    codes::{Code, PipeError},
    info,
    list::Verified,
    net::{self, RelayHealth, RelaySettings, RelayState, RelayWatch},
    validate::display_text,
    wire::{self, Header, LineReader, Reply},
};

/// How long a dial waits for the relay before it says the relay is the problem.
const RELAY_WAIT: Duration = Duration::from_secs(8);
/// How long a machine may take to answer a header or a pushed list.
const REPLY_LIMIT: Duration = Duration::from_secs(10);

/// What the laptop last learned about one machine.
#[derive(Clone, Debug, Default)]
pub struct PeerInfo {
    pub connected: bool,
    /// The serial the machine said it has.
    pub serial: Option<u64>,
    pub version: Option<String>,
    /// On a relay machine: the version of the relay program.
    pub relay_version: Option<String>,
    /// Why the last attempt failed, when it did.
    pub error: Option<String>,
}

struct Live {
    conn: Connection,
    /// The serial of the list this connection was last sent.
    pushed: Option<u64>,
}

#[derive(Default)]
struct Slot {
    live: tokio::sync::Mutex<Option<Live>>,
    info: Mutex<PeerInfo>,
    /// Set when the slot was forgotten: it is no longer among the
    /// connections that are kept, and nothing new is kept in it.
    gone: AtomicBool,
}

impl Slot {
    fn update(&self, change: impl FnOnce(&mut PeerInfo)) {
        if let Ok(mut info) = self.info.lock() {
            change(&mut info);
        }
    }
}

/// The connections of one endpoint.
pub struct Conns {
    endpoint: Endpoint,
    relay: RelaySettings,
    watch: Arc<RelayWatch>,
    dial_limit: Duration,
    slots: Mutex<HashMap<EndpointId, Arc<Slot>>>,
}

/// The sentence for a relay that is not connected.
pub fn relay_error(health: &RelayHealth) -> PipeError {
    let code = match health.state {
        RelayState::Refused => Code::RelayRefused,
        RelayState::Untrusted => Code::RelayUntrusted,
        RelayState::Connected | RelayState::Connecting | RelayState::Unreachable => {
            Code::RelayUnreachable
        }
    };
    let words = if health.detail.is_empty() {
        "the relay is not answering".to_string()
    } else {
        health.detail.clone()
    };
    PipeError::new(code, words)
}

/// Why a stream failed on `conn`: the machine closed the connection and
/// said why, or it stopped answering.
fn stream_error(conn: &Connection, what: &str) -> PipeError {
    match conn.close_reason().as_ref().and_then(net::peer_close_code) {
        Some((code, reason))
            if code == u64::from(wire::CLOSE_NOT_ALLOWED)
                || code == u64::from(wire::CLOSE_REMOVED) =>
        {
            PipeError::new(
                Code::MachineRefused,
                format!(
                    "the machine refused this laptop: {}",
                    display_text(&reason, 200)
                ),
            )
        }
        Some((_, reason)) => PipeError::new(
            Code::MachineUnreachable,
            format!(
                "the machine closed the connection: {}",
                display_text(&reason, 200)
            ),
        ),
        None => PipeError::new(
            Code::MachineUnreachable,
            format!("the machine stopped answering ({what})"),
        ),
    }
}

fn parse_reply(line: &[u8]) -> Result<Reply, PipeError> {
    serde_json::from_slice(line)
        .map_err(|_| PipeError::new(Code::Failed, "the machine's answer is not readable"))
}

impl Conns {
    pub fn new(
        endpoint: Endpoint,
        relay: RelaySettings,
        watch: Arc<RelayWatch>,
        dial_limit: Duration,
    ) -> Self {
        Conns {
            endpoint,
            relay,
            watch,
            dial_limit,
            slots: Mutex::new(HashMap::new()),
        }
    }

    fn slot(&self, id: EndpointId) -> Arc<Slot> {
        match self.slots.lock() {
            Ok(mut slots) => slots.entry(id).or_default().clone(),
            Err(_) => Arc::new(Slot::default()),
        }
    }

    /// What is known about `id` right now.
    pub fn info(&self, id: &EndpointId) -> PeerInfo {
        self.slots
            .lock()
            .ok()
            .and_then(|slots| slots.get(id).cloned())
            .and_then(|slot| slot.info.lock().ok().map(|info| info.clone()))
            .unwrap_or_default()
    }

    /// Closes the connection to `id` and forgets what was known about it.
    ///
    /// Whoever is using the slot right now finishes first, and what it
    /// leaves there is closed then. Whoever took the slot a moment ago and
    /// gets to use it only after this finds it marked, and makes no
    /// connection in it: one made there would be kept by nobody, and closed
    /// by nobody.
    pub fn forget(&self, id: &EndpointId) {
        let slot = self
            .slots
            .lock()
            .ok()
            .and_then(|mut slots| slots.remove(id));
        if let Some(slot) = slot {
            slot.gone.store(true, Ordering::SeqCst);
            tokio::spawn(async move {
                if let Some(live) = slot.live.lock().await.take() {
                    live.conn
                        .close(wire::close_code(wire::CLOSE_DONE), b"removed");
                }
            });
        }
    }

    /// Dials `id` through the relay. The relay's own state decides which
    /// failure is reported: a dial can only fail on the machine's account
    /// when the relay is connected.
    async fn dial(&self, id: EndpointId) -> Result<Connection, PipeError> {
        if let Err(health) = self.watch.wait_online(RELAY_WAIT).await {
            return Err(relay_error(&health));
        }
        match net::dial(
            &self.endpoint,
            self.relay.addr_of(id),
            wire::ALPN,
            self.dial_limit,
        )
        .await
        {
            Ok(conn) => Ok(conn),
            // The machine turned this laptop down before any handshake: it
            // does that to a device its list does not name.
            Err(net::DialError::Refused) => Err(PipeError::new(
                Code::MachineRefused,
                "the machine refused this laptop: not on the list",
            )),
            Err(e) => {
                let health = self.watch.current();
                if health.state != RelayState::Connected {
                    return Err(relay_error(&health));
                }
                Err(PipeError::new(
                    Code::MachineUnreachable,
                    format!("the machine did not answer: {e:#}"),
                ))
            }
        }
    }

    /// Sends the list on `conn` and reads the machine's answer.
    async fn push_on(conn: &Connection, list: &Verified) -> Result<Reply, PipeError> {
        let work = async {
            let (mut send, recv) = conn
                .open_bi()
                .await
                .map_err(|_| stream_error(conn, "opening a stream"))?;
            wire::write_json(&mut send, &Header { svc: "list".into() })
                .await
                .map_err(|_| stream_error(conn, "sending the list"))?;
            let mut line = list.envelope.clone().into_bytes();
            line.push(b'\n');
            send.write_all(&line)
                .await
                .map_err(|_| stream_error(conn, "sending the list"))?;
            let _ = send.finish();
            let mut reader = LineReader::new(recv);
            let answer = reader
                .read_line(wire::REPLY_MAX)
                .await
                .map_err(|_| stream_error(conn, "sending the list"))?;
            parse_reply(&answer)
        };
        match tokio::time::timeout(REPLY_LIMIT, work).await {
            Ok(result) => result,
            Err(_) => Err(PipeError::new(
                Code::MachineUnreachable,
                "the machine did not answer the list in time",
            )),
        }
    }

    /// A connection to `id` that has been sent `list`. `force` sends the
    /// list even when this connection already has it. The flag in the result
    /// says whether the connection was there before this call.
    async fn connection(
        &self,
        id: EndpointId,
        list: &Verified,
        force: bool,
    ) -> Result<(Connection, bool, Option<Reply>), PipeError> {
        let slot = self.slot(id);
        let mut live = slot.live.lock().await;
        // Forgotten while this waited its turn: the device was taken off
        // the list.
        if slot.gone.load(Ordering::SeqCst) {
            return Err(PipeError::new(
                Code::UnknownHost,
                "this machine is no longer on the list",
            ));
        }
        // At most two rounds: the connection that was there, then a new one.
        for _ in 0..2 {
            if live
                .as_ref()
                .is_some_and(|l| l.conn.close_reason().is_some())
            {
                *live = None;
            }
            let reused = live.is_some();
            let current = match live.as_mut() {
                Some(current) => current,
                None => {
                    let conn = match self.dial(id).await {
                        Ok(conn) => conn,
                        Err(e) => {
                            slot.update(|info| {
                                info.connected = false;
                                info.error = Some(e.words.clone());
                            });
                            return Err(e);
                        }
                    };
                    spawn_watcher(slot.clone(), conn.clone());
                    live.insert(Live { conn, pushed: None })
                }
            };
            if !force && current.pushed == Some(list.list.serial) {
                return Ok((current.conn.clone(), reused, None));
            }
            match Self::push_on(&current.conn, list).await {
                Ok(reply) => {
                    current.pushed = Some(list.list.serial);
                    let conn = current.conn.clone();
                    slot.update(|info| {
                        info.connected = true;
                        info.serial = reply.serial.or(info.serial);
                        info.version = reply
                            .version
                            .clone()
                            .map(|v| display_text(&v, 40))
                            .or(info.version.take());
                        info.relay_version =
                            reply.relay_version.clone().map(|v| display_text(&v, 100));
                        info.error = if reply.ok {
                            None
                        } else {
                            Some(format!(
                                "the machine did not take the list: {}",
                                display_text(reply.error.as_deref().unwrap_or(""), 200)
                            ))
                        };
                    });
                    if reply.ok {
                        info!("{id}: list {} delivered", list.list.serial);
                    } else {
                        info!("{id}: list {} was not taken", list.list.serial);
                    }
                    return Ok((conn, reused, Some(reply)));
                }
                Err(e) => {
                    current.conn.close(wire::close_code(wire::CLOSE_DONE), b"");
                    *live = None;
                    if !reused {
                        slot.update(|info| {
                            info.connected = false;
                            info.error = Some(e.words.clone());
                        });
                        return Err(e);
                    }
                }
            }
        }
        let e = PipeError::new(Code::MachineUnreachable, "the machine did not answer");
        slot.update(|info| {
            info.connected = false;
            info.error = Some(e.words.clone());
        });
        Err(e)
    }

    /// Drops `conn` from its slot, if it is still the one in use.
    async fn discard(&self, id: EndpointId, conn: &Connection) {
        let slot = self.slot(id);
        let mut live = slot.live.lock().await;
        if live
            .as_ref()
            .is_some_and(|l| l.conn.stable_id() == conn.stable_id())
        {
            conn.close(wire::close_code(wire::CLOSE_DONE), b"");
            *live = None;
        }
    }

    /// Sends `list` to `id` now, connecting first if need be. `Ok` holds the
    /// machine's answer, which may itself be a refusal of the list.
    pub async fn push(&self, id: EndpointId, list: &Verified) -> Result<Reply, PipeError> {
        let (conn, _, reply) = self.connection(id, list, true).await?;
        match reply {
            Some(reply) => Ok(reply),
            // `force` always pushes; this arm keeps the types honest.
            None => Self::push_on(&conn, list).await,
        }
    }

    /// Sends `list` to `id` on a connection made for this one message and
    /// closed after it. For a device that is off the list: it gets no place
    /// among the connections that are kept, and a connection the laptop has
    /// to that device for another reason is not touched.
    pub async fn push_once(&self, id: EndpointId, list: &Verified) -> Result<Reply, PipeError> {
        let conn = self.dial(id).await?;
        let reply = Self::push_on(&conn, list).await;
        conn.close(wire::close_code(wire::CLOSE_DONE), b"told");
        reply
    }

    /// Opens an `ssh` stream to `id`. Returns the stream and any bytes the
    /// machine sent right after its answer.
    pub async fn open_ssh(
        &self,
        id: EndpointId,
        list: &Verified,
    ) -> Result<(SendStream, RecvStream, Vec<u8>), PipeError> {
        let mut last = PipeError::new(Code::MachineUnreachable, "the machine did not answer");
        for _ in 0..2 {
            let (conn, reused, _) = self.connection(id, list, false).await?;
            match Self::ssh_on(&conn).await {
                Ok(stream) => return Ok(stream),
                Err(StreamFailure::Answered(e)) => return Err(e),
                Err(StreamFailure::Broken(e)) => {
                    self.discard(id, &conn).await;
                    self.slot(id).update(|info| {
                        info.connected = false;
                        info.error = Some(e.words.clone());
                    });
                    last = e;
                    if !reused {
                        break;
                    }
                }
            }
        }
        Err(last)
    }

    async fn ssh_on(conn: &Connection) -> Result<(SendStream, RecvStream, Vec<u8>), StreamFailure> {
        let work = async {
            let (mut send, recv) = conn
                .open_bi()
                .await
                .map_err(|_| StreamFailure::Broken(stream_error(conn, "opening a stream")))?;
            wire::write_json(&mut send, &Header { svc: "ssh".into() })
                .await
                .map_err(|_| StreamFailure::Broken(stream_error(conn, "opening a stream")))?;
            let mut reader = LineReader::new(recv);
            let answer = reader
                .read_line(wire::REPLY_MAX)
                .await
                .map_err(|_| StreamFailure::Broken(stream_error(conn, "waiting for its answer")))?;
            let reply = parse_reply(&answer).map_err(StreamFailure::Answered)?;
            if !reply.ok {
                let words = display_text(reply.error.as_deref().unwrap_or("no reason given"), 300);
                let code = if reply.code.as_deref() == Some("refused") {
                    Code::MachineRefused
                } else {
                    Code::Failed
                };
                return Err(StreamFailure::Answered(PipeError::new(code, words)));
            }
            let (recv, rest) = reader.into_parts();
            Ok((send, recv, rest))
        };
        match tokio::time::timeout(REPLY_LIMIT, work).await {
            Ok(result) => result,
            Err(_) => Err(StreamFailure::Broken(PipeError::new(
                Code::MachineUnreachable,
                "the machine did not answer in time",
            ))),
        }
    }

    /// Closes every connection.
    pub async fn close_all(&self) {
        let slots: Vec<Arc<Slot>> = self
            .slots
            .lock()
            .map(|mut s| s.drain().map(|(_, slot)| slot).collect())
            .unwrap_or_default();
        for slot in slots {
            slot.gone.store(true, Ordering::SeqCst);
            if let Some(live) = slot.live.lock().await.take() {
                live.conn
                    .close(wire::close_code(wire::CLOSE_DONE), b"stopping");
            }
        }
    }
}

enum StreamFailure {
    /// The connection did not carry the stream: worth one more connection.
    Broken(PipeError),
    /// The machine answered, and the answer is the failure.
    Answered(PipeError),
}

/// Keeps a machine's state true when its connection ends by itself.
fn spawn_watcher(slot: Arc<Slot>, conn: Connection) {
    tokio::spawn(async move {
        let reason = conn.closed().await;
        let mut live = slot.live.lock().await;
        if live
            .as_ref()
            .is_some_and(|l| l.conn.stable_id() == conn.stable_id())
        {
            *live = None;
            let words = match net::peer_close_code(&reason) {
                Some((_, why)) if !why.is_empty() => format!(
                    "the machine closed the connection: {}",
                    display_text(&why, 200)
                ),
                _ => format!(
                    "the connection ended: {}",
                    display_text(&reason.to_string(), 200)
                ),
            };
            slot.update(|info| {
                info.connected = false;
                info.error = Some(words);
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use std::{future::Future, pin::pin, task::Poll};

    use super::*;
    use crate::{
        laptop::{Net, tests::common::*},
        list::Kind,
    };

    /// Whoever took a slot just before it was forgotten, and gets to use
    /// it only afterwards, makes no connection in it: the machine is not
    /// called at all.
    #[tokio::test]
    async fn a_slot_that_was_forgotten_takes_no_new_connection() {
        let relay = TestRelay::start().await;
        let laptop = Laptop::new(Some(&relay.cfg)).await;
        let key = new_key();
        let list = laptop
            .enroll(&[("tester@b", key.public(), Kind::Machine)])
            .await;
        let b = StandIn::start(key, &relay.cfg).await;
        let own = crate::keys::load_device_key(&laptop.dir.device_key()).unwrap();
        let net = Net::open(own, &relay.cfg, Duration::from_secs(5))
            .await
            .unwrap();

        // Somebody is using the slot. Somebody else takes it too, and
        // waits: one poll brings it that far.
        let slot = net.conns.slot(b.id);
        let using = slot.live.lock().await;
        let mut waiting = pin!(net.conns.push(b.id, &list));
        let waits =
            std::future::poll_fn(|cx| Poll::Ready(waiting.as_mut().poll(cx).is_pending())).await;
        assert!(waits);

        // The machine is taken off the list, and the slot becomes free.
        net.conns.forget(&b.id);
        drop(using);
        let answer = waiting.await;
        assert_eq!(
            answer.map(|reply| reply.ok).map_err(|e| e.code),
            Err(Code::UnknownHost)
        );
        assert!(b.lists().is_empty());
        assert_eq!(b.open(), 0);
        net.close().await;
        b.stop().await;
    }
}
