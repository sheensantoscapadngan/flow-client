"""Resources: what a step of Flow's work really shares with other work, held for that step only (design.md section 43).

A step declares the resources it uses and in which mode (`wants`, such as {"code": "read", "app": "drive"}) and holds
them for as long as the step runs (phase). Two pieces of work wait on each other only when they want the same resource
in modes that conflict (COMPAT); everything else runs side by side. "The card" is never a resource.

Resources and their modes:
  code              the card's code (its worktree and linked ones): read (needs stable code; shared), write (exclusive)
  app               the card's slot: drive (a test pass, a replay, a UI review), restart (up, reset, repair, setup);
                    any two holders conflict
  profile           a repository's stack profile: read (shared), write (stack-init)
  browser           the machine's shared Chrome: tab (shared), whole (a replay; exclusive)
  conversation:<id> one agent conversation: turn (exclusive)
  post              the card's GitHub writes (exclusive)
  walkthrough       the card's walkthrough page (exclusive)
  merge-check       one merge check (exclusive)
  docker            the machine's Docker storage, in no card's folder (lib/flowstack.py storage_in_use): use (a build, a
                    slot made from its images; shared), clean (what no card owns removed, lib/flowstorage.py; exclusive)
  turn              the machine's room for work that is long and heavy (a build, a review, a round): x, held by a
                    card, not a command, and counted, not exclusive (TURNS): as many cards hold one together as the
                    machine works on at a time (turn_limit), and a card that holds one never waits for another

Every holder writes a claim, `<scope>/.res/holders/<pid>-<seq>.json`, which is also its entry in the card's registry
(who runs what, holding what, started by whom, where, how to stop it), and keeps an exclusive flock on its own
`<pid>-<seq>.lock` for as long as it holds. A claim counts only while that flock is held, so a killed process frees
what it held at once (the kernel drops the flock) and whoever reads its claim next removes it. Lock files are opened
close-on-exec, so an agent never keeps one alive after the command that started it is gone.

A step that has to wait writes a waiting claim (its `wants`, no holds) and takes its turn in order: the person's work
before Flow's own, then first come first served, and nothing ever holds one resource while it waits for another, so
there are no deadlocks. A waiter blocked only by Flow's own work that yields (`yields`) stops that work.

The scope of a resource is the card's own folder, except `profile` (the repository's, profile_scope), `browser` and
`turn` (the machine's, browser_scope and turn_scope), whose claims are mirrored into those folders. The card of a folder is card_of: a round
in the address folder, a check of fixes in its own folder and a follow-up review all claim under their card.

Every command takes resources; nothing takes a named card lock any more. A live `.lock*` file that a process from
before an update still holds is read as a holder of the resources its name stood for (LEGACY), for one release.

Standard library only: bin/flow, the service and the tests import it."""
import contextlib
import errno
import fcntl
import hashlib
import itertools
import json
import os
import re
import signal
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import flowpid  # noqa: E402

RES_ORDER = ("code", "profile", "app", "browser", "conversation", "post", "walkthrough", "merge-check", "docker",
             "turn")
MODES = {"code": ("read", "write"), "profile": ("read", "write"), "app": ("drive", "restart"),
         "browser": ("tab", "whole"), "conversation": ("turn",), "post": ("x",), "walkthrough": ("x",),
         "merge-check": ("x",), "docker": ("use", "clean"), "turn": ("x",)}
# The pairs of modes two holders of the same resource may hold together; any other pair conflicts.
COMPAT = {"code": {("read", "read")}, "profile": {("read", "read")}, "app": set(), "browser": {("tab", "tab")},
          "conversation": set(), "post": set(), "walkthrough": set(), "merge-check": set(),
          "docker": {("use", "use")}, "turn": {("x", "x")}}
# Resources outside the card's own folder, and where their claims are mirrored.
SCOPED = ("code", "profile", "browser", "turn")
# The machine's turns (design.md section 55): no two holders clash (COMPAT), they are counted. As many cards hold one
# together as the machine works on at a time, and the rest wait in line (_turn_blockers).
TURN = "turn"
# How many cards this machine works on at a time, as whoever uses this module says it (bin/flow and the service read
# the machine's settings): a function answering a whole number, or None for no limit. Unset: no limit.
turn_limit = None

# The old named locks, each as the resources it stood for: how a live `.lock*` file from before an update is read.
LEGACY = {"run": {"code": "write", "app": "drive"},
          "discuss": {"code": "write", "conversation:discuss": "turn"},
          "main-chat": {"conversation:discuss": "turn"},
          "doc": {"walkthrough": "x"},
          "comments": {"conversation:comments": "turn"},
          "post": {"post": "x"},
          "address": {"conversation:address": "turn"},
          "address-prepare": {"conversation:address-prepare": "turn"},
          "triage": {"conversation:triage": "turn"},
          "walk": {"conversation:walk": "turn"},
          "ui": {"conversation:ui": "turn", "app": "drive"},
          "unblock": {"app": "restart"},
          "merge-check": {"merge-check": "x"},
          "pr": {"conversation:pr": "turn", "code": "read", "post": "x"},
          "stack-init": {"conversation:stack-init": "turn", "profile": "write"},
          "repair": {"conversation:repair": "turn"},
          "chat": {"conversation:chat": "turn"}}
# Named locks whose name carries an id: thread-<key>, chat-<id>.
LEGACY_PREFIX = {"thread-": "conversation:thread-", "chat-": "conversation:chat-"}

# The commands that hold a conversation with the person in a terminal: stopping one needs its own confirm.
INTERACTIVE = {"address", "discuss", "plan", "walk", "triage", "ui", "stack-init", "chat", "thread"}
RES_DIR = ".res"
HOLDERS = "holders"
REGISTRY_LOCK = "registry.lock"
WAIT_POLL_S = 0.1
_seq = itertools.count(1)
_mine = {}          # claim id -> Claim held by this process
_work = {}          # card folder -> this process's own entry on that card (work)
_mine_lock = threading.RLock()
_claims = set()     # every Claim of this process not yet released, holding or waiting (waiting_now)


class Cancelled(Exception):
    """A wait ended by the caller (its cancel event), never by the resource being busy."""


class Busy(Exception):
    """A resource is held and the caller asked not to wait (wait=False): `blockers` are the entries in the way."""

    def __init__(self, blockers):
        Exception.__init__(self, "held by %d" % len(blockers))
        self.blockers = blockers


# ------------------------------------------------------------------------------------------------ resources

def kind_of(res):
    return res.split(":", 1)[0]


def check_wants(wants):
    """`wants` as {resource: mode}, checked: a known resource kind and one of its modes."""
    out = {}
    for res, mode in (wants or {}).items():
        k = kind_of(res)
        if k not in MODES:
            raise ValueError("unknown resource %r" % res)
        if k == "conversation" and ":" not in res:
            raise ValueError("a conversation needs an id: conversation:<id>")
        mode = mode or MODES[k][0]
        if mode not in MODES[k]:
            raise ValueError("%s has no mode %r" % (res, mode))
        out[res] = mode
    return out


