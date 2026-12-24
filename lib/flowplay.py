"""Replaying a test (app/docs/design.md section 41; shapes: app/docs/shapes-replay.md).

A test pass records what a browser test did as steps (lib/flowreplay.py, test-replays/<ID>.json) and each command a test
ran (lib/flowcast.py, test-casts/). A replay plays a test again, live, so the person can watch it and take over where it
is: its page steps in Flow's own browser, its commands in a real terminal (lib/flowcommands.py), in the order they ran.
The browser part is lib/flowplay.js, a small Node script that drives the browser over CDP with the Playwright the pinned
Playwright MCP brings, and only ever takes the recording's validated actions, never code. This module holds the rest,
with no process of its own:

- what a test's replay plays, from everything recorded of it, or why it can't be (recording);
- the values made new for each replay (`fresh`) and put everywhere the recorded ones were, and the recorded addresses
  moved to where the app runs now (prepare);
- the recorded setup requests, sent again (run_setup);
- the outcome kept per test (replays/<ID>.json in the task folder), which a broken replay's call-out reads;
- who uses Flow's browser, one at a time: a test pass and a chat turn say so while they run (claim), a replay holds it
  while it plays and, once the person took it over, until they close it (current, held).

bin/flow cmd_replay runs a replay; lib/flowapi.py starts and stops one for the app.
"""

import fcntl
import json
import os
import random
import re
import string
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

import flowcommands
import flowpid
import flowreplay
from flowcommands import NO_COMMANDS

VERSION = 1
# The outcome of each test's last replay, in the task folder: replays/<ID>.json.
FOLDER = "replays"
# The Node script that plays the actions in the browser, beside this file.
PLAYER = "flowplay.js"
# About this long between two steps, so a person can follow and catch the moment they want (Playwright's own waiting
# for each action comes on top). The lead-in plays without a pause.
PACE_S = 1.0
# How long one action waits for its element before the replay says it couldn't do the step, and how long a page has
# to open. Shorter than Playwright's 30 s default: a person is watching.
ACTION_TIMEOUT_S = 10
NAVIGATION_TIMEOUT_S = 30
# The pause after each action before the page counts as settled (then its load, or the requests the action started),
# as the Playwright MCP waited after each action while the test was recorded.
SETTLE_MS = 500
# Each setup request's limit.
REQUEST_TIMEOUT_S = 20
# How long a replay the person took over holds Flow's browser at most, when they never close it: Flow's own test runs
# wait for it until then.
HOLD_MAX_S = 3600

# How a replay ended (its `replay` event's `why`, the state file's `state`).
ENDINGS = ("done", "taken_over", "stopped", "broke", "setup")
STATES = ("playing",) + ENDINGS

# In Flow's browser's folder (bin/flow agent_browser_dir, the service's browser_dir): who uses the browser now, one file
# per process (users/<pid>-<kind>.json), and the replay in it (replay.json).
USERS = "users"
CURRENT = "replay.json"
LOCK = "replay.lock"

# Why a replay can't start while someone else uses the browser, by what they are (claim's `kind`).
BUSY = {"test": "Flow is testing; replay when it's done.",
        "chat": "A chat is using Flow's browser; replay when its reply is done."}

SCENARIO_ID = re.compile(r"^[THX]\d+$")
REFERENCE = re.compile(r"\{\{\s*([^{}]*?)\s*\}\}")
ORIGIN = re.compile(r"^(https?://[^/?#\s]+)", re.I)


# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
_alive = flowpid.alive


def _write(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix="." + path.stem + "-", dir=str(path.parent))
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, str(path))


def _read(path):
    try:
        with open(str(path)) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def _unlink(path):
    try:
        os.unlink(str(path))
    except OSError:
        pass


# ------------------------------------------------------------------------------------------- who uses the browser

def claim(folder, kind, task=None, pid=None):
    """Says that process `pid` (this one) uses Flow's browser now, as `kind` (test, chat): a file in the browser's folder
    that counts while the process lives, gone with release(). Returns its path, or None when it can't be written (a
    claim is never worth failing what makes it)."""
    pid = int(pid or os.getpid())
    path = Path(folder) / USERS / ("%d-%s.json" % (pid, kind))
    try:
        _write(path, {"kind": kind, "task": task, "pid": pid, "since": time.time()})
    except OSError:
        return None
    return path


def release(path):
    if path:
        _unlink(path)


def users(folder):
    """The processes that say they use Flow's browser now ([{kind, task, pid, since}]); a claim whose process has
    ended is removed."""
    out = []
    for f in sorted((Path(folder) / USERS).glob("*.json")) if folder else []:
        data = _read(f)
        if not data or not _alive(data.get("pid")):
            _unlink(f)
            continue
        out.append(data)
    return out


