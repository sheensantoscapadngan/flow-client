"""What a finding says, where Flow had only a test's result, and whether a later finding restates an earlier one
(design.md section 32).

Failing tests. A failing end-to-end scenario that no confirmed finding explains is a finding of its own (bin/flow
scenario_findings). On its own, it reads as the test saw it: "<id> <name> fails end to end", then "expected X, but Y".
After a test pass, one cheap Claude pass (skills/explain-failure, `flow findings --explain-tests`) reads each such
failure against the code and the change, and writes what a review's finding has: a short title, what goes wrong and
for whom, who it hits, the likely cause in the code (file:line), a fix, and how likely and how bad it is. Each
explanation is kept in the task folder's test-failures.json under a key made from the scenario as the pass reported it
and the code it ran on, so the same failure is never asked about twice. scenario_findings uses the explanation when it
is there, and the test's own words when it is not.

Later findings. Flow's reviews write every finding anew each round, so a later round can restate, in other words, a
finding the person already decided or posted. settled-findings.json keeps each finding the person decided or posted,
with its words as they were then (`remember`). One cheap pass (skills/same-finding, `flow findings --same-as`) says
which later findings make the same point as one of them. Each answer is kept in same-as.json, per later finding and
the earlier ones it was compared with. A later finding that restates one gets `same_as: <the earlier finding's key>`,
and the earlier decision stands for it.

Nothing here starts a pass: bin/flow runs them in the background after a test pass or a round, never in a status read.
Stdlib only.
"""
import hashlib
import json
import os
import re
import tempfile
import time
from pathlib import Path

EXPLAINED = "test-failures.json"
SETTLED = "settled-findings.json"
SAME = "same-as.json"
REACH = ("everyday", "realistic", "contrived")
IMPACT = ("serious", "moderate", "minor")
KINDS = ("judgment", "defect", "cleanup")
# One pass reads at most this many failures, or this many later findings.
BATCH = 12
SAME_BATCH = 40
# The most answers kept per card (the oldest go first).
MAX_EXPLAINED = 200
MAX_SAME = 600
# A failure's words as the pass reads them, and an answer's words as Flow keeps them.
MAX_TEXT = 1200
# The scenario fields an explanation is kept per: what the pass reported about it.
SCENARIO_FIELDS = ("id", "name", "via", "did", "expected", "actual", "note", "result", "checks")
TITLE_TAIL = re.compile(r"\s*\b(?:fails|failed|failing)\s+(?:end[ -]to[ -]end|e2e)\b[.\s]*$", re.I)


class ExplainError(Exception):
    pass


def _hash(obj):
    return hashlib.sha256(json.dumps(obj, sort_keys=True, default=str).encode()).hexdigest()[:16]


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def _read(task_dir, name):
    try:
        data = json.loads((Path(task_dir) / name).read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(task_dir, name, data):
    """Writes the file whole, so a status read beside it sees the old file or the new one, never half of one."""
    folder = Path(task_dir)
    fd, tmp = tempfile.mkstemp(dir=str(folder), prefix="." + name, suffix=".tmp")
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(data, indent=1) + "\n")
    os.replace(tmp, str(folder / name))


def _text(value, limit=MAX_TEXT):
    if not isinstance(value, str):
        return ""
    value = " ".join(value.split())
    return value if len(value) <= limit else value[:limit - 3].rstrip() + "..."


def _newest(entries, most):
    """At most `most` of {key: entry}, the newest by `at`."""
    if len(entries) <= most:
        return entries
    kept = sorted(entries.items(), key=lambda kv: str(kv[1].get("at") or ""), reverse=True)[:most]
    return dict(kept)


# ------------------------------------------------------------------------------------------------ failing tests

def scenario_key(sc, diff):
    """What an explanation is kept per: the scenario as the pass reported it, and the code it ran on."""
    return _hash([{k: sc.get(k) for k in SCENARIO_FIELDS}, diff or ""])


def explained(task_dir):
    """Every explanation kept for the card, by scenario_key."""
    found = _read(task_dir, EXPLAINED).get("explained")
    return {k: v for k, v in found.items() if isinstance(v, dict)} if isinstance(found, dict) else {}


