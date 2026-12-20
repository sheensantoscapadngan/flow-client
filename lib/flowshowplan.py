"""Which tests show a card's behaviours working, decided once for a whole run (app/docs/design.md section 19).

`flow test --show <ids>` (bin/flow show_scenarios) has one cheap Claude pass (skills/draft-scenario, "Showing
behaviours working") decide, for every row with no test of its own that ran in the app, against every test the card
already has:
  use    a test that is already there shows the row: it is linked to the row, and rerun only when its run is out of date
  check  a test that is already there shows it with one more check: the check is kept on that test, which is rerun
  read   the row is a file's text (a docs page, a message in the code, a log line): Flow reads that file for the quoted
         words, and a reading that finds them is the row's evidence; no app test
  skip   the row is not about the running app (a helper, a pattern, a refactor): no app test; its code reading stands
  new    a new test for the rows on one screen, page or flow: one per group, never one per row
One pass for the run means the drafts see each other and the tests already there, so none repeats another.

Answers are kept in the task folder (show-plan.json): the same question is never asked twice, and a row's read or skip
is reused while its words are the same. The links to tests that were already there are kept there too, and the record
counts them (lib/flowrecord.py build_evidence): a test that already showed a row is its evidence.
"""
import hashlib
import json
import os
import re
from pathlib import Path

import flowscenarios

FILE = "show-plan.json"
HOWS = ("use", "check", "read", "skip", "new")
# What the pass is shown of each test and row, at most.
CLIP = 300
TESTS_MAX = 80
# A file Flow reads for a row's words, at most; and the fewest characters a quote may have to count.
READ_MAX = 2000000
QUOTE_MIN = 4
ASKED_MAX = 20


class PlanError(Exception):
    pass


def _clip(value, n=CLIP):
    return " ".join(str(value).split())[:n] if value is not None else ""


def _norm(text):
    """Words to compare: whitespace collapsed, curly quotes and dashes made plain, case kept."""
    text = str(text or "")
    for a, b in (("‘", "'"), ("’", "'"), ("“", '"'), ("”", '"'), ("–", "-"), ("—", "-"),
                 (" ", " ")):
        text = text.replace(a, b)
    return " ".join(text.split())


def row_key(b):
    """A row's fingerprint: its words. A link, a reading or a skip holds while they are the same."""
    words = [_norm(b.get(k)) for k in ("statement", "after", "where")]
    return hashlib.sha1(json.dumps(words).encode()).hexdigest()[:12]


def load(task_dir):
    try:
        data = json.loads((Path(task_dir) / FILE).read_text())
    except (OSError, ValueError):
        data = {}
    data = data if isinstance(data, dict) else {}
    return {k: data[k] if isinstance(data.get(k), dict) else {} for k in ("asked", "rows", "links")}


def save(task_dir, data):
    # Only the latest answers are worth keeping: the oldest go first.
    asked = data.get("asked") or {}
    if len(asked) > ASKED_MAX:
        data["asked"] = dict(sorted(asked.items(), key=lambda kv: str(kv[1].get("at") or ""))[-ASKED_MAX:])
    path = Path(task_dir) / FILE
    tmp = path.with_name(FILE + ".tmp")
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(str(tmp), str(path))


def row_view(b, rows):
    """A row as the pass reads it: its words, where it shows, the screen it is on, and the code that says it."""
    out = {"id": str(b.get("id")), "statement": _clip(b.get("statement"))}
    for k in ("after", "where", "kind"):
        if b.get(k):
            out[k] = _clip(b[k])
    screen = b.get("screen")
    if isinstance(screen, str) and screen.strip():
        on = rows.get(screen) or {}
        out["screen"] = {"id": screen, "what": _clip(on.get("statement") or on.get("where"), 160)}
    code = [c for c in b.get("code") or [] if isinstance(c, str)][:3]
    if code:
        out["code"] = code
    return out


def test_view(sc, added=False):
    """A test the card has, as the pass reads it: what it did and saw, its checks, whether it has screenshots."""
    out = {k: _clip(sc.get(k)) for k in ("id", "name", "via", "did", "expected", "actual", "result")
           if sc.get(k) not in (None, "")}
    if added:
        out["added"] = True
        if isinstance(sc.get("steps"), list):
            out["steps"] = [_clip(x, 160) for x in sc["steps"][:8]]
    checks = [_clip(c.get("what") if isinstance(c, dict) else c, 160) for c in sc.get("checks") or []]
    if [c for c in checks if c]:
        out["checks"] = [c for c in checks if c][:8]
    shots = [p for p in sc.get("screenshots") or [] if isinstance(p, str)]
    if shots:
        out["screenshots"] = len(shots)
    return out