def busy(folder):
    """Why a replay can't start now, in plain words (a test pass or a chat turn uses the browser), or None."""
    for u in users(folder):
        if u.get("kind") in BUSY:
            return BUSY[u["kind"]]
    return None


@contextmanager
def locked(folder):
    """Holds the browser folder's replay lock, so two replays never start at once."""
    Path(folder).mkdir(parents=True, exist_ok=True)
    with open(str(Path(folder) / LOCK), "w") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        yield


def current(folder):
    """The replay in Flow's browser: {state: "playing", task, scenario, name, pid, endpoint, tab?, since, ending?} while its
    process lives, or {state: "yours", task, scenario, name, endpoint, tab, since} once the person took it over (held()
    says until when). None when there is none; a playing one whose process has gone is removed."""
    if not folder:
        return None
    path = Path(folder) / CURRENT
    data = _read(path)
    if not data or data.get("state") not in ("playing", "yours"):
        if data is not None:
            _unlink(path)
        return None
    if data["state"] == "playing" and not _alive(data.get("pid")):
        _unlink(path)
        return None
    return data


def still_playing(folder, pid):
    """Whether process `pid`'s replay has not yet kept how it ended (its record still says playing), whatever its
    process looks like: one that exited but was not yet reaped still answers as alive."""
    data = _read(Path(folder) / CURRENT)
    return bool(data and data.get("state") == "playing" and data.get("pid") == pid)


def set_current(folder, data):
    _write(Path(folder) / CURRENT, data)


def update_current(folder, pid, **fields):
    """Adds `fields` to the current replay's record when it is still process `pid`'s. Returns the record, or None."""
    with locked(folder):
        data = current(folder)
        if not data or data.get("pid") != pid:
            return None
        data.update(fields)
        set_current(folder, data)
        return data


def clear_current(folder, task=None, pid=None):
    """Forgets the current replay (only `task`'s, or only process `pid`'s, when given)."""
    path = Path(folder) / CURRENT
    data = _read(path)
    if data is None:
        return
    if task is not None and data.get("task") != task:
        return
    if pid is not None and data.get("pid") != pid:
        return
    _unlink(path)


def tab_open(endpoint, tab, timeout=1.0):
    """Whether the browser at `endpoint` still has the tab `tab` (a CDP target id): False when the browser doesn't
    answer or the tab is gone; True when there is no tab to look for."""
    if not tab:
        return True
    import urllib.request
    try:
        with urllib.request.urlopen(str(endpoint).rstrip("/") + "/json/list", timeout=timeout) as r:
            targets = json.loads(r.read().decode() or "[]")
    except (OSError, ValueError):
        return False
    return any(isinstance(x, dict) and x.get("id") == tab for x in targets)


def held(folder, now=None, is_open=tab_open):
    """What holds Flow's browser for a replay, or None: the replay playing, or the person's once they took it over,
    until they close it (bin/flow `flow replay --done`), its tab is closed, the browser stops, or HOLD_MAX_S passed."""
    data = current(folder)
    if not data:
        return None
    if data["state"] == "playing":
        return data
    if (now if now is not None else time.time()) - float(data.get("since") or 0) > HOLD_MAX_S \
            or not is_open(data.get("endpoint"), data.get("tab")):
        clear_current(folder, task=data.get("task"))
        return None
    return data


# --------------------------------------------------------------------------------------- fresh values, addresses

_SUFFIX = re.compile(r"^(.*?[-_. ])([A-Za-z0-9]{2,8})$")


def _token(like, rng):
    if like.isdigit():
        chars = string.digits
    elif like.isupper():
        chars = string.ascii_uppercase + string.digits
    else:
        chars = string.ascii_lowercase + string.digits
    while True:
        new = "".join(rng.choice(chars) for _ in like)
        if new != like:
            return new


def fresh_value(value, rng=random):
    """A new value in the shape of `value`, for one replay: its last part after a dash, underscore, dot or space, when
    it holds a digit as a made-up suffix does (the 7k2 of flow-test-acme-7k2), made new at the same length; else a new
    part added (Acme team -> Acme team x7p2, acme-team -> acme-team-x7p2); for an email, the part before the @."""
    if "@" in value:
        name, _, domain = value.rpartition("@")
        if name:
            return fresh_value(name, rng) + "@" + domain
    m = _SUFFIX.match(value)
    if m and any(c.isdigit() for c in m.group(2)):
        return m.group(1) + _token(m.group(2), rng)
    return value + (" " if " " in value and "-" not in value else "-") + _token("ab12", rng)