def _added_by(case):
    import flowscenarios
    return flowscenarios.added_by(case)


def failure_input(sc, added=None):
    """One failing scenario as the pass reads it: what the test did, expected and got, its failed checks, its steps
    (the person's own, for a case they added), screenshots and requests."""
    added = added if isinstance(added, dict) else None
    checks = [c for c in sc.get("checks") or [] if isinstance(c, dict)]
    steps = (added or {}).get("steps") or [s.get("name") if isinstance(s, dict) else s for s in sc.get("steps") or []]
    item = {"id": str(sc.get("id")), "name": _text(sc.get("name"), 300), "via": sc.get("via"),
            # A test Flow wrote itself to show a behaviour working is in the same file, but not the person's words.
            "added_by_you": (_added_by(added) == "you") if added else sc.get("added_by") == "you",
            "did": _text(sc.get("did")), "expected": _text(sc.get("expected")), "got": _text(sc.get("actual")),
            "note": _text(sc.get("note")), "steps": [_text(s, 300) for s in steps if isinstance(s, str)][:20],
            "failed_checks": [_text(c.get("what"), 300) for c in checks if c.get("result") == "fail"],
            "file": sc.get("file") if isinstance(sc.get("file"), str) else None,
            "line": sc.get("line") if isinstance(sc.get("line"), int) else None,
            "screenshots": [p for p in sc.get("screenshots") or [] if isinstance(p, str)][:6],
            "requests": [{k: _text(x.get(k), 1500) if isinstance(x.get(k), str) else x.get(k)
                          for k in ("kind", "request", "status", "response")}
                         for x in (sc.get("exchanges") or [])[:3] if isinstance(x, dict)]}
    return {k: v for k, v in item.items() if v not in (None, "", [])}


def explain_input(scenarios, added, change):
    """The pass's input: each failure, and where the change is (`change`: {diff, manifest, intent, task})."""
    added = added or {}
    return {"failures": [failure_input(sc, added.get(str(sc.get("id")))) for sc in scenarios],
            "change": {k: v for k, v in (change or {}).items() if v}}


def clean_title(title, sid=None):
    """A title as a person scans it: no test id in front and no "fails end to end" behind."""
    text = _text(title, 160)
    if sid:
        text = re.sub(r"^\W*%s\b[\s:.\-–—]*" % re.escape(str(sid)), "", text, flags=re.I)
    text = TITLE_TAIL.sub("", text).strip().rstrip(".").strip()
    return text[:1].upper() + text[1:]


def _place(value):
    """A file the pass names, when it is a path in the change's worktree (relative, not leaving it)."""
    if not isinstance(value, str):
        return None
    value = value.strip()
    value = value[2:] if value.startswith("./") else value
    if not value or value.startswith("/") or ".." in Path(value).parts or "\n" in value:
        return None
    return value


def parse_explanations(obj, given):
    """{scenario id: explanation} from the pass's answer. An entry about a failure it was not given, or with no title or
    no account of what goes wrong, is left out; the rest of the answer still counts."""
    if not isinstance(obj, dict) or not isinstance(obj.get("explanations"), list):
        raise ExplainError("the answer has no explanations list")
    ids = {f["id"] for f in given.get("failures") or []}
    out = {}
    for x in obj["explanations"]:
        if not isinstance(x, dict) or str(x.get("id")) not in ids or str(x.get("id")) in out:
            continue
        sid = str(x["id"])
        title, what = clean_title(x.get("title"), sid), _text(x.get("failure_scenario"))
        if not title or not what:
            continue
        e = {"title": title, "failure_scenario": what}
        for k in ("context", "who", "cause", "fix", "reach_why", "impact_why"):
            if _text(x.get(k)):
                e[k] = _text(x.get(k))
        place = _place(x.get("file"))
        if place:
            e["file"] = place
            if isinstance(x.get("line"), int) and not isinstance(x.get("line"), bool) and x["line"] > 0:
                e["line"] = x["line"]
        for k, allowed in (("reach", REACH), ("impact", IMPACT), ("kind", KINDS)):
            if x.get(k) in allowed:
                e[k] = x[k]
        out[sid] = e
    return out


