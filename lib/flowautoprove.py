"""Behaviours proven by Flow itself once the code has settled (app/docs/design.md section 18).

A build card's behaviours that are not proven, out of date, or never tested on the code as it is now get one test
pass started by `flow home` itself: `flow test --only <their scenarios>`, or a plain `flow test` when one of them has
no scenario yet (the test pass adds one). It waits for the same settle window as the walkthrough's automatic update
(lib/flowautodoc.py settle_seconds), runs when nothing else runs for the card, the card is built and past planning
(its plan not open to change), not done or merged, and Flow has a way to run tests (a stack, or the project's own
suites). One try per change of the code: a try is remembered with the change it was made for, so a behaviour the pass
could not prove (no way to test it, a step only the person can do, a failure) is never retried in a loop. The
walkthrough's update waits for it: the walkthrough reads the tests.

A step a test pass left for the person that Flow can do itself with its own copy of the app (reset its slot, make an
account: lib/flowscenarios.py self_doable) is not the person's: Flow reruns that scenario by itself and does the step
(the test prompt says so, bin/flow waiting_step_lines), once per change too: the try remembers it (`selfdo`), so
if Flow still cannot, the card asks the person, and does not loop.

What counts as a change is the code only: the stages that change it and the worktrees' commits and edits
(lib/flowautodoc.py last_change without the test pass or the walkthrough's own time). What the try's own test pass
left in the worktrees, up to when it finished, belongs to the try.
"""
import json
import os
import re
import time
from pathlib import Path

import flowautodoc
import flowscenarios

TRIED = ".prove-auto.json"
# The stages that change the code (a test pass and the walkthrough do not).
CODE = re.compile(r"^(implement|autofix|fix|discuss|followup)")
# A result that says Flow tried on this code and a rerun would not help by itself.
TRIED_RESULTS = ("untestable", "needs-you")
# In the environment of the test pass Flow starts by itself here (lib/flowapi.py prove_later): bin/flow's run_test then
# leaves out every test whose replay broke, a plain pass too (bin/flow AUTO_TEST_ENV).
AUTO_ENV = "FLOW_AUTO_TEST"
# Before the flow command holds the card's lock, the try started counts as testing for this long.
STARTING_S = 20


def eligible(status):
    """Whether Flow proves this card's behaviours by itself: a build card, built, past planning (its plan not open to
    change), not done or merged, and with a way to run tests. Cheap: status only."""
    if ((status.get("task") or {}).get("kind") or "build") != "build":
        return False
    if status.get("phase") in flowautodoc.NOT_NOW or (status.get("replan") or {}).get("open"):
        return False
    if status.get("done") or status.get("worktree_gone"):
        return False
    if str((status.get("pr") or {}).get("state") or "").upper() in ("MERGED", "CLOSED"):
        return False
    built = any(isinstance(s, dict) and s.get("name") == "implement" and s.get("status") in ("done", "stale")
                for s in status.get("stages") or [])
    return built and can_test(status)


def can_test(status):
    """Whether a test pass has something to run in: a stack (the card's slot), or the last pass ran (in a slot, or the
    project's own suites). A pass skipped for want of a stack, or a no_stack stop, says there is none."""
    stops = {str(n.get("code")) for n in status.get("needs_you") or [] if isinstance(n, dict)}
    if "no_stack" in stops or "no_stack" in (status.get("dismissed_stops") or []):
        return False
    test = status.get("test") or {}
    if test.get("skipped_code") in ("no_stack", "slot_failed"):
        return False
    slot = status.get("slot")
    if isinstance(slot, dict) and not slot.get("error"):
        return True
    return bool(test.get("suite_only")) or (test.get("status") not in (None, "pending") and not test.get("skipped"))


def self_steps(status):
    """The scenarios of the last test pass, on the code as it is, waiting on a step Flow can do itself."""
    return [str(sc["id"]) for sc in (status.get("test") or {}).get("scenarios") or []
            if flowscenarios.self_doable(sc) and sc.get("id") and sc.get("fresh") is not False]


