"""What a test saw, in plain words, for a test pass that wrote it in shorthand (design.md section 19, issue 46).

The app shows each test as evidence, one line of what it saw, to a reviewer who has not read the code or the test.
A pass writes that line as `seen`, in plain words (skills/implement-plan). One that wrote only a terse `actual`
("2 fetches over 6 ticks, next run now+1h; all pass"), as every pass before the writing rules' "Lines that stand
alone" did, leaves the reviewer asking what it means.

After a test pass, and after `flow doc` rebuilds the walkthrough, one cheap Claude pass (skills/plain-words, `flow
record --plain`) writes `seen` for each scenario that has none and whose words the writing check flags (its `context`
kind: a formula, test shorthand, a code name, a bare "No output"). At most BATCH scenarios a pass. Each answer is kept
in the task folder's plain-seen.json under a key made from the scenario as the pass reported it, so the same scenario
is never asked about twice; a rerun that reports it differently is asked again. The record (lib/flowrecord.py) takes
the kept words as the test's plain words, and the app leads with them and keeps what the test wrote under Details. A
pass that fails leaves the evidence as the test wrote it.

Nothing here starts a pass: bin/flow runs it in the background after a command, never in a status read. Stdlib only.
"""
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path

import flowwriting

FILE = "plain-seen.json"
# One pass reads at most this many scenarios; the card keeps at most this many answers (the oldest go first).
BATCH = 20
MAX_KEPT = 300
MAX_TEXT = 1200
MAX_SEEN = 400
# The scenario fields an answer is kept per: what the pass reported about it.
FIELDS = ("id", "name", "via", "did", "expected", "actual", "note", "result", "checks")


class PlainError(Exception):
    pass


def _text(value, limit=MAX_TEXT):
    if not isinstance(value, str):
        return ""
    value = " ".join(value.split())
    return value if len(value) <= limit else value[:limit - 3].rstrip() + "..."


def key(sc):
    """What an answer is kept per: the scenario as the pass reported it."""
    return hashlib.sha256(json.dumps({k: sc.get(k) for k in FIELDS}, sort_keys=True, default=str)
                          .encode()).hexdigest()[:16]


def unclear(text):
    """Whether a line leans on context a reader lacks, by the writing check's `context` kind."""
    return bool(text) and any(f["kind"] == "context" for f in flowwriting.lint_plain([text]))


def needs_words(sc):
    """Whether a scenario needs plain words: it has no `seen` of its own, and what it saw (its `actual`, else its
    note) or one of its checks reads as shorthand."""
    if not isinstance(sc, dict) or not sc.get("id") or _text(sc.get("seen")):
        return False
    saw = _text(sc.get("actual")) or _text(sc.get("note"))
    checks = [_text(c.get("what")) for c in sc.get("checks") or [] if isinstance(c, dict)]
    return unclear(saw) or any(unclear(c) for c in checks)


def kept(task_dir):
    try:
        data = json.loads((Path(task_dir) / FILE).read_text())
    except (OSError, ValueError):
        return {}
    found = data.get("seen") if isinstance(data, dict) else None
    return {k: v for k, v in found.items() if isinstance(v, dict) and isinstance(v.get("seen"), str)} \
        if isinstance(found, dict) else {}


def seen_for(task_dir, sc, cache=None):
    """The plain words kept for a scenario as it is reported now, or None."""
    entry = (kept(task_dir) if cache is None else cache).get(key(sc))
    return entry["seen"] if entry else None


def todo(task_dir, scenarios):
    """The scenarios that need plain words and have none kept, at most BATCH."""
    have = kept(task_dir)
    return [sc for sc in scenarios if needs_words(sc) and key(sc) not in have][:BATCH]


def plain_input(scenarios, about=None):
    """The pass's input: each scenario as the test pass wrote it, and what the change is about (`about`: its headline
    or title), so the words can name its subject."""
    out = []
    for sc in scenarios:
        item = {"id": str(sc["id"]), "name": _text(sc.get("name"), 300), "did": _text(sc.get("did")),
                "expected": _text(sc.get("expected")), "actual": _text(sc.get("actual")),
                "note": _text(sc.get("note")), "result": sc.get("result"),
                "checks": [{k: _text(c.get(k), 300) for k in ("what", "result", "actual") if _text(c.get(k), 300)}
                           for c in sc.get("checks") or [] if isinstance(c, dict)]}
        out.append({k: v for k, v in item.items() if v not in (None, "", [])})
    return {"scenarios": out, "change": _text(about, 300) or None}


def parse(obj, given):
    """{scenario id: plain words} from the pass's answer. An entry for a scenario it was not given, an empty one, or
    one that is still shorthand is left out; the rest of the answer still counts."""
    if not isinstance(obj, dict) or not isinstance(obj.get("seen"), list):
        raise PlainError("the answer has no seen list")
    ids = {s["id"] for s in given.get("scenarios") or []}
    out = {}
    for x in obj["seen"]:
        if not isinstance(x, dict) or str(x.get("id")) not in ids or str(x.get("id")) in out:
            continue
        words = _text(x.get("seen"), MAX_SEEN)
        if words and not unclear(words):
            out[str(x["id"])] = words
    return out


def keep(task_dir, found, current):
    """Keeps `found` ({key: plain words}) beside the answers still `current` (the keys of the pass's scenarios now);
    the rest, about scenarios rerun or gone, go. Written whole, so a status read sees the old file or the new one."""
    entries = {k: v for k, v in kept(task_dir).items() if k in current}
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    for k, v in found.items():
        entries[k] = {"seen": v, "at": now}
    if len(entries) > MAX_KEPT:
        entries = dict(sorted(entries.items(), key=lambda kv: str(kv[1].get("at") or ""), reverse=True)[:MAX_KEPT])
    folder = Path(task_dir)
    if not entries and not (folder / FILE).exists():
        return
    fd, tmp = tempfile.mkstemp(dir=str(folder), prefix="." + FILE, suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps({"seen": entries}, indent=1) + "\n")
    os.replace(tmp, str(folder / FILE))