def ordered(wants):
    """The resources of `wants` in RES_ORDER."""
    return sorted(wants, key=lambda r: (RES_ORDER.index(kind_of(r)), r))


def conflict(res_a, mode_a, res_b, mode_b):
    """Whether one holder of res_a in mode_a and another of res_b in mode_b cannot run together (COMPAT)."""
    if res_a != res_b:
        return False
    return (mode_a, mode_b) not in COMPAT[kind_of(res_a)] and (mode_b, mode_a) not in COMPAT[kind_of(res_a)]


def conflicting(have, want):
    """The resources two sets of holds clash on, in RES_ORDER."""
    return [r for r in ordered(want) if r in have and conflict(r, have[r], r, want[r])]


# Within one resource, the mode that covers the other: writing covers reading, the whole browser covers a tab, and
# restarting the app covers driving it.
STRONGER = {"code": "write", "profile": "write", "browser": "whole", "app": "restart"}


def _stronger(res, a, b):
    if a == b:
        return a
    return STRONGER.get(kind_of(res), a)


def what_of(what):
    """What an entry does, as {code, ...}: a running code alone is taken as {"code": it}."""
    return {"code": what} if isinstance(what, str) else dict(what or {})


def legacy_set(name):
    """The resources an old named lock stood for."""
    if name in LEGACY:
        return dict(LEGACY[name])
    for prefix, res in LEGACY_PREFIX.items():
        if name.startswith(prefix):
            return {res + name[len(prefix):]: "turn"}
    return {"conversation:" + name: "turn"}


def lock_file_name(name):
    """The old lock file a named lock was kept in."""
    return ".lock" if name == "run" else ".lock-" + name


def lock_name(file_name):
    """The name of the lock an old lock file kept ("run" for `.lock`)."""
    return "run" if file_name == ".lock" else file_name[len(".lock-"):]


# --------------------------------------------------------------------------------------------- the card

ADDRESS = re.compile(r"^address-(.+?)(@[A-Za-z0-9._-]+)?$")
FIXES = re.compile(r"^fixes-(.+)-[0-9a-f]{7,40}(@[A-Za-z0-9._-]+)?$")
SINCE = re.compile(r"^(review-.+)-since-[0-9a-f]{7,40}(@[A-Za-z0-9._-]+)?$")


def _state(folder):
    try:
        state = json.loads((Path(folder) / "state.json").read_text())
    except (OSError, ValueError):
        return None
    return state if isinstance(state, dict) else None


# A card's helper folders by name, each with what its state says when it is one: a build card for a branch named
# `address-x`, or a review of a branch named `x-since-<sha>`, has the same name and is a card of its own.
HELPERS = ((ADDRESS, lambda s: s.get("kind") == "address"),
           (FIXES, lambda s: s.get("kind") == "fixes"),
           (SINCE, lambda s: s.get("kind") == "review" and bool((s.get("review") or {}).get("since"))))


def _helper(folder):
    """(which helper, the name's match, its state) when `folder` is a card's helper folder, else None. A folder with
    no state yet (a command's first claim comes before it is written) is taken by its name."""
    for n, (pattern, is_one) in enumerate(HELPERS):
        m = pattern.match(folder.name)
        if m:
            state = _state(folder)
            return (n, m, state) if state is None or is_one(state) else None
    return None


def is_helper(folder):
    """Whether a task folder is a card's helper folder (a `flow address` or fixes task, a follow-up round's review),
    with or without its card."""
    return _helper(Path(folder)) is not None


def _same_change(state, other):
    """Whether two task folders' states are of one change: the same branch, in the same repository where both say."""
    return state.get("branch") == other.get("branch") and (
        not state.get("repo") or not other.get("repo") or state["repo"] == other["repo"])


def card_of(folder):
    """The card a task folder's work belongs to: `address-<b>` and `fixes-<b>-<sha>` are the build card `<b>`'s,
    `review-<b>-since-<sha>` the review `review-<b>`'s (when that card is there, for the same branch); any other
    folder is its own."""
    folder = Path(folder)
    found = _helper(folder)
    if found:
        _, m, state = found
        for name in dict.fromkeys((m.group(1) + (m.group(2) or ""), m.group(1))):
            card = folder.with_name(name)
            if not (card / "state.json").exists():
                continue
            other = _state(card)
            if state is None or other is None or _same_change(state, other):
                return card
    return folder


def shown_on(folder):
    """The folder whose card a person sees `folder`'s work on: its card (card_of), and for helper folders left
    without their card, the newest of those of the same change, so a PR is one card however many rounds it had."""
    folder = Path(folder)
    card = card_of(folder)
    found = _helper(folder) if card == folder else None
    return _orphans(folder, found[0])[-1] if found else card


def _orphans(folder, which):
    """`folder` and the other helper folders of its kind for the same change (repository and branch) that have no
    card either, oldest first."""
    state = _state(folder) or {}
    same = (state.get("repo"), state.get("branch"))
    out = [((state.get("created") or ""), folder.name, folder)]
    try:
        names = os.listdir(str(folder.parent))
    except OSError:
        names = []
    for n in names:
        f = folder.parent / n
        if n == folder.name or not HELPERS[which][0].match(n):
            continue
        other = _state(f)
        if other is not None and (other.get("repo"), other.get("branch")) == same and _helper(f) \
                and card_of(f) == f:
            out.append(((other.get("created") or ""), n, f))
    return [f for _, _, f in sorted(out, key=lambda x: x[:2])]


def cards(work_dir):
    """The cards in a work folder, as {the card's folder: its helper folders}: every folder with a state.json is a
    card or belongs to one (shown_on). Everything that lists cards lists these, so a helper folder is never a card."""
    work = Path(work_dir)
    out = {}
    for state_file in sorted(work.glob("*/state.json")) if work.is_dir() else []:
        folder = state_file.parent
        card = shown_on(folder)
        out.setdefault(card, [])
        if card != folder:
            out[card].append(folder)
    return out


def profile_scope(cache_dir, repo):
    """Where a repository's stack profile's claims are kept."""
    return Path(cache_dir) / "res" / ("profile-" + hashlib.sha1(str(repo).encode()).hexdigest()[:16])


def code_scope(cache_dir, worktree):
    """Where a worktree's code claims are kept, so every card working in the same worktree (a build, a review of the
    person's own branch, a check of fixes) takes the code from one place."""
    return Path(cache_dir) / "res" / ("code-" + hashlib.sha1(str(Path(worktree).resolve()).encode()).hexdigest()[:16])


def browser_scope(browser_dir):
    """Where the machine's shared Chrome's claims are kept: beside its profile."""
    return Path(browser_dir)


