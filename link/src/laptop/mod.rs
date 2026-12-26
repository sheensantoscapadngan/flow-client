//! The connector on the laptop: it calls out, and it signs the list.
//!
//! It owns the device key and every connection, and listens on a socket in
//! its own private folder. Each connection to that socket carries one request
//! as one line of JSON and gets one line back; a `pipe` request then carries
//! raw bytes to a machine's SSH server.
//!
//! What is on disk is always safe to start from. The signed list decides
//! which devices exist; `hosts.json` only gives them names, and a name whose
//! device is not on the list as a machine is dropped when the connector
//! starts. The files are written in an order that keeps that true wherever a
//! crash falls.

mod conns;
mod join;
#[cfg(test)]
mod tests;

use std::{
    collections::BTreeMap,
    fs::File,
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    sync::{
        Arc, Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use anyhow::{Context, Result, anyhow, bail};
use iroh::{
    Endpoint, EndpointId, SecretKey,
    endpoint::{RecvStream, SendStream},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::net::{UnixListener, UnixStream};

use self::conns::Conns;

/// What tells one remembered removal from another ([`Untold::key`]).
type UntoldKey = (EndpointId, u64, u64);
use crate::{
    codes::{Code, PipeError},
    fsx, info, keys,
    list::{self, Kind, List, SerialState, Verified},
    net::{self, NoHooks, RelaySettings, RelayWatch, Transport},
    root::{RootKey, SignError},
    state::{self, Config, Dir, Host, RelayCfg, Role, Untold},
    ticket, validate, warn,
    wire::{self, Download, LineReader},
};

/// A request on the control socket is at most this long.
const REQUEST_MAX: usize = 64 * 1024;
/// And must arrive within this time.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a change waits for another change to finish.
const CHANGE_WAIT: Duration = Duration::from_secs(10);

/// Settings that differ between the real program and its tests. The real
/// program only ever uses [`LaptopOptions::production`]: apart from the
/// signer's path, which `--signer` gives, none of these can be set from the
/// command line, the environment, a file or the wire.
#[derive(Clone, Debug)]
pub struct LaptopOptions {
    /// The external signer program, for a root key in the Secure Enclave.
    pub signer: Option<PathBuf>,
    /// This program's own path, written into the pipe scripts.
    pub exe: PathBuf,
    /// Where the person's public ssh keys are (`~/.ssh`).
    pub ssh_dir: Option<PathBuf>,
    /// A dial gives up after this long.
    pub dial_limit: Duration,
    /// A `pipe` request fails after this long at most.
    pub pipe_limit: Duration,
    /// A joining machine is dialled this often.
    pub join_retry: Duration,
    /// How long a line for joining can be used.
    pub join_lifetime: Duration,
    /// The UDP port a machine that becomes the relay listens on while joining.
    pub join_port: u16,
    /// The relay's HTTPS port when it is not 443.
    pub relay_port: Option<u16>,
    /// How long signing may take.
    pub sign_limit: Duration,
    /// How long a new relay may take to come up and report back.
    pub resume_limit: Duration,
    /// After a removed device did not answer, how long until it is tried
    /// again; twice as long after each further try, up to [`UNTOLD_WAIT_MAX`]
    /// times this.
    pub untold_wait: Duration,
}

/// The longest wait between two tries to tell a removed device, in
/// [`LaptopOptions::untold_wait`]s: ten minutes as the program runs.
pub const UNTOLD_WAIT_MAX: u32 = 20;

impl LaptopOptions {
    pub fn production(signer: Option<PathBuf>) -> Result<Self> {
        let exe = std::env::current_exe().context("finding this program's own path")?;
        Ok(LaptopOptions {
            signer,
            exe,
            ssh_dir: std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".ssh")),
            dial_limit: net::DIAL_LIMIT,
            pipe_limit: Duration::from_secs(20),
            join_retry: Duration::from_secs(2),
            join_lifetime: Duration::from_secs(ticket::LIFETIME_SECS),
            join_port: ticket::RELAY_JOIN_PORT,
            relay_port: None,
            sign_limit: crate::root::SIGN_LIMIT,
            resume_limit: Duration::from_secs(180),
            untold_wait: Duration::from_secs(30),
        })
    }
}

/// Everything the laptop knows, as one value that is swapped whole.
#[derive(Clone)]
pub(crate) struct Book {
    pub config: Config,
    pub list: Verified,
    pub serials: SerialState,
    pub hosts: BTreeMap<String, Host>,
}

/// The endpoint and what hangs off it. There is one while a relay is set up.
pub(crate) struct Net {
    pub endpoint: Endpoint,
    pub relay: RelaySettings,
    pub cfg: RelayCfg,
    pub watch: Arc<RelayWatch>,
    pub conns: Conns,
    /// Nobody calls a laptop: whoever tries is turned away, for as long as
    /// this endpoint is in use.
    _no_callers: net::NoCallers,
}

impl Net {
    pub async fn open(key: SecretKey, cfg: &RelayCfg, dial_limit: Duration) -> Result<Arc<Net>> {
        let relay = RelaySettings::from_config(cfg)?;
        // A laptop only calls: no protocol is offered, no stream is accepted.
        let endpoint = net::bind(
            key,
            &Transport::Relay(relay.clone()),
            Vec::new(),
            None::<NoHooks>,
            0,
        )
        .await?;
        let no_callers = net::turn_callers_away(&endpoint);
        let watch = Arc::new(RelayWatch::start(&endpoint, &relay));
        let conns = Conns::new(endpoint.clone(), relay.clone(), watch.clone(), dial_limit);
        Ok(Arc::new(Net {
            endpoint,
            relay,
            cfg: cfg.clone(),
            watch,
            conns,
            _no_callers: no_callers,
        }))
    }

    pub async fn close(&self) {
        self.conns.close_all().await;
        net::close(&self.endpoint).await;
    }
}

pub(crate) struct Core {
    pub dir: Dir,
    pub opts: LaptopOptions,
    pub key: SecretKey,
    pub id: EndpointId,
    pub root: RootKey,
    book: RwLock<Arc<Book>>,
    /// Held by whatever is changing the list, from signing to the last file.
    pub change: tokio::sync::Mutex<()>,
    /// The highest serial ever handed to the signer, kept or not.
    signed: AtomicU64,
    net: RwLock<Option<Arc<Net>>>,
    /// The devices that are off the list and may not know it
    /// (`untold.json`), and whether they are being told right now.
    untold: Mutex<Vec<Untold>>,
    telling: AtomicBool,
    /// The removed devices that did not answer in this run of the program:
    /// how often each was tried, and when it is tried next.
    untold_tried: Mutex<Vec<(UntoldKey, u32, tokio::time::Instant)>>,
    pub joins: join::Joins,
    stop: tokio::sync::watch::Sender<bool>,
}

/// An error answer on the control socket: words, and sometimes a short code.
pub(crate) struct OpError {
    pub code: Option<&'static str>,
    pub words: String,
}

impl OpError {
    pub fn new(words: impl Into<String>) -> Self {
        OpError {
            code: None,
            words: crate::log::scrub(&words.into()),
        }
    }

    pub fn coded(code: &'static str, words: impl Into<String>) -> Self {
        OpError {
            code: Some(code),
            words: crate::log::scrub(&words.into()),
        }
    }

    fn json(&self) -> Value {
        match self.code {
            Some(code) => json!({"ok": false, "code": code, "error": self.words}),
            None => json!({"ok": false, "error": self.words}),
        }
    }
}

impl From<SignError> for OpError {
    fn from(e: SignError) -> Self {
        OpError::coded(e.code(), e.words())
    }
}

/// The hosts that may be used: those whose device the list names as a
/// machine or a relay. The list also decides the kind.
fn usable_hosts(list: &List, hosts: &BTreeMap<String, Host>) -> BTreeMap<String, Host> {
    let mut usable: BTreeMap<String, Host> = BTreeMap::new();
    for (name, host) in hosts {
        let Some(device) = list.device(&host.id) else {
            continue;
        };
        if !device.kind.may_answer() || !validate::is_host(name) {
            continue;
        }
        // One name per device, one device per name whatever its case.
        if usable
            .iter()
            .any(|(other, h)| h.id == host.id || other.eq_ignore_ascii_case(name))
        {
            continue;
        }
        usable.insert(
            name.clone(),
            Host {
                id: host.id,
                kind: device.kind.clone(),
            },
        );
    }
    // A machine on the list that lost its name gets it back from the list,
    // when the name there is a usable one.
    for device in &list.devices {
        if !device.kind.may_answer() || usable.values().any(|h| h.id == device.id) {
            continue;
        }
        if validate::is_host(&device.name)
            && !usable
                .keys()
                .any(|other| other.eq_ignore_ascii_case(&device.name))
        {
            usable.insert(
                device.name.clone(),
                Host {
                    id: device.id,
                    kind: device.kind.clone(),
                },
            );
        }
    }
    usable
}

/// The relay's address as a URL: `https://203.0.113.5`, with the port only
/// when it is not 443.
pub(crate) fn relay_url(addr: std::net::Ipv4Addr, port: Option<u16>) -> String {
    match port {
        Some(port) if port != 443 => format!("https://{addr}:{port}"),
        _ => format!("https://{addr}"),
    }
}

impl Core {
    pub fn book(&self) -> Arc<Book> {
        match self.book.read() {
            Ok(book) => book.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    fn set_book(&self, book: Book) {
        let book = Arc::new(book);
        match self.book.write() {
            Ok(mut slot) => *slot = book,
            Err(poisoned) => *poisoned.into_inner() = book,
        }
    }

    pub fn net(&self) -> Option<Arc<Net>> {
        match self.net.read() {
            Ok(net) => net.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    fn set_net(&self, net: Option<Arc<Net>>) -> Option<Arc<Net>> {
        match self.net.write() {
            Ok(mut slot) => std::mem::replace(&mut *slot, net),
            Err(poisoned) => std::mem::replace(&mut *poisoned.into_inner(), net),
        }
    }

    fn untold(&self) -> Vec<Untold> {
        match self.untold.lock() {
            Ok(untold) => untold.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// Changes who is still to be told, in memory and on disk.
    fn change_untold(&self, change: impl FnOnce(&mut Vec<Untold>)) {
        let mut untold = match self.untold.lock() {
            Ok(untold) => untold,
            Err(poisoned) => poisoned.into_inner(),
        };
        let before = untold.clone();
        change(&mut untold);
        if *untold != before
            && let Err(e) = state::save_untold(&self.dir, &untold)
        {
            warn!("who is still to be told was not saved: {e:#}");
        }
    }

    /// Remembers a device that is off the list and may not know it. A
    /// device has one entry: a new one replaces the one before.
    fn remember_untold(&self, entry: Untold) {
        self.change_untold(|untold| {
            untold.retain(|u| u.id != entry.id);
            untold.push(entry);
            state::trim_untold(untold);
        });
    }

    /// Before a joining machine is sent the list that names it (`sent` is
    /// that list's serial): from that moment the machine may install itself
    /// and let this laptop in, whatever becomes of the join here. So it is
    /// remembered first, quietly, and told a list without it once one with a
    /// higher serial is in force; it refuses any other. A join that succeeds
    /// puts the machine on the list in force, and the entry goes
    /// ([`Core::settle_untold`]).
    ///
    /// A machine that was removed and has not heard yet may be the one that
    /// joins again: its name stays where the person sees it until this is
    /// settled one way or the other.
    pub fn expect_join(&self, host: &str, id: EndpointId, sent: u64) {
        let since = crate::now_unix();
        self.change_untold(|untold| {
            let named = untold
                .iter()
                .find(|u| u.id == id && !u.quiet)
                .map(|u| u.host.clone());
            untold.retain(|u| u.id != id);
            untold.push(Untold {
                quiet: named.is_none(),
                host: named.unwrap_or_else(|| host.to_string()),
                id,
                since,
                above: sent,
                list: None,
            });
            state::trim_untold(untold);
        });
    }

    /// Brings who is still to be told in line with the list in force: a
    /// device that is on it again, or that stayed away too long, is nobody
    /// to tell any more; and a device that waits for a serial above the one
    /// a join sent it gets this list, once, if this is the first that high.
    /// Called on every change of the list, so the list such a device is sent
    /// is the first one it could take, and never a later one.
    pub fn settle_untold(&self, book: &Book) {
        let now = crate::now_unix();
        let list = &book.list;
        self.change_untold(|untold| {
            untold.retain(|u| {
                list.list.device(&u.id).is_none()
                    && now.saturating_sub(u.since) < state::UNTOLD_KEPT_SECS
            });
            for entry in untold.iter_mut() {
                if entry.list.is_none() && list.list.serial > entry.above {
                    entry.list = Some(list.envelope.clone());
                }
            }
            state::trim_untold(untold);
        });
    }

    /// The names of the machines that were removed and have not heard, for
    /// `status`: the ones the person removed and could not reach, not the
    /// quiet ones. A name that is in use again is another machine's.
    fn untold_names(&self, book: &Book) -> Vec<String> {
        let mut names: Vec<String> = self
            .untold()
            .into_iter()
            .filter(|u| {
                !u.quiet
                    && !book.hosts.contains_key(&u.host)
                    && book.list.list.device(&u.id).is_none()
            })
            .map(|u| u.host)
            .collect();
        names.sort();
        names.dedup();
        names
    }

    /// Tells every device that is off the list and may not know it, so that
    /// one that is back lets nobody in from then on. In the background, one
    /// round at a time: a device that is still away is waited for as long as
    /// a dial takes, and nothing else waits for that.
    pub fn tell_untold(self: &Arc<Self>) {
        if self.untold().is_empty() || self.telling.swap(true, Ordering::SeqCst) {
            return;
        }
        let core = self.clone();
        tokio::spawn(async move {
            core.tell_untold_now().await;
            core.telling.store(false, Ordering::SeqCst);
        });
    }

    /// One round. Each device is sent the one list kept for it, the list
    /// that removed it, and never the list in force now: a removed device
    /// that keeps saying no must not learn from every round which machines
    /// were added since. The list goes on a connection of its own, so
    /// nothing here opens or closes a connection that is kept, and a device
    /// that is back on the list meanwhile keeps the one it has.
    async fn tell_untold_now(&self) {
        self.settle_untold(&self.book());
        let Some(net) = self.net() else {
            return;
        };
        let limit = self.opts.dial_limit + Duration::from_secs(25);
        let mut tasks = tokio::task::JoinSet::new();
        // The entries that are done with: the device heard, or the list
        // kept for it is not one that may be sent.
        let mut done = Vec::new();
        // A device that is away for weeks is not dialled every time someone
        // asks: after each try without an answer the next one waits longer.
        let now = tokio::time::Instant::now();
        let waiting: Vec<UntoldKey> = self
            .untold_tried
            .lock()
            .map(|tried| {
                tried
                    .iter()
                    .filter(|(_, _, next)| *next > now)
                    .map(|(key, _, _)| *key)
                    .collect()
            })
            .unwrap_or_default();
        let mut asked = Vec::new();
        for device in self.untold() {
            if waiting.contains(&device.key()) {
                continue;
            }
            let list = match device.removal(self.root.public()) {
                Ok(Some(list)) => list,
                // Nothing it could take yet.
                Ok(None) => continue,
                Err(e) => {
                    warn!("a removed device is not told: {e:#}");
                    done.push(device.key());
                    continue;
                }
            };
            let net = net.clone();
            asked.push(device.key());
            tasks.spawn(async move {
                let heard = matches!(tokio::time::timeout(limit, net.conns.push_once(device.id, &list)).await, Ok(Ok(reply)) if reply.ok);
                (device.key(), heard)
            });
        }
        let mut heard = 0usize;
        while let Some(told) = tasks.join_next().await {
            if let Ok((key, true)) = told {
                done.push(key);
                heard += 1;
            }
        }
        if !done.is_empty() {
            // By entry, not by device: one that was removed again during
            // this round has a new entry, which this round did not tell.
            self.change_untold(|untold| untold.retain(|u| !done.contains(&u.key())));
        }
        if heard > 0 {
            info!("{heard} removed device(s) heard that they are off the list");
        }
        // When each one that did not answer is tried next. Only entries
        // that are still kept are remembered here.
        let kept: Vec<UntoldKey> = self.untold().iter().map(Untold::key).collect();
        if let Ok(mut tried) = self.untold_tried.lock() {
            tried.retain(|(key, _, _)| kept.contains(key));
            let after = tokio::time::Instant::now();
            for key in asked.into_iter().filter(|key| kept.contains(key)) {
                let tries = match tried.iter_mut().find(|(k, _, _)| *k == key) {
                    Some(entry) => {
                        entry.1 = entry.1.saturating_add(1);
                        entry.1
                    }
                    None => {
                        tried.push((key, 1, after));
                        1
                    }
                };
                let waits = 1u32
                    .checked_shl(tries - 1)
                    .unwrap_or(UNTOLD_WAIT_MAX)
                    .min(UNTOLD_WAIT_MAX);
                if let Some(entry) = tried.iter_mut().find(|(k, _, _)| *k == key) {
                    entry.2 = after + self.opts.untold_wait * waits;
                }
            }
        }
    }

    /// Closes the connection to each of `ids` that the list in force does
    /// not name as a machine. Whoever dials with a book it took a moment ago
    /// can reach a device that was removed since, after the removal closed
    /// that device's connection: it calls this when it is done, so that no
    /// connection to a removed device is kept.
    pub fn forget_unlisted(&self, net: &Net, ids: impl IntoIterator<Item = EndpointId>) {
        let book = self.book();
        for id in ids {
            if !book.list.list.may_answer(&id) {
                net.conns.forget(&id);
            }
        }
    }

    /// Waits its turn to change the list.
    pub async fn changing(&self) -> Result<tokio::sync::MutexGuard<'_, ()>, OpError> {
        tokio::time::timeout(CHANGE_WAIT, self.change.lock())
            .await
            .map_err(|_| {
                OpError::coded(
                    "busy",
                    "another change is still being made; try again in a moment",
                )
            })
    }

    /// Signs the next list. The serial is recorded as used before the list
    /// exists anywhere, so no two lists ever carry the same serial, whatever
    /// happens to this one.
    pub async fn sign_next(
        &self,
        book: &Book,
        devices: Vec<list::Device>,
    ) -> Result<(Verified, SerialState), OpError> {
        let mut serials = book.serials.clone();
        // A list that was signed and then not kept (the signer said no, the
        // machine failed) still used its serial up: the book does not know
        // of it, this counter does.
        serials.signed = serials.signed.max(self.signed.load(Ordering::SeqCst));
        let serial = serials.next_serial();
        serials.v = 1;
        serials.signed = serial;
        serials
            .save(&self.dir.state())
            .map_err(|e| OpError::new(format!("{e:#}")))?;
        self.signed.store(serial, Ordering::SeqCst);
        let list = List {
            serial,
            issued: crate::now_unix(),
            devices,
        };
        let verified = list::sign(&list, &self.root).await?;
        Ok((verified, serials))
    }

    /// `pipe`: a stream to the SSH server of `host`.
    async fn pipe(&self, host: &str) -> Result<(SendStream, RecvStream, Vec<u8>), PipeError> {
        let book = self.book();
        let known = validate::is_host(host)
            .then(|| book.hosts.get(host))
            .flatten();
        let Some(entry) = known else {
            return Err(PipeError::new(
                Code::UnknownHost,
                "remote access does not know this machine",
            ));
        };
        // The list decides, not the name: only a device it names as a
        // machine or a relay is ever dialled.
        if !book.list.list.may_answer(&entry.id) {
            return Err(PipeError::new(
                Code::UnknownHost,
                "this machine is no longer on the list",
            ));
        }
        let Some(net) = self.net() else {
            return Err(PipeError::new(Code::RelayUnreachable, "no relay is set up"));
        };
        let opened = tokio::time::timeout(
            self.opts.pipe_limit,
            net.conns.open_ssh(entry.id, &book.list),
        )
        .await;
        // The book this began with may be an old one by now: the machine
        // was removed while the stream was being opened. Nothing is carried
        // on a book that is no longer true, and no connection to a removed
        // device is left behind.
        let now = self.book();
        let allowed = now.list.list.may_answer(&entry.id);
        if !allowed {
            net.conns.forget(&entry.id);
        }
        if !allowed || now.hosts.get(host).is_none_or(|h| h.id != entry.id) {
            return Err(PipeError::new(
                Code::UnknownHost,
                "this machine is no longer on the list",
            ));
        }
        match opened {
            Ok(result) => result,
            Err(_) => {
                let health = net.watch.current();
                if health.state == net::RelayState::Connected {
                    Err(PipeError::new(
                        Code::MachineUnreachable,
                        "the machine did not answer in time",
                    ))
                } else {
                    Err(conns::relay_error(&health))
                }
            }
        }
    }

    /// Sends the current list to every machine, and to `also` (a machine
    /// that was just removed). Returns the hosts that were not reached.
    pub async fn push_all(&self, book: &Book, also: Option<(String, EndpointId)>) -> Vec<String> {
        let mut targets: Vec<(String, EndpointId)> = book
            .hosts
            .iter()
            .map(|(name, host)| (name.clone(), host.id))
            .collect();
        targets.extend(also);
        let Some(net) = self.net() else {
            return targets.into_iter().map(|(name, _)| name).collect();
        };
        let limit = self.opts.dial_limit + Duration::from_secs(25);
        let ids: Vec<EndpointId> = targets.iter().map(|(_, id)| *id).collect();
        let mut tasks = tokio::task::JoinSet::new();
        for (name, id) in targets {
            let net = net.clone();
            let list = book.list.clone();
            tasks.spawn(async move {
                let reached = matches!(tokio::time::timeout(limit, net.conns.push(id, &list)).await, Ok(Ok(reply)) if reply.ok);
                (name, reached)
            });
        }
        let mut pending = Vec::new();
        while let Some(done) = tasks.join_next().await {
            if let Ok((name, reached)) = done
                && !reached
            {
                pending.push(name);
            }
        }
        // `also`, and any machine that was removed since `book` was taken.
        self.forget_unlisted(&net, ids);
        pending.sort();
        pending
    }

    /// `remove`: a list without the device, on disk, then told to everyone.
    /// The device itself is told too, so that it lets nobody in from then
    /// on, unless it `left`: it said it was taking its own remote access
    /// away (`flow-link leave` ran there), so it is neither told now, nor
    /// waited for, nor counted as not reached. It is remembered all the
    /// same, quietly: should its own removal not have finished, it is told
    /// when its connector answers again.
    async fn remove(self: &Arc<Self>, host: &str, left: bool) -> Result<Vec<String>, OpError> {
        let guard = self.changing().await?;
        let book = self.book();
        let Some(entry) = validate::is_host(host)
            .then(|| book.hosts.get(host))
            .flatten()
            .cloned()
        else {
            return Err(OpError::coded(
                "unknown-host",
                "remote access does not know this machine",
            ));
        };
        if entry.kind == Kind::Relay {
            return Err(OpError::coded(
                "is-relay",
                "this is the relay; it goes when remote access is turned off",
            ));
        }
        let devices: Vec<list::Device> = book
            .list
            .list
            .devices
            .iter()
            .filter(|d| d.id != entry.id)
            .cloned()
            .collect();
        let (verified, serials) = self.sign_next(&book, devices).await?;

        // The list first: from here on the device is gone, whatever happens
        // to the files that only name it.
        let mut next = (*book).clone();
        next.serials = serials;
        list::store(&self.dir.list(), &verified).map_err(|e| OpError::new(format!("{e:#}")))?;
        next.serials.record(&verified);
        next.serials
            .save(&self.dir.state())
            .map_err(|e| OpError::new(format!("{e:#}")))?;
        next.list = verified;
        next.hosts.remove(host);
        self.set_book(next.clone());
        // Remembered before it is told, with the list that removed it: if
        // this stops half-way, it is told later, this list and no other.
        // Quietly for now; the person hears of it only if it is not reached.
        let untold = Untold {
            host: host.to_string(),
            id: entry.id,
            since: crate::now_unix(),
            quiet: true,
            above: book.list.list.serial,
            list: Some(next.list.envelope.clone()),
        };
        let key = untold.key();
        self.remember_untold(untold);
        self.settle_untold(&next);
        if let Err(e) = state::save_hosts(&self.dir, &next.hosts)
            .and_then(|()| state::sync_pipe_scripts(&self.dir, &self.opts.exe, &next.hosts))
        {
            warn!("the list is saved, the host names are not: {e:#}");
        }
        info!(
            "removed {} from the list; list {} is in force",
            entry.id, next.list.list.serial
        );
        drop(guard);

        let also = (!left).then(|| (host.to_string(), entry.id));
        let pending = self.push_all(&next, also).await;
        // Whether it was told or not: no connection to it is kept.
        if let Some(net) = self.net() {
            net.conns.forget(&entry.id);
        }
        if !left {
            let heard = !pending.iter().any(|name| name == host);
            self.change_untold(|untold| {
                if heard {
                    untold.retain(|u| u.key() != key);
                } else if let Some(entry) = untold.iter_mut().find(|u| u.key() == key) {
                    // It has not heard, and the person is to know: it is
                    // told when it answers again (`tell_untold`).
                    entry.quiet = false;
                }
            });
            // The list changed: a device that waited for a higher serial
            // can be told now. Not after a machine that left: this very
            // moment it is taking itself down, and is not to be called.
            self.tell_untold();
        }
        Ok(pending)
    }

    /// `relay-forget`: only when no machine is left.
    async fn relay_forget(&self, left: bool) -> Result<(), OpError> {
        let guard = self.changing().await?;
        let book = self.book();
        if book.hosts.values().any(|h| h.kind != Kind::Relay)
            || book
                .list
                .list
                .devices
                .iter()
                .any(|d| d.kind == Kind::Machine)
        {
            return Err(OpError::coded(
                "machines-left",
                "machines are still linked; remove them first",
            ));
        }
        let mut next = (*book).clone();
        let relays: Vec<(String, EndpointId)> = book
            .hosts
            .iter()
            .map(|(name, h)| (name.clone(), h.id))
            .collect();
        if book.list.list.devices.iter().any(|d| d.kind == Kind::Relay) {
            let devices: Vec<list::Device> = book
                .list
                .list
                .devices
                .iter()
                .filter(|d| d.kind != Kind::Relay)
                .cloned()
                .collect();
            let (verified, serials) = self.sign_next(&book, devices).await?;
            next.serials = serials;
            list::store(&self.dir.list(), &verified).map_err(|e| OpError::new(format!("{e:#}")))?;
            next.serials.record(&verified);
            next.serials
                .save(&self.dir.state())
                .map_err(|e| OpError::new(format!("{e:#}")))?;
            next.list = verified;
        }
        next.hosts.clear();
        // Tell the relay's own connector while the relay is still known.
        // Not when it `left`: its remote access, and the relay with it, is
        // being taken off the server right now (`flow-link leave` ran
        // there), so there is nobody to tell and nothing to reach it by,
        // and waiting for it would only hold up the answer.
        if !left {
            let told = Book {
                hosts: BTreeMap::new(),
                ..next.clone()
            };
            for (name, id) in relays {
                let _ = self.push_all(&told, Some((name, id))).await;
            }
        }
        state::save_hosts(&self.dir, &next.hosts).map_err(|e| OpError::new(format!("{e:#}")))?;
        state::sync_pipe_scripts(&self.dir, &self.opts.exe, &next.hosts)
            .map_err(|e| OpError::new(format!("{e:#}")))?;
        next.config.relay = None;
        next.config
            .save(&self.dir.config())
            .map_err(|e| OpError::new(format!("{e:#}")))?;
        self.set_book(next);
        let old = self.set_net(None);
        // Without the relay nobody is reached, so nobody is left to tell.
        self.change_untold(|untold| untold.clear());
        drop(guard);
        info!("the relay was forgotten");
        // Closing what was open says goodbye through a relay that may be
        // gone already. The answer does not wait for that.
        if let Some(old) = old {
            tokio::spawn(async move { old.close().await });
        }
        Ok(())
    }

    /// What a join that succeeded leaves behind: the relay (when the machine
    /// became it), the host's name, the list, in that order.
    pub async fn commit_join(
        &self,
        book: &Book,
        verified: Verified,
        serials: SerialState,
        host: &str,
        id: EndpointId,
        relay: Option<(RelayCfg, Arc<Net>)>,
    ) -> Result<()> {
        let mut next = book.clone();
        next.serials = serials;
        if let Some((cfg, _)) = &relay {
            next.config.relay = Some(cfg.clone());
            next.config.save(&self.dir.config())?;
        }
        next.hosts = usable_hosts(&verified.list, &next.hosts);
        next.hosts.retain(|_, h| h.id != id);
        let kind = verified
            .list
            .device(&id)
            .map(|d| d.kind.clone())
            .ok_or_else(|| anyhow!("the new list does not name the machine"))?;
        next.hosts.insert(host.to_string(), Host { id, kind });
        // The name before the list: a name with no device on the list is
        // dropped at the next start, a device on the list is never nameless.
        state::save_hosts(&self.dir, &next.hosts)?;
        list::store(&self.dir.list(), &verified)?;
        next.serials.record(&verified);
        next.serials.save(&self.dir.state())?;
        next.list = verified;
        state::sync_pipe_scripts(&self.dir, &self.opts.exe, &next.hosts)?;
        self.set_book(next);
        // The machine is on the list now: nobody to tell. And whoever
        // waited for a serial this high gets this list.
        self.settle_untold(&self.book());
        if let Some((_, net)) = relay {
            let current = self.net();
            if !current.as_ref().is_some_and(|c| Arc::ptr_eq(c, &net))
                && let Some(old) = self.set_net(Some(net))
            {
                old.close().await;
            }
        }
        Ok(())
    }

    fn status(&self) -> Value {
        let book = self.book();
        let net = self.net();
        let relay = match (&book.config.relay, &net) {
            (Some(cfg), Some(net)) => {
                let health = net.watch.current();
                json!({"url": cfg.url, "state": health.state.as_str(), "detail": health.detail})
            }
            (Some(cfg), None) => {
                json!({"url": cfg.url, "state": "unreachable", "detail": "the connection was not started"})
            }
            (None, _) => Value::Null,
        };
        let hosts: Vec<Value> = book
            .hosts
            .iter()
            .map(|(name, host)| {
                let peer = net
                    .as_ref()
                    .map(|n| n.conns.info(&host.id))
                    .unwrap_or_default();
                let state = if peer.connected {
                    "connected"
                } else if peer.error.is_some() {
                    "unreachable"
                } else {
                    "idle"
                };
                let mut entry = json!({
                    "host": name,
                    "id": host.id.to_string(),
                    "kind": host.kind.as_str(),
                    "state": state,
                    "serial": peer.serial,
                    "version": peer.version,
                    "error": peer.error,
                });
                if host.kind == Kind::Relay
                    && let Some(map) = entry.as_object_mut()
                {
                    map.insert("relay_version".into(), json!(peer.relay_version));
                }
                entry
            })
            .collect();
        json!({
            "ok": true,
            "version": crate::VERSION,
            "id": self.id.to_string(),
            "serial": book.list.list.serial,
            "provider": self.root.provider().as_str(),
            "relay": relay,
            "hosts": hosts,
            "untold": self.untold_names(&book),
        })
    }

    /// The public ssh keys the person's own ssh would offer, for a machine
    /// that is told which keys to let in.
    pub fn default_ssh_keys(&self) -> Vec<String> {
        let Some(dir) = &self.opts.ssh_dir else {
            return Vec::new();
        };
        let Ok(entries) = std::fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut names: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("id_") && n.ends_with(".pub"))
            })
            .collect();
        names.sort();
        let mut keys = Vec::new();
        for path in names {
            let Ok(bytes) = fsx::read_limited(&path, 16 * 1024) else {
                continue;
            };
            let Ok(text) = String::from_utf8(bytes) else {
                continue;
            };
            let Some(line) = text.lines().next() else {
                continue;
            };
            // The comment on a key is often a person's address; the machine
            // has no use for it.
            let Some((kind, blob)) = validate::ssh_key_identity(line.trim()) else {
                continue;
            };
            let key = format!("{kind} {blob} flow");
            if validate::is_ssh_key(&key) && !keys.contains(&key) && keys.len() < 10 {
                keys.push(key);
            }
        }
        keys
    }
}

#[derive(Deserialize)]
struct Request {
    op: String,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    mode: Option<String>,
    #[serde(default)]
    addr: Option<String>,
    #[serde(default)]
    ssh_keys: Option<Vec<String>>,
    #[serde(default)]
    download: Option<BTreeMap<String, Download>>,
    /// With `remove`: the machine took its own remote access away already.
    #[serde(default)]
    left: bool,
}

fn answer<T>(result: Result<T, OpError>, ok: impl FnOnce(T) -> Value) -> Value {
    match result {
        Ok(value) => ok(value),
        Err(e) => e.json(),
    }
}

async fn write_line(stream: &mut (impl tokio::io::AsyncWrite + Unpin), value: &Value) {
    let _ = wire::write_json(stream, value).await;
}

/// Answers a request that was not taken, and ends the connection so that
/// the answer arrives. A socket that is closed while it still holds bytes
/// nobody read is reset on Linux, and the other side then gets an error
/// where the answer's end should be. So: the answer, the end of writing,
/// and then what the other side had still sent is read and dropped, for a
/// bounded amount and time.
async fn turn_down(
    reader: LineReader<tokio::net::unix::OwnedReadHalf>,
    mut write: tokio::net::unix::OwnedWriteHalf,
    answer: &Value,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    write_line(&mut write, answer).await;
    let _ = write.shutdown().await;
    let (mut read, _) = reader.into_parts();
    let drain = async {
        let mut dropped = [0u8; 16 * 1024];
        let mut left = 16 * REQUEST_MAX;
        while left > 0 {
            match read.read(&mut dropped).await {
                Ok(0) | Err(_) => break,
                Ok(n) => left = left.saturating_sub(n),
            }
        }
    };
    let _ = tokio::time::timeout(Duration::from_secs(2), drain).await;
}

/// One connection to the control socket: one request, one answer.
async fn serve(core: Arc<Core>, stream: UnixStream) {
    // The socket's folder and mode already keep other accounts out; this
    // says so once more.
    let own = rustix::process::geteuid().as_raw();
    if !stream.peer_cred().is_ok_and(|cred| cred.uid() == own) {
        return;
    }
    let (read, mut write) = stream.into_split();
    let mut reader = LineReader::new(read);
    let line = match reader.read_line_within(REQUEST_MAX, REQUEST_TIMEOUT).await {
        Ok(line) => line,
        Err(e) => {
            turn_down(reader, write, &OpError::new(e.to_string()).json()).await;
            return;
        }
    };
    let Ok(request) = serde_json::from_slice::<Request>(&line) else {
        turn_down(
            reader,
            write,
            &OpError::new("the request is not readable").json(),
        )
        .await;
        return;
    };
    let host = request.host.as_deref().unwrap_or("");
    let reply = match request.op.as_str() {
        "pipe" => {
            match core.pipe(host).await {
                Ok((send, recv, from_machine)) => {
                    if wire::write_json(&mut write, &json!({"ok": true}))
                        .await
                        .is_err()
                    {
                        return;
                    }
                    let (read, from_ssh) = reader.into_parts();
                    wire::bridge(read, write, send, recv, from_machine, from_ssh).await;
                }
                Err(e) => {
                    info!("pipe to a machine failed: {e}");
                    write_line(
                        &mut write,
                        &json!({"ok": false, "code": e.code.as_str(), "error": e.words}),
                    )
                    .await;
                }
            }
            return;
        }
        "status" => core.status(),
        "join-open" => answer(
            join::open(
                &core,
                request.mode.as_deref(),
                request.addr.as_deref(),
                request.download,
            )
            .await,
            |(ticket, expires)| json!({"ok": true, "ticket": ticket, "expires": expires}),
        ),
        "join-state" => core.joins.state(),
        "join-confirm" => answer(
            join::confirm(&core, host, request.ssh_keys, request.download),
            |()| json!({"ok": true}),
        ),
        "join-cancel" => answer(core.joins.cancel(), |()| json!({"ok": true})),
        "remove" => answer(
            core.remove(host, request.left).await,
            |pending| json!({"ok": true, "pending": pending}),
        ),
        "sync" => {
            let book = core.book();
            let pending = core.push_all(&book, None).await;
            core.tell_untold();
            json!({"ok": true, "pending": pending})
        }
        "relay-forget" => answer(
            core.relay_forget(request.left).await,
            |()| json!({"ok": true}),
        ),
        "stop" => {
            write_line(&mut write, &json!({"ok": true})).await;
            let _ = core.stop.send(true);
            return;
        }
        _ => OpError::new("unknown request").json(),
    };
    write_line(&mut write, &reply).await;
}

/// A running laptop connector.
pub struct LaptopHandle {
    core: Arc<Core>,
    accept: tokio::task::JoinHandle<()>,
    stopped: tokio::sync::watch::Receiver<bool>,
    /// Held for as long as the connector runs: one connector per folder.
    _lock: File,
}

impl LaptopHandle {
    pub fn id(&self) -> EndpointId {
        self.core.id
    }

    pub fn sock(&self) -> PathBuf {
        self.core.dir.sock()
    }

    /// Resolves when a `stop` request arrives.
    pub async fn stop_requested(&mut self) {
        while !*self.stopped.borrow_and_update() {
            if self.stopped.changed().await.is_err() {
                return;
            }
        }
    }

    /// Stops: no new requests, the socket gone, connections closed.
    pub async fn stop(self) {
        self.accept.abort();
        let _ = std::fs::remove_file(self.core.dir.sock());
        self.core.joins.shutdown();
        if let Some(net) = self.core.set_net(None) {
            net.close().await;
        }
        info!("stopped");
    }
}

/// Starts the connector for the state folder `dir`.
pub async fn start(dir: Dir, opts: LaptopOptions) -> Result<LaptopHandle> {
    fsx::ensure_private_dir(dir.path()).with_context(|| format!("{}", dir.path().display()))?;
    let config = Config::load(&dir.config())?;
    if config.role != Role::Laptop {
        bail!(
            "{} belongs to a machine, not a laptop",
            dir.path().display()
        );
    }

    // One connector per folder. The lock goes with the process, so a crash
    // never leaves it behind.
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.lock())
        .with_context(|| format!("opening {}", dir.lock().display()))?;
    let _ = lock.set_permissions(std::fs::Permissions::from_mode(0o600));
    if lock.try_lock().is_err() {
        bail!(
            "remote access is already running for {}",
            dir.path().display()
        );
    }
    fsx::remove_stale_temp_files(dir.path());

    let key = keys::load_device_key(&dir.device_key())?;
    let id = key.public();
    let root = RootKey::load(&dir.root(), opts.signer.clone())?.with_sign_limit(opts.sign_limit);
    // The laptop's own list goes through the same rules as anyone's.
    let verified = list::load(&dir.list(), &dir.state(), root.public())?;
    if !verified.list.may_call(&id) {
        bail!("{} does not name this laptop", dir.list().display());
    }
    let serials = SerialState::load(&dir.state())?;

    // Names for devices the list does not allow are dropped here, and the
    // files that the engine and ssh read are written afresh: this program's
    // own path may have changed since they were written.
    let hosts = usable_hosts(
        &verified.list,
        &state::load_hosts(&dir.hosts()).unwrap_or_default(),
    );
    state::save_hosts(&dir, &hosts)?;
    state::sync_pipe_scripts(&dir, &opts.exe, &hosts)?;

    let net = match &config.relay {
        Some(cfg) => Some(Net::open(key.clone(), cfg, opts.dial_limit).await?),
        None => None,
    };

    // The socket: private from the moment it exists, because its folder is.
    let sock = dir.sock();
    let _ = std::fs::remove_file(&sock);
    let listener =
        UnixListener::bind(&sock).with_context(|| format!("listening on {}", sock.display()))?;
    std::fs::set_permissions(&sock, std::fs::Permissions::from_mode(0o600))
        .with_context(|| format!("{}", sock.display()))?;

    let untold = state::load_untold(&dir.untold(), root.public(), crate::now_unix());
    let (stop, stopped) = tokio::sync::watch::channel(false);
    let core = Arc::new(Core {
        dir,
        opts,
        key,
        id,
        root,
        signed: AtomicU64::new(serials.signed),
        untold: Mutex::new(untold),
        telling: AtomicBool::new(false),
        untold_tried: Mutex::new(Vec::new()),
        book: RwLock::new(Arc::new(Book {
            config,
            list: verified,
            serials,
            hosts,
        })),
        change: tokio::sync::Mutex::new(()),
        net: RwLock::new(net),
        joins: join::Joins::default(),
        stop,
    });
    // The list may have moved on while this was not running (a change that
    // was cut short between two files).
    core.settle_untold(&core.book());
    info!(
        "flow-link {} up as {} (laptop), list {}",
        crate::VERSION,
        id,
        core.book().list.list.serial
    );

    let accept = tokio::spawn({
        let core = core.clone();
        async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _)) => {
                        tokio::spawn(serve(core.clone(), stream));
                    }
                    Err(e) => {
                        warn!("the control socket failed: {e}");
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                }
            }
        }
    });
    Ok(LaptopHandle {
        core,
        accept,
        stopped,
        _lock: lock,
    })
}

/// Runs the connector until `shutdown` resolves or a `stop` request arrives.
pub async fn run(dir: Dir, opts: LaptopOptions, shutdown: impl Future<Output = ()>) -> Result<()> {
    let mut handle = start(dir, opts).await?;
    tokio::select! {
        _ = shutdown => {}
        _ = handle.stop_requested() => {}
    }
    handle.stop().await;
    Ok(())
}
