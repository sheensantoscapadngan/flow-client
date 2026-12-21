"""Changing an approved plan (design.md section 25): the person goes back to the drawing board after the change was
planned, or built, and changing the plan stays distinct from discussing the change.

`flow plan --reopen` keeps the approved plan (plan.md, Fable's review of it, and the plan, plan-review and approve
stages) in the task folder's `replan/` and marks the task as replanning: the plan is not approved while it is open,
so the card is back in Planning and nothing builds. The planning conversation then changes plan.md. It ends one of
two ways:

- `flow approve`: the new plan is approved and the run rebuilds what it changed (implement's replan mode). What the
  new plan makes outdated is kept in `replanned.json`: the criteria it changed or removed, and when, so the record
  marks the evidence and decisions about them as out of date instead of dropping them.
- `flow plan --keep`: the approved plan comes back exactly as it was, with its review and approval.

The record itself (decisions, evidence, the conversations) is never removed by either.

Stdlib only.
"""
import json
import os
import shutil
import time
from pathlib import Path

FOLDER = "replan"
HISTORY = "replanned.json"
# The plan's files kept while it is open, and restored by --keep.
FILES = ("plan.md", "plan-review.md")
# The stages whose state belongs to the approved plan.
STAGES = ("plan", "plan-review", "approve")


class ReplanError(Exception):
    pass


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def is_open(state):
    return bool(((state or {}).get("replan") or {}).get("open"))


def open_plan(task_dir, state, why=None):
    """Keeps the approved plan and marks the task as replanning. `state` is the task's state.json, changed in place;
    the caller saves it. Refuses a task with no approved plan (it is still planning) or one already replanning."""
    task_dir = Path(task_dir)
    if is_open(state):
        raise ReplanError("the plan is already open to change; approve the new plan, or keep the old one")
    if not (task_dir / "plan.md").is_file():
        raise ReplanError("there is no plan yet")
    approve = (state.get("stages") or {}).get("approve") or {}
    if approve.get("status") != "done":
        raise ReplanError("the plan is not approved yet, so it is still open to change")
    kept = task_dir / FOLDER
    if kept.exists():
        shutil.rmtree(str(kept))
    kept.mkdir()
    for name in FILES:
        if (task_dir / name).is_file():
            shutil.copy2(str(task_dir / name), str(kept / name))
    stages = state.setdefault("stages", {})
    state["replan"] = {"open": True, "at": now(), "plan": approve.get("plan"),
                       "why": " ".join(str(why).split())[:600] if why else None,
                       "stages": {k: json.loads(json.dumps(stages[k])) for k in STAGES if k in stages},
                       "told": False}
    return state["replan"]


def keep_plan(task_dir, state):
    """Puts the approved plan back as it was: its files, its review and its approval. Returns what was open."""
    task_dir = Path(task_dir)
    if not is_open(state):
        raise ReplanError("the plan is not open to change")
    kept = task_dir / FOLDER
    for name in FILES:
        if (kept / name).is_file():
            os.replace(str(kept / name), str(task_dir / name))
        elif (task_dir / name).exists() and name != "plan.md":
            # The approved plan had no review (plan review off): a review of the new plan goes with it.
            (task_dir / name).unlink()
    stages = state.setdefault("stages", {})
    was = state.pop("replan")
    for k in STAGES:
        if k in (was.get("stages") or {}):
            stages[k] = was["stages"][k]
        else:
            stages.pop(k, None)
    shutil.rmtree(str(kept), ignore_errors=True)
    return was


def criteria(plan):
    """{id: text} of a plan's acceptance criteria (its JSON block, as validate_plan reads it)."""
    out = {}
    for n, c in enumerate((plan or {}).get("acceptance_criteria") or [], 1):
        c = c if isinstance(c, dict) else {"text": str(c)}
        out[str(c.get("id") or "A%d" % n)] = " ".join(str(c.get("text") or "").split())
    return out


def answers(plan):
    """{id: answer} of a plan's open decisions that have one."""
    return {str(q.get("id")): " ".join(str(q.get("answer")).split()) for q in (plan or {}).get("open_decisions") or []
            if isinstance(q, dict) and q.get("id") and q.get("answer") not in (None, "")}


def compare(old, new):
    """What the new plan changed against the approved one: criteria changed, removed and added, by id, and the
    plan's decisions whose answer changed or went."""
    a, b = criteria(old), criteria(new)
    qa, qb = answers(old), answers(new)
    return {"changed": sorted(k for k in a if k in b and a[k] != b[k]),
            "removed": sorted(k for k in a if k not in b),
            "added": sorted(k for k in b if k not in a),
            "decisions": sorted(k for k in qa if qb.get(k) != qa[k])}


