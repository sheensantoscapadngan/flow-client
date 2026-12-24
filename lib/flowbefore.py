"""The Before pass (0.5.3): existing behaviour this change alters, seen on the old app before the change runs, so a
shift's Was is seen, not only read in the code (app/docs/shapes-page.md, skills/implement-plan Mode: before).

The engine (bin/flow run_before) runs it in the card's one slot, with the app started from the base checkout
(lib/flowcast.py base_checkout), never beside the change's app: it holds the card's `app` resource (lib/flowres.py)
from before the old app starts until it is stopped, so the test pass, a replay or Try it waits for it. The pass writes
before-report.md; this module reads it.

    read(task_dir)                      the before report: {base, pass, befores: {id: before}, none}, or None
    status(task_dir), set_status(...)   the pass's last run (before-status.json); `running` only while its process runs
    running_pass(task_dir)              held while a pass runs (a lock the kernel frees when its process ends)
    start_lock(task_dir)                one start of an app of the card at a time (the old app's or the change's)
    card_slots(slots, worktree, d)      the card's slots in a `flow stack ls --json` listing: its worktree's, its checkouts'
    change_app(slots, worktree, d)      where the change's app starts: wait for the old app, stop one left running, which
                                        slot, and whether its data is kept (bin/flow ensure_slot, lib/flowpreview.py)
    old_app_slot(slots, worktree, d)    the slot the old app may take without touching anyone's data, or None
    evidence(task_dir, before, reader)  a before's evidence as a frame's base twin, or None
    steps(task_dir, before_id, sid)     "same" | "changed" | None: whether the test repeated the before's browser steps
    step_lines(recording)               a recording's steps in plain lines, for the test pass's prompt

The report (its last ```json block):
  {"report": "before", "base": "<commit>",           base: written by Flow, the commit the old app ran
   "pass": "<token>",                                written by Flow: which run of the pass this is
   "befores": [{"id": "B1", "name", "what", "seen", "via": "ui" | "api" | "cli",
                "shot": "before-shots/B1-1-export.png" | "exchange": {"kind": "http", "http": "before-http/B1-list.http"}
                                                       | {"kind": "cli", "cast": "test-casts/B1-export.base.cast"},
                "about": [plan criterion ids]}],
   "none": "why nothing existing changes"}           only when there is nothing to check

Pairing is explicit, never guessed: a test pass's check names the before it repeats (`before: "B1"`, lib/flowscenarios.py
cases), and Flow stamps the link with the run of the pass the test pass was given (`before_pass`, bin/flow
stamp_before_links). A link to a before the report does not have, to another run of the pass (ids are chosen afresh
each run), or to one whose evidence Flow does not read, is no pair. A before no check names is shown nowhere.

The card's one slot. The old app never touches data that is someone's: it takes a slot one of the card's base
checkouts holds (its own throwaway data), else a free one (held by nobody, by a folder that is gone, or by a base
checkout), else, while the card's worktree holds no slot yet, the one the change's app would take anyway. A slot the
worktree holds keeps the person's data: the old app never runs there, and the change's app starts there again with
its data kept. Once the pass ends, the change's app goes back to the checkout's slot when its worktree holds none.
An old app still running when no pass runs (one cut short) is stopped before the change's app starts.

Stdlib only.
"""
import contextlib
import fcntl
import json
import os
import re
from pathlib import Path

REPORT = "before-report.md"
SHOTS = "before-shots"
VIDEOS = "before-videos"
REPLAYS = "before-replays"
CAPTURE = "before-capture.jsonl"
PLAN = "before-plan.json"
# Where `flow http` keeps the pass's API exchanges (lib/flowhttp.py): apart from the test pass's test-http/, so an
# exchange of the change never replaces the old app's of the same name.
HTTP = "before-http"
# The card folder's base checkouts (lib/flowcast.py BASE_DIR): the old app's code, the holder of its slot.
CHECKOUTS = "base-checkout"
# Held while a pass runs (running_pass), and while an app of the card starts (start_lock).
PASS_LOCK = ".before-pass.lock"
START_LOCK = ".app-start.lock"
STOPPED_WHY = "Flow stopped before the pass ended"
# The pass's own state, apart from the card's state.json: it runs in a thread beside the command's other work, which
# writes state.json as it goes, so neither ever overwrites the other's.
STATUS = "before-status.json"
ID = re.compile(r"^B\d{1,4}$")
VIAS = ("ui", "api", "cli")
IMAGES = (".png", ".jpg", ".jpeg", ".webp", ".gif")
TEXT_MAX = 400


