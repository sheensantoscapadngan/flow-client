"""The walkthrough written again by itself once the code has settled (app/docs/design.md section 18).

A card's walkthrough goes stale when its code changes or a test pass runs after it was written: a build card's, and a
review card's (someone else's PR: a test pass, a follow-up round). `flow home` writes it again by itself (`flow doc`)
once nothing has landed on the card for the settle window (30 minutes by default: `walkthrough_settle_minutes`, or
FLOW_DOC_SETTLE_SECONDS for tests), while nothing else runs for the card and the card is neither planning nor done. One at a time per machine, and once per change: when a try leaves the
walkthrough stale, it is not tried again until something else lands (the card says so, and Update now is there).

What "landed" means: the newest of the card's code-changing stages and test pass finishing, each repository's
HEAD commit, and each changed or untracked file in its worktrees (an edit not committed yet counts too).

It gives way to the person (2026-12-19): the run is started with AUTO_ENV, and while it writes it looks every couple
of seconds for something the person started on the card (yield_to: a build, a test, a discussion, a chat turn, a
walk). When it finds one it stops its writers and ends (bin/flow DocBuilder.check_yield), and the try is marked
`yielded_at` (mark_yielded): it is not a failed try, and it starts again once the card has been quiet for another
settle window from then. Update now, `flow run` and `flow review` write the walkthrough without giving way.
"""
import json
import os
import re
import subprocess
import time
from pathlib import Path

SETTLE_DEFAULT = 30 * 60
# The try made for the code as it was (`change`), kept in the task folder so a failed try is not repeated.
TRIED = ".doc-auto.json"
# The stages that change what the walkthrough describes: the code (a build, review fixes, a discussion's fixes, a
# follow-up), or what was proven (a test pass).
CHANGES = re.compile(r"^(implement|autofix|fix|discuss|followup|test)")
# Where the card is not worth a walkthrough by itself: before the build, and once it is done.
NOT_NOW = ("planning",)
# In the environment of the run Flow starts by itself (lib/flowapi.py doc_later): it gives way to the person.
AUTO_ENV = "FLOW_AUTO_DOC"
# The locks of what the person starts on a card, which an automatic run gives way to: the card's command (a build, a
# test, finishing), a discussion, the main chat, a walk, triage, addressing comments, a UI review, and every side chat
# and thread (YIELD_PREFIX). Flow's own background work (drafting comments, checking a merge, an automatic address
# round, setting a blocked test up) is not the person's and is left out.
YIELD_TO = (".lock", ".lock-discuss", ".lock-main-chat", ".lock-walk", ".lock-triage", ".lock-address", ".lock-ui")
YIELD_PREFIX = (".lock-chat-", ".lock-thread-")


def lock_pid(path):
    """The live pid holding a lock file (its first word), or None."""
    try:
        pid = int(Path(path).read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return None
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    except PermissionError:
        pass
    return pid


def yield_to(task_dir, own_pid=None):
    """What an automatic run gives way to: {lock, pid, command} of the first live holder of a lock the person's work
    holds (YIELD_TO, YIELD_PREFIX) other than `own_pid`, or None."""
    try:
        names = sorted(p.name for p in Path(task_dir).iterdir() if p.name.startswith(".lock"))
    except OSError:
        return None
    for name in names:
        if name not in YIELD_TO and not name.startswith(YIELD_PREFIX):
            continue
        pid = lock_pid(Path(task_dir) / name)
        if pid and pid != own_pid:
            try:
                words = (Path(task_dir) / name).read_text().split()
            except OSError:
                words = []
            return {"lock": name, "pid": pid, "command": words[1] if len(words) > 1 else "flow"}
    return None


def mark_yielded(task_dir, by, now=None):
    """Keeps that the automatic run gave way to the person (`by`: the lock it gave way to) at `now`: decide waits a
    whole settle window from then, and does not count it as a failed try."""
    tried = load_tried(task_dir) or {}
    path = Path(task_dir) / TRIED
    tmp = path.with_name(TRIED + ".tmp")
    tmp.write_text(json.dumps(dict(tried, yielded_at=time.time() if now is None else now, by=by)) + "\n")
    os.replace(str(tmp), str(path))


def settle_seconds(settings=None, env=None):
    """How long the code stays quiet before the walkthrough is written again: FLOW_DOC_SETTLE_SECONDS, else the
    `walkthrough_settle_minutes` setting, else 30 minutes."""
    env = os.environ if env is None else env
    try:
        raw = float(env.get("FLOW_DOC_SETTLE_SECONDS") or "")
        if raw >= 0:
            return raw
    except ValueError:
        pass
    minutes = (settings or {}).get("walkthrough_settle_minutes")
    if isinstance(minutes, (int, float)) and not isinstance(minutes, bool) and minutes >= 0:
        return float(minutes) * 60
    return float(SETTLE_DEFAULT)


def parse_time(text):
    """Epoch seconds of flow's local "YYYY-MM-DDTHH:MM:SS" (or with a space, or to the minute); None otherwise."""
    if not isinstance(text, str):
        return None
    t = text.strip().replace(" ", "T")
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M"):
        try:
            return time.mktime(time.strptime(t[:19] if fmt.endswith("%S") else t[:16], fmt))
        except ValueError:
            continue
    return None


def iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(epoch))