def substitute(value, mapping):
    """`value` with every string in it changed by `mapping` ({old: new}, the longest first); keys stay as they are."""
    if not mapping:
        return value
    olds = sorted(mapping, key=len, reverse=True)
    pattern = re.compile("|".join(re.escape(o) for o in olds))

    def one(v):
        if isinstance(v, str):
            return pattern.sub(lambda m: mapping[m.group(0)], v)
        if isinstance(v, list):
            return [one(x) for x in v]
        if isinstance(v, dict):
            return {k: one(x) for k, x in v.items()}
        return v
    return one(value)


def origin(url):
    m = ORIGIN.match(url or "") if isinstance(url, str) else None
    return m.group(1).lower() if m else None


def prepare(recording, app=None, api=None, rng=random):
    """(recording, {label: new value}): the recording as this replay plays it. Each fresh value is made new and put
    everywhere the recorded one is (start, lead-in, steps, setup), and the addresses the recording ran on (its `app`
    and `api`) are moved to where the app runs now. A step that is a command keeps it as it was recorded, with `swap`,
    what changes in it: its own recording says where the app ran."""
    values, made = {}, {}
    for v in recording.get("fresh") or []:
        new = fresh_value(v["value"], rng)
        values[v["value"]] = new
        made[v["label"]] = new

    def moved(key, now):
        old, new = origin(recording.get(key)), origin(now)
        return dict(values, **({old: new} if old and new and old != new else {}))
    # The browser's addresses are the app's; the setup's, the API's (the two can share one address).
    played = substitute({k: recording[k] for k in ("start", "lead_in", "steps", "place") if k in recording},
                        moved("app", app))

    def command(step):
        run = step["command"].get("run") or {}
        now = ((origin(run.get(k)), origin(v)) for k, v in (("app", app), ("api", api)))
        return dict(step, swap=dict(values, **{old: new for old, new in now if old and new and old != new}))
    if "steps" in played:
        played["steps"] = [command(was) if "command" in was else step
                           for step, was in zip(played["steps"], recording["steps"])]
    if "setup" in recording:
        played["setup"] = substitute(recording["setup"], moved("api", api))
    if origin(app) and recording.get("app"):
        played["app"] = origin(app)
    return dict(recording, **played), made


# ------------------------------------------------------------------------------------------------------ setup

class SetupFailed(Exception):
    """A setup request that did not work: `reason` in plain words."""

    def __init__(self, reason):
        Exception.__init__(self, reason)
        self.reason = reason


def _dig(value, path):
    for part in path.split("."):
        if isinstance(value, dict) and part in value:
            value = value[part]
        elif isinstance(value, list) and part.isdigit() and int(part) < len(value):
            value = value[int(part)]
        else:
            return None
    return value


def _fill(value, saved):
    """`value` with each {{name}} filled in from `saved`: a string that is one reference alone becomes the saved value
    as it is (a number stays a number), a reference inside other text its text."""
    if isinstance(value, str):
        whole = REFERENCE.fullmatch(value.strip())
        if whole and value.strip() == value:
            return saved[whole.group(1)]
        return REFERENCE.sub(lambda m: str(saved[m.group(1)]), value)
    if isinstance(value, list):
        return [_fill(x, saved) for x in value]
    if isinstance(value, dict):
        return {k: _fill(x, saved) for k, x in value.items()}
    return value


def run_setup(requests, api, login=None, timeout=REQUEST_TIMEOUT_S, opener=None):
    """Sends a recording's setup requests (app/docs/shapes-replay.md) in order and returns what they saved. A path is
    on the slot's API address (`api`); the requests share cookies; {{login_email}} and {{login_password}} are the
    stack's login file's (`login`). Raises SetupFailed, in plain words, at the first one that doesn't work."""
    import http.cookiejar
    import urllib.error
    import urllib.request
    if opener is None:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                             urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    saved = {k: v for k, v in (("login_email", (login or {}).get("email")),
                               ("login_password", (login or {}).get("password"))) if v}
    for n, req in enumerate(requests, 1):
        what = ("“%s”" % req["what"]) if req.get("what") else "request %d of %d" % (n, len(requests))
        try:
            url = _fill(req["url"], saved)
            headers = _fill(req.get("headers") or {}, saved)
            body = _fill(req["body"], saved) if "body" in req else None
        except KeyError:
            raise SetupFailed("its setup needs the stack's login, and the stack has no login file")
        if not isinstance(url, str):
            url = str(url)
        if url.startswith("/"):
            if not api:
                raise SetupFailed("the app's address isn't known")
            url = api.rstrip("/") + url
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            if not any(k.lower() == "content-type" for k in headers):
                headers = dict(headers, **{"Content-Type": "application/json"})
        request = urllib.request.Request(url, data=data, headers={k: str(v) for k, v in headers.items()},
                                         method=req["method"])
        try:
            with opener.open(request, timeout=timeout) as resp:
                raw = resp.read()
        except urllib.error.HTTPError as e:
            raise SetupFailed("%s of its setup didn't work: the app answered %d" % (what, e.code))
        except (OSError, ValueError):
            raise SetupFailed("%s of its setup didn't work: the app didn't answer" % what)
        if req.get("save"):
            try:
                answer = json.loads(raw.decode("utf-8", "replace") or "null")
            except ValueError:
                raise SetupFailed("%s of its setup didn't answer as it did when the test ran" % what)
            for name, path in req["save"].items():
                got = _dig(answer, path)
                if got is None:
                    raise SetupFailed("%s of its setup didn't answer as it did when the test ran" % what)
                saved[name] = got
    return saved