def keep_explanations(task_dir, found, current):
    """Keeps `found` ({scenario_key: explanation}) beside the ones still `current` (the keys of the pass's failures
    now); the rest, about failures that went or code that changed, go."""
    kept = {k: v for k, v in explained(task_dir).items() if k in current}
    for k, v in found.items():
        kept[k] = dict(v, at=_now())
    if kept or (Path(task_dir) / EXPLAINED).exists():
        _write(task_dir, EXPLAINED, {"explained": _newest(kept, MAX_EXPLAINED)})


def as_finding(f, e):
    """A failing scenario's finding (bin/flow scenario_findings) told as a review's finding: the explanation's title,
    what this part of the product does (context), what goes wrong, who it hits, the cause and where, the fix, and how
    likely and how bad. What the test saw stays as
    the evidence; its own title and file stay in review_title and review_file, which its key is made from, so a
    decision made on it before it was explained stays on it. The failure stays `observed` (the test saw it); the
    explanation is the pass's reading, never checked against the code, so `explained` marks it for the app to say so."""
    out = dict(f, title=e["title"], review_title=f.get("review_title") or f.get("title"), review_file=f.get("file"),
               failure_scenario=e["failure_scenario"], explained=True,
               confirmation_evidence="Seen in the running app: %s" % (f.get("failure_scenario") or f.get("problem")))
    if e.get("who"):
        out.update(who=e["who"], trigger=e["who"])
    if e.get("context"):
        out["context"] = e["context"]
    if e.get("fix"):
        out["fix"] = e["fix"]
    if e.get("cause"):
        out["problem"] = e["cause"]
    if e.get("file"):
        out.update(file=e["file"], line=e.get("line"))
    if e.get("kind"):
        out["confirmation_kind"] = e["kind"]
    if e.get("reach"):
        out.update(confirmation_reach=e["reach"], confirmation_reach_why=e.get("reach_why"))
    if e.get("impact"):
        out.update(confirmation_impact=e["impact"], confirmation_impact_why=e.get("impact_why"))
    return out


# ---------------------------------------------------------------------------------------------- later findings

def settled_entry(key, f, decision, source, comment=None, said=None, reason=None, code=None):
    """One finding the person decided or posted, with its words as they are now. `source`: "review" for the review's
    own findings, "round<n>" for a follow-up round's. `said`: the person's own note on the decision; `reason`: why it
    was dropped, as recorded. A later finding that restates it carries both over (carried). `code`: the code at its
    line when it was first kept (lib/flowcarry.py code_at), which the deterministic match rests on; `review` and
    `review_title` say which review raised it, in its own words."""
    where = f.get("file")
    e = {"key": key, "id": f.get("id"), "title": _text(f.get("title"), 300),
         "review": f.get("review") if isinstance(f.get("review"), str) else None,
         "review_title": _text(f.get("review_title"), 300),
         "what": _text(f.get("failure_scenario") or f.get("consequence") or f.get("problem")),
         "fix": _text(f.get("fix"), 600), "file": where if isinstance(where, str) else None,
         "line": f.get("line") if isinstance(f.get("line"), int) else None, "decision": decision, "source": source,
         "comment": _text(comment), "said": _text(said, 500), "reason": _text(reason, 300),
         "code": code if isinstance(code, dict) else None}
    return {k: v for k, v in e.items() if v not in (None, "")}


def carried(entry):
    """What a later finding that restates `entry` (a settled one) shows of the decision that stands for it: the
    decision, where it was made, and the person's note on it or the reason it was dropped."""
    if not isinstance(entry, dict) or not entry.get("decision"):
        return None
    out = {"decision": entry["decision"], "source": entry.get("source"), "said": entry.get("said"),
           "reason": entry.get("reason")}
    return {k: v for k, v in out.items() if v}


def settled(task_dir):
    """Every finding kept as decided or posted on the card."""
    found = _read(task_dir, SETTLED).get("findings")
    return [e for e in found if isinstance(e, dict) and isinstance(e.get("key"), str)] if isinstance(found, list) else []