def turn_scope(cache_dir):
    """Where the machine's turns are kept: one place for every card on it."""
    return Path(cache_dir) / "res" / "turn"


# --------------------------------------------------------------------------------------------- claims

def _holders_dir(scope):
    return Path(scope) / RES_DIR / HOLDERS


def where_now():
    """Where this process runs, for the card: a terminal (its name when the app's terminal set FLOW_TERMINAL, and the
    app it runs in when the terminal says), or the service."""
    try:
        tty = os.isatty(0)
    except (OSError, ValueError):
        tty = False
    if tty or os.environ.get("FLOW_TERMINAL"):
        return {"kind": "terminal", "name": os.environ.get("FLOW_TERMINAL") or None,
                "app": os.environ.get("TERM_PROGRAM") or None}
    return {"kind": "service"}


def _atomic_write(path, data):
    path = Path(path)
    fd, tmp = tempfile.mkstemp(prefix=".tmp-", suffix=".json", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(data, f)
        os.replace(tmp, str(path))
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


@contextlib.contextmanager
def _registry(scopes):
    """The short locks (milliseconds) every look-then-claim takes, one per scope, always in the same order."""
    fds = []
    try:
        for scope in sorted({str(Path(s)) for s in scopes}):
            d = Path(scope) / RES_DIR
            d.mkdir(parents=True, exist_ok=True)
            fd = os.open(str(d / REGISTRY_LOCK), os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o644)
            fds.append(fd)
            fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        for fd in reversed(fds):
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)


def _probe(lock_path):
    """Whether the flock on a claim's lock file is still held (its holder lives). Taking it for a moment when nobody
    holds it is harmless: nobody else waits on these files."""
    try:
        fd = os.open(str(lock_path), os.O_RDWR | os.O_CLOEXEC)
    except OSError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as e:
        return e.errno in (errno.EWOULDBLOCK, errno.EAGAIN, errno.EACCES)
    finally:
        os.close(fd)
    return False


# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
_pid_alive = flowpid.alive


def _remove(path):
    try:
        os.unlink(str(path))
    except OSError:
        pass


def _read_claims(scope, clean=True):
    """The live claims kept in a scope's folder; dead ones (their flock free) are removed on the way."""
    out = []
    d = _holders_dir(scope)
    try:
        names = sorted(os.listdir(str(d)))
    except OSError:
        return out
    for n in names:
        if not n.endswith(".json") or n.startswith(".tmp-"):
            continue
        path = d / n
        try:
            claim = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if not isinstance(claim, dict):
            continue
        alive = _probe(claim.get("lock") or "") if claim.get("lock") else _pid_alive(claim.get("pid"))
        if not alive:
            if clean:
                _remove(path)
                if claim.get("lock") and Path(claim["lock"]).parent == d:
                    _remove(claim["lock"])
            continue
        out.append(claim)
    return out


def _legacy_files(folder):
    """Old `.lock*` files in a folder whose process still runs (left by a Flow from before an update, or written by
    a test standing in for one), as legacy claims."""
    out = []
    folder = Path(folder)
    try:
        names = sorted(n for n in os.listdir(str(folder)) if n == ".lock" or n.startswith(".lock-"))
    except OSError:
        return out
    for n in names:
        try:
            parts = (folder / n).read_text().split()
            pid = int(parts[0])
        except (OSError, ValueError, IndexError):
            continue
        if not _pid_alive(pid):
            continue
        name = lock_name(n)
        out.append({"id": "lock-%s-%d" % (name, pid), "pid": pid, "pgid": None, "legacy": name,
                    "folder": folder.name, "command": parts[1] if len(parts) > 1 else "flow",
                    "holds": legacy_set(name), "wants": legacy_set(name), "waits": None, "by": "you",
                    "what": {"code": running_code(parts[1] if len(parts) > 1 else "next")},
                    "where": {"kind": "unknown"}, "stop": {"how": "signal", "confirm": False}, "yields": False,
                    "created": 0, "file": True})
    return out


def beside(folder, pid, terminal=False):
    """The claim of a process the service runs for the card that takes nothing and is no work of Flow's (Try it's
    command, a chat's agent between two messages): kept beside the registry, so the card never shows it as Flow working,
    and stopped with the rest when the card's work ends (ended). release() it once the process has gone. `terminal`: it
    has a terminal of its own and may be the person's shell by then (a replay's, lib/flowcommands.py), so it is ended as
    closing its terminal does: a shell takes no notice of Ctrl+C or SIGTERM."""
    claim = Claim(_beside(card_of(folder)), folder, {}, {"code": "running.other"}, pid=pid,
                  extra={"beside": True, "terminal": terminal})
    claim._open()
    claim._write()
    return claim


def _beside(card):
    return Path(card) / RES_DIR / "beside"


def ending(folder):
    """The live entry ending the card's work (Mark done, a merge, a delete: ended), or None."""
    return next((c for c in _read_claims(card_of(folder)) if c.get("ending")), None)


def holders(folder, waiting=True):
    """The card's registry: every live entry of the card `folder` belongs to (card_of), its sub-folders' included,
    each with what it holds and, when it waits, what it waits for. Old `.lock*` files of the card's folders count.
    `waiting` off: only the entries that hold something or wait for nothing (a command waiting for one more resource
    still holds what it took before)."""
    card = card_of(folder)
    out = _read_claims(card)
    seen = {(c.get("pid"), c.get("legacy"), c.get("folder")) for c in out}
    for f in [card] + _sub_folders(card):
        for c in _legacy_files(f):
            if (c["pid"], c["legacy"], c["folder"]) not in seen:
                out.append(c)
    if not waiting:
        out = [c for c in out if c.get("waits") is None or c.get("holds")]
    return sorted(out, key=lambda c: (c.get("created") or 0, c.get("id") or ""))


def _sub_folders(card):
    """The folders whose work claims under `card` (card_of), besides itself."""
    card = Path(card)
    try:
        names = os.listdir(str(card.parent))
    except OSError:
        return []
    base, _, repo = card.name.partition("@")
    out = []
    for n in names:
        if n == card.name or not (n.startswith("address-") or n.startswith("fixes-") or n.startswith("review-")):
            continue
        f = card.parent / n
        if f.is_dir() and card_of(f) == card:
            out.append(f)
    return out


def _blocks(other, wants, me):
    """Whether `other`'s claim stands in the way of `me` (a claim being made, wanting `wants`): it holds something
    that clashes, or it waited first for something that clashes and goes before `me`."""
    if other.get("id") == me.get("id") or other.get("intent") and other.get("intent") == me.get("intent"):
        return False
    if other.get("ending"):
        # The card's work is being ended (ended): nothing starts on it until that is over, whatever it wants.
        return True
    if me.get("pid") is not None and other.get("pid") == me.get("pid") and not other.get("reserve"):
        return False
    if other.get("holds"):
        return bool(conflicting(other["holds"], wants))
    if other.get("waits") is not None and other.get("wants"):
        return _before(other, me) and bool(conflicting(other["wants"], wants))
    return False


