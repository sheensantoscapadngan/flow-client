"""How far along a long command is, and roughly how long is left: one shape for every one (app/docs/shapes-progress.md).

A `progress` event (in a task's events.jsonl, or a line of a streamed route) is
  {command, phase, step, of, label, steps, count, detail, started, command_started, estimate_s, eta_s, later_s, took,
   last_output, pid, state}
`step` is 1-based and the steps are fixed per command (STEPS); `count` is a step's inner count ({done, of, unit}) when
it has one, and `detail` what is going on inside the step, when the command knows: each review with its state and how
long it took (review_detail), or each scenario of a test pass with its result so far and the one being tried
(lib/flowscenarios.py tried). `estimate_s` is the step's usual length, `later_s` the steps after it, `eta_s` what is
left of the whole command when it was written, `took` how long each step before this one took (seconds). `state` is
running, done, failed or stopped. `round` is a round of rework inside the step, when there is one (set_round: another
build attempt after the simplicity check, a round of the review-fix loop), with its own `started` and `estimate_s`;
`rework` says why the whole command redoes work on a change that already reached Discussion ("edits", "plan").

For a task, the running command keeps `progress.json` in the task folder current: a Ticker reads what the command is
doing (its stages in state.json, the agents it started and the files they wrote) every few seconds and at once on
every stage change, and appends a progress event whenever the step or a count changes. `last_output` is the last time
the command's agents wrote anything (its logs), kept in progress.json only. judge() turns that file into what status
shows: still running, stalled (nothing written for STALL_S while the process lives), or stopped (the process is gone).
Drafting a review's comments (`flow comments --draft-only`) runs beside the card's other commands, a test pass among
them, so it keeps its own file, DRAFTING_FILE; status reads both (current()).

Estimates are medians of earlier runs of the same step (durations.jsonl in flow's state folder): this repository's,
otherwise every repository's, otherwise the step's default."""
import calendar
import json
import os
import re
import statistics
import threading
import time
from datetime import datetime
from pathlib import Path

import flowlanes

# The review lanes in plain words, and the order they run and show in (lib/flowlanes.py).
LANE_NAMES = dict({x["id"]: x["name"] for x in flowlanes.BUILTIN},
                  # In a list of the reviews running ("Bugs, second look, security"), its comma would split it.
                  **{"review-bugs-codex": "Second look at bugs"})
LANE_ORDER = flowlanes.BUILTIN_IDS

FILE = "progress.json"
# The progress of drafting a review's comments, which runs beside whatever else runs on the card.
DRAFTING_FILE = "progress-drafting.json"
STALL_S = 300
TICK_S = 5
# How many of the latest runs of a step its estimate is the median of.
RECENT = 20
# A round of rework (Progress.set_round) as an event carries it, and how long one usually takes before any has run.
ROUND_FIELDS = ("kind", "n", "of", "why", "doing", "count", "estimate_s")
ROUND_DEFAULTS = {"round-build-building": 600, "round-build-checking": 300, "round-fix-fixing": 600,
                  "round-fix-reviewing": 600}


def stamp(t=None):
    """A progress time with this machine's offset ("2026-12-18T05:00:00+00:00"), so a reader in another zone reads
    the moment it was: the app on a Mac at UTC+8 showing a pass on a server at UTC would otherwise count the hours
    between the zones as time the step ran. The app's machine-time layer leaves a time with an offset alone."""
    return datetime.fromtimestamp(time.time() if t is None else t).astimezone().isoformat(timespec="seconds")


# A time with its offset, as stamp() writes it (a fraction, or Z for UTC, accepted too).
ZONED = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?(?:(Z)|([+-])(\d\d):?(\d\d))$")