def remember(task_dir, live, considered):
    """Keeps the findings decided or posted now (`live`, settled_entry each) in settled-findings.json, beside the
    earlier ones Flow no longer shows. One of `considered` (the findings Flow looked at now) that is not in `live` was
    taken back, and goes. Returns every kept one."""
    by = {e["key"]: e for e in settled(task_dir)}
    changed = False
    live_keys = {e["key"] for e in live}
    for k in [k for k in by if k in considered and k not in live_keys]:
        del by[k]
        changed = True
    for e in live:
        old = by.get(e["key"])
        new = dict(e, at=(old or {}).get("at") or _now())
        # The code it was decided on stays what it was then, so a later match knows when the code there changed.
        if old and isinstance(old.get("code"), dict):
            new["code"] = old["code"]
        if old != new:
            by[e["key"]] = new
            changed = True
    if changed:
        _write(task_dir, SETTLED, {"findings": list(by.values())})
    return list(by.values())


def same_input(later, earlier):
    """The pass's input. `later`: {key: (finding, [earlier keys it may restate])}; `earlier`: settled entries."""
    used = {k for _, keys in later.values() for k in keys}
    shown = lambda f: {k: v for k, v in {
        "title": _text(f.get("title"), 300), "what": _text(f.get("failure_scenario") or f.get("consequence")
                                                           or f.get("problem") or f.get("what")),
        "fix": _text(f.get("fix"), 600),
        "where": "%s:%s" % (f["file"], f["line"]) if f.get("file") and f.get("line") else f.get("file")}.items() if v}
    return {"earlier": [dict(shown(e), key=e["key"], decision=e.get("decision"),
                             **({"comment": e["comment"]} if e.get("comment") else {}))
                        for e in earlier if e["key"] in used],
            "later": [dict(shown(f), key=k, compare_with=keys) for k, (f, keys) in later.items()]}


def _against(keys):
    return _hash(sorted(keys))


def unchecked(task_dir, later):
    """The later findings with no answer yet for the earlier ones they are compared with now."""
    cache = _read(task_dir, SAME).get("checked") or {}
    return {k: v for k, v in later.items()
            if not isinstance(cache.get(k), dict) or cache[k].get("against") != _against(v[1])}


def parse_matches(obj, given):
    """{later key: earlier key or None} from the pass's answer. An earlier key the later finding was not compared with
    counts as none; a later finding the answer leaves out stays unanswered, for the next pass."""
    if not isinstance(obj, dict) or not isinstance(obj.get("matches"), list):
        raise ExplainError("the answer has no matches list")
    allowed = {x["key"]: set(x["compare_with"]) for x in given.get("later") or []}
    out = {}
    for m in obj["matches"]:
        if not isinstance(m, dict) or m.get("key") not in allowed or m["key"] in out:
            continue
        same = m.get("same_as")
        out[m["key"]] = same if isinstance(same, str) and same in allowed[m["key"]] else None
    return out


def keep_matches(task_dir, given, found):
    cache = _read(task_dir, SAME).get("checked") or {}
    cache = {k: v for k, v in cache.items() if isinstance(v, dict)}
    compared = {x["key"]: x["compare_with"] for x in given.get("later") or []}
    for k, same in found.items():
        cache[k] = {"against": _against(compared[k]), "same_as": same, "at": _now()}
    _write(task_dir, SAME, {"checked": _newest(cache, MAX_SAME)})


def checked(task_dir):
    """The later findings the same-finding pass has answered, whatever it answered: its verdict stands over the
    deterministic match's (bin/flow restated_by_match)."""
    cache = _read(task_dir, SAME).get("checked") or {}
    return {k for k, v in cache.items() if isinstance(v, dict)}


def same_as(task_dir):
    """{later key: earlier key} for each later finding a pass found restating a finding still kept as decided or
    posted. A later finding the person decided themselves since is their own decision, and is left out."""
    cache = _read(task_dir, SAME).get("checked") or {}
    if not cache:
        return {}
    keys = {e["key"] for e in settled(task_dir)}
    return {k: v["same_as"] for k, v in cache.items()
            if isinstance(v, dict) and v.get("same_as") in keys and k not in keys and v["same_as"] != k}