def close_plan(task_dir, state, old_plan, new_plan, new_hash):
    """The new plan is approved: what it made outdated joins replanned.json, the kept plan goes, and the task is
    no longer replanning. Returns the entry (None when the plan did not change)."""
    task_dir = Path(task_dir)
    was = state.pop("replan", None) or {}
    shutil.rmtree(str(task_dir / FOLDER), ignore_errors=True)
    if was.get("plan") == new_hash:
        return None
    entry = dict(compare(old_plan, new_plan), at=now(), plan=new_hash, was=was.get("plan"), why=was.get("why"))
    history = read_history(task_dir)
    history.append(entry)
    path = task_dir / HISTORY
    tmp = path.with_name("." + path.name + ".tmp")
    tmp.write_text(json.dumps(history, indent=1) + "\n")
    os.replace(str(tmp), str(path))
    return entry


def read_history(task_dir):
    try:
        data = json.loads((Path(task_dir) / HISTORY).read_text())
    except (OSError, ValueError):
        return []
    return [e for e in data if isinstance(e, dict)] if isinstance(data, list) else []


def kept_plan(task_dir):
    """The approved plan's text while the plan is open, else None."""
    try:
        return (Path(task_dir) / FOLDER / "plan.md").read_text()
    except OSError:
        return None


def _before(at, then):
    """Whether timestamp `at` is earlier than `then` (both ISO-like; the first 19 characters compare)."""
    return bool(at) and bool(then) and str(at)[:19].replace(" ", "T") < str(then)[:19].replace(" ", "T")


def mark_outdated(task_dir, behaviours, decisions, evidence):
    """Marks, in place, what a later plan made outdated: evidence taken before the plan changed or removed a
    criterion it proves is no longer current (`fresh` false, `outdated_by: "plan"`), and a decision recorded about
    such a criterion before then gets `outdated_by: "plan"`. A behaviour whose criterion changed gets `replanned`
    with when. Nothing is removed."""
    history = read_history(task_dir)
    if not history:
        return
    touched = {}
    for e in history:
        for k in (e.get("changed") or []) + (e.get("removed") or []):
            touched[k] = max(touched.get(k, ""), str(e.get("at") or ""))
    if not touched:
        return
    for b in behaviours:
        ids = [b.get("id")] + list(b.get("criteria") or [])
        at = max((touched[i] for i in ids if i in touched), default=None)
        if at and b.get("origin") == "intended":
            b["replanned"] = at
    for ev in evidence:
        at = max((touched[p] for p in ev.get("proves") or [] if p in touched), default=None)
        if at and _before(ev.get("at"), at):
            ev["fresh"] = False
            ev["outdated_by"] = "plan"
    for d in decisions:
        if d.get("source") != "recorded" or d.get("status") == "superseded":
            continue
        at = max((touched[a] for a in d.get("about") or [] if a in touched), default=None)
        if at and _before(d.get("at"), at):
            d["outdated_by"] = "plan"


REPLAN_PROMPT = (
    "The user reopened the approved plan to change it, from the Flow desktop app. {built} Update plan.md for what "
    "they ask, following the plan-task skill's \"Changing an approved plan\" section: keep every part that still "
    "holds exactly as it is (criteria keep their ids and words, so what already proves them still counts), change "
    "only what this changes, give anything new a new id, and say under `## Plan changes` what changed and why. Do "
    "not edit code: flow rebuilds what the new plan changes once the user approves it. The approved plan is kept at "
    "{kept}. If their message only says they want to change the plan, without what, answer from plan.md alone, "
    "without reading code: two or three short lines on what the plan does now, then ask what should change. When the "
    "change is settled and plan.md has no open decisions, tell them to click Done changing, at the top of the chat: "
    "flow then checks the new plan and rebuilds only what it changes (Cancel there puts the old plan back). Their "
    "message follows.")


def prompt(task_dir, built):
    """What the planning conversation is told on the first turn after the plan was reopened."""
    return REPLAN_PROMPT.format(
        built="The change is already built from it: the code is in the worktree, deviations.md says where it "
              "differs from the plan, and test-record.json what was tested." if built
        else "Nothing is built from it yet.",
        kept=Path(task_dir) / FOLDER / "plan.md")


def view(state, plan_hash=None):
    """The replan as `flow status --json` gives it: {open, at, why, changed}, or None. `changed`: plan.md differs from
    the approved plan (by `plan_hash`, the current plan's), so there is a new plan to approve."""
    r = (state or {}).get("replan") or {}
    if not r.get("open"):
        return None
    return {"open": True, "at": r.get("at"), "why": r.get("why"),
            "changed": bool(plan_hash) and plan_hash != r.get("plan")}
