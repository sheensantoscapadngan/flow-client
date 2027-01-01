"""A task's app, for the desktop app's browser pane (app/docs/design.md section 16).

Each build or review task can run its worktree in a slot of its repository's stack (`flow stack`). This module holds
what the pane needs and nothing more:

- `state(task_dir)`: the task's slot as one small object,
  `{state, url, api, error, log, holders, step, slot, stack, reloads, changed, pages?, gave_way?}`, where `state` is
  none | no_setup | starting | running | failed | stopped | busy. `url` is the slot's browser URL (the app's main
  process turns it into what the webview loads; the person never sees it). `holders` lists the tasks holding the
  slots when every slot is in use. `changed` says the worktree's code changed since the app started, for a stack
  whose profile says it does not reload code by itself (`reloads: false`). `pages`, while the slot runs: its pages
  beyond the app ([{id, name, kind: app|mail|tool, url, count?}], app/src/shared/pane-tabs.ts StackPage).
  `gave_way: {at, to}`, on an app that is not running because Flow stopped it to make room: when, and the title of
  the change whose app needed the room (lib/flowapi.py app_room); gone once the app is started again.
  `failed` with a start's own reason is said while it is still true: until the app has come up since, by any route
  (start_failed), not only until the pane's own next start.
- `act(task_dir, action, body)`: start, stop or restart the app, as NDJSON lines: `slot` (the state), `step`
  (building, restoring, starting, waiting), `output` (flow stack's own lines), then one `exit` line with the final
  state. "Run this PR" (`run-pr`) is start on a review task, whose worktree is the PR's head. A stop's `exit` says what
  it did in `result`: "stopped", "not running" (nothing to stop) or "error" (with `error`); a stop while this service
  is starting the app cancels the start, whose own stream then ends with `stopped: true` and no error.

Every change of state goes to the task's events.jsonl as a `slot` event. Everything runs through `flow stack`
(FLOW_STACK_BIN replaces it in tests), in the worktree, so ports and slots stay the engine's business.

An app runs while something uses it. Who used it last is in the task folder: the person, in the record of each start
they asked for here (RECORD: `started`, `action`); Flow's own work, in the note bin/flow ensure_slot leaves (USED).
`app_use(task_dir)` reads both, for the service's one check of whether an app may be stopped (lib/flowapi.py
app_idle).
"""
import fcntl
import hashlib
import json
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import flowpid
import flowprogress
import flowres

ACTIONS = ("start", "stop", "restart", "run-pr")
STEPS = ("building", "restoring", "starting", "waiting")
# "Building the app image, about 4 min" (flow stack's build_image).
BUILD_ABOUT = re.compile(r"Building .*?, about (\d+) min")
# `flow stack up`'s last line when a service stopped on a missing dependency (lib/flowstack.py start_slot).
MISSING_DEPENDENCY = re.compile(r"^(\S+) is missing (\S+?)(, even after its image was built again[^.]*)?\. Its log says: ",
                                re.M)
RECORD = ".app-slot.json"
# Flow's own use of the card's app (note_flow_use, flow_used): {started, at}, in seconds.
USED = ".app-used.json"
EVENT_LOG = "events.jsonl"
LIST_MAX_AGE = 3.0
# How long a good listing stands in for listings that fail (Preview.list_now).
LIST_KEEP_GOOD = 30.0
HEALTH_WAIT = 60
LOG_TAIL = 64 * 1024


