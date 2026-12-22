"""A card's record of proof (`test-record.json`, app/docs/design.md section 19, "One record of proof"): every test the
card has, each with the last result a pass had for it, whatever the passes since chose to run.

A test pass writes a report (`test-report.md`: its own words, and a JSON block with the scenarios it ran). That report
is what one pass saw, a contribution. The record is what the card knows: a pass's results are merged into it, scenario
by scenario (merge), and a scenario no pass has a new result for keeps the one it had, with its screenshots and
recordings. Everything that shows the card's tests reads the record, never a pass's report: the Behaviour page, the
walkthrough, the status, a retest's scope.

What a scenario's result rests on is computed here, never left to a pass's judgement: the files of the changed parts
its path went through (covers), and whether a set of changed files reaches it (reached). A scenario with no record of
what it covers is reached by any change to the app's code. A scenario whose code is no longer in the change's diff has
left the change (gone): it stays in the record, off the story.

The commit each result is from is kept by the test step (`scenario_code`, `scenario_diffs`, `scenario_ran` in
state.json, bin/flow), as before.

Stdlib only.
"""
import json
import os
from pathlib import Path

import flowscenarios

RECORD = "test-record.json"
V = 1
# How the report a Flow before 0.5.6 wrote in place of a pass that could not run begins. It held no result.
UNTESTED_REPORT = "# Test report\n\nThe end-to-end pass did not run: "
# Why a scenario left the change, when Flow worked it out from the diff.
GONE_FROM_DIFF = "The code it went through is no longer part of this change."


def _block(path):
    """The last JSON block of a report a pass wrote, or {}."""
    try:
        text = Path(path).read_text(errors="replace")
    except OSError:
        return {}
    if text.startswith(UNTESTED_REPORT):
        return {}
    blocks = flowscenarios.REPORT_BLOCK.findall(text)
    try:
        data = json.loads(blocks[-1]) if blocks else {}
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def read(task_dir):
    """The card's record: {"v", "scenarios": [...], and beside them what the passes recorded for the card as a whole
    (`logins`, `values`, `kept`, `gone`, `has_app`)}. A card from before the record gets one in memory from its last
    report, which held every result then; it is written when the next result lands (write). {} when the card has no
    result of any pass."""
    path = Path(task_dir) / RECORD
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        data = None
    if not isinstance(data, dict) or not isinstance(data.get("scenarios"), list):
        data = {k: v for k, v in _block(Path(task_dir) / "test-report.md").items() if k != "report"}
        if not isinstance(data.get("scenarios"), list):
            return {}
    data["scenarios"] = [flowscenarios.settled(s) for s in data["scenarios"] if isinstance(s, dict) and s.get("id")]
    if not isinstance(data.get("gone"), dict):
        data.pop("gone", None)
    return dict(data, v=V)


def scenarios(task_dir):
    """Every scenario of the card with its last result, in the order the card got them."""
    return read(task_dir).get("scenarios") or []


def write(task_dir, data):
    """Puts the record in place, in one move."""
    path = Path(task_dir) / RECORD
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(dict(data, v=V), indent=1, ensure_ascii=False) + "\n")
    os.replace(str(tmp), str(path))


def update(task_dir, change):
    """Changes the record with `change(data)`, which edits it in place and returns False when it changed nothing (the
    file is then left as it is). Returns the record."""
    data = read(task_dir)
    if change(data) is not False and data.get("scenarios") is not None:
        write(task_dir, data)
    return data