def targets(status, skip_self=(), only=None):
    """What Flow would test: (behaviours, scenarios, plain). `behaviours` are the ids of the behaviours that count
    (not a facet, not context, not threatened by a review, not dropped) whose evidence leaves them unproven or out of
    date where a test can show it; `scenarios` the scenario ids to rerun for them (never one whose replay broke and
    waits on the person, never one that already ran on this
    code and could not be tested or needs the person, unless the step it waits on is one Flow can do itself and not in
    `skip_self`, the ones it already did for this code); `plain` is True when one has no scenario at all, so the pass
    must add one (a plain `flow test`). `only`: just these scenarios (Flow's own steps), never a plain pass."""
    selfs = set(self_steps(status)) - set(skip_self)
    rec = status.get("record") or {}
    evidence = {e.get("id"): e for e in rec.get("evidence") or [] if isinstance(e, dict)}
    test = status.get("test") or {}
    planned = [s for s in (status.get("plan") or {}).get("scenarios") or [] if isinstance(s, dict) and s.get("id")]
    planned += [s for s in (test.get("added") or {}).get("scenarios") or []
                if isinstance(s, dict) and s.get("id") and s.get("status") == "kept"]
    behaviours, scenarios, plain = [], [], False
    for b in rec.get("behaviours") or []:
        if not isinstance(b, dict) or b.get("shows") or b.get("context") or b.get("origin") == "threatened" \
                or b.get("status") in ("dropped", "proven", "threatened"):
            continue
        ev = [evidence[i] for i in b.get("evidence") or [] if i in evidence]
        tests = [e for e in ev if e.get("kind") == "test" and e.get("scenario")]
        ids = {str(b.get("id"))} | set(b.get("criteria") or [])
        own = [str(s["id"]) for s in planned if str(s["id"]) == b.get("id")
               or ids & {str(p) for p in s.get("proves") or []}]
        # A test whose replay broke waits on the person (design.md section 41): Flow never tests it again by itself,
        # even when the code moved since too; only their Test again does.
        run = [str(e["scenario"]) for e in tests if not e.get("replay_broke") and (
               not e.get("fresh") or (e.get("result") == "unsure" and e.get("raw_result") not in TRIED_RESULTS)
               or str(e["scenario"]) in selfs)]
        ran = {str(e["scenario"]) for e in tests}
        run += [i for i in own if i not in ran]
        if only is not None:
            run = [i for i in run if i in only]
            if not run:
                continue
        if run:
            behaviours.append(str(b["id"]))
            scenarios += [i for i in run if i not in scenarios]
        elif not ev and not own:
            # Nothing shows it at all: the pass adds a scenario for it. One shown only by a code check or CI is the
            # walkthrough's to check again (lib/flowautodoc.py), not a test's.
            behaviours.append(str(b["id"]))
            plain = True
    return behaviours, scenarios, plain


def last_change(status, trees, times=flowautodoc.tree_times):
    """When the code last changed, in epoch seconds: the stages that change it and the worktrees' commits and edits."""
    found = []
    for st in status.get("stages") or []:
        if isinstance(st, dict) and CODE.match(str(st.get("name") or "")) and not st.get("skipped"):
            at = flowautodoc.parse_time(st.get("finished"))
            if at is not None:
                found.append(at)
    for wt in trees:
        if wt and Path(wt).is_dir():
            found += times(wt)
    return max(found) if found else None


def load_tried(task_dir):
    try:
        data = json.loads((Path(task_dir) / TRIED).read_text())
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def save_tried(task_dir, change, pid, behaviours, now=None, doing=(), tried=None):
    """Remembers a try: the change it was made for, its pid and behaviours, and `doing`, the steps Flow does itself in
    it. `selfdo` keeps every such step tried for this code: `tried` is the try before when it covers the same code
    (decide's `tried` state), so no step is done twice."""
    path = Path(task_dir) / TRIED
    tmp = path.with_name(TRIED + ".tmp")
    before = list((tried or {}).get("selfdo") or [])
    tmp.write_text(json.dumps({"change": change, "at": time.time() if now is None else now, "pid": pid,
                               "behaviours": list(behaviours), "doing": list(doing),
                               "selfdo": before + [i for i in doing if i not in before]}) + "\n")
    os.replace(str(tmp), str(path))