def given(ids, rows, report, added, kind="build"):
    """What the pass reads: the rows to show and every test the card has (the last pass's, then the kept ones)."""
    tests, seen = [], set()
    for sc, mine in [(s, False) for s in report] + [(s, True) for s in added]:
        sid = str((sc or {}).get("id") or "") if isinstance(sc, dict) else ""
        if not sid or sid in seen:
            continue
        seen.add(sid)
        tests.append(test_view(sc, added=mine))
    return {"asks_for": "show", "card_kind": kind, "rows": [row_view(rows[i], rows) for i in ids if i in rows],
            "tests": tests[:TESTS_MAX]}


def key_of(question):
    return hashlib.sha1(json.dumps(question, sort_keys=True).encode()).hexdigest()[:16]


def asked(task_dir, question):
    """The answer kept for this very question, or None."""
    got = load(task_dir)["asked"].get(key_of(question))
    return got.get("answer") if isinstance(got, dict) else None


def remembered(task_dir, ids, rows):
    """The rows answered before with `read` or `skip` whose words are the same: {row id: entry}."""
    kept = load(task_dir)["rows"]
    return {i: dict(kept[i]["entry"], rows=[i]) for i in ids if i in rows and isinstance(kept.get(i), dict)
            and kept[i].get("key") == row_key(rows[i]) and isinstance(kept[i].get("entry"), dict)}


def parse(obj, question):
    """The pass's answer as entries {how, rows, ...}, each row in one entry at most, in the answer's order:
      use    {scenario}                  check  {scenario, what}
      read   {file, quote}               skip   {why}
      new    {scenario: as flowscenarios.parse gives it, proves first naming the entry's rows}
    An entry that names a test the card does not have, or a new test with no steps or checks, is dropped: its rows go
    to the caller's own way of drafting."""
    plan = obj.get("plan") if isinstance(obj, dict) else None
    if not isinstance(plan, list):
        raise PlanError("the answer has no plan")
    rows = [r["id"] for r in question.get("rows") or []]
    tests = {str(t.get("id")) for t in question.get("tests") or []}
    links = {"behaviours": [{"id": r} for r in rows], "criteria": [], "decisions": [], "suite": False}
    taken, out = set(), []
    for e in plan:
        if not isinstance(e, dict) or e.get("how") not in HOWS:
            continue
        mine = [r for r in dict.fromkeys(flowscenarios._ids(e.get("rows"))) if r in rows and r not in taken]
        if not mine:
            continue
        how = e["how"]
        item = {"how": how, "rows": mine}
        if how in ("use", "check"):
            sid = str(e.get("scenario") or "")
            what = _clip(e.get("what"))
            if sid not in tests or (how == "check" and not what):
                continue
            item.update({"scenario": sid, **({"what": what} if how == "check" else {})})
        elif how == "read":
            path, quote = str(e.get("file") or "").strip().strip("`"), _clip(e.get("quote"), 600)
            if not path or len(_norm(quote)) < QUOTE_MIN:
                continue
            # One reading per row: each row's own words.
            item.update({"rows": mine[:1], "file": re.sub(r":\d+(?:-\d+)?$", "", path), "quote": quote})
            mine = mine[:1]
        elif how == "skip":
            item["why"] = _clip(e.get("why"), 200)
        else:
            try:
                drafted = flowscenarios.parse({"scenario": e.get("scenario")}, links)
            except flowscenarios.ScenarioError:
                continue
            if drafted["via"] == "suite":
                drafted["via"] = "ui"
            drafted["proves"] = list(dict.fromkeys(mine + drafted["proves"]))
            item["scenario"] = drafted
        taken.update(mine)
        out.append(item)
    return out


def keep_answer(task_dir, question, answer, rows, at):
    """Keeps the answer to this question, and each row's read or skip under the row's words."""
    data = load(task_dir)
    data["asked"][key_of(question)] = {"at": at, "answer": answer}
    for e in answer:
        if e["how"] in ("read", "skip"):
            for r in e["rows"]:
                if r in rows:
                    data["rows"][r] = {"key": row_key(rows[r]), "entry": {k: v for k, v in e.items() if k != "rows"},
                                       "at": at}
    save(task_dir, data)


