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

Bounded, as anything Flow starts unasked (2026-12-17, after a follow-up card and its PR's card each started the same
36 rows, a 40-minute run, and Stop did not stick):
- One try per PR, not per card. A follow-up review of the author's new commits (`review-<branch>-since-<sha>`) shares
  its PR's worktree, slot and tests with the PR's review, and `flow test` run for it works in that review's folder;
  the try is kept there, where the run, its lock and its events are (flowapi `test_home`), and every card of the PR
  reads it.
- Stop counts as the try for the code as it is (`stopped`): nothing starts again until the code changes. What the run
  left in the worktrees up to its end (`ended`) is part of the try, not a change.
- At most CAP rows by itself. More than that is offered on the card (`offer`, with about how long it takes,
  `minutes`) for the person to start in one click, and Flow does not start it by itself for that code.
- Off with `"auto_show": false` (config.defaults.json, on by default; Settings, Testing).
"""
import json
import math
import os
import time
from pathlib import Path

import flowautodoc
import flowautoprove

TRIED = ".show-auto.json"
# What shows a behaviour in the app: a test that ran, or what the person saw; and for a row whose proof is a file's
# text (a docs page, a message, a log line), Flow's own reading of that file (lib/flowshowplan.py), which no app test
# would add to. Proof of any other kind is a reading of the code.
SEEN = ("test", "observation", "read")
# The most rows Flow shows by itself in one run. Each row is a check in the app and, for a screen with no test yet, a
# test Claude drafts first: about a minute and a half each, so eight keep a run nobody asked for to about ten minutes,
# on the scale of Flow's other unasked work (it sets up at most four blocked tests a pass). A card with more is offered.
CAP = 8
# Roughly how long showing one row takes, in minutes (its test drafted, the screen set up, the capture).
MINUTES_PER_ROW = 1.5
# In the environment of a run Flow started by itself: its test pass leaves the person's slot as it is (hooks/guard.py).
AUTO_ENV = "FLOW_AUTO_SHOW"


def minutes(n):
    """About how long showing `n` rows takes, in whole minutes: at least two, and past a quarter of an hour rounded up
    to five."""
    m = max(2, int(math.ceil(n * MINUTES_PER_ROW)))
    return m if m <= 15 else int(math.ceil(m / 5.0) * 5)


def setting(config):
    """Whether Flow shows the rows only read in the code by itself on this machine (`auto_show`, on unless false)."""
    return (config or {}).get("auto_show", True) is not False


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


def targets(status, skipped=frozenset()):
    """The ids of the behaviours only read in the code, in the record's order, but for `skipped` (not_in_app)."""
    rec = status.get("record") or {}
    evidence = {e.get("id"): e for e in rec.get("evidence") or [] if isinstance(e, dict)}
    return [str(b["id"]) for b in rec.get("behaviours") or [] if code_only(b, evidence) and b.get("id")
            and str(b["id"]) not in skipped]


def not_in_app(task_dir, status):
    """The behaviours the run's plan (lib/flowshowplan.py) found are not about the running app (a helper, a pattern),
    while their words are the same: their code reading stands, and the automatic run neither counts nor takes them."""
    import flowshowplan
    rows = {str(b["id"]): b for b in (status.get("record") or {}).get("behaviours") or []
            if isinstance(b, dict) and b.get("id")}
    try:
        kept = flowshowplan.remembered(task_dir, list(rows), rows)
    except (OSError, ValueError, KeyError, TypeError):
        return frozenset()
    return frozenset(i for i, e in kept.items() if e.get("how") == "skip")


def by_screen(ids, rows):
    """The behaviours in groups of the screen each shows on (the record's `screen`), in the order first met; one on no
    known screen goes with the others from the same file (its first `code` reference: the words of one docs page, the
    messages of one module), and is a group of its own only with neither. `rows` are the record's behaviours by id.
    bin/flow show_scenarios uses it when the one pass that plans a run's tests (lib/flowshowplan.py) does not answer."""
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


def load_tried(task_dir):
    try:
        data = json.loads((Path(task_dir) / TRIED).read_text())
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _write(task_dir, data):
    path = Path(task_dir) / TRIED
    tmp = path.with_name("%s.%d.tmp" % (TRIED, os.getpid()))
    tmp.write_text(json.dumps(data) + "\n")
    os.replace(str(tmp), str(path))