def tree_times(worktree):
    """When a worktree last changed: its HEAD commit's time, and the mtime of each changed or untracked file."""
    out = []
    try:
        r = subprocess.run(["git", "log", "-1", "--format=%ct", "HEAD"], cwd=str(worktree), capture_output=True,
                           text=True, timeout=30)
        if r.returncode == 0 and r.stdout.strip().isdigit():
            out.append(float(r.stdout.strip()))
        r = subprocess.run(["git", "status", "--porcelain", "-z", "--untracked-files=all"], cwd=str(worktree),
                           capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return out
    if r.returncode:
        return out
    entries = r.stdout.split("\0")
    skip = False
    for entry in entries:
        if skip:  # the old path of a rename
            skip = False
            continue
        if len(entry) < 4:
            continue
        skip = entry[0] in "RC"
        try:
            out.append(os.stat(os.path.join(str(worktree), entry[3:])).st_mtime)
        except OSError:
            pass  # deleted: its removal shows in the parent's mtime, which git does not list; the stage times cover it
    return out


def last_change(status, trees, times=tree_times):
    """When the newest change landed on the card, in epoch seconds: the stages that change the code or prove it, the
    worktrees' commits and edits, and never earlier than when the walkthrough was written."""
    found = []
    for st in status.get("stages") or []:
        if isinstance(st, dict) and CHANGES.match(str(st.get("name") or "")) and not st.get("skipped"):
            at = parse_time(st.get("finished"))
            if at is not None:
                found.append(at)
    for wt in trees:
        if wt and Path(wt).is_dir():
            found += times(wt)
    w = status.get("walkthrough") if isinstance(status.get("walkthrough"), dict) else {}
    written = parse_time(w.get("generated"))
    if written is not None:
        found.append(written)
    return max(found) if found else None


def eligible(status):
    """Whether the card's walkthrough is one Flow keeps up by itself now: a build or review card's, stale, the card
    past planning (its plan not open to change) and not done, merged or closed. Cheap: status only."""
    w = status.get("walkthrough")
    if not isinstance(w, dict) or w.get("fresh") is not False:
        return False
    if ((status.get("task") or {}).get("kind") or "build") not in ("build", "review"):
        return False
    if status.get("phase") in NOT_NOW or (status.get("replan") or {}).get("open"):
        return False
    if status.get("done") or status.get("worktree_gone"):
        return False
    state = str((status.get("pr") or {}).get("state") or "").upper()
    return state not in ("MERGED", "CLOSED")


def load_tried(task_dir):
    try:
        data = json.loads((Path(task_dir) / TRIED).read_text())
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def save_tried(task_dir, change, pid):
    path = Path(task_dir) / TRIED
    tmp = path.with_name(TRIED + ".tmp")
    tmp.write_text(json.dumps({"change": change, "at": time.time(), "pid": pid}) + "\n")
    os.replace(str(tmp), str(path))


def decide(status, locks, last, settle, now, tried):
    """What the card shows of the automatic update, and whether it starts now: {state, settle, changed, due}, or None
    when Flow does not keep this walkthrough up by itself. `state`:
      waiting  the code has not been quiet for `settle` seconds yet (until `due`)
      due      quiet long enough, nothing else runs: start `flow doc` now
      held     quiet long enough, but something else runs for the card (a build, a test, a chat turn): after it
      writing  `flow doc` is running for the card
      failed   a try was made for the code as it is now and left the walkthrough stale: not tried again until
               something lands
    `locks` are the card's live lock holders ([{lock, ...}]); `tried` is load_tried's record. A try that gave way to
    the person (`yielded_at`, mark_yielded) is not a failed one: it waits a whole window from when it gave way."""
    if not eligible(status) or last is None:
        return None
    yielded = (tried or {}).get("yielded_at")
    if isinstance(yielded, (int, float)):
        last = max(last, yielded)
    due = last + settle
    view = {"settle": int(settle), "changed": iso(last), "due": iso(due)}
    names = {str(l.get("lock") or "") for l in locks or []}
    if names & {".lock-doc", "doc"}:
        return dict(view, state="writing")
    if tried and tried.get("change") == last and not yielded:
        return dict(view, state="failed")
    if now < due:
        return dict(view, state="waiting")
    return dict(view, state="held" if names else "due")