def _block(path):
    try:
        text = Path(path).read_text()
    except OSError:
        return None
    blocks = re.findall(r"^```json[^\n]*\n(.*?)\n```", text, re.S | re.M)
    try:
        data = json.loads(blocks[-1]) if blocks else None
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def _text(v):
    return " ".join(v.split())[:TEXT_MAX] if isinstance(v, str) and v.strip() else None


def inside(task_dir, rel, folder=None, suffixes=None):
    """The file a task-relative path names when Flow reads it: in the card folder (under `folder` when given), with
    one of `suffixes`, and there. None otherwise (absolute, `..`, a link out of the card, another kind of file)."""
    if not isinstance(rel, str) or not rel.strip() or rel.startswith(("/", "~")) or "\\" in rel \
            or ".." in Path(rel).parts or (folder and Path(rel).parts[0] != folder) \
            or (suffixes and not rel.lower().endswith(suffixes)):
        return None
    try:
        root = Path(task_dir).resolve()
        target = (root / rel).resolve()
    except (OSError, RuntimeError):
        return None
    return target if root in target.parents and target.is_file() else None


def check_before(b):
    """One before as the report gives it, checked: None when it has no id or nothing to say."""
    if not isinstance(b, dict) or not isinstance(b.get("id"), str) or not ID.match(b["id"]):
        return None
    out = {"id": b["id"], "name": _text(b.get("name")) or b["id"], "what": _text(b.get("what")),
           "seen": _text(b.get("seen")), "via": b.get("via") if b.get("via") in VIAS else None,
           "about": [str(a) for a in b.get("about") or [] if isinstance(a, (str, int))]
           if isinstance(b.get("about"), list) else []}
    if isinstance(b.get("shot"), str):
        out["shot"] = b["shot"]
    x = b.get("exchange")
    if isinstance(x, dict) and (isinstance(x.get("http"), str) or isinstance(x.get("cast"), str)):
        out["exchange"] = {k: x[k] for k in ("kind", "http", "cast") if isinstance(x.get(k), str)}
    return out


def read(task_dir):
    """The card's before report: {base, befores: {id: before}, none}, or None when there is none. `base` is the
    commit the old app ran (Flow writes it); a report without one is no report."""
    data = _block(Path(task_dir) / REPORT)
    if not data or data.get("report") != "before" or not isinstance(data.get("base"), str) or not data["base"]:
        return None
    befores = {}
    for b in data.get("befores") or [] if isinstance(data.get("befores"), list) else []:
        c = check_before(b)
        if c and c["id"] not in befores:
            befores[c["id"]] = c
    return {"base": data["base"], "pass": data["pass"] if isinstance(data.get("pass"), str) else None,
            "befores": befores, "none": _text(data.get("none")) if not befores else None}


def linked(report, before_id, run):
    """The before a check's link names (`before`), when the report has it and the link is to the report's own run of
    the pass (`run`: the link's `before_pass`, which Flow stamps; neither has one in a report from before runs were
    stamped). None otherwise: ids are chosen afresh each run, and B1 of another run is another check."""
    if not report or not isinstance(before_id, str) or (run or None) != (report.get("pass") or None):
        return None
    return (report.get("befores") or {}).get(before_id)


def status(task_dir):
    """The Before pass's last run: {status: running | done | none | skipped | failed | stopped, why, count, base,
    slot}, or {}. A `running` status no process holds (running_pass: its process was killed) reads `stopped`, so the
    next build or review runs the pass again."""
    data = _stored(task_dir)
    if data.get("status") == "running" and not pass_running(task_dir):
        data = dict(data, status="stopped", why=STOPPED_WHY)
    return data