def _rank(c):
    return (0 if c.get("by", "you") == "you" else 1, c.get("created") or 0, c.get("pid") or 0)


def _before(a, b):
    return _rank(a) < _rank(b)


def limit_now():
    """How many cards this machine works on at a time (turn_limit), or None: no limit. Never below one."""
    try:
        n = turn_limit() if callable(turn_limit) else turn_limit
    except Exception:  # noqa: BLE001 - settings that cannot be read hold no work up
        return None
    if isinstance(n, bool) or not isinstance(n, int):
        return None
    return max(1, n)


ORDER = "order.json"


def _order(scope):
    """The cards the person put first in the machine's line (first_in_line): {card name: when, in ns}."""
    try:
        data = json.loads((Path(scope) / ORDER).read_text())
    except (OSError, ValueError):
        return {}
    return {k: v for k, v in data.items() if isinstance(v, int)} if isinstance(data, dict) else {}


HAD_TURN = "turn-had"


def had_turn(card):
    """Whether work on this card ever held one of the machine's turns: what it asks for now carries on something
    begun (a build that stopped for the person and was answered, a re-check, a round on new commits)."""
    return (Path(card) / RES_DIR / HAD_TURN).exists()


def _note_turn(card, scope=None):
    """A card took one of the machine's turns: it has begun (had_turn), and being put first (first_in_line) is used
    up, so a later wait of the same card is in line as any other. Under the registry's lock on `scope`."""
    try:
        path = Path(card) / RES_DIR / HAD_TURN
        if not path.exists():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("")
        order = _order(scope) if scope is not None else {}
        if Path(card).name in order:
            order.pop(Path(card).name)
            _atomic_write(Path(scope) / ORDER, order)
    except OSError:
        pass  # the card only loses its place before the changes that never started


def _turn_rank(c, order):
    """Where a claim waiting for a turn goes in line: a card the person put first before every other (the last one
    put first before the ones before it); then work begun before work that never started (`resumes`: the card held
    a turn before, so the machine finishes what it started first); then the person's work before Flow's own, and
    first come first served."""
    put = order.get(c.get("card"))
    return (0, -put) if put is not None else (1, 0 if c.get("resumes") else 1) + _rank(c)


def _turns(scope, card, me=None):
    """The machine's turns as `card` meets them: (held, ahead), each a list of (card name, its earliest claim) in the
    order they go. `held`: the other cards that hold a turn now. `ahead`: the other cards waiting for one that go
    before `me`, a claim of `card` (_turn_rank; all of them without `me`). A card with several claims (its
    reservation and its command, a round beside a build) counts once."""
    order = _order(scope)
    mine = _turn_rank(dict(me, card=card), order) if me is not None else None
    held, ahead = {}, {}
    for c in sorted(_read_claims(scope), key=lambda c: (c.get("created") or 0, c.get("id") or "")):
        name = c.get("card")
        if not name or name == card:
            continue
        if TURN in (c.get("holds") or {}):
            held.setdefault(name, c)
        elif TURN in (c.get("wants") or {}) and (c.get("waits") or {}).get("res") == TURN \
                and (mine is None or _turn_rank(c, order) < mine):
            if name not in ahead or _turn_rank(c, order) < _turn_rank(ahead[name], order):
                ahead[name] = c
    ahead = {n: c for n, c in ahead.items() if n not in held}
    return list(held.items()), sorted(ahead.items(), key=lambda x: _turn_rank(x[1], order))


def _turn_blockers(scope, card, me):
    """Who stands in the way of a turn for `card`: nobody while it holds one already (a card's second command never
    waits for the first) or while fewer cards than the machine works on at a time hold one or wait ahead; else those
    cards' claims, the holders first."""
    limit = limit_now()
    if limit is None or scope is None:
        return []
    if any(c.get("card") == card and TURN in (c.get("holds") or {}) for c in _read_claims(scope)):
        return []
    held, ahead = _turns(scope, card, me)
    if len(held) + len(ahead) < limit:
        return []
    return [c for _, c in held] + [c for _, c in ahead]


def turn_free(scope, card):
    """Whether `card` could take one of the machine's turns now (it holds one, or fewer cards than the machine works on
    at a time hold one or wait for one), for a command that would rather not start than wait in place."""
    if scope is None or limit_now() is None:
        return True
    with _registry([scope]):
        return not _turn_blockers(Path(scope), card, None)


def line(scope):
    """The machine's line as anyone may read it: {limit, working: [the cards holding a turn, by name], waiting: [the
    cards waiting for one, in the order they go]}."""
    if scope is None:
        return {"limit": limit_now(), "working": [], "waiting": []}
    held, ahead = _turns(Path(scope), None)
    return {"limit": limit_now(), "working": [n for n, _ in held], "waiting": [n for n, _ in ahead]}


def place_in_line(scope, card, me):
    """Where `card` stands while it waits for a turn: {n: its place in line, from 1; of: how many cards the machine
    works on at a time}."""
    _held, ahead = _turns(Path(scope), card, me)
    return {"n": len(ahead) + 1, "of": limit_now()}


def first_in_line(scope, card):
    """Puts `card` first among the cards waiting for a turn on this machine (Build next): before every other, the
    ones put first before it included. Nothing that works is stopped for it: it takes the next turn that frees. The
    cards no longer waiting are forgotten here. Returns the line (line)."""
    scope = Path(scope)
    with _registry([scope]):
        waiting = {c.get("card") for c in _read_claims(scope)
                   if TURN in (c.get("wants") or {}) and TURN not in (c.get("holds") or {})}
        order = {k: v for k, v in _order(scope).items() if k in waiting and k != card}
        order[card] = time.time_ns()
        scope.mkdir(parents=True, exist_ok=True)
        _atomic_write(scope / ORDER, order)
    return line(scope)


def order_stamp(scope):
    """What changes when the line's order does (first_in_line), for whoever watches the line."""
    try:
        return (Path(scope) / ORDER).stat().st_mtime_ns
    except OSError:
        return 0


def blockers_of(folder, wants, me=None, scopes=None):
    """Who stands in the way of `wants` on the card now (empty: it can start). `me` is the claim being made, when
    there is one (its own earlier waiting claim and its intent's reservation never block it)."""
    wants = check_wants(wants)
    me = me or {"id": None, "pid": None, "by": "you", "created": time.time_ns()}
    found = [c for c in holders(folder) if _blocks(c, wants, me)]
    for kind, scope in (scopes or {}).items():
        if scope is None or not any(kind_of(r) == kind for r in wants):
            continue
        found += [c for c in _read_claims(scope) if _blocks(c, wants, me)
                  and not any(c.get("id") == f.get("id") for f in found)]
    if TURN in wants and (scopes or {}).get(TURN) is not None:
        found += [c for c in _turn_blockers(Path(scopes[TURN]), card_of(folder).name, me)
                  if not any(c.get("id") == f.get("id") for f in found)]
    return found