class PreviewError(Exception):
    def __init__(self, code, message, reason=None):
        Exception.__init__(self, message)
        self.code = code
        self.reason = reason


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def emit(task_dir, kind, **fields):
    """One event in the task's events.jsonl, the way bin/flow's emit() writes them (same lock, same seq)."""
    try:
        with open(str(Path(task_dir) / ".events.lock"), "w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            path = Path(task_dir) / EVENT_LOG
            seq = 1
            if path.exists():
                with open(str(path), "rb") as f:
                    seq += sum(1 for _ in f)
            with open(str(path), "a") as f:
                f.write(json.dumps(dict({"seq": seq, "at": now(), "type": kind}, **fields)) + "\n")
    except OSError:
        pass


# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
alive = flowpid.alive


def _seconds(value):
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else 0


def flow_used(task_dir):
    """When Flow's own work (a test pass, a replay, the first tests) last started the card's app itself (`started`)
    and when it last used it (`at`: started it, or took it for a pass as it ran), in seconds; 0 where it never did,
    or the note cannot be read."""
    try:
        data = json.loads((Path(task_dir) / USED).read_text())
    except (OSError, ValueError):
        data = None
    data = data if isinstance(data, dict) else {}
    return {"started": _seconds(data.get("started")), "at": _seconds(data.get("at"))}


def note_flow_use(task_dir, started):
    """Notes that Flow's own work uses the card's app from now (bin/flow ensure_slot); `started`: it started the app
    itself, where otherwise it found it running. A note that cannot be written is dropped."""
    at = time.time()
    path = Path(task_dir) / USED
    try:
        tmp = path.with_name(USED + ".tmp")
        tmp.write_text(json.dumps({"started": at if started else flow_used(task_dir)["started"], "at": at}) + "\n")
        os.replace(str(tmp), str(path))
    except OSError:
        pass


def app_use(task_dir):
    """Who used the card's app last, from its folder: `acting`, the service starts or stops it now (a record that is
    `active` and whose owner lives); `person`, when the person last started it themselves (Start app, Try it, Run
    this PR, Restart: a record's `started` whose `action` is no stop); `flow_started` and `flow`, when Flow's own
    work last started it and last used it (flow_used). Every repository's record of the card counts
    (lib/flowmulti.py RepoPreview). Seconds, 0 where never."""
    acting, person = False, 0
    for path in sorted(Path(task_dir).glob(".app-slot*.json")):
        try:
            rec = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        if not isinstance(rec, dict):
            continue
        acting = acting or bool(rec.get("active") and alive(rec.get("owner")))
        if rec.get("action") in ("start", "restart", "run-pr"):
            person = max(person, _seconds(rec.get("started")))
    used = flow_used(task_dir)
    return {"acting": acting, "person": person, "flow_started": used["started"], "flow": used["at"]}


def step_of(line):
    """Which step a line of `flow stack up` output starts, or None."""
    low = line.lower()
    if "--build" in low and "run:" in low or "building" in low or re.search(r"\bbuild(ing)?\b.*image", low):
        return "building"
    if "restoring data" in low or "baseline" in low:
        return "restoring"
    if "waiting for the app" in low:
        return "waiting"
    if "starting the app" in low or re.search(r"container .* (creat|start)", low):
        return "starting"
    return None


def reason(output, code=None):
    """One plain line saying why `flow stack` failed."""
    text = output or ""
    low = text.lower()
    if "cannot connect to the docker daemon" in low or "is the docker daemon running" in low:
        return "Docker isn't running. Start Docker, then try again."
    if "docker: command not found" in low or "no such file or directory: 'docker'" in low:
        return "Docker isn't installed on this %s." % ("Mac" if sys.platform == "darwin" else "computer")
    if "not answering" in low:
        return "It didn't answer in time."
    if "port is already allocated" in low or "address already in use" in low:
        return "Another program is using this slot's port."
    # A service stopped on a dependency its image lacks, which flow stack built again once (lib/flowstack.py
    # start_slot): which one, said plainly; Show log has the log's own line.
    missing = MISSING_DEPENDENCY.search(text)
    if missing:
        return "%s can't find %s%s." % (missing.group(1)[:1].upper() + missing.group(1)[1:], missing.group(2),
                                        ", even after a rebuild" if missing.group(3) else "")
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    said = [l for l in lines if l.startswith("flow stack:")] or lines
    if not said:
        return "Starting it stopped without saying why."
    last = re.sub(r"^flow stack:\s*", "", said[-1])
    # An exit code is the log's detail, not a reason a person can act on: Show log has it.
    if re.search(r"\bexited\b", last, re.I):
        return "It stopped while it was starting."
    return (last[:1].upper() + last[1:])[:240]


def busy_text(output):
    return bool(re.search(r"all \d+ slots are (running|in use)|every slot is in use", output or "", re.I))


def no_setup_text(output):
    return "no stack profile" in (output or "")


class Preview:
    def __init__(self, flow_cmd, work_dir, env=None, health_wait=HEALTH_WAIT):
        """`flow_cmd` runs flow ([python, lib/flowboot.py, bin/flow]: bin/flow FLOW_CMD); `env()` gives the environment
        for every command."""
        self.flow_cmd = list(flow_cmd)
        self.work = Path(work_dir)
        self.env = env or (lambda: dict(os.environ))
        self.health_wait = health_wait
        self._lock = threading.Lock()
        # Each worktree's last listing and its last good one (listing, list_now), and the listings under way.
        self._lists = {}
        self._good = {}
        self._listing = set()
        # The `flow stack` command each task's action is running, and the starts a Stop has cancelled.
        self._procs = {}
        self._cancelled = set()
        self._progress = {}
        # room(task_dir, worktree) -> [titles]: makes room for the task's app as it is about to start, and says whose
        # apps it stopped for it (flow home sets it: lib/flowapi.py app_room). None: nothing makes room.
        self.room = None

    # ---------------------------------------------------------------------------------------- flow stack

    def stack_argv(self, *args):
        override = self.env().get("FLOW_STACK_BIN")
        return ([override] if override else self.flow_cmd + ["stack"]) + list(args)

    def run(self, args, cwd, timeout=60):
        try:
            r = subprocess.run(self.stack_argv(*args), cwd=str(cwd), env=self.env(), capture_output=True, text=True,
                               timeout=timeout)
            return r.returncode, r.stdout, r.stderr
        except (OSError, subprocess.SubprocessError) as e:
            return 1, "", str(e)

    def listing(self, worktree, fresh=False):
        """{stack, reloads, slots: [{number, url, api, running, worktree}]} for the worktree's stack, or
        {error, no_setup}. A real `flow stack ls` asks Docker about every slot, so a read answers from the last
        listing at once and lists again in the background once that is LIST_MAX_AGE old (list_later); only the first
        read of a worktree, and `fresh` (an action's own check), wait for `flow stack ls`."""
        key = str(worktree)
        with self._lock:
            hit = self._lists.get(key)
        if hit and not fresh:
            if time.time() - hit[0] >= LIST_MAX_AGE:
                self.list_later(worktree)
            return hit[1]
        return self.list_now(worktree, keep=not fresh)

    def list_now(self, worktree, keep=True):
        """`flow stack ls --json` now, kept for the next reads. A listing that fails within LIST_KEEP_GOOD of a good one
        keeps the good one (a Docker or CLI hiccup never shows the app as failed); after that the failure shows. An
        action's own check (`keep` false) always gets what `flow stack ls` said."""
        key = str(worktree)
        code, out, err = self.run(["ls", "--json"], worktree)
        data = None
        if code == 0:
            try:
                data = json.loads(out)
            except ValueError:
                data = self.parse_text(out)
        if data is None:
            data = {"error": reason(err + out, code), "no_setup": no_setup_text(err + out)}
        with self._lock:
            good = self._good.get(key)
            if keep and data.get("error") and not data.get("no_setup") and good \
                    and time.time() - good[0] < LIST_KEEP_GOOD:
                data = good[1]
            elif not data.get("error"):
                self._good[key] = (time.time(), data)
            self._lists[key] = (time.time(), data)
        return data

    def list_later(self, worktree):
        """list_now in the background, once per worktree at a time."""
        key = str(worktree)
        with self._lock:
            if key in self._listing:
                return
            self._listing.add(key)

        def run():
            try:
                self.list_now(worktree)
            finally:
                with self._lock:
                    self._listing.discard(key)
        threading.Thread(target=run, daemon=True).start()

    def forget(self):
        """After an action: the next read lists again, and no earlier listing stands in for a failing one."""
        with self._lock:
            self._lists.clear()
            self._good.clear()

    @staticmethod
    def parse_text(out):
        """`flow stack ls` from a flow without --json: SLOT URL STATUS WORKTREE columns."""
        slots = []
        for line in out.splitlines()[1:]:
            cols = line.split()
            if len(cols) >= 4 and cols[0].isdigit():
                slots.append({"number": int(cols[0]), "url": cols[1], "api": None, "running": cols[2] == "running",
                              "worktree": None if cols[-1] == "-" else cols[-1]})
        return {"stack": None, "reloads": True, "slots": slots}

    # ---------------------------------------------------------------------------------------- the task

    def task(self, task_dir):
        try:
            return json.loads((Path(task_dir) / "state.json").read_text())
        except (OSError, ValueError):
            raise PreviewError(500, "the task's state.json cannot be read")

    def listed(self, task_dir):
        """Whether the card's worktrees were listed already, so state() answers without waiting for `flow stack ls`;
        those not listed yet are listed in the background now. The board asks it first: it never waits on a
        listing, and shows the card's app once one is there."""
        state = self.task(task_dir)
        trees = [w for w in [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or []
                                                        if isinstance(l, dict)] if w and Path(w).is_dir()]
        with self._lock:
            missing = [w for w in trees if str(w) not in self._lists]
        for w in missing:
            self.list_later(w)
        return not missing

    def listed_since(self, task_dir, at):
        """Whether each of the card's worktrees was listed at or after `at` (seconds); one listed before it, or not
        yet, is listed in the background now. For a look that must not rest on a listing from before the app was
        started (lib/flowapi.py app_upkeep): the next look has the newer one."""
        state = self.task(task_dir)
        trees = [w for w in [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or []
                                                        if isinstance(l, dict)] if w and Path(w).is_dir()]
        with self._lock:
            old = [w for w in trees if str(w) not in self._lists or self._lists[str(w)][0] < at]
        for w in old:
            self.list_later(w)
        return not old

    def worktree(self, task_dir, state=None):
        """(worktree that runs in the slot, listing): the task's own, or the first linked worktree with a stack (as
        bin/flow's slot_worktree), so a change to a repository without an app runs the server it spans."""
        state = state or self.task(task_dir)
        candidates = [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or []
                                                if isinstance(l, dict)]
        first = None
        for wt in candidates:
            if not wt or not Path(wt).is_dir():
                continue
            listing = self.listing(wt)
            if first is None:
                first = (wt, listing)
            if not listing.get("no_setup"):
                return wt, listing
        if first is None:
            raise PreviewError(409, "the task's worktree no longer exists", "no_worktree")
        return first

    def record(self, task_dir):
        try:
            return json.loads((Path(task_dir) / RECORD).read_text())
        except (OSError, ValueError):
            return {}

    def save_record(self, task_dir, rec):
        path = Path(task_dir) / RECORD
        tmp = path.with_name(RECORD + ".tmp")
        tmp.write_text(json.dumps(rec) + "\n")
        os.replace(str(tmp), str(path))

    def update_record(self, task_dir, **patch):
        with self._lock:
            rec = self.record(task_dir)
            rec.update(patch)
            self.save_record(task_dir, rec)
            return rec

    def cards_listed(self):
        """Every card whose state can be read, in name order: [{task, title, kind, worktrees}], the worktrees its own
        and each linked repository's."""
        import flowtickets
        out = []
        for card in sorted(flowres.cards(self.work)):
            f = card / "state.json"
            try:
                st = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            if not isinstance(st, dict):
                continue  # a state.json that is no task holds no slot, and never hides the cards that do
            title = flowtickets.card_title(st, f.parent) or st.get("ticket") \
                or ((st.get("review") or {}).get("pr") or {}).get("title") or st.get("branch") or f.parent.name
            trees = [st.get("worktree")] + [l.get("worktree") for l in st.get("linked") or [] if isinstance(l, dict)]
            out.append({"task": f.parent.name, "title": title, "kind": st.get("kind") or "build",
                        "worktrees": [wt for wt in trees if wt]})
        return out

    def tasks_by_worktree(self):
        """{worktree: {task, title, kind}}: the card each worktree is of, the first by name where cards share one."""
        found = {}
        for c in self.cards_listed():
            for wt in c["worktrees"]:
                found.setdefault(wt, {"task": c["task"], "title": c["title"], "kind": c["kind"]})
        return found

    def fingerprint(self, worktree):
        """What code the worktree holds, by content: every tracked and untracked (not ignored) file's blob, so a
        commit of what already runs is no change, and an edit, a new file or a checkout is."""
        def git(*args, stdin=None):
            try:
                return subprocess.run(["git"] + list(args), cwd=str(worktree), input=stdin, capture_output=True,
                                      timeout=60).stdout
            except (OSError, subprocess.SubprocessError):
                return b""
        blobs = {}
        for row in git("ls-files", "-s", "-z").split(b"\0"):
            if b"\t" in row:
                meta, name = row.split(b"\t", 1)
                blobs[name] = meta.split()[1]
        changed = [n for n in git("diff", "--name-only", "-z").split(b"\0") if n]
        changed += [n for n in git("ls-files", "--others", "--exclude-standard", "-z").split(b"\0") if n]
        present = [n for n in changed if os.path.isfile(os.path.join(str(worktree), n.decode("utf-8", "replace")))]
        for n in set(changed) - set(present):
            blobs.pop(n, None)
        if present:
            hashed = git("hash-object", "--stdin-paths", stdin=b"\n".join(present) + b"\n").split()
            blobs.update(zip(present, hashed))
        h = hashlib.sha1()
        for name in sorted(blobs):
            h.update(name + b" " + blobs[name] + b"\n")
        return h.hexdigest()

    # ---------------------------------------------------------------------------------------- state

    def state(self, task_dir, emit_changes=True):
        task_dir = Path(task_dir)
        rec = self.record(task_dir)
        out = {"state": "none", "url": None, "api": None, "error": None, "log": rec.get("log"), "holders": [],
               "step": None, "slot": None, "stack": None, "reloads": True, "changed": False}
        try:
            wt, listing = self.worktree(task_dir)
        except PreviewError as e:
            out.update(state="failed", error=str(e))
            return self.seen(task_dir, out, emit_changes)
        active = rec.get("active") and alive(rec.get("owner"))
        if listing.get("no_setup"):
            out["state"] = "no_setup"
            return self.seen(task_dir, out, emit_changes)
        if listing.get("error"):
            out.update(state="starting" if active else "failed", error=listing["error"])
            return self.seen(task_dir, out, emit_changes)
        out.update(stack=listing.get("stack"), reloads=listing.get("reloads", True) is not False,
                   kind=listing.get("kind") or "web", try_commands=listing.get("try_commands") or [])
        slots = listing.get("slots") or []
        mine = next((s for s in slots if s.get("worktree") == str(wt)), None)
        if mine:
            out.update(slot=mine.get("number"), url=mine.get("url"), api=mine.get("api"))
            if mine.get("home"):
                out["home"] = mine["home"]
            if mine.get("web_apps"):
                # The profile's several web apps on the slot's one port (flow stack's `web_apps`).
                out["web_apps"] = mine["web_apps"]
            if isinstance(mine.get("pages"), list):
                # The running slot's pages beyond the app (flow stack's Stack.pages): the pane's named tabs.
                out["pages"] = mine["pages"]
        if active and rec.get("action") in ("start", "restart", "run-pr"):
            out.update(state="starting", step=rec.get("step"))
        elif mine and mine.get("running"):
            out["state"] = "running"
            if not out["reloads"] and rec.get("fingerprint"):
                out["changed"] = self.fingerprint(wt) != rec["fingerprint"]
        elif not active and self.start_failed(rec, wt, listing):
            # Show log is the failed attempt's own, whatever ran after it (a Stop has a log of its own).
            out.update(state="failed", error=rec["error"], log=rec.get("error_log") or rec.get("log"))
        elif slots and all(s.get("running") for s in slots):
            by_wt = self.tasks_by_worktree()
            out["state"] = "busy"
            out["holders"] = [dict({"slot": s.get("number"), "worktree": s.get("worktree"), "task": None, "title": None,
                                    "kind": None}, **by_wt.get(s.get("worktree") or "", {})) for s in slots]
        elif mine:
            out["state"] = "stopped"
        if out["state"] != "failed":
            out["error"] = None
        gave = self.gave_way(task_dir, out["state"], rec)
        if gave:
            out["gave_way"] = gave
        return self.seen(task_dir, out, emit_changes)

    @staticmethod
    def start_failed(rec, wt, listing):
        """Whether the record's failed start is still what is true of the app: it holds a reason, and the app has not
        come up since by any route (a test pass, a build, `flow stack up` in a terminal), which flow stack notes for
        each worktree whoever starts it (`ready` in its listing: lib/flowstack.py note_ready). Decided here, on every
        read, from what is recorded; the record keeps its reason until the pane's own next start clears it. A record
        from before the failure's time was kept (`error_at`) stands until then, as it always did."""
        if not rec.get("error"):
            return False
        at = _seconds(rec.get("error_at"))
        ready = listing.get("ready") if isinstance(listing, dict) else None
        return not (at and _seconds((ready if isinstance(ready, dict) else {}).get(str(wt))) > at)

    def gave_way(self, task_dir, state, rec=None):
        """{at, to} while the card's app is down because Flow stopped it to make room for another change's
        (set_gave_way): when, and that change's title. None once anyone started it again, the person here or Flow's
        own work (app_use), and while it runs or starts."""
        gave = (rec if rec is not None else self.record(task_dir)).get("gave_way")
        if not isinstance(gave, dict) or state in ("running", "starting"):
            return None
        use = app_use(task_dir)
        if max(use["person"], use["flow_started"]) >= _seconds(gave.get("since")):
            return None
        return {"at": gave.get("at"), "to": gave.get("to")}

    def set_gave_way(self, task_dir, to):
        """The card's app was stopped to make room for the app of the change titled `to`: kept in its record, for
        state(), and said as a `slot` event."""
        gave = {"at": now(), "to": to, "since": time.time()}
        self.update_record(task_dir, gave_way=gave)
        emit(task_dir, "slot", state="stopped", step=None, error=None, changed=False,
             gave_way={"at": gave["at"], "to": to})

    def seen(self, task_dir, out, emit_changes):
        """Records the state shown, and adds a `slot` event to the task when it differs from the last one."""
        if not emit_changes:
            return out
        sig = [out["state"], out["url"], out["error"], out["step"], out["changed"]]
        with self._lock:
            rec = self.record(task_dir)
            if rec.get("seen") == sig:
                return out
            rec["seen"] = sig
            try:
                self.save_record(task_dir, rec)
            except OSError:
                return out
        emit(task_dir, "slot", state=out["state"], step=out["step"], error=out["error"], changed=out["changed"])
        return out

    def log_text(self, task_dir):
        rec = self.record(task_dir)
        active = rec.get("active") and alive(rec.get("owner"))
        failed = bool(rec.get("error")) and not active
        if failed:
            # The failed attempt's log while state() still says it failed (start_failed), as state() gives it.
            try:
                failed = self.start_failed(rec, *self.worktree(task_dir))
            except PreviewError:
                pass
        name = (failed and rec.get("error_log")) or rec.get("log")
        path = Path(task_dir) / name if name else None
        if not path or not path.is_file():
            return {"log": None, "text": ""}
        with open(str(path), "rb") as f:
            f.seek(max(0, path.stat().st_size - LOG_TAIL))
            return {"log": name, "text": f.read().decode("utf-8", "replace")}

    # ---------------------------------------------------------------------------------------- actions

    def route(self, method, rest, task_dir, body):
        """(status, object or line iterator) for /api/tasks/<id>/app[/log]."""
        if method == "GET" and not rest:
            return 200, self.state(task_dir)
        if method == "GET" and rest == ["log"]:
            return 200, self.log_text(task_dir)
        if method == "POST" and not rest:
            return 200, self.act(task_dir, (body or {}).get("action"), body or {})
        raise PreviewError(404, "no such endpoint")

    def act(self, task_dir, action, body):
        """Starts, stops or restarts the task's app; returns its NDJSON lines (an iterator)."""
        task_dir = Path(task_dir)
        if action not in ACTIONS:
            raise PreviewError(400, "action is one of %s" % ", ".join(ACTIONS))
        slot = body.get("slot")
        if slot is not None and (not isinstance(slot, int) or isinstance(slot, bool) or slot < 1):
            raise PreviewError(400, "slot is a slot number")
        state = self.task(task_dir)
        if action == "run-pr" and (state.get("kind") or "build") != "review":
            raise PreviewError(400, "Run this PR is for review tasks")
        cancelled = False
        with self._lock:
            rec = self.record(task_dir)
            busy = rec.get("active") and alive(rec.get("owner"))
            # Stop while this service starts the app: the start is cancelled, then the slot goes down.
            cancel = busy and action == "stop" and rec.get("action") != "stop" and rec.get("owner") == os.getpid()
            if busy and not cancel:
                raise PreviewError(409, "the app is already %s" % ("stopping" if rec.get("action") == "stop"
                                                                    else "starting"), "busy")
        if cancel:
            cancelled = self.cancel(task_dir)
        with self._lock:
            rec = self.record(task_dir)
            if rec.get("active") and alive(rec.get("owner")):
                raise PreviewError(409, "the app is still starting and did not stop", "busy")
            rec.update(active=True, owner=os.getpid(), action=action, step=None, started=time.time())
            if action != "stop":
                rec["error"] = None
                rec.pop("gave_way", None)
            self.save_record(task_dir, rec)
        # The work runs on its own thread, so it finishes (and records how it ended) when the app goes away mid-start.
        out = queue.Queue()

        def work():
            try:
                for line in self.lines(task_dir, action, slot, dict(body, cancelled=cancelled)):
                    out.put(line)
            finally:
                out.put(None)

        threading.Thread(target=work, daemon=True).start()

        def lines():
            while True:
                item = out.get()
                if item is None:
                    return
                yield item
        return lines()

    def cancel(self, task_dir, wait=20):
        """Ends the start running for this task: its `flow stack` command is stopped, and the start ends without an
        error. True once the start has ended."""
        key = str(task_dir)
        with self._lock:
            self._cancelled.add(key)
            proc = self._procs.get(key)
        if proc is not None:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except OSError:
                pass
        try:
            deadline = time.time() + wait
            while time.time() < deadline:
                if not self.record(task_dir).get("active"):
                    return True
                time.sleep(0.1)
            return False
        finally:
            with self._lock:
                self._cancelled.discard(key)

    def cancelled(self, task_dir):
        return str(task_dir) in self._cancelled

    def lines(self, task_dir, action, slot, body):
        logs = task_dir / "logs"
        logs.mkdir(exist_ok=True)
        log = logs / ("app-slot-%s-%s.log" % (action, time.strftime("%Y%m%d-%H%M%S")))
        rel = str(log.relative_to(task_dir))
        final = {"code": 1, "error": None}
        try:
            wt, listing = self.worktree(task_dir)
            self.update_record(task_dir, log=rel)
            yield {"type": "flow", "event": "slot", "slot": self.state(task_dir)}
            if action != "stop":
                # How far along the start is, as every long command says it (lib/flowprogress.py): lines here, and
                # the task's progress.json for the card while no command of its own is running.
                self._progress[str(task_dir)] = flowprogress.Progress(
                    "app", flowprogress.STEPS["app"], first=3 if action == "restart" else 1,
                    path=task_dir / flowprogress.FILE if flowprogress.free(task_dir) else None)
                yield from self.progress_lines(task_dir)
            if listing.get("no_setup") and action != "stop":
                final["error"] = "This repository has no stack profile yet."
                return
            with open(str(log), "w") as out:
                if action == "stop":
                    # What Stop did, said as it was: "stopped", "not running" (nothing to stop), or "error".
                    which = (lambda s: s.get("number") == slot) if slot else (lambda s: s.get("worktree") == str(wt))
                    had = next((s for s in listing.get("slots") or [] if which(s)), None)
                    if not had and not body.get("cancelled"):
                        out.write("No slot is running this app: nothing to stop.\n")
                        final.update(code=0, error=None, result="not running")
                        return
                    code, text = yield from self.stream(task_dir, ["down"] + (["--slot", str(slot)] if slot else []),
                                                        wt, out)
                    if code != 0:
                        final.update(code=code, error=reason(text, code), result="error")
                    else:
                        self.forget()
                        still = next((s for s in self.listing(wt, fresh=True).get("slots") or []
                                      if which(s) and s.get("running")), None)
                        if still:
                            final.update(code=1, error="It is still running after Stop.", result="error")
                        else:
                            ran = body.get("cancelled") or (had or {}).get("running")
                            final.update(code=0, error=None, result="stopped" if ran else "not running")
                    if slot:
                        self.tell_holder(listing, slot)
                    return
                if action == "restart":
                    code, text = yield from self.stream(task_dir, ["restart"], wt, out, first="starting")
                else:
                    started = yield from self.start_change_app(task_dir, wt, out, body)
                    if started is None:
                        final.update(code=1, error=None, stopped=True)
                        return
                    code, text = started
                if code != 0 and self.cancelled(task_dir):
                    # Stopped by the person: not a failure, and the Stop that cancelled it takes the slot down.
                    final.update(code=code, error=None, stopped=True)
                    self.update_record(task_dir, error=None, error_log=None)
                    return
                if code != 0:
                    if busy_text(text):
                        final.update(code=code, error=None)
                        self.update_record(task_dir, error=None, error_log=None)
                    else:
                        final.update(code=code, error=reason(text, code))
                        self.update_record(task_dir, error=final["error"], error_log=rel, error_at=time.time())
                    return
                if self.record(task_dir).get("step") != "waiting":
                    self.set_step(task_dir, "waiting")
                    yield {"type": "flow", "event": "step", "step": "waiting"}
                    yield from self.progress_lines(task_dir)
                self.forget()
                api = next((s.get("api") or s.get("url") for s in self.listing(wt, fresh=True).get("slots") or []
                            if s.get("worktree") == str(wt)), None)
                if api and not self.answers(api, stop=lambda: self.cancelled(task_dir)):
                    if self.cancelled(task_dir):
                        final.update(code=1, error=None, stopped=True)
                        return
                    final["error"] = "It started but isn't answering."
                    out.write("\n%s did not answer within %d seconds\n" % (api, self.health_wait))
                    self.update_record(task_dir, error=final["error"], error_log=rel, error_at=time.time())
                    return
                self.update_record(task_dir, fingerprint=self.fingerprint(wt), error=None, error_log=None)
                final.update(code=0, error=None)
        except PreviewError as e:
            final["error"] = str(e)
        except Exception as e:  # the stream still ends with an exit line the app can show
            final["error"] = "%s: %s" % (type(e).__name__, e)
            self.update_record(task_dir, error=final["error"], error_log=rel, error_at=time.time())
        finally:
            if action != "stop":
                with self._lock:
                    self._cancelled.discard(str(task_dir))
            self.update_record(task_dir, active=False, step=None)
            self.forget()
            progress = self._progress.pop(str(task_dir), None)
            if progress:
                progress.end("done" if final["code"] == 0 else "stopped" if final.get("stopped") else "failed")
                yield dict(progress.event(), type="flow", event="progress")
            slot_state = self.state(task_dir)
            yield dict({"type": "flow", "event": "exit", "code": final["code"], "error": final["error"], "log": rel,
                        "stopped": bool(final.get("stopped")), "slot": slot_state},
                       **({"result": final.get("result")} if action == "stop" else {}))

    def start_change_app(self, task_dir, wt, out, body):
        """`flow stack up` for the card's app, in the card's slot (lib/flowbefore.py change_app, as bin/flow
        ensure_slot does): the slot the worktree holds, with its data kept; else the one the card's Before pass used.
        Decided and started under the card's start lock, so the Before pass never starts its old app beside it; while
        that pass has its old app up, this waits for it (saying so once), and an old app a cut-short pass left
        running is stopped first. Then room is made for it (`room`: an idle app of another card gives way), which it
        says. Yields the start's lines; returns (code, output), or None when Stop cancelled the wait."""
        import flowbefore
        said = False
        while True:
            with flowbefore.start_lock(task_dir, wait=False) as held:
                if held:
                    self.forget()
                    slots = self.listing(wt, fresh=True).get("slots") or []
                    plan = flowbefore.change_app(slots, wt, task_dir)
                    if not plan["wait"]:
                        for n in plan["stop"]:
                            code, _ = yield from self.stream(task_dir, ["down", "--slot", str(n)], wt, out)
                        for title in self.make_room(task_dir, wt):
                            line = "Stopped the app of %s to make room for this one." % title
                            out.write(line + "\n")
                            out.flush()
                            yield {"type": "flow", "event": "output", "text": line}
                        keep = plan["keep"] and not body.get("reset")
                        up = ["up"] + (["--keep-data"] if keep else []) + (
                            ["--prefer-slot", str(plan["prefer"])] if plan["prefer"] else [])
                        code, text = yield from self.stream(task_dir, up, wt, out)
                        if code != 0 and "flow stack up --build" in text and not self.cancelled(task_dir):
                            code, more = yield from self.stream(task_dir, up + ["--build"], wt, out, first="building")
                            text += more
                        return code, text
            if not said:
                said = True
                line = "Waiting for the look at the app as it was before the change to end..."
                out.write(line + "\n")
                out.flush()
                yield {"type": "flow", "event": "output", "text": line}
            for _ in range(10):
                if self.cancelled(task_dir):
                    return None
                time.sleep(0.2)

    def make_room(self, task_dir, wt):
        """Asks for room for the task's app (`room`), and returns the titles of the changes whose apps were stopped
        for it. Whatever goes wrong there, the start goes on as it would without."""
        if self.room is None:
            return []
        try:
            return [str(t) for t in self.room(task_dir, wt) or []]
        except Exception as e:  # noqa: BLE001 - making room is never why an app does not start
            print("flow home: could not make room for the app of %s: %s" % (Path(task_dir).name, e), file=sys.stderr,
                  flush=True)
            return []

    def set_step(self, task_dir, step):
        self.update_record(task_dir, step=step)
        self.state(task_dir)
        progress = self._progress.get(str(task_dir))
        if progress and step in STEPS:
            progress.step(STEPS.index(step) + 1)

    def progress_lines(self, task_dir):
        """The start's progress now, as a stream line (none for a stop)."""
        progress = self._progress.get(str(task_dir))
        if progress:
            yield dict(progress.event(), type="flow", event="progress")

    def stream(self, task_dir, args, wt, out, first=None):
        """Runs one `flow stack` command, yielding its steps and output; returns (code, output)."""
        out.write("$ flow stack %s\n" % " ".join(args))
        out.flush()
        step = None
        if first:
            step = first
            self.set_step(task_dir, step)
            yield {"type": "flow", "event": "step", "step": step}
            yield from self.progress_lines(task_dir)
        proc = subprocess.Popen(self.stack_argv(*args), cwd=str(wt), env=self.env(), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, universal_newlines=True,
                                start_new_session=True)
        with self._lock:
            self._procs[str(task_dir)] = proc
        text = []
        for raw in iter(proc.stdout.readline, ""):
            line = raw.rstrip("\n")
            out.write(raw)
            out.flush()
            text.append(line)
            found = step_of(line)
            if found and found != step and (step is None or STEPS.index(found) > STEPS.index(step)):
                step = found
                self.set_step(task_dir, step)
                yield {"type": "flow", "event": "step", "step": step}
                yield from self.progress_lines(task_dir)
            progress = self._progress.get(str(task_dir))
            if progress and line.strip():
                # A build says how long it should take, from the last build of that image here (lib/flowstack.py).
                about = BUILD_ABOUT.search(line)
                if about:
                    progress.expect(int(about.group(1)) * 60)
                    yield from self.progress_lines(task_dir)
                progress.output()
            if line.strip():
                yield {"type": "flow", "event": "output", "text": line}
        code = proc.wait()
        with self._lock:
            if self._procs.get(str(task_dir)) is proc:
                del self._procs[str(task_dir)]
        out.write("[exit %d]\n" % code)
        return code, "\n".join(text)

    def answers(self, url, stop=lambda: False):
        deadline = time.time() + self.health_wait
        while not stop():
            try:
                with urllib.request.urlopen(url, timeout=3) as r:
                    if r.status < 502:
                        return True
            except urllib.error.HTTPError as e:
                if e.code < 502:
                    return True
            except Exception:
                pass
            if time.time() >= deadline:
                return False
            time.sleep(0.5)

    def tell_holder(self, listing, slot):
        """Stopping another task's slot is a change of state for that task too."""
        holder = next((s.get("worktree") for s in listing.get("slots") or [] if s.get("number") == slot), None)
        found = self.tasks_by_worktree().get(holder or "")
        if found:
            self.forget()
            self.state(self.work / found["task"])