def tried_upto(status, tried):
    """The newest change the try covers: the change it was made for, or, once its test pass has finished, anything
    that pass left in the worktrees before it did."""
    change = tried.get("change") or 0
    test = next((s for s in status.get("stages") or [] if isinstance(s, dict) and s.get("name") == "test"), {})
    finished = flowautodoc.parse_time(test.get("finished"))
    if was_auto(status, tried) and finished is not None:
        return max(change, finished)
    return change


def was_auto(status, tried):
    """Whether the card's latest test pass is the one Flow started by itself (it started after the try was made)."""
    if not tried or not tried.get("at"):
        return False
    test = next((s for s in status.get("stages") or [] if isinstance(s, dict) and s.get("name") == "test"), {})
    started = flowautodoc.parse_time(test.get("started"))
    return started is not None and started >= tried["at"] - 2


def is_testing(tried, locks, now, alive):
    """Whether the try's own flow test runs now: its pid holds the card, or it started a moment ago and lives."""
    if not tried or not tried.get("pid") or not alive(tried["pid"]):
        return False
    if any(l.get("pid") == tried["pid"] for l in locks or []):
        return True
    return now - (tried.get("at") or 0) < STARTING_S


def decide(status, locks, last, settle, now, tried, alive=lambda pid: False):
    """What the card shows of Flow proving it by itself, and whether it starts now: {state, settle, changed, due,
    behaviours, scenarios (None for a plain pass), doing}, or None when Flow does not prove this card by itself.
    `doing` are the steps left for the person that Flow does itself instead (in the try it is about to make, or the
    one running): the card does not ask the person for them. `state`:
      testing  Flow's own test pass runs now for the card
      idle     nothing to prove: every behaviour a test can show is proven, or Flow already tried (`tried`)
      tried    a try was made for the code as it is now and left some unproven: not tried again until it changes,
               except for a step left for the person that Flow can do itself and has not yet for this code
      waiting  the code has not been quiet for `settle` seconds yet (until `due`)
      held     quiet long enough, but something else runs for the card: after it
      due      quiet long enough, nothing else runs: start the test pass now
    `locks` are the card's live lock holders ([{lock, pid}]); `tried` is load_tried's record."""
    if not eligible(status):
        return None
    covered = bool(tried) and last is not None and last <= tried_upto(status, tried)
    done_self = set(tried.get("selfdo") or []) if covered else set()
    behaviours, scenarios, plain = targets(status, skip_self=done_self)
    doing = [i for i in self_steps(status) if i not in done_self and i in scenarios]
    view = {"settle": int(settle), "changed": None, "due": None, "behaviours": behaviours,
            "scenarios": None if plain else scenarios, "doing": doing}
    if is_testing(tried, locks, now, alive):
        mine = [b for b in tried.get("behaviours") or [] if isinstance(b, str)]
        return dict(view, state="testing", behaviours=mine or behaviours,
                    doing=[i for i in tried.get("doing") or [] if isinstance(i, str)])
    if last is not None:
        view.update(changed=flowautodoc.iso(last), due=flowautodoc.iso(last + settle))
    if not behaviours:
        return dict(view, state="idle")
    if last is None:
        return dict(view, state="idle")
    if covered:
        if not doing:
            return dict(view, state="tried")
        # Tried for this code, and a step it left for the person is Flow's own: just those, now (the code has
        # already been quiet for the try).
        behaviours, scenarios, _ = targets(status, skip_self=done_self, only=set(doing))
        return dict(view, behaviours=behaviours, scenarios=scenarios, state="held" if locks else "due")
    if now < last + settle:
        return dict(view, state="waiting")
    return dict(view, state="held" if locks else "due")


def without_doing(stops, doing):
    """The card's stops without the steps Flow does itself (`doing`): the test_needs_you stop keeps only the scenarios
    still the person's, and goes when none is."""
    out = []
    for n in stops or []:
        if isinstance(n, dict) and n.get("code") == "test_needs_you":
            left = [i for i in n.get("scenarios") or [] if i not in doing]
            if not left:
                continue
            n = dict(n, scenarios=left, detail=", ".join(left),
                     items=[x for x in n.get("items") or [] if not isinstance(x, dict) or x.get("key") in left])
        out.append(n)
    return out


def command_args(view):
    """What `flow test` is started with for the view: --only the scenarios, or nothing for a plain pass."""
    return [] if view.get("scenarios") is None else ["--only", ",".join(view["scenarios"])]