def _stored(task_dir):
    try:
        data = json.loads((Path(task_dir) / STATUS).read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


@contextlib.contextmanager
def running_pass(task_dir):
    """Held for as long as a Before pass runs, in its process: an exclusive flock, which the kernel lets go of when the
    process ends however it ends, so a pass that was killed never reads as running."""
    with open(str(Path(task_dir) / PASS_LOCK), "a") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def pass_running(task_dir):
    """Whether a Before pass of the card runs now, in any process (running_pass)."""
    try:
        fd = os.open(str(Path(task_dir) / PASS_LOCK), os.O_RDONLY)
    except OSError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return True
    finally:
        os.close(fd)
    return False


@contextlib.contextmanager
def start_lock(task_dir, wait=True):
    """One start of an app of the card at a time, across processes: the Before pass deciding where the old app goes
    and starting it, the test pass's or Try it's start of the change's app. Each looks at the slots once it holds this,
    so neither starts beside an app the other just started. Yields False instead of waiting when `wait` is False and
    another start holds it."""
    with open(str(Path(task_dir) / START_LOCK), "a") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
        except OSError:
            yield False
            return
        yield True


# ------------------------------------------------------------------------------------------------ the card's slot

def _paths(path):
    return {str(path), os.path.realpath(str(path))} if path else set()


def is_checkout(holder, task_dir=None):
    """Whether a slot's holder is a base checkout (there or gone): one of this card's when `task_dir` is given, else
    any card's. Its data is the old app's, thrown away once the pass ends."""
    if not isinstance(holder, str) or not holder:
        return False
    if task_dir is None:
        return (os.sep + CHECKOUTS + os.sep) in holder
    return any(h.startswith(os.path.join(d, CHECKOUTS) + os.sep) for h in _paths(holder) for d in _paths(task_dir))


def card_slots(slots, worktree, task_dir):
    """The card's slots in a listing (`flow stack ls --json`'s slots: number, running, worktree, gone): {own: the slot
    its worktree holds, or None; old: the slots its base checkouts hold}."""
    mine = _paths(worktree)
    slots = [s for s in slots or [] if isinstance(s, dict) and isinstance(s.get("number"), int)]
    return {"own": next((s for s in slots if s.get("worktree") in mine), None),
            "old": [s for s in slots if is_checkout(s.get("worktree"), task_dir)]}


def change_app(slots, worktree, task_dir):
    """Where the change's app starts, from a listing taken under start_lock: {wait: an old app runs for a pass that is
    still running (wait for it to end), stop: [old apps left running by a pass that is not (stop them first)], prefer:
    the checkout's slot to take back when the worktree holds none, keep: the worktree holds a slot, whose data stays}."""
    mine = card_slots(slots, worktree, task_dir)
    up = [s["number"] for s in mine["old"] if s.get("running")]
    if up and pass_running(task_dir):
        return {"wait": True, "stop": [], "prefer": None, "keep": bool(mine["own"])}
    return {"wait": False, "stop": up, "keep": bool(mine["own"]),
            "prefer": None if mine["own"] else next((s["number"] for s in mine["old"]), None)}


def old_app_slot(slots, worktree, task_dir):
    """The slot the old app takes, from a listing taken under start_lock with no app of the card running: one the
    card's base checkouts hold; else a free one (not running, and held by nobody, by a folder that is gone, or by a
    base checkout); else, while the worktree holds no slot yet, any slot not running, the one its own app would take
    next. Never the worktree's own slot, nor another worktree's when the card has data of its own to keep. None when
    there is no such slot."""
    mine = card_slots(slots, worktree, task_dir)
    own = (mine["own"] or {}).get("number")
    if mine["old"]:
        return mine["old"][0]["number"]
    idle = [s for s in slots or [] if isinstance(s, dict) and isinstance(s.get("number"), int)
            and not s.get("running") and s["number"] != own]
    free = next((s["number"] for s in idle if not s.get("worktree") or s.get("gone")
                 or is_checkout(s.get("worktree"))), None)
    if free is not None:
        return free
    return idle[0]["number"] if idle and own is None else None


def set_status(task_dir, **fields):
    """Updates the pass's state with `fields`, written whole (a reader never sees half of it). Returns it."""
    import fcntl
    import os
    folder = Path(task_dir)
    with open(str(folder / (STATUS + ".lock")), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = dict(_stored(folder), **fields)
        tmp = folder / (STATUS + ".tmp")
        tmp.write_text(json.dumps(data, indent=1) + "\n")
        os.replace(str(tmp), str(folder / STATUS))
    return data


def stale(base, bases):
    """Whether evidence seen on `base` is out of date: the change's base moved on since (update-base). `bases`: the
    card's current base commits (its repository's and each linked one's); None when they are not known."""
    return bool(bases) and bool(base) and base not in bases


def evidence(task_dir, before, reader):
    """A before's evidence, as the base twin of the frame of the check that repeats it: {kind: "shot", src} for a
    screenshot, {kind: "exchange", src, exchange} for a request `flow http` saved, {kind: "cast", src, exit, duration,
    cut} for a command `flow rec` recorded, each with `caption` (what was seen there). None when Flow does not read
    it: a file outside the card, of another kind, or missing. `reader` is lib/flowcast.py reader (both kinds of
    file)."""
    caption = before.get("seen") or before.get("what") or ""
    shot = before.get("shot")
    if shot and inside(task_dir, shot, SHOTS, IMAGES):
        return {"kind": "shot", "src": shot, "caption": caption}
    x = before.get("exchange") or {}
    rel = x.get("http") or x.get("cast")
    got = reader(rel) if rel and reader is not None else None
    if not isinstance(got, dict):
        return None
    if got.get("cast"):
        c = got["cast"]
        return {"kind": "cast", "src": c["src"], "exit": c.get("exit"), "duration": c.get("duration"),
                "cut": c.get("cut"), "caption": caption}
    if got.get("http"):
        return {"kind": "exchange", "src": got["http"]["src"], "caption": caption,
                "exchange": {k: got[k] for k in ("kind", "request", "response", "status") if k in got}}
    return None


# ------------------------------------------------------------------------------------------------ the same steps

def _key(action):
    """What makes two browser actions the same step: what it does, on which element, to which page; never the text
    typed (a fresh value differs between two runs) nor where the app ran."""
    a = {k: v for k, v in action.items() if k in ("do", "target", "key", "values", "button", "files")}
    if action.get("do") == "goto" and isinstance(action.get("url"), str):
        a["url"] = re.sub(r"^https?://[^/?#]+", "", action["url"]) or "/"
    return json.dumps(a, sort_keys=True)


def _actions(rec):
    """What a recording's steps did, for the comparison of two: scrolling to look at something is no part of it."""
    return [_key(a) for s in rec.get("steps") or [] for a in s.get("actions") or [] if isinstance(a, dict)
            and a.get("do") != "scroll"]


def steps(task_dir, before_id, sid):
    """Whether the test scenario `sid` repeated before `before_id`'s browser steps: "same" when every action the
    before recorded (before-replays/<id>.json) comes in the scenario's recording (test-replays/<sid>.json) in the same
    order with nothing between them, "changed" when not (the screen changed on purpose, or the tester went another
    way), None when either was not recorded as replayable steps (a command, an API call, a test Flow can't replay)."""
    import flowreplay
    before = flowreplay.load(Path(task_dir) / REPLAYS / ("%s.json" % before_id))
    after = flowreplay.load(Path(task_dir) / flowreplay.FOLDER / ("%s.json" % sid))
    if not before or not after or not before.get("replayable") or not after.get("replayable"):
        return None
    want, have = _actions(before), _actions(after)
    if not want:
        return None
    return "same" if any(have[i:i + len(want)] == want for i in range(len(have) - len(want) + 1)) else "changed"


def _quoted(v):
    return "“%s”" % (v.get("regex") if isinstance(v, dict) else v)


def _target(target):
    for seg in reversed(target or []):
        if seg.get("by") == "role":
            return "the %s %s" % (_quoted(seg["name"]), seg.get("role")) if "name" in seg else "the %s" % seg.get("role")
        if seg.get("by") in ("text", "label", "placeholder"):
            return "the %s %s" % (seg["by"], _quoted(seg.get("text")))
        if seg.get("by") == "testid":
            return "the element with test id %s" % _quoted(seg.get("id"))
        if seg.get("by") == "css":
            return "the element %s" % _quoted(seg.get("selector"))
    return "the page"


def action_line(a):
    """One recorded browser action in plain words, with what it acts on as the recording names it (the test pass
    repeats it on the new code)."""
    do = a.get("do")
    if do == "goto":
        return "open %s" % (re.sub(r"^https?://[^/?#]+", "", a.get("url") or "") or "/")
    if do in ("click", "dblclick", "hover", "check", "uncheck"):
        return "%s %s" % ({"dblclick": "double-click"}.get(do, do), _target(a.get("target")))
    if do in ("fill", "type"):
        what = "the login's password" if a.get("secret") else "a password" if a.get("password") else _quoted(a.get("text") or "")
        return "%s %s with %s" % (do, _target(a.get("target")) if a.get("target") else "the keyboard", what)
    if do == "press":
        return "press %s%s" % (a.get("key"), " in %s" % _target(a.get("target")) if a.get("target") else "")
    if do == "select":
        return "choose %s in %s" % (", ".join(_quoted(v) for v in a.get("values") or []), _target(a.get("target")))
    if do == "upload":
        return "upload %s" % ", ".join(a.get("files") or [])
    if do == "scroll":
        return "scroll to %s" % (_target(a["target"]) if a.get("target") else "the end of the page" if a.get("to") else
                                 "the top of the page" if not a.get("y") else "%s px down the page" % a["y"])
    if do == "wait":
        return "wait for %s" % (_target(a.get("target")) if a.get("target") else "%s s" % a.get("seconds"))
    return do or "act"


def step_lines(rec):
    """A recording's steps as the test pass is given them: its start page, then each step's name and its actions, in
    order. [] for a recording Flow can't replay."""
    if not rec or not rec.get("replayable"):
        return []
    lines = ["start on %s" % (re.sub(r"^https?://[^/?#]+", "", rec["start"]) or "/")] if rec.get("start") else []
    for s in rec.get("steps") or []:
        lines.append("%s: %s" % (s.get("name"), "; ".join(action_line(a) for a in s.get("actions") or [])))
    return lines
