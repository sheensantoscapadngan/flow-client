"""What each model call used (design.md section 33, "What the work used").

Every run Flow starts is metered as its output goes by (Meter): bin/flow `spawn` (every unattended step, in the
reader of its output) and `run_turn` (every conversation turn). Once the run ends, one line goes (record) to the
card's usage.jsonl and to the work folder's usage.jsonl, the whole machine's (a chat without a card goes there only):

    {"at": "2026-12-20T10:00:00Z", "card": "acme-orders", "label": "test", "role": "testing", "tool": "claude",
     "model": "claude-opus-5-5", "effort": "medium", "input": 1200, "output": 3400, "cache_read": 90000,
     "cache_write": 4000, "tokens": 98600, "cost": 0.41, "seconds": 312.5}

Only counts, never a prompt, an answer or a path. `input` is input not read from a cache; `tokens` is the sum of the
four counts (or the one total a tool gave, when it gave no split); `cost` only when the tool says one. What each tool
reports, and how it is read:
- Claude Code (stream-json): its `result` event's `modelUsage` (per model: inputTokens, outputTokens,
  cacheReadInputTokens, cacheCreationInputTokens, costUSD), else its `usage`, and `total_cost_usd`. These count the
  whole process, so a turn of a process `flow home` keeps running is its result less the turn before's
  (lib/flowsessions.py LiveProcess.last_used, passed as `before`).
- Codex (`exec --json`): `turn.completed`'s `usage` (input_tokens, of which cached_input_tokens were cached;
  output_tokens), the thread's running total, so a resumed thread's run is its total less what the earlier runs of
  that thread recorded (`session`). Without --json (the reviews): the "tokens used" count it prints last, unsplit.
  No cost.
- Gemini CLI (stream-json): the `result` event's `stats` (input_tokens, of which `cached`; output_tokens; else
  total_tokens). No cost.
A line that can't be read is skipped; a run whose output said nothing countable records nothing; nothing here ever
raises into the run it watches. Standard library only.
"""
import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

FILE = "usage.jsonl"
COUNTS = ("input", "output", "cache_read", "cache_write")
# The machine's file keeps this many days once it grows past MAX_BYTES (the Models page reads the last 7).
KEEP_DAYS = 35
MAX_BYTES = 2_000_000
WEEK_S = 7 * 86400
# How the usage view names the Default role: what it covers, in plain words.
DEFAULT_WORDS = "Chats and other work"


def _n(v):
    """A count as the tool gave it, or None when it gave none (never a bool, never below zero)."""
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v < 0:
        return None
    return int(v)


def _cost(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 else None


def _counts(input=None, output=None, cache_read=None, cache_write=None, tokens=None, cost=None):
    """A run's counts, or None when there is no count at all."""
    out = {k: v for k, v in (("input", input), ("output", output), ("cache_read", cache_read),
                             ("cache_write", cache_write)) if v is not None}
    if not out and tokens is None:
        return None
    out["tokens"] = sum(out.values()) if out else tokens
    if cost is not None:
        out["cost"] = cost
    return out


def claude_counts(ev):
    """What a Claude `result` event says the process used so far."""
    if not isinstance(ev, dict):
        return None
    cost = _cost(ev.get("total_cost_usd"))
    models = ev.get("modelUsage")
    if isinstance(models, dict) and any(isinstance(m, dict) for m in models.values()):
        sums = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}
        priced, found = 0.0, False
        for m in models.values():
            if not isinstance(m, dict):
                continue
            for key, field in (("input", "inputTokens"), ("output", "outputTokens"),
                               ("cache_read", "cacheReadInputTokens"), ("cache_write", "cacheCreationInputTokens")):
                v = _n(m.get(field))
                if v is not None:
                    sums[key] += v
                    found = True
            priced += _cost(m.get("costUSD")) or 0.0
        if found:
            return _counts(cost=cost if cost is not None else (priced or None), **sums)
    u = ev.get("usage")
    if isinstance(u, dict):
        got = _counts(input=_n(u.get("input_tokens")), output=_n(u.get("output_tokens")),
                      cache_read=_n(u.get("cache_read_input_tokens")),
                      cache_write=_n(u.get("cache_creation_input_tokens")), cost=cost)
        if got:
            return got
    return None


def codex_counts(usage):
    """Codex's `turn.completed` usage: its input_tokens count the cached ones too."""
    if not isinstance(usage, dict):
        return None
    total_in, cached, out = _n(usage.get("input_tokens")), _n(usage.get("cached_input_tokens")), _n(usage.get("output_tokens"))
    return _counts(input=None if total_in is None else max(0, total_in - (cached or 0)), output=out, cache_read=cached)


def gemini_counts(stats):
    """Gemini's `result` stats: input_tokens count the cached ones (`cached`) too."""
    if not isinstance(stats, dict):
        return None
    total_in, out = _n(stats.get("input_tokens")), _n(stats.get("output_tokens"))
    cached = _n(stats.get("cached")) if _n(stats.get("cached")) is not None else _n(stats.get("cached_tokens"))
    if total_in is None and out is None:
        return _counts(tokens=_n(stats.get("total_tokens")))
    return _counts(input=None if total_in is None else max(0, total_in - (cached or 0)), output=out, cache_read=cached)