def conflicts(folder, wants, scopes=None):
    """The entries holding something `wants` clashes with now (empty: it can start)."""
    me = {"id": None, "pid": None, "by": "you", "created": time.time_ns()}
    wants = check_wants(wants)
    return [c for c in blockers_of(folder, wants, me, scopes) if c.get("holds")]


def blocking_res(blocker, wants):
    """The one resource a blocker is in the way on (its holds, or what it waits for)."""
    have = blocker.get("holds") or blocker.get("wants") or {}
    clash = conflicting(have, check_wants(wants))
    if clash:
        return clash[0]
    return ordered(have)[0] if have else None


# --------------------------------------------------------------------------------------------- holding

class Claim:
    """One entry of a card's registry that this process made: it waits, then holds, then is released."""

    def __init__(self, card, folder, wants, what, by="you", yields=False, flow_why=None, label=None,
                 command=None, scopes=None, intent=None, pid=None, reserve=False, extra=None):
        self.card = Path(card)
        self.folder = Path(folder)
        self.wants = check_wants(wants)
        self.scopes = {k: Path(v) for k, v in (scopes or {}).items() if v is not None}
        self.pid = os.getpid() if pid is None else pid
        self.seq = next(_seq)
        self.id = "w-%x%04x" % (self.pid, self.seq) if not reserve else "r-%s" % (intent or self.seq)
        self.lock_path = _holders_dir(self.card) / ("%s.lock" % self._stem())
        self.fd = None
        self.entry = {"id": self.id, "card": self.card.name, "folder": self.folder.name, "what": what_of(what),
                      "holds": {}, "wants": self.wants, "waits": None, "by": by, "flow_why": flow_why,
                      "started": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "created": time.time_ns(),
                      "pid": self.pid, "pgid": _pgid(self.pid), "where": where_now() if not reserve else
                      {"kind": "service"}, "stop": {"how": "signal", "confirm": False}, "yields": bool(yields),
                      "intent": intent if intent is not None else os.environ.get("FLOW_INTENT") or None,
                      "label": label, "command": command, "reserve": bool(reserve),
                      "progress": {"file": "progress/p%d.json" % self.pid}, "lock": str(self.lock_path)}
        with _mine_lock:
            _claims.add(self)
        if not reserve and self.entry["intent"] and self.entry["intent"] == os.environ.get("FLOW_INTENT"):
            # Work carried out for an intent keeps the intent's place in line: when it was asked, and by whom.
            try:
                self.entry["created"] = int(os.environ.get("FLOW_INTENT_AT") or self.entry["created"])
            except ValueError:
                pass
            if os.environ.get("FLOW_BY") in ("you", "flow"):
                self.entry["by"] = os.environ["FLOW_BY"]
        if self.entry["where"].get("kind") == "terminal" and (command or label) in INTERACTIVE:
            # Stopping it ends someone's conversation in their terminal: the app asks first.
            self.entry["stop"]["confirm"] = True
        if extra:
            self.entry.update(extra)
        if TURN in self.wants:
            self.entry["resumes"] = had_turn(self.card)

    def _stem(self):
        return "%d-%d" % (os.getpid(), self.seq)

    def _paths(self):
        """Where this claim is kept: the card's folder, and the scoped resources' folders it wants."""
        return self._paths_for(self.wants)

    def _paths_for(self, wants):
        out = [(self.card, None)]
        for kind, scope in sorted(self.scopes.items()):
            if any(kind_of(r) == kind for r in wants):
                out.append((scope, kind))
        return out

    def _open(self):
        if self.fd is not None:
            return
        self.lock_path.parent.mkdir(parents=True, exist_ok=True)
        self.fd = os.open(str(self.lock_path), os.O_RDWR | os.O_CREAT | os.O_CLOEXEC, 0o644)
        fcntl.flock(self.fd, fcntl.LOCK_EX)

    def _write(self, wants=None):
        for scope, kind in self._paths_for(self.wants if wants is None else wants):
            entry = self.entry
            if kind is not None:
                pick = lambda d: {r: m for r, m in (d or {}).items() if kind_of(r) == kind}
                entry = dict(entry, holds=pick(entry["holds"]), wants=pick(entry["wants"]), mirror=True)
            d = _holders_dir(scope)
            d.mkdir(parents=True, exist_ok=True)
            _atomic_write(d / ("%s.json" % self._stem()), entry)

    def _unwrite(self):
        for scope, _kind in self._paths():
            _remove(_holders_dir(scope) / ("%s.json" % self._stem()))

    def try_take(self, note=True):
        """Takes every wanted resource when nothing stands in the way (all or nothing); else writes this claim as
        waiting (unless `note` is off) and returns the entries in the way."""
        self._open()
        with _registry([s for s, _ in self._paths()]):
            found = blockers_of(self.card, self.wants, self.entry, self.scopes)
            if not found:
                self.entry.update(holds=dict(self.wants), waits=None)
                if TURN in self.wants:
                    _note_turn(self.card, self.scopes.get(TURN))
                self._write()
                with _mine_lock:
                    _mine[self.id] = self
                if self.entry.get("intent") and not self.entry.get("reserve"):
                    _drop_reservations(self.card, self.entry["intent"], self.scopes)
                return []
            if not note:
                return found
            first = found[0]
            waits = self._waits_for(first, self.wants)
            changed = self.entry.get("waits") != waits
            self.entry.update(holds={}, waits=waits)
            if changed or not self._written():
                self._write()
            return found

    def _waits_for(self, first, wants):
        """What this claim waits for behind `first`, the first entry in its way: {res, behind, what, eta_s}, and for a
        turn its place in line and how many the machine works on at a time ({n, of}: place_in_line). Under the
        registry's lock."""
        res = blocking_res(first, wants)
        waits = {"res": res, "behind": first.get("id"), "what": first.get("what") or {},
                 "eta_s": eta_of(self.card, first)}
        if res == TURN and self.scopes.get(TURN) is not None:
            waits.update(place_in_line(self.scopes[TURN], self.card.name, self.entry))
        return waits

    def wait_on(self, waits):
        """Writes this claim as waiting on `waits` ({res, behind, what}): something its request waits for that is not
        one of its resources (lib/flowintent.py Kind held, such as a post waiting for an edit in progress). It holds
        nothing meanwhile and keeps its place in line."""
        self._open()
        with _registry([s for s, _ in self._paths()]):
            changed = self.entry.get("waits") != waits or self.entry.get("holds")
            self.entry.update(holds={}, waits=waits)
            if changed or not self._written():
                self._write()

    def _written(self):
        return (_holders_dir(self.card) / ("%s.json" % self._stem())).exists()

    def update(self, **fields):
        """Changes what the entry says (its `what` as the step moves on, its progress) without touching its holds."""
        self.entry.update(fields)
        if self._written():
            self._write()

    def take(self, wants, what=None, wait=True, on_wait=None, cancel=None, poll=WAIT_POLL_S):
        """Adds `wants` to what this entry holds (all or nothing), waiting its turn as acquire does; what it holds
        already stays held meanwhile. `what` is what the entry says it does from then on."""
        want = check_wants(wants)
        what = what_of(what) if what else None
        held = dict(self.entry["holds"])
        need = dict(held)
        for res, mode in want.items():
            need[res] = mode if res not in held else _stronger(res, held[res], mode)
        if need == held:
            if what:
                self.update(what=what)
            return
        self._open()
        if TURN in need and "resumes" not in self.entry:
            self.entry["resumes"] = had_turn(self.card)
        said, stopped = False, set()
        try:
            while True:
                with _registry([s for s, _ in self._paths_for(need)]):
                    found = blockers_of(self.card, need, self.entry, self.scopes)
                    if not found:
                        self.wants = need
                        self.entry.update(holds=need, wants=need, waits=None, **({"what": what} if what else {}))
                        if TURN in need:
                            _note_turn(self.card, self.scopes.get(TURN))
                        self._write(need)
                        with _mine_lock:
                            _mine[self.id] = self
                        if self.entry.get("intent") and not self.entry.get("reserve"):
                            _drop_reservations(self.card, self.entry["intent"], self.scopes)
                        return
                    if not wait:
                        raise Busy(found)
                    first = found[0]
                    waits = self._waits_for(first, need)
                    if self.entry.get("waits") != waits or self.entry.get("wants") != need:
                        self.entry.update(waits=waits, wants=need, **({"what": what} if what else {}))
                        self._write(need)
                if not said and on_wait is not None:
                    on_wait(first, waits)
                said = True
                if self.entry.get("by") == "you" and all(f.get("yields") and f.get("holds") for f in found):
                    for f in found:
                        if f.get("id") not in stopped:
                            stopped.add(f.get("id"))
                            stop_entry(f)
                if cancel is not None and cancel.wait(poll):
                    raise Cancelled()
                if cancel is None:
                    time.sleep(poll)
        except BaseException:
            self.wants = held
            self.entry.update(waits=None, wants=held)
            self._write(held)
            raise

    def set_holds(self, holds, what=None):
        """Lets go of what this entry holds beyond `holds` (a step ended); never waits."""
        holds = check_wants(holds)
        what = what_of(what) if what else None
        gone = [s for s, _ in self._paths_for(self.entry["holds"]) if s not in [x for x, _ in self._paths_for(holds)]]
        self.wants = holds
        self.entry.update(holds=holds, wants=holds, waits=None, **({"what": what} if what else {}))
        self._write(holds)
        for scope in gone:
            _remove(_holders_dir(scope) / ("%s.json" % self._stem()))

    def release(self):
        with _mine_lock:
            _claims.discard(self)
            _mine.pop(self.id, None)
            if _work.get(str(self.card)) is self:
                _work.pop(str(self.card), None)
        self._unwrite()
        _remove(self.lock_path)
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = None