# ------------------------------------------------------------------------------------------------ the player

def player_plan(recording, endpoint, task_dir, secrets, pace=PACE_S, first=1, of=None, tab=None):
    """What lib/flowplay.js plays: the browser's debugging address, the start page, the lead-in and the steps (the
    recording's validated actions), the folder an upload's files are in, the secrets an action names (`secret`) and
    the pace. Its steps are the test's `first` and on, `of` them in all. `tab`: it goes on in the tab the test's earlier
    steps left, with no start or lead-in of its own. `signin`: where in the lead-in its sign-in form is first filled
    (its end, for one in the steps), the field, and the app's host, so the player gets to that form whoever the browser is
    signed in as (reach). Written to a file only this user can read, which the player reads once and Flow then removes."""
    steps, start = recording.get("steps") or [], None if tab else recording.get("start")
    lead = [] if tab else recording.get("lead_in") or []
    if lead and lead[0].get("do") != "goto" and start:
        # A recording from before 0.6.6 can begin in the middle of the page the test before left.
        lead = [{"do": "goto", "url": start}] + lead
    acts = lead + [a for s in steps for a in s.get("actions") or []]
    at = None if tab else flowreplay.signin_at(acts)
    signin = {"at": min(at, len(lead)), "field": acts[at]["target"], "in_steps": at >= len(lead),
              "host": urlsplit(recording.get("app") or start or "").hostname} if at is not None else None
    return {"endpoint": endpoint, "start": start, "lead_in": lead, "signin": signin, "tab": tab, "first": first,
            "of": len(steps) if of is None else of, "steps": steps,
            "place": None if tab or steps else recording.get("place"), "files": str(task_dir),
            "secrets": {k: v for k, v in (secrets or {}).items() if v}, "pace_ms": int(round(pace * 1000)),
            "action_timeout_ms": ACTION_TIMEOUT_S * 1000, "navigation_timeout_ms": NAVIGATION_TIMEOUT_S * 1000,
            "settle_ms": SETTLE_MS}


def write_plan(task_dir, plan):
    """The player's plan in a file only this user can read (it can hold the login password). Returns its path."""
    folder = Path(task_dir) / FOLDER
    folder.mkdir(parents=True, exist_ok=True)
    fd, path = tempfile.mkstemp(prefix=".play-", suffix=".json", dir=str(folder))
    with os.fdopen(fd, "w") as f:
        json.dump(plan, f)
    os.chmod(path, 0o600)
    return path


PLAYER_EVENTS = ("ready", "tab", "lead_in", "started", "step", "done", "broke", "error")


def player_line(raw):
    """One line the player printed, as {ev, ...} when it is one of its events (lib/flowplay.js), else None."""
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("ev") not in PLAYER_EVENTS:
        return None
    ev = data["ev"]
    if ev == "tab" and not isinstance(data.get("target"), str):
        return None
    if ev == "step" and not (isinstance(data.get("n"), int) and isinstance(data.get("of"), int)):
        return None
    if ev in ("broke", "error"):
        if not isinstance(data.get("reason"), str) or not data["reason"].strip():
            return None
        if ev == "broke" and data.get("phase") not in ("lead_in", "start", "step"):
            return None
    return data


# --------------------------------------------------------------------------------------------- the outcome

def state_path(task_dir, sid):
    return Path(task_dir) / FOLDER / ("%s.json" % sid)