def link(task_dir, rows, entries):
    """Links each row of a `use` or `check` entry to its test, under the row's words (`linked` counts them), with when
    the link was made: it names the test its id meant then."""
    data = load(task_dir)
    for e in entries:
        for r in e["rows"]:
            if r in rows:
                data["links"][r] = {"key": row_key(rows[r]), "scenario": e["scenario"], "check": e.get("what"),
                                    "at": flowscenarios.now()}
    save(task_dir, data)


def linked(task_dir, behaviours, report):
    """{scenario id: [row ids]}: the tests a show run found already show a row, while the row's words are the same,
    the test is in the report and its id still means the test it meant when the link was made (lib/flowscenarios.py
    link_holds; a link from before links kept their time holds only when the row's words are about that test); one
    linked by a check counts once a run of it reported that check. Reads files only."""
    links = load(task_dir)["links"]
    if not links:
        return {}
    reg = flowscenarios.registry(task_dir)
    kept_checks = flowscenarios.kept(task_dir)[1]
    by_id = {str(b.get("id")): b for b in behaviours if isinstance(b, dict)}
    ran = {str(s.get("id")): s for s in report if isinstance(s, dict)}
    out = {}
    for bid, ln in links.items():
        b, sc = by_id.get(bid), ran.get(str((ln or {}).get("scenario")))
        if not b or not sc or ln.get("key") != row_key(b):
            continue
        if not flowscenarios.holding(reg, [sc["id"]], ln.get("at"), b.get("statement"), report, unknown=True):
            continue
        if ln.get("check") and not _check_ran(kept_checks, sc, ln["check"]):
            continue
        out.setdefault(str(sc["id"]), []).append(bid)
    return out


def _check_ran(kept_checks, scenario, words):
    """Whether a run of `scenario` reported the check a link was made with (its words): the same rule as everywhere a
    kept check is matched (lib/flowscenarios.py check_reported, by the id the pass copies back), and in the same words
    for a check that was never kept."""
    sid = str(scenario.get("id"))
    mine = [c for c in kept_checks if isinstance(c, dict) and str(c.get("of")) == sid and _norm(c.get("what")) == _norm(words)]
    if mine:
        return any(flowscenarios.check_reported(c, scenario) for c in mine)
    return any(_norm(c.get("what") if isinstance(c, dict) else c) == _norm(words) for c in scenario.get("checks") or [])


def found_in(roots, path, quote):
    """Whether the file at `path` (relative to one of `roots`, the worktrees) holds the quoted words, whitespace and
    quote marks aside: (the worktree, the path in it), or None. A path outside the worktrees is never read."""
    rel = re.sub(r"^(?:\./)+", "", str(path or "").strip())
    want = _norm(quote)
    if not rel or os.path.isabs(rel) or len(want) < QUOTE_MIN:
        return None
    for root in roots:
        try:
            base = Path(root).resolve()
            f = (base / rel).resolve()
            f.relative_to(base)
        except (OSError, ValueError):
            continue
        try:
            if not f.is_file() or f.stat().st_size > READ_MAX:
                continue
            if want in _norm(f.read_text(errors="replace")):
                return str(root), rel
        except OSError:
            continue
    return None


def by_screen(ids, rows):
    """The behaviours in groups of the screen each shows on (the record's `screen`), in the order first met; one on no
    known screen goes with the others from the same file (its first `code` reference: the words of one docs page, the
    messages of one module), and is a group of its own only with neither. `rows` are the record's behaviours by id.
    bin/flow show_scenarios uses it when the one pass that plans a run's tests does not answer."""
    groups, at = [], {}
    for bid in ids:
        b = rows.get(bid) or {}
        screen = b.get("screen")
        code = next((c for c in b.get("code") or [] if isinstance(c, str) and c.strip()), None)
        key = ("screen", screen) if isinstance(screen, str) and screen.strip() else \
            ("file", code.rsplit(":", 1)[0]) if code else None
        if key:
            if key in at:
                groups[at[key]].append(bid)
                continue
            at[key] = len(groups)
        groups.append([bid])
    return groups