def merge(record, pass_data, ids=None, extras=None, kept=None):
    """The record with one pass's results in it: each scenario the pass has a result for replaces its earlier result
    in place, a new one joins at the end, and every other scenario stays as it was. `ids`: the scenarios this pass ran
    (None: every one its report lists); a result for any other is left out. `extras(old, new)` merges what the passes
    record beside the scenarios (bin/flow merge_test_extras). `kept` ({id: why}): the pass chose which scenarios to
    run again, and these are the ones it did not, each with its reason; None leaves the earlier reasons of the ones
    still not rerun. A scenario the pass says no longer applies (`gone`: [{id, why}], with a reason) is noted as the
    pass's word, unless the pass ran it; whether it counts is worked out when the record is read (gone). Returns
    (record, the ids merged)."""
    record = record if isinstance(record, dict) else {}
    ran = {}
    for sc in pass_data.get("scenarios") or []:
        sid = str(sc.get("id") or "") if isinstance(sc, dict) else ""
        if sid and (ids is None or sid in ids):
            ran[sid] = sc
    merged = list(ran)
    out = [ran.pop(str(sc.get("id")), sc) for sc in record.get("scenarios") or [] if isinstance(sc, dict)]
    out += list(ran.values())
    beside = {k: v for k, v in pass_data.items() if k not in ("scenarios", "report", "kept", "gone", "logins", "values")}
    data = dict({k: v for k, v in record.items() if k not in ("kept", "gone", "logins", "values")}, **beside)
    data["scenarios"] = out
    data.update(extras(record, pass_data) if extras else {})
    still = [{"id": i, "why": w} for i, w in kept.items()] if kept is not None else [
        k for k in record.get("kept") or [] if isinstance(k, dict) and k.get("id") not in merged]
    if still:
        data["kept"] = still
    have = {str(sc.get("id")) for sc in out}
    gone = {i: g for i, g in (record.get("gone") or {}).items() if i not in merged and i in have}
    for g in pass_data.get("gone") or []:
        if isinstance(g, dict) and str(g.get("id") or "") in have and str(g["id"]) not in merged \
                and isinstance(g.get("why"), str) and g["why"].strip():
            gone[str(g["id"])] = {"why": " ".join(g["why"].split())[:300]}
    if gone:
        data["gone"] = gone
    return dict(data, v=V), merged


# ------------------------------------------------------------------------------------------------ what a result rests on

def covers(sc):
    """The files a scenario's result rests on: those of the changed parts its path went through (`parts`, keys
    "<file>::<function>" or "<file>", lib/flowscenarios.py diff_parts), in order. [] when the pass recorded none: it
    then rests on the app's code as a whole."""
    parts = sc.get("parts") if isinstance(sc, dict) else None
    files = [p.split("::", 1)[0].strip() for p in parts or [] if isinstance(p, str)]
    return list(dict.fromkeys(f for f in files if f))


def reaches(files, changed):
    """Whether a change to the files `changed` reaches a result that rests on `files` (covers): one of them changed,
    or, with no record of them, any of the app's code did (docs and the repository's own tests never reach a result).
    `changed` None (git could not say) reaches every result."""
    if changed is None:
        return True
    code = [f for f in changed if not flowscenarios.NOT_CODE.search(f)]
    return bool(set(files) & set(code)) if files else bool(code)


def reached(sc, changed):
    """Whether a change to the files `changed` reaches a scenario (reaches, over what it covers)."""
    return reaches(covers(sc), changed)


def gone(record, sc, in_diff):
    """Why a scenario is no longer part of the change, or None while it is. Worked out where it can be: every file it
    covers has left the change's diff against its base (`in_diff`: the files in the diff now; None when git cannot
    say). A pass may say so itself only where Flow has no record of what the scenario covers, with its reason; never
    while a file it covers is still in the diff. Gone is off the story, never erased: its last result stays in the
    record, and a later change that brings its code back brings it back."""
    files = covers(sc)
    if files:
        return GONE_FROM_DIFF if in_diff is not None and not (set(files) & set(in_diff)) else None
    said = ((record or {}).get("gone") or {}).get(str(sc.get("id")))
    return said.get("why") if isinstance(said, dict) and said.get("why") else None


def narrowed(must, pass_data):
    """The scenarios among `must` (the ones a pass had to run again, worked out from the changes) that its report has
    no result for: it left them out, so nothing was seen of them on this code. A pass may run more than it must,
    never less; one it could not run is reported with why (`untestable`), which is a result."""
    have = {str(sc.get("id")) for sc in pass_data.get("scenarios") or [] if isinstance(sc, dict)}
    return [i for i in must if str(i) not in have]