def save_state(task_dir, sid, data, ran=None):
    """Keeps a test's replay state (replays/<ID>.json): what it is doing now, or how it ended. A replay that couldn't
    do a step in the page also leaves its call-out (broke-<ID>.json, see callout), which a later replay that stops or is
    taken over leaves as it is; one that plays every step takes it away (the recording matches the app again). A command
    that ended differently (`at` "command") leaves none: how a command ends hangs on what the earlier runs of it left
    behind as much as on the change, so it is said on the replay and nowhere else. `ran`: when
    the test's last result came as the replay broke (bin/flow `scenario_ran`), so a later one is told from it
    exactly. A replay of an `earlier` run's steps leaves and clears none: the app may well have changed since."""
    _write(state_path(task_dir, sid), dict(data, replay=VERSION, id=sid))
    if data.get("earlier"):
        return  # an earlier run's steps (lib/flowearlier.py): how they play says nothing of the test's last result
    if data.get("state") == "broke" and data.get("at") != "command":
        _write(callout_path(task_dir, sid), {
            "replay": VERSION, "id": sid, "recording": data.get("recording"), "run": data.get("run"),
            "at": data.get("ended") or data.get("started"), "step": data.get("step") or 0, "of": data.get("of") or 0,
            "name": data.get("name") or "", "reason": data.get("reason") or "", "message": data.get("message") or "",
            **({"ran": ran} if isinstance(ran, str) and ran else {})})
    elif data.get("state") == "done":
        _unlink(callout_path(task_dir, sid))


# ------------------------------------------------------------------------------------- a broken replay, called out

def callout_path(task_dir, sid):
    return Path(task_dir) / FOLDER / ("broke-%s.json" % sid)


def valid_callout(data):
    if not isinstance(data, dict) or data.get("replay") != VERSION:
        return False
    if not (isinstance(data.get("id"), str) and SCENARIO_ID.match(data["id"])):
        return False
    if not all(isinstance(data.get(k), str) and data[k] for k in ("recording", "at", "message")):
        return False
    if not all(isinstance(data.get(k), int) and not isinstance(data.get(k), bool) and data[k] >= 0
               for k in ("step", "of")):
        return False
    if data.get("ran") is not None and not isinstance(data["ran"], str):
        return False
    return all(isinstance(data.get(k), str) for k in ("name", "reason"))


def callout(task_dir, sid, recorded, ran_at=None):
    """The call-out of test `sid`'s replay that couldn't do a step (design.md section 41, "A replay that broke"), while
    it stands: {step, of, name, reason, message, at}, or None. It stands until the person acts: a test pass that ran
    the test since (`ran_at`, the test's last result's time, bin/flow `scenario_ran`: another than the one it had when
    the replay broke, or, for a call-out that doesn't say, a later one), a newer recording than the one it broke on
    (`recorded`, the recording's; None: the test has no recording now), or a later replay that played every step
    (save_state). Nothing else clears it: not a restart, not another session, not a replay that was stopped or taken
    over."""
    data = _read(callout_path(task_dir, sid))
    if not valid_callout(data) or not recorded or data["recording"] != recorded:
        return None
    if isinstance(ran_at, str):
        if "ran" in data and ran_at != data["ran"]:
            return None
        if "ran" not in data and ran_at[:19] > data["at"][:19]:
            return None
    return {k: data[k] for k in ("step", "of", "name", "reason", "message", "at")}


def callouts(task_dir, recordings, ran=None):
    """{scenario id: callout, with `test`: the test's name} for each of the card's tests whose replay broke and still
    stands. `recordings` is
    lib/flowreplay.py; `ran` is {scenario id: when its last result came} (bin/flow `scenario_ran`)."""
    out = {}
    for f in sorted((Path(task_dir) / FOLDER).glob("broke-*.json")):
        sid = f.stem[len("broke-"):]
        if not SCENARIO_ID.match(sid):
            continue
        rec = recordings.load(Path(task_dir) / recordings.FOLDER / ("%s.json" % sid))
        got = callout(task_dir, sid, rec.get("recorded") if rec else None, (ran or {}).get(sid))
        if got:
            out[sid] = dict(got, test=rec["name"])
    return out


def valid_state(data):
    if not isinstance(data, dict) or data.get("replay") != VERSION or data.get("state") not in STATES:
        return False
    if not (isinstance(data.get("id"), str) and SCENARIO_ID.match(data["id"])):
        return False
    if not all(isinstance(data.get(k), str) for k in ("recording", "started")):
        return False
    for k in ("step", "of"):
        if k in data and not (isinstance(data[k], int) and not isinstance(data[k], bool) and data[k] >= 0):
            return False
    for k in ("ended", "name", "reason", "code", "message", "set_up", "setting_up", "tab", "run", "at", "differs", "after",
              "earlier"):
        if k in data and data[k] is not None and not isinstance(data[k], str):
            return False
    return True


def load_state(task_dir, sid):
    """A test's replay state, or None when there is none or it does not hold the shape. One still `playing` whose
    process has gone (the machine restarted, it was killed) reads as stopped where it was."""
    data = _read(state_path(task_dir, sid))
    if not valid_state(data):
        return None
    if data["state"] == "playing" and not _alive(data.get("pid")):
        data = dict(data, state="stopped", message=ended_message("stopped", step=data.get("step"), of=data.get("of")))
    return data