def less(now, before):
    """`now` less `before`, count by count; `now` as it is when a count went down (the tool started counting again)."""
    if not now or not before:
        return now
    keys = [k for k in COUNTS + ("tokens", "cost") if k in now]
    if any((now.get(k) or 0) < (before.get(k) or 0) for k in keys):
        return now
    out = {k: now[k] - (before.get(k) or 0) for k in keys}
    if "cost" in out:
        out["cost"] = round(out["cost"], 6)
    return out


CODEX_WORDS = re.compile(r"tokens used\b:?\s*([\d,]*)\s*$", re.I)


class Meter:
    """Reads one run's output, line by line as the tool prints it (`line`), for what the run used (`used`). `before`:
    what the process had used before this run, for a tool that counts a whole process (a live session's turn)."""

    def __init__(self, tool, before=None, clock=time.time, on_end=None):
        self.tool, self.before, self.clock, self.on_end = tool, before, clock, on_end
        self.start = clock()
        self.ended = False
        self.model = None
        self.session = None
        self.counts = None
        self._words_next = False

    def line(self, raw):
        try:
            self._line(raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw))
        except Exception:  # noqa: BLE001 - metering never touches the run
            pass

    def _line(self, text):
        text = text.strip()
        if not text:
            return
        if not text.startswith("{"):
            if self.tool == "codex":
                self._codex_words(text)
            return
        try:
            ev = json.loads(text)
        except ValueError:
            return
        if not isinstance(ev, dict):
            return
        kind = ev.get("type")
        if self.tool == "claude":
            if kind == "system" and ev.get("subtype") == "init" and isinstance(ev.get("model"), str):
                self.model = ev["model"]
            elif kind == "result":
                self.counts = claude_counts(ev) or self.counts
        elif self.tool == "codex":
            if kind == "thread.started" and isinstance(ev.get("thread_id"), str):
                self.session = ev["thread_id"]
            elif kind == "turn.completed":
                self.counts = codex_counts(ev.get("usage")) or self.counts
        elif self.tool == "gemini":
            if kind == "init" and isinstance(ev.get("model"), str):
                self.model = ev["model"]
            elif kind == "result":
                self.counts = gemini_counts(ev.get("stats")) or self.counts

    def end(self):
        """The run's output has ended: `on_end(meter)` runs once (bin/flow records the run there); never raises."""
        if self.ended:
            return
        self.ended = True
        try:
            if self.on_end is not None:
                self.on_end(self)
        except Exception:  # noqa: BLE001 - metering never touches the run
            pass

    def _codex_words(self, text):
        """Codex without --json ends with "tokens used" and its count, on that line or the next."""
        if self._words_next:
            self._words_next = False
            m = re.fullmatch(r"[\d,]+", text)
            if m:
                self.counts = _counts(tokens=int(text.replace(",", "")))
                return
        m = CODEX_WORDS.search(text)
        if m:
            if m.group(1).replace(",", ""):
                self.counts = _counts(tokens=int(m.group(1).replace(",", "")))
            else:
                self._words_next = True

    def used(self):
        """What this run used, or None when its output said nothing countable."""
        if not self.counts:
            return None
        before = claude_counts(self.before) if self.tool == "claude" and isinstance(self.before, dict) else None
        used = less(self.counts, before)
        return used if used.get("tokens") else None

    def entry(self, label, role, model=None, effort=None, card=None, now=None):
        """The line to record for this run, or None."""
        used = self.used()
        if not used:
            return None
        end = self.clock() if now is None else now
        out = {"at": stamp(end), "card": card, "label": (label or "").split("@", 1)[0], "role": role, "tool": self.tool,
               "model": self.model or model, "effort": effort}
        out.update(used)
        out["seconds"] = round(max(0.0, end - self.start), 1)
        if self.session:
            out["session"] = self.session
        return out


