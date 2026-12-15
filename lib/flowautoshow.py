"""Behaviours only read in the code, shown working in the app by Flow itself (app/docs/design.md section 19).

A row whose only proof is a reading of the code (a code check, a contract, CI) shows the person nothing: "Search
box, placeholder: Search your notes" is a claim until someone sees it in the app. On a card whose app can run (a
build card, built, or a review card whose PR's code Flow may run, either with a stack slot), `flow home` has Flow
show those rows working by itself: one `flow test --show <ids>` for all of them, which writes a test per screen
(bin/flow show_scenarios groups the rows by the screen they show on, so one capture covers the several words on the
same page) and runs them in the app with video and screenshots. The rows then show those like any row shown working.

It follows Flow proving things by itself (lib/flowautoprove.py) in every rule: it waits for the same settle window
once the code last changed (lib/flowautodoc.py settle_seconds), runs only when nothing else runs for the card and
after Flow's own test pass for it (a behaviour not proven goes first), one Flow-started test pass at a time on this
machine, never ahead of what the person asked for (Show it working and Test again waiting in the card's queue go
first), and once per change of the code: the try is remembered (`.show-auto.json`), so a row Flow could not show is
not retried in a loop. Nothing here blocks anything: a click while it runs waits its turn, as it would behind any run.
"""
import json
import os
import time
from pathlib import Path

import flowautodoc
import flowautoprove

TRIED = ".show-auto.json"
# What shows a behaviour in the app: a test that ran, or what the person saw. Proof of any other kind is a reading.
SEEN = ("test", "observation")


def eligible(status):
    """Whether Flow shows this card's code-only rows working by itself: a build card that is built, or a review card
    whose PR's code Flow may run (`run_code`), past planning, not done, merged or closed, with a slot to run its app
    in. Cheap: status only."""
    kind = (status.get("task") or {}).get("kind") or "build"
    if kind not in ("build", "review"):
        return False
    if status.get("phase") in flowautodoc.NOT_NOW or (status.get("replan") or {}).get("open"):
        return False
    if status.get("done") or status.get("worktree_gone"):
        return False
    if str((status.get("pr") or {}).get("state") or "").upper() in ("MERGED", "CLOSED"):
        return False
    slot = status.get("slot")
    if not isinstance(slot, dict) or slot.get("error"):
        return False
    if kind == "review":
        trust = status.get("run_code")
        return not isinstance(trust, dict) or bool(trust.get("allowed"))
    return any(isinstance(s, dict) and s.get("name") == "implement" and s.get("status") in ("done", "stale")
               for s in status.get("stages") or [])


def code_only(b, evidence):
    """Whether a behaviour's only proof is a reading of the code: it counts (not a facet, context or a finding), it is
    proven, and nothing that ran in the app on the code as it is shows it (the app's shared/showit.ts proofKind 'code')."""
    if not isinstance(b, dict) or b.get("shows") or b.get("context") or b.get("origin") == "threatened" \
            or b.get("status") != "proven":
        return False
    ev = [evidence[i] for i in b.get("evidence") or [] if i in evidence]
    return bool(ev) and not any(e.get("kind") in SEEN and e.get("fresh") is not False and e.get("result") == "holds"
                                for e in ev)


def targets(status):
    """The ids of the behaviours only read in the code, in the record's order."""
    rec = status.get("record") or {}
    evidence = {e.get("id"): e for e in rec.get("evidence") or [] if isinstance(e, dict)}
    return [str(b["id"]) for b in rec.get("behaviours") or [] if code_only(b, evidence) and b.get("id")]


def by_screen(ids, rows):
    """The behaviours in groups of the screen each shows on (the record's `screen`), in the order first met; a
    behaviour on no known screen is a group of its own. `rows` are the record's behaviours by id."""
    groups, at = [], {}
    for bid in ids:
        screen = (rows.get(bid) or {}).get("screen")
        if isinstance(screen, str) and screen.strip():
            if screen in at:
                groups[at[screen]].append(bid)
                continue
            at[screen] = len(groups)
        groups.append([bid])
    return groups


def load_tried(task_dir):
    try:
        data = json.loads((Path(task_dir) / TRIED).read_text())
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def save_tried(task_dir, change, pid, behaviours, now=None):
    """Remembers a try: the change it was made for, its pid, and the behaviours it set out to show."""
    path = Path(task_dir) / TRIED
    tmp = path.with_name(TRIED + ".tmp")
    tmp.write_text(json.dumps({"change": change, "at": time.time() if now is None else now, "pid": pid,
                               "behaviours": list(behaviours)}) + "\n")
    os.replace(str(tmp), str(path))


def decide(status, locks, last, settle, now, tried, alive=lambda pid: False, ahead=False):
    """What the card shows of Flow showing its code-only rows working by itself, and whether it starts now:
    {state, settle, changed, due, behaviours}, or None when Flow does not do it on this card. `state`:
      capturing  Flow's own `flow test --show` runs now for the card
      idle       no row is only read in the code
      tried      a try was made for the code as it is now: not tried again until it changes
      waiting    the code has not been quiet for `settle` seconds yet (until `due`)
      held       quiet long enough, but something else runs or goes first (`ahead`: Flow's own test pass, a review
                 of the author's new commits, or what the person asked for in the card's queue)
      due        start it now
    `locks` are the card's live lock holders; `tried` is load_tried's record; `last` is when the code last changed
    (lib/flowautoprove.py last_change)."""
    if not eligible(status):
        return None
    behaviours = targets(status)
    view = {"settle": int(settle), "changed": None, "due": None, "behaviours": behaviours}
    if flowautoprove.is_testing(tried, locks, now, alive):
        mine = [b for b in tried.get("behaviours") or [] if isinstance(b, str)]
        return dict(view, state="capturing", behaviours=mine or behaviours)
    if last is not None:
        view.update(changed=flowautodoc.iso(last), due=flowautodoc.iso(last + settle))
    if not behaviours or last is None:
        return dict(view, state="idle")
    if tried and last <= flowautoprove.tried_upto(status, tried):
        return dict(view, state="tried")
    if now < last + settle:
        return dict(view, state="waiting")
    return dict(view, state="held" if locks or ahead else "due")


def command_args(view):
    """What `flow test` is started with: --show every behaviour, which it groups by screen."""
    return ["--show", ",".join(view["behaviours"])]