def load_states(task_dir):
    """{scenario id: state} for every test of the card that was replayed."""
    out = {}
    for f in sorted((Path(task_dir) / FOLDER).glob("*.json")):
        sid = f.stem
        if SCENARIO_ID.match(sid):
            data = load_state(task_dir, sid)
            if data:
                out[sid] = data
    return out


def in_terminal(task_dir):
    """(scenario id, state) of the card's replay in a terminal whose process runs now: it plays (`playing`), it ended and
    the terminal is still open, or the person took it over (`taken_over`: the process is their shell). None when there
    is none; the newest when a window left more than one."""
    live = [(s["started"], k, s) for k, s in load_states(task_dir).items()
            if s.get("terminal") and _alive(s.get("pid")) and _locked(terminal_lock(task_dir, k))]
    return max(live, key=lambda x: x[:2])[1:] if live else None


def terminal_lock(task_dir, sid):
    return Path(task_dir) / FOLDER / ("terminal-%s.lock" % sid)


def lock_terminal(task_dir, sid):
    """Holds the lock a replay in a terminal keeps for as long as its process lives, as itself or as the person's shell
    (Session.shell passes it on): a process id alone may since be another program's, which must never be signalled.
    Returns the open file."""
    path = terminal_lock(task_dir, sid)
    path.parent.mkdir(parents=True, exist_ok=True)
    f = open(str(path), "w")
    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
    return f


def _locked(path):
    try:
        with open(str(path)) as f:
            fcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except OSError:
        pass
    return False


def last_ended(task_dir, sid=None):
    """(scenario id, state) of the card's replay that ended last (test `sid`'s, when given) and left its page in a tab
    of Flow's browser (`tab`): what the person takes over once a replay has ended. None when there is none."""
    states = load_states(task_dir)
    if sid is not None:
        states = {sid: states[sid]} if sid in states else {}
    ended = [(s.get("ended") or "", k, s) for k, s in states.items() if s["state"] in ENDINGS and s.get("tab")]
    if not ended:
        return None
    _, k, s = max(ended, key=lambda x: (x[0], x[1]))
    return k, s


# Why a test has no recording to replay (lib/flowreasons.json): no steps of a browser test were recorded, or the
# commands of one that ran some (lib/flowcommands.py NO_COMMANDS), the test only sends requests, or Flow hasn't run it.
NOT_KEPT = "cant_replay.not_kept"
REQUESTS = "cant_replay.requests"
NOT_RUN = "cant_replay.not_run"
# One whose commands can be replayed, asked for where there is no terminal to run them in.
NOT_BROWSER = "cant_replay.not_browser"


def no_recording(task_dir, sc, reg=None):
    """Why test `sc` (its entry in the card's record, or its id) has no recording to replay, as a cant_replay code:
    every test has one, so none is ever left without a word. A browser test, one whose last result has a video
    (lib/flowscenarios.py video, with the card's registry `reg`) or that ran through the app's pages (`via` "ui"), is
    one no steps were recorded of (NOT_KEPT): tested by a Flow from before recordings, or last by a pass that used no
    browser Flow reads (one that ran where none are recorded says so itself, bin/flow replays_settled). One Flow has not run (no result yet, or it waits on something) is NOT_RUN; one that
    sent requests, REQUESTS; one that ran commands, NO_COMMANDS; any other is NOT_KEPT too: Flow has nothing of how it ran."""
    import flowproof
    import flowscenarios

    if not isinstance(sc, dict):
        sc = next((x for x in flowproof.scenarios(task_dir) if str(x["id"]) == str(sc)), {"id": str(sc)})
    sid = str(sc.get("id"))
    if flowscenarios.video(task_dir, sid, reg if reg is not None else flowscenarios.registry(task_dir)):
        return NOT_KEPT
    if sc.get("result") not in ("pass", "fail"):
        return NOT_RUN
    if sc.get("via") == "ui":
        return NOT_KEPT
    kinds = {x.get("kind") or ("cli" if "cast" in x else "http") for x in sc.get("exchanges") or []
             if isinstance(x, dict)}
    if "cli" in kinds or sc.get("via") in ("cli", "suite"):
        return NO_COMMANDS
    return REQUESTS if "http" in kinds or sc.get("via") == "api" else NOT_KEPT


def scenario_of(record, sid):
    return next((x for x in record.get("scenarios") or [] if str(x.get("id")) == sid), None)