def stamp(t):
    return datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def when(entry):
    try:
        return datetime.strptime(entry["at"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp()
    except (KeyError, TypeError, ValueError):
        return None


def read(path, since=None):
    """The entries of one usage file, oldest first (`since`: only those from then on); a line that can't be read is
    skipped."""
    out = []
    try:
        with open(str(path), encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(e, dict) or not isinstance(e.get("tokens"), (int, float)):
                    continue
                if since is not None and (when(e) or 0) < since:
                    continue
                out.append(e)
    except OSError:
        pass
    return out


def since_session(entries, tool, session):
    """What the earlier runs of one session recorded, summed: a tool that counts a whole session (Codex's thread)."""
    if not session:
        return None
    mine = [e for e in entries if e.get("tool") == tool and e.get("session") == session]
    if not mine:
        return None
    return {k: sum(e.get(k) or 0 for e in mine) for k in COUNTS + ("tokens",)}


def _append(path, line):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(str(path), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(fd, line.encode("utf-8"))
    finally:
        os.close(fd)


def _trim(path, now):
    """Keeps the machine's file to its last KEEP_DAYS once it is past MAX_BYTES."""
    try:
        if os.path.getsize(str(path)) <= MAX_BYTES:
            return
        import fcntl
        with open(str(path) + ".lock", "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            if os.path.getsize(str(path)) <= MAX_BYTES:
                return
            keep = read(path, since=now - KEEP_DAYS * 86400)
            tmp = "%s.%d.tmp" % (path, os.getpid())
            with open(tmp, "w", encoding="utf-8") as f:
                f.writelines(json.dumps(e, sort_keys=True) + "\n" for e in keep)
            os.replace(tmp, str(path))
    except OSError:
        pass


def record(meter, label, role, model=None, effort=None, card_dir=None, machine_dir=None, card=None, now=None):
    """Writes one finished run's line to the card's file and the machine's. Returns the entry, or None when nothing
    was countable or nothing could be written; never raises."""
    try:
        now = meter.clock() if now is None else now
        entry = meter.entry(label, role, model=model, effort=effort, card=card, now=now)
        if entry is None:
            return None
        files = [Path(d) / FILE for d in (card_dir, machine_dir) if d]
        if entry.get("session") and files:
            # A session the tool counts whole: this run's share is what its earlier runs did not record.
            earlier = since_session(read(files[0]), entry["tool"], entry["session"])
            entry.update(less({k: entry[k] for k in COUNTS + ("tokens",) if k in entry}, earlier))
        if not entry.get("tokens"):
            return None
        line = json.dumps(entry, sort_keys=True) + "\n"
        for f in files:
            try:
                _append(f, line)
            except OSError:
                pass
        if machine_dir:
            _trim(Path(machine_dir) / FILE, now)
        return entry
    except Exception:  # noqa: BLE001 - recording never fails a run
        return None


# ------------------------------------------------------------------------------------------------ sums

def total(entries):
    """{tokens, cost, unpriced, runs, seconds}: `cost` sums the runs whose tool said one (None when none did);
    `unpriced`: some runs had no cost, so the cost is short of the whole."""
    priced = [e["cost"] for e in entries if isinstance(e.get("cost"), (int, float))]
    return {"tokens": int(sum(e.get("tokens") or 0 for e in entries)),
            "cost": round(sum(priced), 4) if priced else None,
            "unpriced": len(priced) < len(entries),
            "runs": len(entries),
            "seconds": round(sum(e.get("seconds") or 0 for e in entries), 1)}


def group(entries, key):
    out = {}
    for e in entries:
        out.setdefault(key(e), []).append(e)
    return {k: total(v) for k, v in out.items()}


def by_role(entries):
    return group(entries, lambda e: e.get("role") or "default")


def by_stage(entries):
    return group(entries, lambda e: (e.get("label") or "?").split("@", 1)[0])


def roles_table():
    try:
        import flowrunners
        return [(r["id"], DEFAULT_WORDS if r["id"] == "default" else r["label"]) for r in flowrunners.ROLES]
    except ImportError:
        return [("default", DEFAULT_WORDS)]


def card_view(card_dir):
    """What a card used, for the app's What this card used: each kind of work it did (a role, in the Models page's
    order, with its words), and the whole. A role this Flow doesn't know (recorded by another version) counts as
    Default's."""
    entries = read(Path(card_dir) / FILE)
    table = roles_table()
    known = {rid for rid, _ in table}
    sums = group(entries, lambda e: e.get("role") if e.get("role") in known else "default")
    return {"roles": [dict(sums[rid], id=rid, label=label) for rid, label in table if rid in sums],
            "total": total(entries)}


def week(machine_dir, now=None):
    """What each role used on this machine over the last 7 days, for the Models page."""
    now = time.time() if now is None else now
    return by_role(read(Path(machine_dir) / FILE, since=now - WEEK_S))


# ------------------------------------------------------------------------------------------------ words

def token_words(n):
    """1.2M tokens, 45K tokens, 4.5K tokens, 820 tokens."""
    n = int(n or 0)
    if n < 1000:
        return "%d token%s" % (n, "" if n == 1 else "s")
    v = "%.1fK" % (n / 1e3) if n < 9950 else "%dK" % round(n / 1e3) if n < 999_500 else \
        "%.1fM" % (n / 1e6) if n < 9_950_000 else "%dM" % round(n / 1e6)
    return v.replace(".0K", "K").replace(".0M", "M") + " tokens"


def cost_words(cost, unpriced=False):
    """about $3.40 (at least $3.40, when some runs gave no cost); None when no run gave one."""
    if cost is None:
        return None
    if cost < 0.005:
        # Next to runs without a price, a fraction of a cent says nothing.
        return None if unpriced else "under $0.01"
    return ("at least " if unpriced else "about ") + ("$%d" % round(cost) if cost >= 100 else "$%.2f" % cost)


def words(t):
    """1.2M tokens, about $3.40."""
    c = cost_words(t.get("cost"), t.get("unpriced"))
    return token_words(t.get("tokens")) + (", " + c if c else "")
