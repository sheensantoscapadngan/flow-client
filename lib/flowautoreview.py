"""A review card that keeps up with its PR by itself (app/docs/design.md section 18).

When the author of a PR under review pushes new commits, `flow home` checks them by itself once the PR has been quiet
for the settle window (lib/flowautodoc.py settle_seconds: 30 minutes by default). It runs `flow followup` when you
already posted comments on the PR, so each comment is checked against the new commits, and `flow review` otherwise, a
fresh review of the new code. A followup needs the commit you last went through still in the PR's history, so after a
force-push it is `flow review` too (the followup would refuse and say to review again).

Both only read GitHub: neither posts, comments, approves nor pushes (the app's own Post buttons do that, on a click).
It runs while nothing else runs for the card, never on a card that has ended (done, merged or closed), never on a
review pinned to an earlier commit (`flow review --at`), one card at a time per machine, and once per head of the PR:
a try that leaves the new commits unread (it failed, or found the worktree holding your own edits) is not repeated
until the author pushes again. Inbox PRs you have not started a review on are not cards, so nothing runs for them.

When the author last pushed: the newest commit date among the commits since the one you last went through (from the
PR lookup, lib/flowgithub.py review_rounds), never later than when Flow first saw the PR's new head. Without commit
dates (no lookup of them yet, a force-push), it is when Flow first saw the new head (`seen` in the task folder's
TRIED file).
"""
import json
import os
import time
from datetime import datetime
from pathlib import Path

import flowautodoc

TRIED = ".review-auto.json"
# Before the flow command holds the card's lock, the try started counts as running for this long.
STARTING_S = 20


def eligible(status, pinned=False):
    """Whether Flow checks this card's new commits by itself now: a review card whose PR's head moved past the code
    last gone through (a review or a follow-up round), not done, merged or closed, and not pinned to an earlier commit.
    Cheap: status only."""
    if ((status.get("task") or {}).get("kind") or "build") != "review" or pinned:
        return False
    if status.get("done") or status.get("worktree_gone"):
        return False
    if str((status.get("pr") or {}).get("state") or "").upper() in ("MERGED", "CLOSED"):
        return False
    fu = status.get("followup") if isinstance(status.get("followup"), dict) else {}
    return bool(fu.get("new_commits") and fu.get("head") and fu.get("seen"))


def forced(status, live):
    """Whether the PR was force-pushed past the commit last gone through: the lookup lists the PR's commits and that
    one is not among them (followup.since.commits is None for it)."""
    since = ((status.get("followup") or {}).get("since") or {})
    return since.get("commits") is None and bool((live or {}).get("commits"))


def command(status, live=None):
    """`followup` when you posted comments on the PR and its history still holds the commit you last went through;
    `review` otherwise."""
    posted = (status.get("comments") or {}).get("posted")
    return "followup" if posted and not forced(status, live) else "review"


def github_time(text):
    """Epoch seconds of GitHub's ISO time ("2026-12-14T10:00:00Z", or with an offset); None otherwise."""
    if not isinstance(text, str) or not text:
        return None
    try:
        return datetime.fromisoformat(text.strip().replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def pushed_at(status, seen):
    """When the author last pushed, in epoch seconds: the newest commit date among the commits since the one last
    gone through, never later than `seen` (when Flow first saw this head); `seen` when no commit has a date."""
    commits = ((status.get("followup") or {}).get("since") or {}).get("commits") or []
    dates = [github_time(c.get("date")) for c in commits if isinstance(c, dict)]
    dates = [d for d in dates if d is not None]
    if not dates:
        return seen
    return min(max(dates), seen) if seen is not None else max(dates)


def load(task_dir):
    try:
        data = json.loads((Path(task_dir) / TRIED).read_text())
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save(task_dir, data):
    path = Path(task_dir) / TRIED
    tmp = path.with_name(TRIED + ".tmp")
    tmp.write_text(json.dumps(data) + "\n")
    os.replace(str(tmp), str(path))


def seen_at(task_dir, record, head, now):
    """When Flow first saw the PR at `head`: kept in the record, and written now the first time. Returns the record
    as it is after."""
    seen = record.get("seen") if isinstance(record.get("seen"), dict) else {}
    if seen.get("head") == head and isinstance(seen.get("at"), (int, float)):
        return record
    record = dict(record, seen={"head": head, "at": now})
    save(task_dir, record)
    return record


def save_tried(task_dir, record, head, what, pid, now=None):
    """Remembers a try for the PR at `head`: what ran (`review` or `followup`) and its pid."""
    record = dict(record, tried={"head": head, "command": what, "pid": pid, "at": time.time() if now is None else now})
    save(task_dir, record)
    return record


def is_running(tried, locks, now, alive):
    """Whether the try's own flow command runs now: its pid holds the card, or it started a moment ago and lives."""
    if not tried or not tried.get("pid") or not alive(tried["pid"]):
        return False
    if any(l.get("pid") == tried["pid"] for l in locks or []):
        return True
    return now - (tried.get("at") or 0) < STARTING_S


def decide(status, locks, last, settle, now, tried, alive=lambda pid: False, live=None, pinned=False):
    """What the card shows of Flow checking the author's new commits by itself, and whether it starts now: {state,
    settle, changed, due, command, head}, or None when there is nothing to check by itself. `state`:
      reviewing  Flow's own review or follow-up runs now for the card
      tried      a try was made for the PR at this head: not tried again until the author pushes again
      waiting    the author pushed less than `settle` seconds ago (until `due`)
      held       quiet long enough, but something else runs for the card (a review, a test, a chat turn): after it
      due        quiet long enough, nothing else runs: start `flow <command>` now
    `last` is pushed_at's time; `locks` the card's live lock holders ([{lock, pid}]); `tried` the record's try;
    `live` the PR lookup's commits and threads (forced)."""
    if not eligible(status, pinned):
        return None
    head = status["followup"]["head"]
    view = {"settle": int(settle), "changed": None, "due": None, "command": command(status, live), "head": head}
    if last is not None:
        view.update(changed=flowautodoc.iso(last), due=flowautodoc.iso(last + settle))
    if is_running(tried, locks, now, alive):
        return dict(view, state="reviewing", command=tried.get("command") or view["command"])
    if tried and tried.get("head") == head:
        return dict(view, state="tried")
    if last is None or now < last + settle:
        return dict(view, state="waiting")
    return dict(view, state="held" if locks else "due")


# What keeps the walkthrough's own update waiting: the review or follow-up about to run rewrites it anyway.
PENDING = ("waiting", "held", "due", "reviewing")