def recording(task_dir, sid, recordings, record, worktree, terminal=True, page=True, reg=None):
    """What a replay of test `sid` plays, from everything recorded of it, or a cant_replay code (a string) of why it
    can't be replayed. A recording is lib/flowreplay.py's (`recordings`), with the test's commands among its steps, each
    {name, command: lib/flowcommands.py steps()'s} where a page step is {name, actions}, in the order they ran: `times`
    (when each page step began) against when each command did; without it, the page's steps first. `record` is the card's
    (lib/flowproof.py read). `terminal` False: there is no terminal to run commands in (an app from before them, a
    replay started without one), so only the page is played; `page` False: no browser. Where one part of a test can't be
    replayed and the other can, the other is, with `left_out`: {part: page | commands, reason}."""
    sc = scenario_of(record, sid)
    rec = recordings.load(Path(task_dir) / recordings.FOLDER / ("%s.json" % sid))
    commands = flowcommands.steps(task_dir, sc) if sc else []
    why = {"page": None if rec is None or rec["replayable"] else rec["reason"],
           "commands": flowcommands.why_not(commands, task_dir, worktree) if commands else None}
    if commands and why["page"] == recordings.WHY_NO_STEPS:
        why["page"] = rec = None  # it only looked at a page: there is nothing to leave out
    if rec is not None and rec["replayable"] and commands and not page:
        why["page"] = "cant_replay.no_browser"
    play_page = rec is not None and why["page"] is None
    play_commands = bool(commands) and why["commands"] is None and terminal
    if not play_page and not play_commands:
        if why["page"] or (terminal and why["commands"]):
            return why["page"] or why["commands"]
        return NOT_BROWSER if commands else no_recording(task_dir, sc or sid, reg)
    if not play_commands:
        return dict(rec, **({"left_out": {"part": "commands", "reason": why["commands"]}} if terminal and
                            why["commands"] else {}))
    if play_page:
        times = rec.get("times")
        timed = isinstance(times, list) and len(times) == len(rec["steps"]) \
            and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in times)
        steps = [(times[i] if timed else 0, s) for i, s in enumerate(rec["steps"])]
        out = dict(rec)
    else:
        steps = []
        out = {"replay": VERSION, "id": sid, "name": " ".join(str(sc.get("name") or "").split()) or "This test",
               "recorded": flowcommands.key(commands), "replayable": True, "start": None, "lead_in": []}
        for k, v in (("setup", recordings.clean_setup(sc.get("setup"))), ("needs", recordings.clean_needs(sc.get("needs")))):
            if v:
                out[k] = v
        if why["page"]:
            out["left_out"] = {"part": "page", "reason": why["page"]}
    steps += [(c["at"], {"name": c["name"], "command": c}) for c in commands]
    out["steps"] = [s for _, s in sorted(steps, key=lambda x: x[0])]
    out["fresh"] = fresh_of(record, out)
    return out


def fresh_of(record, rec):
    """The card's values made new for each replay (`fresh` in the report's `values`) that this recording uses anywhere."""
    used = json.dumps([rec.get(k) for k in ("start", "lead_in", "steps", "setup", "needs")], ensure_ascii=False)
    found = {v["value"]: v for v in rec.get("fresh") or []}
    for v in record.get("values") or []:
        if isinstance(v, dict) and v.get("fresh") is True and isinstance(v.get("label"), str) \
                and isinstance(v.get("value"), str) and v["value"].strip() and json.dumps(v["value"])[1:-1] in used:
            found.setdefault(v["value"], {"label": v["label"], "value": v["value"]})
    return list(found.values())


def parts(rec):
    """A recording's steps in the stretches it plays them in: [{kind: page | commands, first (its first step's number),
    steps}]. A page it only looks at (a start, no page steps) is a stretch of its own, first."""
    out = []
    if rec.get("start") and not any("actions" in s for s in rec["steps"]):
        out.append({"kind": "page", "first": 1, "steps": []})
    for n, s in enumerate(rec["steps"], 1):
        kind = "commands" if "command" in s else "page"
        if not out or out[-1]["kind"] != kind:
            out.append({"kind": kind, "first": n, "steps": []})
        out[-1]["steps"].append(s)
    return out