def save_tried(task_dir, change, pid, behaviours, now=None, log=None, offered=False):
    """Remembers a try: the change it was made for, its pid, the behaviours it set out to show, and the run's log
    (whose last write is when it ended, should the service miss it). `offered`: there were more than CAP, so Flow
    offered them on the card instead of starting (no pid); for this code it does not start by itself."""
    data = {"change": change, "at": time.time() if now is None else now, "pid": pid, "behaviours": list(behaviours)}
    if log:
        data["log"] = str(log)
    if offered:
        data["offered"] = True
    _write(task_dir, data)


def mark_stopped(task_dir, pid, now=None):
    """The person stopped the try whose run is `pid`: kept as the try for this code, so it does not start again until
    the code changes. Returns whether it was that try's run."""
    tried = load_tried(task_dir)
    if not tried or not pid or tried.get("pid") != pid:
        return False
    _write(task_dir, dict(tried, stopped=time.time() if now is None else now))
    return True


def mark_ended(task_dir, tried, alive=lambda pid: False, now=None):
    """`tried` with `ended`, when its run ended, once it has: the stop's time, else its log's last write. Kept, so what
    the run left in the worktrees up to then counts as part of the try (covers). Returns the record."""
    if not tried or tried.get("ended") or not tried.get("pid") or alive(tried["pid"]):
        return tried
    ended = tried.get("stopped")
    if not ended:
        try:
            ended = os.path.getmtime(str(tried.get("log") or ""))
        except OSError:
            ended = time.time() if now is None else now
    tried = dict(tried, ended=ended)
    try:
        _write(task_dir, tried)
    except OSError:
        pass
    return tried


def covers(status, tried):
    """The newest change the try covers: as Flow's own test pass's (lib/flowautoprove.py tried_upto), and what its own
    run left in the worktrees until it ended or was stopped (`ended`)."""
    return max(flowautoprove.tried_upto(status, tried), tried.get("ended") or 0)


def decide(status, locks, last, settle, now, tried, alive=lambda pid: False, ahead=False, cap=CAP, skipped=frozenset()):
    """What the card shows of Flow showing its code-only rows working by itself, and whether it starts now:
    {state, settle, changed, due, behaviours, minutes}, or None when Flow does not do it on this card. `state`:
      capturing  Flow's own `flow test --show` runs now for the card
      idle       no row is only read in the code
      tried      a try was made for the code as it is now: not tried again until it changes
      stopped    the person stopped that try: not tried again until the code changes either
      offer      more than `cap` rows: the card offers them for the person to start (about `minutes` minutes), and Flow
                 does not start them by itself for this code
      waiting    the code has not been quiet for `settle` seconds yet (until `due`)
      held       quiet long enough, but something else runs or goes first (`ahead`: Flow's own test pass, a review
                 of the author's new commits, or what the person asked for in the card's queue)
      due        start it now
    `locks` are the live lock holders of the card and of the folder its tests run in; `tried` is load_tried's record
    (the PR's one, flowapi test_home); `last` is when the code last changed (lib/flowautoprove.py last_change)."""
    if not eligible(status):
        return None
    behaviours = targets(status, skipped)
    view = {"settle": int(settle), "changed": None, "due": None, "behaviours": behaviours,
            "minutes": minutes(len(behaviours)) if behaviours else 0}
    if flowautoprove.is_testing(tried, locks, now, alive):
        mine = [b for b in tried.get("behaviours") or [] if isinstance(b, str)]
        return dict(view, state="capturing", behaviours=mine or behaviours, minutes=minutes(len(mine or behaviours)))
    if last is not None:
        view.update(changed=flowautodoc.iso(last), due=flowautodoc.iso(last + settle))
    if not behaviours or last is None:
        return dict(view, state="idle")
    if tried and last <= covers(status, tried):
        if tried.get("offered") and not tried.get("pid"):
            return dict(view, state="offer")
        return dict(view, state="stopped" if tried.get("stopped") else "tried")
    if len(behaviours) > cap:
        return dict(view, state="offer")
    if now < last + settle:
        return dict(view, state="waiting")
    return dict(view, state="held" if locks or ahead else "due")


def command_args(view):
    """What `flow test` is started with: --show every behaviour, which it groups by screen."""
    return ["--show", ",".join(view["behaviours"])]
