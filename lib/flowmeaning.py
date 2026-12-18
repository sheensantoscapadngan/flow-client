"""Read marks by meaning (design.md section 28): whether a row's words, rewritten since the person marked it read, still
mean the same.

A card's behaviours, decisions and How it's built are written by an AI each round, so their words differ a little every
time. The app (shared/readmarks.ts) sends the rows whose words differ from what the person read, as pairs of "what it
said then" and "what it says now" under a key it hashes from both (POST /api/tasks/<task>/read/meaning). Pairs with no
verdict yet wait in the task folder's marks/meaning-todo.json; `flow record --meaning` asks one cheap Claude pass
(skills/same-meaning) about up to BATCH of them at once and keeps each verdict in marks/meaning.json:
{key: {same: true, at}} or {key: {same: false, change: "<a short phrase>", at}}, and {key: {failed: true, at}} when the
pass failed, which the app reads as no verdict (it then says what changed word by word, as before). The same pair is
never asked twice: a verdict is kept for good, a failure for RETRY seconds.

The same cache answers a second question (design.md "Answered once"): whether a walkthrough choice the person answered
in other words (a risk or a point worth raising, kind `choice`) is still the one they answered. The engine pairs them
(lib/flowcarry.py choice_standing) and keys each pair itself (`pair_key`); a verdict may then also say the two are
different items, not a rewording ({same: false, other: true}).

Nothing here starts a pass: the API starts the command (lib/flowapi.py read_meaning), never a status read. Stdlib only.
"""
import hashlib
import json
import os
import re
import tempfile
import time
from pathlib import Path

CACHE = "meaning.json"
TODO = "meaning-todo.json"
RUNNING = "meaning.run"
# A pass is asked about this many pairs at once, and a command runs at most ROUNDS passes.
BATCH = 40
ROUNDS = 3
# A pass that has not finished in this long is taken as gone: the next ask starts another.
STALE_RUN = 15 * 60
# A failed verdict is asked again after this long.
RETRY = 6 * 3600
# The most verdicts kept per card (the oldest go first) and pairs waiting.
MAX_CACHE = 600
MAX_TODO = 200
# One ask: at most this many pairs, each at most this many bytes.
MAX_PAIRS = 60
MAX_PAIR = 9000
KEY = re.compile(r"^[0-9a-f]{8,32}$")
# The words a pair may hold (shared/readmarks.ts MeaningWords): the rest of what a mark keeps (status, proof, the
# code's places, a diagram's hash) is compared by the app as it is, never by meaning.
TEXT = ("words", "before", "after", "answer", "why", "does", "instead")
LISTS = ("rules", "folded")
KINDS = ("behaviour", "decisions", "evidence", "built", "choice")
CHANGE_MAX = 140


class MeaningError(Exception):
    pass


def _read(path, default):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default
    return data if isinstance(data, type(default)) else default


def _write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".meaning-", suffix=".json", dir=str(path.parent))
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
    os.replace(tmp, str(path))


def words(raw):
    """A pair's side as the pass reads it: the text fields as strings (or null), the lists as lists of strings."""
    if not isinstance(raw, dict):
        raise MeaningError("each side of a pair is an object of words")
    out = {}
    for k in TEXT:
        v = raw.get(k)
        if v is not None and not isinstance(v, str):
            raise MeaningError("%s is text" % k)
        if v:
            out[k] = v
    for k in LISTS:
        v = raw.get(k)
        if v is not None and (not isinstance(v, list) or not all(isinstance(x, str) for x in v)):
            raise MeaningError("%s is a list of text" % k)
        if v:
            out[k] = v
    return out


def pairs_of(body):
    """The pairs of an ask ({pairs: [{key, kind?, was, now}]}), checked: [{key, kind, was, now}]."""
    pairs = (body or {}).get("pairs") if isinstance(body, dict) else None
    if not isinstance(pairs, list) or len(pairs) > MAX_PAIRS:
        raise MeaningError("an ask is {pairs: [{key, kind, was, now}]}, at most %d pairs" % MAX_PAIRS)
    out = []
    for p in pairs:
        if not isinstance(p, dict) or not isinstance(p.get("key"), str) or not KEY.match(p["key"]):
            raise MeaningError("each pair has a key of 8 to 32 hex digits")
        if len(json.dumps(p)) > MAX_PAIR:
            raise MeaningError("a pair is %d bytes at most" % MAX_PAIR)
        kind = p.get("kind") if p.get("kind") in KINDS else "behaviour"
        out.append({"key": p["key"], "kind": kind, "was": words(p.get("was")), "now": words(p.get("now"))})
    return out


def pair_key(was, now):
    """The key of a pair the engine asks about itself (a walkthrough choice against its earlier answer): the same words
    always give the same key, so a verdict is found again on every read and the app passes the key on as it is."""
    return hashlib.sha256(json.dumps([was, now], sort_keys=True).encode()).hexdigest()[:32]