def waiting_now():
    """Whether this process waits its turn for something now (a claim of its own that says what it waits for, `waits`):
    the card says so from that entry, so its silence meanwhile is no sign that it is stuck."""
    with _mine_lock:
        return any(c.entry.get("waits") and not c.entry.get("reserve") for c in _claims)


def waits_now(besides=()):
    """What this process waits its turn for now, as its entry says it ({res, behind, what, eta_s}), with whether that
    entry is the command's own (work) rather than a step's running beside it in a thread: (waits, own), the command's
    own first; (None, False) when it waits for nothing. `besides`: the labels of work that goes on beside the command
    and never holds it up."""
    with _mine_lock:
        mine = list(_work.values())
        found = [(c.entry.get("waits"), any(c is m for m in mine)) for c in _claims
                 if c.entry.get("waits") and not c.entry.get("reserve") and c.entry.get("label") not in besides]
    return min(found, key=lambda x: not x[1]) if found else (None, False)


def _pgid(pid):
    try:
        return os.getpgid(pid)
    except (OSError, TypeError):
        return None


def _drop_reservations(card, intent, scopes):
    """The service's reservation for an intent, once the process it started holds the resources itself."""
    for scope in [card] + list((scopes or {}).values()):
        d = _holders_dir(scope)
        try:
            names = os.listdir(str(d))
        except OSError:
            continue
        for n in names:
            if not n.endswith(".json"):
                continue
            try:
                c = json.loads((d / n).read_text())
            except (OSError, ValueError):
                continue
            if isinstance(c, dict) and c.get("reserve") and c.get("intent") == intent:
                _remove(d / n)


def eta_of(card, entry):
    """Roughly how many seconds are left of what `entry` does now, from its own progress file (eta_s of its current
    step), or None when it does not say."""
    rel = (entry.get("progress") or {}).get("file")
    folder = Path(card).parent / entry["folder"] if entry.get("folder") else Path(card)
    candidates = [folder / rel] if rel else []
    candidates.append(folder / "progress.json")
    for p in candidates:
        try:
            data = json.loads(p.read_text())
        except (OSError, ValueError):
            continue
        if isinstance(data, dict) and data.get("pid") in (None, entry.get("pid")):
            eta = data.get("estimate_s") if data.get("eta_s") is None else data.get("eta_s")
            if isinstance(eta, (int, float)):
                return max(0, int(eta))
    return None


def acquire(folder, wants, what=None, wait=True, on_wait=None, cancel=None, by="you", yields=False, flow_why=None,
            scopes=None, label=None, command=None, extra=None, poll=WAIT_POLL_S):
    """Takes `wants` for this process and registers it under the card; returns the Claim (release() it). With
    `wait`, waits its turn, calling on_wait(blocker, waits) once when it first has to; without, raises Busy."""
    folder = Path(folder)
    claim = Claim(card_of(folder), folder, wants, what, by=by, yields=yields, flow_why=flow_why, label=label,
                  command=command, scopes=scopes, extra=extra)
    said, stopped = False, set()
    try:
        while True:
            found = claim.try_take(note=wait)
            if not found:
                return claim
            if not wait:
                claim.release()
                raise Busy(found)
            if not said and on_wait is not None:
                on_wait(found[0], claim.entry["waits"])
            said = True
            # The person's work never waits behind Flow's own that yields: that work stops.
            if by == "you" and all(f.get("yields") and f.get("holds") for f in found):
                for f in found:
                    if f.get("id") not in stopped:
                        stopped.add(f.get("id"))
                        stop_entry(f)
            if cancel is not None and cancel.wait(poll):
                raise Cancelled()
            if cancel is None:
                time.sleep(poll)
    except BaseException:
        claim.release()
        raise


