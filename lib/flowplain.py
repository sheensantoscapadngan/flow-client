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


# ---------------------------------------------------------------------------------------------- captions (0.5.0)
#
# The evidence page (lib/flowpage.py) is pictures with captions. Code builds every row; the model is asked only for
# the words a slot lacks, by the id it was given: a case's caption, the page's headline, a broken row's title when no
# finding names it, a changed part's plain name. Each answer is kept under a hash of the slot's input (CAPTIONS), so
# the same input is never asked twice and an input that changed is asked again. The page reads the kept answers; it
# never starts a pass.

CAPTIONS = "captions.json"
SLOTS = ("captions", "problems", "headline", "parts", "groups")
CAPTION_BATCH = 40
MAX_CAPTION = 300


def slot_key(slot, given):
    """The key an answer for one slot is kept under: its input, hashed."""
    return hashlib.sha256(json.dumps([slot, given], sort_keys=True, default=str).encode()).hexdigest()[:16]


def case_input(sc, check):
    """A case's caption input: what must hold, what the test noted, its result, as the pass reported them."""
    cid = "%s/%s" % (sc.get("id"), check.get("id") or "c0")
    item = {"id": cid, "scenario": _text(sc.get("name"), 300), "what": _text(check.get("what"), 300),
            "actual": _text(check.get("actual"), 300) or (_text(sc.get("actual"), 300) if check.get("id") in (None, "c0")
                                                         else ""),
            "result": check.get("result"), "note": _text(sc.get("note"), 300) if check.get("result") == "fail" else ""}
    return {k: v for k, v in item.items() if v not in (None, "")}


def needs_caption(check, sc):
    """Whether a case's caption is the model's to write: it has no `seen` of its own, and it failed (its row says what
    was seen) or what must hold for it reads as shorthand. A scenario with no checks of its own (one case, c0) is said
    by its plain words (needs_words) instead."""
    if _text(check.get("seen")) or check.get("id") in (None, "c0"):
        return False
    return check.get("result") == "fail" or unclear(_text(check.get("what")))


def problem_input(key, members):
    """A broken row's title input: each folded case's caption and what should have held."""
    return {"key": key, "cases": [{"caption": _text(m.get("caption"), 300), "what": _text(m.get("what"), 300)}
                                  for m in members]}


def headline_input(about, captions):
    return {"change": _text(about, 300), "main": [_text(c, 300) for c in captions if _text(c)]}


def part_input(part):
    return {k: part.get(k) for k in ("key", "file", "function") if part.get(k)}


def group_input(members):
    """The fold pass's input for failures the links leave apart: each with its key, caption, what should have held,
    and where the cause is."""
    return {"members": [{k: m.get(k) for k in ("key", "caption", "what", "cause", "fix") if m.get(k)}
                        for m in members]}


def captions(task_dir):
    """What the caption and fold passes answered, per slot: {slot: {input hash: answer}}; {} for none."""
    try:
        data = json.loads((Path(task_dir) / CAPTIONS).read_text())
    except (OSError, ValueError):
        return {}
    return {s: v for s, v in data.items() if s in SLOTS and isinstance(v, dict)} if isinstance(data, dict) else {}


def answer(cache, slot, given):
    """The kept answer for one slot's input, or None (never asked, or asked and left out)."""
    found = (cache or {}).get(slot, {}).get(slot_key(slot, given))
    return found.get("text") if isinstance(found, dict) else None


def parse_captions(obj, asks):
    """{slot: {input hash: text}} from the caption pass's answer, for the slots it was asked (`asks`, as
    caption_asks returns them). Only an id it was given counts, once; only the fields of the slot; an empty or
    shorthand caption is left out. A row, a before or a why in the answer changes nothing: there is nowhere to put it."""
    if not isinstance(obj, dict):
        raise PlainError("the answer is not a JSON object")
    out = {s: {} for s in SLOTS}
    by_id = {s: {str(a["given"].get("id") or a["given"].get("key")): a for a in asks.get(s) or []}
             for s in ("captions", "problems", "parts")}

    def put(slot, ask, text):
        text = _text(text, MAX_CAPTION)
        if text and not unclear(text):
            out[slot].setdefault(slot_key(slot, ask["given"]), text)
    for slot, field, idf in (("captions", "caption", "id"), ("problems", "title", "key"), ("parts", "name", "key")):
        for x in obj.get(slot) if isinstance(obj.get(slot), list) else []:
            if isinstance(x, dict) and str(x.get(idf)) in by_id[slot]:
                put(slot, by_id[slot][str(x[idf])], x.get(field))
    if asks.get("headline") and isinstance(obj.get("headline"), str):
        put("headline", asks["headline"][0], obj["headline"])
    return out


def parse_groups(obj, ask):
    """The fold pass's groups: each a list of member keys it was given, two or more, no key in two groups."""
    if not isinstance(obj, dict) or not isinstance(obj.get("groups"), list):
        raise PlainError("the answer has no groups list")
    given = {m["key"] for m in ask["given"]["members"]}
    used, out = set(), []
    for g in obj["groups"]:
        keys = list(dict.fromkeys(str(k) for k in g)) if isinstance(g, list) else []
        if len(keys) >= 2 and all(k in given and k not in used for k in keys):
            used.update(keys)
            out.append(keys)
    return out


def keep_captions(task_dir, found, asked=None):
    """Keeps the answers (`found`: {slot: {input hash: text or list}}) beside the earlier ones, and marks each slot it
    asked (`asked`: {slot: [input hashes]}) and got no answer for as asked, so it is not asked again for the same
    input. Written whole, so a status read sees the old file or the new one."""
    data = captions(task_dir)
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    for slot in SLOTS:
        entries = dict(data.get(slot) or {})
        for k in (asked or {}).get(slot) or []:
            entries.setdefault(k, {"text": None, "at": now})
        for k, v in (found.get(slot) or {}).items():
            entries[k] = {"text": v, "at": now}
        if len(entries) > MAX_KEPT:
            entries = dict(sorted(entries.items(), key=lambda kv: str(kv[1].get("at") or ""), reverse=True)[:MAX_KEPT])
        data[slot] = entries
    folder = Path(task_dir)
    fd, tmp = tempfile.mkstemp(dir=str(folder), prefix="." + CAPTIONS, suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(data, indent=1) + "\n")
    os.replace(tmp, str(folder / CAPTIONS))