def cache(folder):
    """Every verdict kept on the card: {key: {same, change?, failed?, at}}."""
    data = _read(Path(folder) / CACHE, {})
    return {k: v for k, v in data.items() if isinstance(v, dict) and KEY.match(k)}


def usable(v, at=None):
    """Whether a kept verdict answers its pair: any but a failure younger than RETRY."""
    if not isinstance(v, dict):
        return False
    if not v.get("failed"):
        return True
    return (at if at is not None else time.time()) - (v.get("at") or 0) < RETRY


def ask(folder, pairs):
    """Takes an ask's pairs: answers the verdicts kept for them (a recent failure included, so the app stops waiting
    on it), and adds the rest to the pairs waiting. Returns (verdicts by key, keys waiting)."""
    kept = cache(folder)
    now = time.time()
    known = {p["key"]: kept[p["key"]] for p in pairs if usable(kept.get(p["key"]), now)}
    new = [p for p in pairs if p["key"] not in known]
    if new:
        todo = _read(Path(folder) / TODO, {})
        for p in new:
            todo[p["key"]] = {"kind": p["kind"], "was": p["was"], "now": p["now"]}
        for old in list(todo)[:max(0, len(todo) - MAX_TODO)]:
            del todo[old]
        _write(Path(folder) / TODO, todo)
    return known, [p["key"] for p in new]


def waiting(folder):
    """The pairs waiting for a pass, oldest first: [{key, kind, was, now}]."""
    return [dict(v, key=k) for k, v in _read(Path(folder) / TODO, {}).items() if isinstance(v, dict) and KEY.match(k)]


def given(pairs):
    """What the pass reads: each pair by an id it answers with (P1, P2 ...), its kind, and the words then and now."""
    return {"pairs": [{"id": "P%d" % (i + 1), "kind": p["kind"], "then": p["was"], "now": p["now"]}
                      for i, p in enumerate(pairs)]}


def parse(data, pairs):
    """The pass's answer, {verdicts: [{id, same, change?, other?}]}, as {key: verdict} for the pairs it was given. A pair
    it left out, or said differs without saying how, is a failure; one it says is a different item altogether (`other`,
    kind choice only) needs no phrase."""
    if not isinstance(data, dict) or not isinstance(data.get("verdicts"), list):
        raise MeaningError("the pass gave no verdicts")
    ids = {"P%d" % (i + 1): p["key"] for i, p in enumerate(pairs)}
    kinds = {p["key"]: p.get("kind") for p in pairs}
    at = time.time()
    out = {}
    for v in data["verdicts"]:
        if not isinstance(v, dict) or v.get("id") not in ids or not isinstance(v.get("same"), bool):
            continue
        key = ids[v["id"]]
        if v["same"]:
            out[key] = {"same": True, "at": at}
            continue
        change = v.get("change")
        change = re.sub(r"\s+", " ", change).strip().rstrip(".") if isinstance(change, str) else ""
        if v.get("other") is True and kinds.get(key) == "choice":
            out[key] = {"same": False, "other": True, "at": at}
        elif change:
            if len(change) > CHANGE_MAX:
                change = change[:CHANGE_MAX - 1].rstrip() + "…"
            out[key] = {"same": False, "change": change[0].upper() + change[1:], "at": at}
    for key in ids.values():
        out.setdefault(key, {"failed": True, "at": at})
    return out


def failed(pairs):
    at = time.time()
    return {p["key"]: {"failed": True, "at": at} for p in pairs}


def keep(folder, verdicts):
    """Keeps the verdicts and takes their pairs off the waiting list."""
    kept = cache(folder)
    for k, v in verdicts.items():
        kept.pop(k, None)
        kept[k] = v
    for old in list(kept)[:max(0, len(kept) - MAX_CACHE)]:
        del kept[old]
    _write(Path(folder) / CACHE, kept)
    todo = _read(Path(folder) / TODO, {})
    if any(k in todo for k in verdicts):
        _write(Path(folder) / TODO, {k: v for k, v in todo.items() if k not in verdicts})


def running(folder, at=None):
    """Whether a pass is going on the card now: its process is alive and started less than STALE_RUN ago."""
    run = _read(Path(folder) / RUNNING, {})
    pid = run.get("pid")
    if not isinstance(pid, int) or (at if at is not None else time.time()) - (run.get("at") or 0) > STALE_RUN:
        return False
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def started(folder, pid):
    _write(Path(folder) / RUNNING, {"pid": pid, "at": time.time()})


def finished(folder, pid):
    path = Path(folder) / RUNNING
    if _read(path, {}).get("pid") == pid:
        try:
            path.unlink()
        except OSError:
            pass