@contextlib.contextmanager
def phase(folder, wants, what=None, **kw):
    """Holds `wants` for the block (see acquire); the entry is gone when the block ends, however it ends."""
    claim = acquire(folder, wants, what, **kw)
    try:
        yield claim
    finally:
        claim.release()


STOP_GRACE = 5.0


_alive = flowpid.alive


def _signal(pid, sig, group):
    """`sig` to the process group `pid` leads (its agents with it), else to the process alone."""
    try:
        if group and os.getpgid(pid) == pid:
            os.killpg(pid, sig)
        else:
            os.kill(pid, sig)
    except OSError:
        pass


def stop_pid(pid, grace=STOP_GRACE):
    """The one Stop for every path (a card's entry, a chat's turn, a thread's): Ctrl+C first, so the command stops
    cleanly and its conversation stays resumable; then, for a process still there after `grace` seconds, SIGTERM to
    its group (bin/flow treats it as Ctrl+C); then SIGKILL. The escalation runs in the background, so the caller
    answers at once. False when there was nothing to stop."""
    pid = int(pid)
    if pid == os.getpid() or not _alive(pid):
        return False
    _signal(pid, signal.SIGINT, group=False)

    def escalate():
        for sig in (signal.SIGTERM, signal.SIGKILL):
            deadline = time.time() + grace
            while time.time() < deadline:
                if not _alive(pid):
                    return
                time.sleep(0.1)
            _signal(pid, sig, group=True)

    threading.Thread(target=escalate, name="flow-stop-%d" % pid, daemon=True).start()
    return True


def stop_entry(entry):
    """Stops the process behind an entry (stop_pid)."""
    pid = entry.get("pid")
    if not pid or entry.get("reserve"):
        return False
    return stop_pid(pid)


# How long a command being ended (ended) has after each signal: Ctrl+C (it stops its agents, each given 10 s, and keeps
# how far it got), SIGTERM to its group, SIGKILL.
END_GRACE = (12.0, 8.0, 5.0)
# How long something going up to GitHub may take to finish first. It takes seconds: one that is still at it after this
# is stuck, and is stopped as the rest is.
POST_GRACE = 120.0


class StillRunning(Exception):
    """Work of the card that outlived every signal (ended): `codes`, the running code of each, and its `pids`."""

    def __init__(self, codes, pids=()):
        Exception.__init__(self, "still running: %s" % (", ".join(codes) or "a process"))
        self.codes, self.pids = codes, sorted(pids)


class Inside(Exception):
    """The command ending the card's work was started from that work (a chat's own session), so it would end itself."""


@contextlib.contextmanager
def ended(folder, what, command=None, said=None, note=None, grace=END_GRACE, post_grace=POST_GRACE, poll=WAIT_POLL_S):
    """The card's work ended for the block: the one way Mark done, a merge and a delete stop what runs on a card and know
    it has stopped. Nothing takes a resource of the card from before it looks until the block is over (_blocks), so
    nothing saved, waiting its turn or due starts in between.

    Every process the card's registry names, and the agents it started, is stopped and waited for: Ctrl+C, then SIGTERM,
    then SIGKILL (`grace` seconds after each). One writing to GitHub (`post`) finishes that first, so nothing is left
    half posted. A StillRunning when something outlives all of it: the block never runs under it. Only pids of the
    registry are ever stopped, never a process by its name.

    `said(codes, posting)` gets the running codes of what has not ended yet each time they change (`posting`: only what
    goes up to GitHub is left); `note(folder, pid)` is called before a process is first stopped."""
    card = card_of(folder)
    claim = Claim(card, folder, {}, what, command=command, extra={"ending": True})
    try:
        claim._open()
        with _registry([card]):
            claim._write()
        _end_all(card, claim, said, note, grace, post_grace, poll)
        yield claim
    finally:
        claim.release()


def _end_all(card, claim, said, note, grace, post_grace, poll):
    began, last, work = time.monotonic(), None, {}
    rows, looked = flowpid.table() or {}, time.monotonic()
    above = flowpid.above(os.getpid(), rows)
    while True:
        now = time.monotonic()
        with _registry([card]):
            # Under the registry's lock, which taking `post` needs too: what is seen here without it cannot start
            # posting before it is told to stop.
            # A request to end the card (this one's, or a second click's, which joins the cleanup) is none of its work.
            entries = [c for c in holders(card) + _read_claims(_beside(card)) if not c.get("ending")
                       and c.get("pid") != os.getpid() and not str(c.get("kind")).startswith("done.")]
            if now - looked >= 1.0 or any(int(c["pid"]) not in rows for c in entries):
                rows, looked = flowpid.table() or rows, now
            entries = [c for c in entries if not _another(c, card, rows)]
            # A request still saved holds only its place in line; one being carried out is work, ended by its owner.
            started = [c for c in entries if c.get("reserve") and (c.get("holds") or c.get("waits") is None)]
            posting = {c["id"] for c in entries if "post" in (c.get("holds") or {}) and now - began < post_grace}
            for c in entries:
                if c.get("reserve"):
                    continue
                pid = int(c["pid"])
                if pid in above:
                    raise Inside()
                if pid not in work:
                    # Named by the most precise of what it does now, and of those by the one that holds most ("the
                    # review's test pass", not "the review", nor its page written beside it).
                    codes = [what_of(x.get("what")).get("code") or "running.other" for x in
                             sorted(entries, key=lambda x: -len(x.get("holds") or {}))
                             if int(x["pid"]) == pid and not x.get("beside") and not x.get("reserve")]
                    work[pid] = {"pid": pid, "stage": None, "family": {pid}, "stuck": False,
                                 "first": signal.SIGHUP if any(x.get("terminal") for x in entries if int(x["pid"]) == pid)
                                 else signal.SIGINT,
                                 "folder": card.parent / (c.get("folder") or card.name),
                                 "code": max(codes, key=lambda code: code.count(".")) if codes else None}
                work[pid]["posting"] = False
            for c in entries:
                if c["id"] in posting and not c.get("reserve"):
                    work[int(c["pid"])]["posting"] = True
            listed = {int(c["pid"]) for c in entries if not c.get("reserve")}
            for w in work.values():
                w["posting"] = w["posting"] and w["pid"] in listed
                if w["pid"] in rows:
                    w["family"] |= flowpid.family(w["pid"], rows) - {os.getpid()} - above
                if w["stage"] is None and not w["posting"] and _alive(w["pid"]):
                    if note:
                        note(w["folder"], w["pid"])
                    _signal(w["pid"], w["first"], group=False)
                    w.update(stage=0, at=now)
        left = [w for w in work.values() if any(_alive(p) for p in w["family"])]
        for w in left:
            if w["posting"]:
                continue
            if w["stage"] is None:
                # It ended by itself; what it started has the same time to go.
                w.update(stage=0, at=now)
            elif now - w["at"] >= grace[w["stage"]]:
                if w["stage"] == len(grace) - 1:
                    w["stuck"] = True
                    continue
                w.update(stage=w["stage"] + 1, at=now)
                sig = signal.SIGTERM if w["stage"] == 1 else signal.SIGKILL
                _signal(w["pid"], sig, group=True)
                for p in w["family"] - {w["pid"]}:
                    if _alive(p):
                        _signal(p, sig, group=False)
        slow = [c for c in started if c["id"] not in posting and now - began >= sum(grace)]
        if not left and not started:
            return
        if all(w["stuck"] for w in left) and len(slow) == len(started):
            raise StillRunning(_codes(left, slow), {p for w in left for p in w["family"] if _alive(p)})
        codes = _codes([w for w in left if not w["posting"]], [c for c in started if c["id"] not in posting])
        only_posts = all(w["posting"] for w in left) and all(c["id"] in posting for c in started)
        if said and (codes, only_posts) != last:
            last = (codes, only_posts)
            said(codes, only_posts)
        time.sleep(poll)