def seconds(text):
    """Epoch seconds from an event time, or None: one with an offset (progress, as stamp() writes it) is that moment;
    one without (flow's other times, and progress an older flow wrote) is this machine's local time."""
    try:
        m = ZONED.match(str(text))
        if m:
            utc = calendar.timegm(time.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S"))
            east = 0 if m.group(2) else (int(m.group(4)) * 3600 + int(m.group(5)) * 60) * (-1 if m.group(3) == "-" else 1)
            return float(utc - east)
        return datetime.strptime(str(text)[:19], "%Y-%m-%dT%H:%M:%S").timestamp()
    except (TypeError, ValueError):
        return None


# ------------------------------------------------------------------------------------------------ estimates

def history_path():
    return Path(os.environ.get("FLOW_STATE_DIR") or os.path.expanduser("~/.local/state/flow")) / "durations.jsonl"


def remember(command, phase, repo, took):
    """One finished step's length, for later estimates. Never fails the command."""
    if not took or took < 1:
        return
    try:
        path = history_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(str(path), "a") as f:
            f.write(json.dumps({"command": command, "phase": phase, "repo": repo, "s": round(took), "at": stamp()}) + "\n")
    except OSError:
        pass


def estimate(command, phase, repo, default):
    """The step's usual length in seconds: the median of its latest runs on this repository, otherwise on every
    repository, otherwise `default`."""
    try:
        lines = history_path().read_text().splitlines()[-2000:]
    except OSError:
        lines = []
    mine, every = [], []
    for line in lines:
        try:
            x = json.loads(line)
        except ValueError:
            continue
        if x.get("command") != command or x.get("phase") != phase or not isinstance(x.get("s"), (int, float)):
            continue
        every.append(x["s"])
        if repo and x.get("repo") == repo:
            mine.append(x["s"])
    for found in (mine, every):
        if found:
            return int(statistics.median(found[-RECENT:]))
    return default


# ------------------------------------------------------------------------------------------------ one command

class Progress:
    """A long command's progress: `step(n)`, `count(done, of, unit)`, `output()` when it writes anything, `end(state)`.
    `emit(event)` gets each progress event (a dict); with `path`, progress.json there is kept current too. `steps`
    is [(phase, label, default seconds, ...)], or plain labels (each a phase of its own, 60 s by default)."""

    def __init__(self, command, steps, emit=None, repo=None, path=None, pid=None, clock=time.time, first=1,
                 rework=None):
        self.command, self.emit, self.repo = command, emit, repo
        self.steps = [(x, x, 60) if isinstance(x, str) else tuple(x[:3]) for x in steps]
        self.path, self.pid, self.clock = path, pid or os.getpid(), clock
        self.lock = threading.RLock()
        self.n = 0
        self.counted = None
        self.inside = None  # the step's detail
        self.began = self.clock()
        self.step_began = self.began
        self.last_output = self.began
        self.tail = []
        self.took = []  # each finished step's length, in seconds
        self.state = "running"
        self.estimates = [estimate(command, phase, repo, default) for phase, _, default in self.steps]
        # A round of rework inside the current step (set_round), and why the whole command redoes work on a change that
        # already reached a later stage (reworking): known from the start, so even the first event says it.
        self.round = None
        self.rework = rework
        self.step(first)

    def event(self):
        phase, label, _ = self.steps[self.n - 1]
        now = self.clock()
        est = self.estimates[self.n - 1]
        later = sum(self.estimates[self.n:])
        r = self.round
        # In a round, what is left of the step is what is left of the round: each round has its own estimate.
        left = max((r["estimate_s"] - (now - r["began"])) if r else (est - (now - self.step_began)), 0) + later
        return {"command": self.command, "phase": phase, "step": self.n, "of": len(self.steps), "label": label,
                "steps": [s[1] for s in self.steps], "count": self.counted, "detail": self.inside,
                "started": stamp(self.step_began),
                "command_started": stamp(self.began), "estimate_s": est, "later_s": later,
                "eta_s": int(left) if self.state == "running" else 0, "took": list(self.took),
                "last_output": stamp(self.last_output),
                "pid": self.pid, "state": self.state,
                "round": dict({k: r[k] for k in ROUND_FIELDS}, started=stamp(r["began"])) if r else None,
                "rework": self.rework}

    def _changed(self):
        ev = self.event()
        if self.emit:
            try:
                self.emit(ev)
            except Exception:  # noqa: BLE001 - progress never fails the command
                pass
        self._write(ev)

    def _write(self, ev=None):
        if not self.path:
            return
        try:
            tmp = Path(str(self.path) + ".tmp")
            tmp.write_text(json.dumps(dict(ev or self.event(), written=stamp(self.clock()), output=self.tail)) + "\n")
            os.replace(str(tmp), str(self.path))
        except OSError:
            pass

    def step(self, n, spans=None):
        """Moves to step `n` (1-based); a step already passed is never gone back to. `spans` is {step: (seconds,
        ran)} for the steps whose length their own work says (see `_close`)."""
        with self.lock:
            n = max(1, min(int(n), len(self.steps)))
            if n <= self.n or self.state != "running":
                return
            now = self.clock()
            if self.n:
                self._close(now, spans or {})
                # Steps passed over without being seen count as taking no time, unless their work says otherwise.
                self.took += [int((spans or {}).get(i, (0,))[0]) for i in range(self.n + 1, n)]
            if self.round and n > self.round["step"]:
                self._close_round(now)
            self.n, self.counted, self.inside, self.step_began = n, None, None, now
            self._changed()

    def set_round(self, kind, n, phase=None, doing=None, of=None, why=None, count=None):
        """A round of rework inside a step (app/docs/shapes-progress.md): another build attempt after the simplicity
        check sent it back (kind "build"; doing "building" or "checking"; why "simplicity"), or a round of the
        review-fix loop (kind "fix"; doing "fixing" `count` findings, or "reviewing" `count` fixes). It belongs to
        the step of `phase` (the current one, when that is already passed) and ends when the command moves past that
        step or another round starts. Each round has its own estimate, from earlier rounds of the same kind and doing,
        and its length is kept for them."""
        with self.lock:
            if self.state != "running":
                return
            r = self.round
            if r and (r["kind"], r["n"], r["doing"]) == (kind, n, doing):
                if (r["count"], r["why"]) != (count, why):
                    r.update(count=count, why=why)
                    self._changed()
                return
            now = self.clock()
            self._close_round(now)
            at = next((i + 1 for i, s in enumerate(self.steps) if s[0] == phase), self.n)
            key = "round-%s-%s" % (kind, doing or "")
            self.round = {"kind": kind, "n": int(n), "of": of, "why": why, "doing": doing, "count": count,
                          "step": max(at, self.n), "began": now, "key": key,
                          "estimate_s": estimate(self.command, key, self.repo, ROUND_DEFAULTS.get(key, 600))}
            self._changed()

    def _close_round(self, now, keep=True):
        """The round is over: its length is kept for the next estimate of a round like it (`keep`)."""
        if self.round:
            if keep:
                remember(self.command, self.round["key"], self.repo, now - self.round["began"])
            self.round = None

    def reworking(self, why):
        """The whole command redoes work on a change that already reached a later stage: "edits" (the code changed
        after it was tested) or "plan" (an approved change to its plan). The app says it inside that stage."""
        with self.lock:
            if why != self.rework and self.state == "running":
                self.rework = why
                self._changed()

    def _close(self, now, spans):
        """The current step is over: how long it took, kept for later estimates. A step whose work is a set of
        stages (the reviews) took as long as they ran, `spans[step] = (seconds, ran)`, not as long as this command
        spent in it: a rerun that found them already done passes it in seconds. Only work this command did (`ran`)
        is kept for estimates."""
        if self.n in spans:
            took, ran = spans[self.n]
            if ran:
                remember(self.command, self.steps[self.n - 1][0], self.repo, took)
        else:
            took = now - self.step_began
            remember(self.command, self.steps[self.n - 1][0], self.repo, took)
        self.took.append(int(took))

    def expect(self, seconds):
        """This step should take about `seconds` (a live estimate the work itself gives, such as an image build's
        from the last build of it)."""
        with self.lock:
            if self.state == "running" and seconds and int(seconds) != self.estimates[self.n - 1]:
                self.estimates[self.n - 1] = int(seconds)
                self._changed()

    def count(self, done, of, unit):
        with self.lock:
            counted = {"done": int(done), "of": int(of), "unit": unit} if of else None
            if counted != self.counted and self.state == "running":
                self.counted = counted
                self._changed()

    def detail(self, inside, counted=None):
        """What is going on inside the step now ({unit, now?, items}), or None, with its count (done, of, unit) when
        it has a new one: one event when either changes."""
        with self.lock:
            done, of, unit = counted or (None, None, None)
            counted = {"done": int(done), "of": int(of), "unit": unit} if of else self.counted
            if (inside != self.inside or counted != self.counted) and self.state == "running":
                self.inside, self.counted = inside, counted
                self._changed()

    def output(self, at=None, tail=None):
        """The command wrote something (at `at`, epoch seconds; `tail`, its last lines): kept in progress.json, not as
        an event."""
        with self.lock:
            at = self.clock() if at is None else at
            if at > self.last_output + 1:
                self.last_output = at
                if tail is not None:
                    self.tail = tail
                self._write()

    def end(self, state="done", spans=None):
        with self.lock:
            if self.state != "running":
                return
            if state == "done":
                self._close(self.clock(), spans or {})
            # The round shows how the command ended inside it; only a finished one is kept for estimates.
            if self.round and state == "done":
                remember(self.command, self.round["key"], self.repo, self.clock() - self.round["began"])
            self.state = state
            self._changed()


# ------------------------------------------------------------------------------------------------ a task's command

class Snap:
    """What a task's command is doing now, for STEPS' rules: its stages (state.json), the agents it started
    ([{label, start, end}]), the task folder's pending files, and when the command started."""

    def __init__(self, stages, procs, pending, began, now=None, names=None):
        self.stages, self.procs, self.pending, self.began = stages or {}, procs or [], pending, began
        self.now = time.time() if now is None else now
        # Each stage's name in plain words, where it is not a built-in lane (a person's own lanes: bin/flow).
        self.names = names or {}

    def running(self, *names):
        return any(_named(n, names) and (s or {}).get("status") == "running" for n, s in self.stages.items())

    def waiting(self, *names):
        """Whether a stage named is still to come in this command: queued by it (`queued_at`, set when the command
        decides to run the stage) and neither running nor finished since. A stage queued by an earlier command that
        stopped is not waited for, so it never holds a step."""
        for n, s in self.stages.items():
            s = s or {}
            queued = seconds(s.get("queued_at"))
            if not _named(n, names) or not queued or queued < self.began - 1 or s.get("status") in ("running", "failed"):
                continue
            finished = seconds(s.get("finished"))
            if not (finished and finished >= queued):
                return True
        return False

    def this_run(self, *names):
        """The stages named that ran (or run) in this command: running, or finished since it started."""
        out = []
        for n, s in self.stages.items():
            s = s or {}
            if not _named(n, names):
                continue
            finished = seconds(s.get("finished"))
            if s.get("status") == "running" or (finished and finished >= self.began - 1):
                out.append(s)
        return out

    def reached(self, *names):
        """Whether the command got to these stages: running now, or finished since it started (a step can be over
        between two looks)."""
        return self.running(*names) or bool(self.this_run(*names))

    def ran(self, *names):
        """The stages named that this command ran: this_run() without the ones it skipped (a review not needed for
        this change is marked done, skipped, before the others start)."""
        return [x for x in self.this_run(*names) if not x.get("skipped")]

    def span(self, *names):
        """How long the latest run of these stages took, in seconds, from the first starting to the last finishing
        (one still running: until now), or None. Stages that ran in parallel, or one after another with less than
        RUN_GAP_S between, are one run; an earlier run of some of them (a review rerun on its own, a review from
        before the author's push) is not part of the latest."""
        runs = []
        for n, x in self.stages.items():
            x = x or {}
            began = seconds(x.get("started"))
            ended = self.now if x.get("status") == "running" else seconds(x.get("finished"))
            if _named(n, names) and not x.get("skipped") and began and ended and ended >= began:
                runs.append((began, ended))
        if not runs:
            return None
        runs.sort()
        first, last = runs[0]
        for began, ended in runs[1:]:
            if began > last + RUN_GAP_S:
                first = began
            last = max(last, ended)
        return last - first

    def agents(self, prefix):
        return [p for p in self.procs if str(p.get("label") or "").startswith(prefix)]

    def wrote(self, name):
        return bool(self.pending) and (Path(self.pending) / name).exists()


# Stages that start within this long of the last one ending are one run (a review run again for the files it missed).
RUN_GAP_S = 60


def _named(name, names):
    base = name.split("@", 1)[0]
    return any(base.startswith(p) if p.endswith("-") else base == p for p in names)


def lane_name(stage, names=None):
    """A review stage in plain words: "Security", "Bugs, second look", "Simplicity", a person's own lane's name, with
    the linked repository it ran on ("Security (api)")."""
    base, _, repo = stage.partition("@")
    name = (names or {}).get(base) or LANE_NAMES.get(base) or re.sub(r"^review-(lane-)?", "", base).replace("-", " ")
    name = name[:1].upper() + name[1:]
    return "%s (%s)" % (name, repo) if repo else name


def review_detail(s, names):
    """Each review of this run (the stages `names`, a review not needed for the change left out), in the order the
    lanes run: {unit: "reviews", items: [{id, name, state: running|done|failed|waiting, started, took}]}, or None
    before any has run. `took` is a finished one's length in seconds; `started`, when a running one began."""
    items = []
    started_any = False
    for n, x in s.stages.items():
        x = x or {}
        if not _named(n, names) or x.get("skipped"):
            continue
        status, finished, began = x.get("status"), seconds(x.get("finished")), seconds(x.get("started"))
        if status == "pending":
            state = "waiting"
        elif status == "running":
            state = "running"
        elif finished and finished >= s.began - 1:
            state = "failed" if status == "failed" else "done"
        else:
            continue
        started_any = started_any or state != "waiting"
        items.append({"id": n, "name": lane_name(n, s.names), "state": state,
                      "started": x.get("started") if state == "running" and began else None,
                      "took": int(finished - began) if state in ("done", "failed") and began and finished
                      and finished >= began else None})
    if not started_any:
        return None
    order = {k: i for i, k in enumerate(LANE_ORDER)}
    items.sort(key=lambda i: (order.get(i["id"].split("@", 1)[0], len(order)), i["id"]))
    return {"unit": "reviews", "items": items}


def _reviews(*names):
    """The reviews step's count: how many of this run's reviews are done (review_detail's)."""
    def count(s):
        d = review_detail(s, names)
        if not d:
            return None
        return sum(1 for i in d["items"] if i["state"] in ("done", "failed")), len(d["items"]), "reviews"
    return count


def _parts(s):
    jobs = s.agents("doc-")
    return (sum(1 for j in jobs if j.get("end")), len(jobs), "parts") if jobs else None


# Each command's steps: (phase, label, default seconds, reached(snap), count(snap) -> (done, of, unit) | None[,
# stages]). The first step is where a command starts; a later one is current once reached() holds, and the command
# never goes back. `stages`, when given, are the stages that are the step's work: it took as long as they ran
# (Snap.span), however long the command spent in it. Labels are the app's words: short, plain, no command names.
STEPS = {
    "plan": [("plan", "Write the plan", 600, None, None),
             # The review's stage is written only when it ends; its agent says it has started.
             ("plan-review", "Review the plan", 300, lambda s: bool(s.agents("plan-review")) or s.reached("plan-review"),
              None)],
    # Sending the plan for review (flow approve): the writing pass on plan.md, then the plan review. A plan whose
    # wording needs no pass, or was already tidied as it reads now, is past the first step as soon as the review starts;
    # a plan already reviewed as it reads now has neither, and approve goes straight on to the run (its own steps).
    "approve": [("writing", "Tidy the plan's wording", 300, None, None),
                ("plan-review", "Review the plan", 300,
                 lambda s: bool(s.agents("plan-review")) or s.reached("plan-review"), None)],
    "run": [("implement", "Build it", 1200, None, None),
            ("simplicity", "Check it is as simple as it can be", 300, lambda s: s.reached("gate"), None, ("gate",)),
            ("reviews", "Review it", 600, lambda s: s.reached("review-"), _reviews("review-"), ("review-",)),
            ("autofix", "Fix what the reviews found", 900, lambda s: s.reached("autofix"), None),
            ("test", "Try it end to end", 900, lambda s: s.reached("test"), None)],
    "test": [("app", "Start the app", 180, None, None),
             ("test", "Try each scenario", 900, lambda s: s.reached("test"), None)],
    "finish": [("retest", "Run the tests again", 600, None, None),
               ("verify", "Check what changed", 300, lambda s: s.wrote("test-report.md"), None),
               ("pr", "Write the PR description", 180, lambda s: s.wrote("pr.md"), None)],
    "doc": [("doc", "Write the walkthrough", 900, None, _parts)],
    # Bringing in the base branch (flow update-base): a clean merge goes from the first step to the last.
    "update-base": [("merge", "Bring in the base branch", 30, None, None),
                    ("resolve", "Resolve the conflicts", 300, lambda s: bool(s.agents("implement-conflicts")), None),
                    ("check", "Check the merge", 300, lambda s: bool(s.agents("merge-check")), None)],
    # The walkthrough is written beside the reviews and the test pass; it is the step only once they are done.
    # The reviews include the gate (the simplicity review), which runs beside them. A review marked skipped before the
    # others start is not one that ran.
    # A review run again whose reviews were current (only its test pass, or nothing but the page, runs again) is past
    # them once its test pass ran: it writes the walkthrough after that, never still "trying it end to end".
    # A test pass this command queued (Snap.waiting) holds the walkthrough back too: between the last review ending and
    # the test stage starting, nothing runs, and the step must not move on in that gap (steps never go back).
    "review": [("reviews", "Review it", 600, None, _reviews("review-", "gate"), ("review-", "gate")),
               ("test", "Try it end to end", 900, lambda s: s.reached("test"), None),
               ("doc", "Write the walkthrough", 600,
                lambda s: bool(s.agents("doc-")) and not s.running("review-", "gate", "test")
                and not s.waiting("test") and bool(s.ran("review-") or s.this_run("test")),
                _parts)],
    # A follow-up round on someone else's PR (flow followup): your comments and the new commits checked (its reviews
    # run in a task of their own), then the test pass on the new head, which reruns what the new commits could affect.
    "followup": [("check", "Check your comments against them", 900, None, None),
                 ("test", "Try it end to end", 900, lambda s: s.reached("test"), None)],
    # Started by `flow comments --draft-only` itself (not by its name): posting is not drafting.
    "draft-comments": [("draft", "Write a comment for each finding raised", 90, None, None)],
    "stack-init": [("stack-init", "Work out how to run the app", 1800, None, None)],
    # Streamed (flow machine add|update --json): the steps are moved by the command itself.
    "machine-add": [("install", "Install what Flow needs", 300, None, None),
                    ("sign-ins", "Check the sign-ins", 30, None, None),
                    ("clone", "Put Flow there", 60, None, None),
                    ("autoupdate", "Turn on updates", 10, None, None),
                    ("sync", "Send your settings", 60, None, None),
                    ("doctor", "Check the machine", 60, None, None)],
    "machine-update": [("update", "Put this app's Flow there", 60, None, None)],
    # Moved by the home server (lib/flowapi.py, lib/flowpreview.py, lib/flowinbox.py) as the work goes.
    "fix": [("discuss", "Make the fixes", 600, None, None),
            ("check", "Check the edits", 300, None, None)],
    "app": [("building", "Get the app image", 30, None, None),
            ("restoring", "Restore its data", 60, None, None),
            ("starting", "Start it", 60, None, None),
            ("waiting", "Wait for it to answer", 60, None, None)],
    "glance": [("read", "Read the PR and its diff", 10, None, None),
               ("glance", "Say what it changes", 45, None, None)],
    "review-start": [("clone", "Get the code", 120, None, None),
                     ("card", "Make the review card", 20, None, None)],
}
def steps_for(command):
    return STEPS.get(command)


class Ticker:
    """Keeps a task's running command's progress current: every TICK_S, and at once on poke() (a stage change).
    `stages()` reads the task's stages, `procs()` the agents the command started; `logs` and `pending` are the task's
    folders, whose newest file is the last output."""

    def __init__(self, command, task_dir, logs, pending, stages, procs, emit, repo=None, clock=time.time, name=FILE,
                 names=None, rework=None):
        self.rules = steps_for(command)
        self.task_dir, self.logs, self.pending = Path(task_dir), logs, pending
        self.stages, self.procs, self.names = stages, procs, names
        self.progress = Progress(command, self.rules, emit=emit, repo=repo,
                                 path=self.task_dir / name, clock=clock, rework=rework)
        # A count the command knows itself, by step (flow test: the scenarios its progress file has results for):
        # count_from(phase) -> (done, of, unit) | None, for a step whose rule has no count of its own.
        self.count_from = None
        # What is going on inside a step the command knows itself (flow test: each scenario and the one being tried):
        # detail_from(phase) -> {unit, now?, items} | None, for a step whose work is not a set of reviews.
        self.detail_from = None
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def snap(self):
        return Snap(self.stages(), self.procs(), self.pending, self.progress.began, now=self.progress.clock(),
                    names=self.names)

    def spans(self, snap):
        """{step: (seconds, ran)} for the steps whose work is a set of stages that have run (STEPS)."""
        out = {}
        for i, rule in enumerate(self.rules):
            names = rule[5] if len(rule) > 5 else None
            took = snap.span(*names) if names else None
            if took is not None:
                out[i + 1] = (took, bool(snap.ran(*names)))
        return out

    def poke(self):
        try:
            snap = self.snap()
            reached = max([i for i, r in enumerate(self.rules) if i == 0 or (r[3] and r[3](snap))])
            if reached + 1 > self.progress.n:
                self.progress.step(reached + 1, self.spans(snap))
            rule = self.rules[self.progress.n - 1]
            counted = rule[4](snap) if rule[4] else None
            if not counted and self.count_from:
                counted = self.count_from(rule[0])
            if rule[0] == "reviews" and len(rule) > 5:
                inside = review_detail(snap, rule[5])
            else:
                inside = self.detail_from(rule[0]) if self.detail_from else None
            self.progress.detail(inside, counted)
            newest, path = latest_file([self.logs, self.pending])
            if newest:
                self.progress.output(newest, tail(path))
        except Exception:  # noqa: BLE001 - progress never fails the command
            pass

    def _loop(self):
        while not self.stop_event.wait(TICK_S):
            self.poke()

    def end(self, state):
        self.stop_event.set()
        self.poke()
        try:
            spans = self.spans(self.snap())
        except Exception:  # noqa: BLE001 - progress never fails the command
            spans = {}
        self.progress.end(state, spans)


def latest_file(folders):
    """(mtime, path) of the newest file in these folders, or (None, None)."""
    newest, path = 0, None
    for folder in folders:
        try:
            for e in os.scandir(str(folder)):
                try:
                    if e.is_file() and e.stat().st_mtime > newest:
                        newest, path = e.stat().st_mtime, e.path
                except OSError:
                    pass
        except OSError:
            pass
    return (newest or None), path


ANSI = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")


def tail(path, lines=12):
    """The last lines a log has, after its prompt (flow's logs hold the prompt first, then `--- output ---`)."""
    try:
        with open(str(path), "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 8000))
            text = f.read().decode("utf-8", "replace")
    except OSError:
        return []
    if "--- output ---" in text:
        text = text.split("--- output ---", 1)[1]
    elif "--- prompt ---" in text:
        return []
    out = [ANSI.sub("", l).rstrip()[:300] for l in text.splitlines()]
    return [l for l in out if l.strip()][-lines:]


# ------------------------------------------------------------------------------------------------ reading it

def alive(pid):
    try:
        os.kill(int(pid), 0)
        return True
    except (OSError, TypeError, ValueError):
        return False


def judge(working, now=None, is_alive=alive):
    """progress.json as status shows it: the same fields, with `state` running, stalled (nothing written for STALL_S
    while the process lives), stopped (the process is gone before it ended), done or failed; `idle_s`; `eta_s`
    counted down to now; `over` once the step has run past its estimate."""
    if not isinstance(working, dict) or not working.get("command"):
        return None
    out = dict(working)
    out.pop("written", None)
    now = time.time() if now is None else now
    last = seconds(out.get("last_output")) or seconds(out.get("started")) or now
    out["idle_s"] = max(0, int(now - last))
    if out.get("state") != "running":
        out["over"] = False
        return out
    if not is_alive(out.get("pid")):
        out["state"] = "stopped"
    elif out["idle_s"] >= STALL_S:
        out["state"] = "stalled"
    began = seconds(out.get("started")) or now
    est = out.get("estimate_s")
    r = out.get("round")
    if isinstance(r, dict) and isinstance(r.get("estimate_s"), (int, float)) and seconds(r.get("started")):
        # In a round of rework, longer than usual and time left are against that round's estimate, not the step's.
        began, est = seconds(r["started"]), r["estimate_s"]
    took = max(0, now - began)
    out["over"] = bool(est) and took > est
    if isinstance(est, (int, float)):
        out["eta_s"] = int(max(est - took, 0) + (out.get("later_s") or 0))
    return out


def free(task_dir, pid=None):
    """Whether this process may keep the task's progress.json: no other live process's command is running there."""
    w = read(task_dir)
    return not w or w.get("state") not in ("running", "stalled") or w.get("pid") == (pid or os.getpid())


def text_of(line):
    """The words a streamed line carries (Claude's text, or a command's output line), as lines; [] for anything else."""
    if not isinstance(line, dict):
        return []
    if line.get("type") == "flow" and line.get("event") == "output":
        return [ANSI.sub("", str(line.get("text") or "")).rstrip()[:300]]
    if line.get("type") == "assistant":
        blocks = (line.get("message") or {}).get("content") or []
        text = "\n".join(b.get("text") or "" for b in blocks if isinstance(b, dict) and b.get("type") == "text")
        return [l.rstrip()[:300] for l in text.splitlines() if l.strip()]
    return []


def read(task_dir, now=None, is_alive=alive, name=FILE):
    """The task's current progress as judge() says it, or None when no command has kept one. `name`: DRAFTING_FILE
    for the comments' drafting."""
    try:
        return judge(json.loads((Path(task_dir) / name).read_text()), now=now, is_alive=is_alive)
    except (OSError, ValueError):
        return None


def current(task_dir, now=None, is_alive=alive):
    """What status shows as the card's running command: the card's command while it runs, else the comments' drafting
    while that runs, else whichever of the two was written last (how the last one ended)."""
    main = read(task_dir, now, is_alive)
    side = read(task_dir, now, is_alive, DRAFTING_FILE)
    if not side:
        return main
    on = ("running", "stalled")
    if not main or (side["state"] in on and main["state"] not in on):
        return side
    if main["state"] in on or side["state"] in on:
        return main

    def written(name):
        try:
            return os.stat(str(Path(task_dir) / name)).st_mtime
        except OSError:
            return 0
    return side if written(DRAFTING_FILE) > written(FILE) else main