def view(task_dir, recordings, folder, task, offered=True, why_not=None, terminal=False):
    """What the app shows of a card's replays (GET /api/tasks/<t>/replay, `flow replay --status --json`):
    {offered, why_not, reason, every, now, tests}. `tests`: every test of the card (`every` true says so: an engine
    without it lists browser tests only), {name, replayable, steps?, commands?, left_out?, reason?, why?, last?}: one
    Flow can replay with its `steps`, and where some of them are commands `commands`, for each step its command or null;
    one it can't with its `reason` ({code, fields}, a cant_replay code of lib/flowreasons.json) and `why`, those words
    (what an app from before the codes shows), and with `earlier` ({at, steps}) when the steps of an earlier run can
    still be played, which a replay then does (lib/flowearlier.py); `left_out`, {part: page | commands, reason} for the part of the test that
    isn't played; `last`, its last replay's state (its `code`, why it ended where that has words of its own, as {code,
    fields}). A test with no recording says why (no_recording). `terminal`: the asker can open a terminal for a test that
    runs commands (an older app can't, and is told such a test can't be replayed). `now`: the replay that goes on when it
    is this card's, in Flow's browser or a terminal ({state: playing | yours, scenario, name, step?, of?, setting_up?,
    waits?, tab?}; `tab`, the browser tab it plays in, once it has one, so the app shows that tab), else null. Where this
    machine's Flow has no browser to replay in (`offered` false), `why_not` is the code of why, and the answer's
    `reason` that code, `why_not` its words. `recordings` is lib/flowreplay.py."""
    import flowearlier
    import flowproof
    import flowreasons
    import flowscenarios

    record, reg = flowproof.read(task_dir), flowscenarios.registry(task_dir)
    worktree = (_read(Path(task_dir) / "state.json") or {}).get("worktree") or ""
    names = {f.stem: rec["name"] for f in sorted((Path(task_dir) / recordings.FOLDER).glob("*.json"))
             for rec in [recordings.load(f)] if rec}
    for sc in record.get("scenarios") or []:
        name = " ".join(str(sc.get("name") or "").split())
        if name and SCENARIO_ID.match(str(sc["id"])):
            names.setdefault(str(sc["id"]), name)
    tests = {}
    for sid, name in names.items():
        rec = recording(task_dir, sid, recordings, record, worktree, terminal=terminal, page=offered, reg=reg)
        if isinstance(rec, str):
            one = {"name": name, "replayable": False, "reason": flowreasons.public(rec), "why": flowreasons.words(rec)}
            older = flowearlier.steps(task_dir, sid, reg) if offered else None
            if older:
                one["earlier"] = {"at": older["earlier"], "steps": [s["name"] for s in older["steps"]]}
                rec = older
        else:
            one = {"name": name, "replayable": True, "steps": [s["name"] for s in rec["steps"]]}
            if any("command" in s for s in rec["steps"]):
                one["commands"] = [s["command"]["command"] if "command" in s else None for s in rec["steps"]]
                one["page"] = any(p["kind"] == "page" for p in parts(rec))
            if rec.get("left_out"):
                one["left_out"] = dict(rec["left_out"], reason=flowreasons.public(rec["left_out"]["reason"]))
        last = load_state(task_dir, sid)
        if last:
            one["last"] = {k: v for k, v in last.items() if k not in ("replay", "pid", "code")}
            # Why it ended, as a code the app has words for (cant_replay.app_not_started), sent as reasons are.
            if flowreasons.is_known(last.get("code")):
                one["last"]["code"] = flowreasons.public(last["code"])
            # A replay of an earlier recording of the test (the test ran again since) is not this one's.
            one["last"]["current"] = isinstance(rec, dict) and last.get("recording") == rec["recorded"]
        tests[sid] = one
    now = held(folder) if folder else None
    if now and now.get("task") == task:
        state = load_state(task_dir, now["scenario"]) or {}
        now = {"state": now["state"], "scenario": now["scenario"], "name": now.get("name"),
               **({"tab": now["tab"]} if now.get("tab") else {})}
    else:
        sid, state = in_terminal(task_dir) or (None, {})
        now = {"state": "playing" if state["state"] == "playing" else "yours", "scenario": sid,
               "name": (tests.get(sid) or {}).get("name")} if state.get("state") in ("playing", "taken_over") else None
    if now and now["state"] == "playing":
        now.update({k: state[k] for k in ("step", "of", "setting_up", "waits") if state.get(k) is not None})
    return {"offered": bool(offered), "why_not": None if offered else flowreasons.terminal(why_not),
            "reason": None if offered else flowreasons.public(why_not), "every": True, "now": now, "tests": tests}


def ended_message(why, name=None, step=None, of=None, reason=None, differs=None, after=None):
    """How a replay ended, in one plain sentence (the event's `message`, the state's), and what went otherwise than when
    the test ran (`differs`). `after`: how it had ended when the person took it over, None while it played."""
    if why == "done":
        return "%s%s" % ("The replay played every step." if of != 0 else "The replay opened the page this test looked at.",
                         " " + differs if differs else "")
    if why == "taken_over" and (of == 0 or after):
        return "You took over."
    if why == "taken_over":
        return "You took over at step %d of %d." % (step, of) if step and of else "You took over before the first step."
    if why == "stopped":
        return "Replay stopped at step %d of %d." % (step, of) if step and of else "Replay stopped before the first step."
    if why == "broke":
        return "Couldn't do step %d, %s: %s" % (step or 0, name or "", reason or "")
    return "Couldn't set up this test: %s" % (reason or "it didn't work")