def _codes(left, started):
    """The running codes of processes being ended and of requests being carried out, each once; none for one that is no
    work of Flow's (beside)."""
    return list(dict.fromkeys([w["code"] for w in left if w["code"]] + [what_of(c.get("what")).get("code") or "running.other"
                                                           for c in started]))


def _another(c, card, rows):
    """Whether an entry's pid is another process by now: one that started after the entry was written. An old `.lock*`
    file can say so, and a terminal's claim (beside), whose lock what a person's shell left in the background may hold
    longer than the shell lived. Any other claim needs no such look: its lock is only held while its own process lives."""
    if not c.get("file") and not c.get("terminal"):
        return False
    row = rows.get(int(c["pid"]))
    try:
        written = c["created"] / 1e9 if c.get("terminal") else \
            (card.parent / c["folder"] / lock_file_name(c["legacy"])).stat().st_mtime
    except OSError:
        return True
    # `ps` counts whole seconds. One it cannot say is never stopped on a guess.
    return row is None or row[2] is None or time.time() - row[2] > written + 2


def held_by_me():
    with _mine_lock:
        return list(_mine.values())


def release_all():
    """Releases every claim this process holds (at exit; the kernel would free the flocks anyway)."""
    for c in held_by_me():
        c.release()


# --------------------------------------------------------------------------------------------- a command's work

def work(folder, what=None, command=None, label=None, by="you", yields=False, flow_why=None, scopes=None):
    """This process's entry on the card `folder` belongs to: one per process and card, made (holding nothing) the
    first time a step of the command asks for it, and kept until the process ends. Its steps add to and take back
    what it holds (Claim.take, set_holds), so the card's registry shows the command between its steps too."""
    card = card_of(folder)
    with _mine_lock:
        c = _work.get(str(card))
        if c is not None and c.fd is not None:
            if label and not c.entry.get("label"):
                c.update(label=label)
            if scopes:
                c.scopes.update({k: Path(v) for k, v in scopes.items() if v is not None})
            return c
        c = Claim(card, folder, {}, what, by=by, yields=yields, flow_why=flow_why, label=label, command=command,
                  scopes=scopes)
        c._open()
        with _registry([card]):
            c.entry.update(holds={}, waits=None)
            c._write()
        _mine[c.id] = c
        _work[str(card)] = c
        return c


@contextlib.contextmanager
def step(folder, wants, what=None, on_wait=None, cancel=None, own=False, **kw):
    """Holds `wants` for the block, on this process's entry (work): what the entry held before stays held, and is
    all it holds again when the block ends. `own`: as an entry of its own instead (work running beside the command's
    other steps, in a thread of the same process)."""
    if own:
        with phase(folder, wants, what, on_wait=on_wait, cancel=cancel, **kw) as c:
            yield c
        return
    c = work(folder, **kw)
    before, did = dict(c.entry["holds"]), c.entry.get("what")
    c.take(wants, what, on_wait=on_wait, cancel=cancel)
    try:
        yield c
    finally:
        if c.fd is not None:
            c.set_holds(before, did)


def running_code(command):
    try:
        import flowreasons
    except ImportError:
        return "running.other"
    return flowreasons.running_code(command)


def what_command(entry):
    code = (entry.get("what") or {}).get("code") or ""
    return code.split(".")[1] if code.startswith("running.") and "." in code else "flow"


def name_of(entry):
    """The name an entry goes by for older readers (an old lock's name: "run", "doc", "discuss"), or None."""
    return entry.get("label") or entry.get("legacy")


def named(folder, name):
    """The live entry in this folder going by an old lock's name (name_of): {pid, command} (pid as text, as the old
    reader gave it), or None."""
    folder = Path(folder)
    for c in holders(folder, waiting=False):
        if name_of(c) == name and c.get("folder") == folder.name:
            return {"pid": str(c.get("pid")), "command": c.get("command") or what_command(c)}
    return None


def holding(folder, res, modes=None, others=True):
    """The live entries on the card holding `res` (in one of `modes`), other processes' only unless `others` is off."""
    out = []
    for c in holders(folder, waiting=False):
        mode = (c.get("holds") or {}).get(res)
        if mode is None or modes and mode not in modes:
            continue
        if others and c.get("pid") == os.getpid() and not c.get("reserve"):
            continue
        out.append(c)
    return out


def command_of(entry):
    """The command an entry runs, as the card's status names it ("run", "test", "chat")."""
    return entry.get("command") or name_of(entry) or what_command(entry)


def running(folder, commands=None, others=True):
    """The live entries on the card of commands among `commands` (all when None), other processes' only unless
    `others` is off; waiting ones included."""
    out = []
    for c in holders(folder):
        if c.get("reserve") or others and c.get("pid") == os.getpid():
            continue
        if commands is None or command_of(c) in commands:
            out.append(c)
    return out


def lock_holders(folder):
    """Every live holder of a named lock in this folder, as the old readers listed `.lock*` files:
    [{lock: ".lock" | ".lock-<name>", pid, command}], in the order of their names."""
    folder = Path(folder)
    out = []
    for c in holders(folder, waiting=False):
        if name_of(c) and c.get("folder") == folder.name and not c.get("reserve"):
            out.append({"lock": lock_file_name(name_of(c)), "pid": int(c["pid"]),
                        "command": c.get("command") or what_command(c)})
    return sorted(out, key=lambda h: (h["lock"], h["pid"]))


def running_cards(work_dir):
    """The folders in a work folder that something holds now (any folder: a card's sub-folders count too)."""
    found = []
    try:
        names = sorted(os.listdir(str(work_dir)))
    except OSError:
        return found
    for n in names:
        d = Path(work_dir) / n
        if d.is_dir() and (_read_claims(d) or _legacy_files(d)):
            found.append(d)
    return found


import atexit  # noqa: E402
atexit.register(release_all)
