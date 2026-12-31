"""How far along a long command is, and roughly how long is left: one shape for every one (app/docs/shapes-progress.md).

A `progress` event (in a task's events.jsonl, or a line of a streamed route) is
  {command, phase, step, of, label, steps, count, detail, started, command_started, estimate_s, eta_s, later_s, took,
   last_output, pid, state, skipped}
`step` is 1-based and the steps are fixed per command (STEPS), but for a build, which lists only the steps its review
lanes make it run (steps_for); `count` is a step's inner count ({done, of, unit}) when
it has one, and `detail` what is going on inside the step, when the command knows: each review with its state and how
long it took (review_detail), or each scenario of a test pass with its result so far and the one being tried
(lib/flowscenarios.py tried). `estimate_s` is the step's usual length, `later_s` the steps after it, `eta_s` what is
left of the whole command when it was written, `took` how long each step before this one took (seconds). `state` is
running, done, failed or stopped. `round` is a round of rework inside the step, when there is one (set_round: another
build attempt after the simplicity check, a round of the review-fix loop), with its own `started` and `estimate_s`;
`rework` says why the whole command redoes work on a change that already reached Discussion ("edits", "plan").
`skipped` lists the steps the command did not do, each with why in plain words ([{step, why}], Progress.skip): a
skipped step shows as skipped with its reason, never as running or done.

No work shows a step or a clock before it has what it waits for. A command that has to wait its turn (for the code, the
app, a conversation, a post) is `state: "waiting"` with `waits` ({res, what, eta_s, behind}, as its entry on the card's
registry says it, lib/flowres.py): before its first step it has no `step`, `label`, `started` or `command_started` at
all (`held`, until it holds what that step needs: Progress.begin), and a wait later on keeps the step it had reached,
with no `started`. Once it goes on, the clocks go on without the time it waited (Progress.wait, go): a step that did
nothing but wait starts from zero. One rule for every command, applied where it waits (bin/flow waiting_line).

For a task, the running command keeps `progress.json` in the task folder current: a Ticker reads what the command is
doing (its stages in state.json, the agents it started and the files they wrote) every few seconds and at once on
every stage change, and appends a progress event whenever the step or a count changes. `last_output` is the last time
the command's agents wrote anything (its logs), kept in progress.json only. judge() turns that file into what status
shows: still running, stalled (nothing written for STALL_S while the process lives, or the command at work alone with
nothing to show for that long: `alone_since`, Ticker.look_alone), or stopped (the process is gone).
Drafting a review's comments (`flow comments --draft-only`) runs beside the card's other commands, a test pass among
them, so it keeps its own file, DRAFTING_FILE; status reads both (current()).

What the agents are doing comes from their activity files (`<log>.activity.jsonl`, one plain-words action per line,
written as it happens by the runner side, lib/flowactivity.py): the Ticker looks at their sizes every ACTIVITY_S and
reads only what is new (Activity), so progress.json carries the latest action (`activity`), the last few (`actions`),
when any agent last did anything (`last_activity`), and each running review's or tried scenario's own action, within
about ACTIVITY_S of the action. An action still open (a tool call whose result has not come yet: a long test suite)
is never stalled. These stay in progress.json; the progress events do not carry them.

Estimates are medians of earlier runs of the same step (durations.jsonl in flow's state folder): this repository's,
otherwise every repository's, otherwise the step's default (`estimate_known` false: no earlier run to go by;
`later_known` says the same of the steps still to come, so a reader gives no time left on a guess). judge()
calls a step `late` once it has run LATE_FACTOR times its estimate and at least LATE_MIN_S past it; nothing is ever
stopped for it, the person decides."""
import calendar
import json
import os
import re
import stat
import statistics
import threading
import time
from datetime import datetime
from pathlib import Path

import flowlanes
import flowpid

# The review lanes in plain words, and the order they run and show in (lib/flowlanes.py).
LANE_NAMES = dict({x["id"]: x["name"] for x in flowlanes.BUILTIN},
                  # In a list of the reviews running ("Bugs, second look, security"), its comma would split it.
                  **{"review-bugs-codex": "Second look at bugs"})
LANE_ORDER = flowlanes.BUILTIN_IDS

FILE = "progress.json"
# The progress of drafting a review's comments, which runs beside whatever else runs on the card.
DRAFTING_FILE = "progress-drafting.json"
STALL_S = 300
# The states of a command that has not ended: at work, quiet for long, or waiting its turn.
ON = ("running", "stalled", "waiting")
# How long each kind of command flow home starts may go on, in one place (lib/flowapi.py start_command):
#   deadline_s  the longest it may run; past it flow home ends it and its end says so. Only for what nobody waits on
#               or watches: a check after a reply, a record kept in the background.
#   quiet_s     how long it may show no sign of work (nothing its agents wrote, no step or count moved) before the
#               card says so and offers Stop (judge). Work a person started is never ended for them.
LIMITS = {
    # A cheap pass that reads and proposes: what a conversation settled, what a rewritten row means.
    "check": {"deadline_s": 300, "quiet_s": None},
    # Work done ahead of the person, an agent's pass per item: a draft answer for each thread of their PR.
    "prepare": {"deadline_s": 1800, "quiet_s": None},
    # Keeping what is already decided: the card's record saved, a merged card cleaned up.
    "upkeep": {"deadline_s": 1800, "quiet_s": None},
    # The first tests, run beside a build that ends them itself (bin/flow beside_reviews), mostly waiting their turn.
    "beside": {"deadline_s": 7200, "quiet_s": None},
    # What a person started and follows on the card: a build, a review, a test pass, a replay.
    "work": {"deadline_s": None, "quiet_s": STALL_S},
}
# A step (or a running review) is late, far past its usual time, at LATE_FACTOR times its estimate and at least LATE_MIN_S
# past it: a 2-minute step at 6 minutes is only longer than usual.
LATE_FACTOR = 3
LATE_MIN_S = 900
TICK_S = 5
# How often the Ticker looks at the agents' activity files between its full looks: a new action is in progress.json
# within about this long, and a look that finds no file grown costs a stat per agent.
ACTIVITY_S = 0.5
# The actions progress.json keeps (newest last), and how many of each agent's are held to fold repeats from.
ACTIONS_KEPT = 12
AGENT_ACTIONS = 40
ACTION_KINDS = ("read", "edit", "run", "search", "web", "browser", "say", "helper", "plan", "done", "error")
# How many of the latest runs of a step its estimate is the median of.
RECENT = 20
# A round of rework (Progress.set_round) as an event carries it, and how long one usually takes before any has run.
ROUND_FIELDS = ("kind", "n", "of", "why", "doing", "count", "estimate_s", "estimate_known")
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
    """(seconds, known): the step's usual length, the median of its latest runs on this repository, otherwise on
    every repository, with known True; otherwise (`default`, False)."""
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
            return int(statistics.median(found[-RECENT:])), True
    return default, False


# ------------------------------------------------------------------------------------------------ one command

class Progress:
    """A long command's progress: `step(n)`, `count(done, of, unit)`, `output()` when it writes anything, `end(state)`.
    `emit(event)` gets each progress event (a dict); with `path`, progress.json there is kept current too. `steps`
    is [(phase, label, default seconds, ...)], or plain labels (each a phase of its own, 60 s by default). `wrote()`
    is called once progress.json was written (a command tells flow home, which pushes it to the app at once).
    `held`: it may not have what its first step needs yet, so no step and no clock start until `begin()` (or a later
    step is reached); `wait(waits)` and `go()` say when it waits its turn, before its first step or inside one."""

    def __init__(self, command, steps, emit=None, repo=None, path=None, pid=None, clock=time.time, first=1,
                 rework=None, also=(), wrote=None, resumed=None, log=None, held=False):
        self.command, self.emit, self.repo, self.wrote = command, emit, repo, wrote
        # What this attempt keeps of an earlier one that did not finish (bin/flow resumed_as), the log the service
        # keeps of it (FLOW_LOG), and the error it ended on (end): facts of the attempt, known where they are set.
        self.resumed, self.log, self.error = resumed, log, None
        # The files kept current besides `path`: the command's own entry's (entry_file), which nothing else writes.
        self.also = [Path(p) for p in also]
        self.steps = [(x, x, 60) if isinstance(x, str) else tuple(x[:3]) for x in steps]
        self.path, self.pid, self.clock = path, pid or os.getpid(), clock
        self.lock = threading.RLock()
        self.n = 0
        self.counted = None
        self.inside = None  # the step's detail
        self.began = self.clock()
        self.step_began = self.began
        self.last_output = self.began
        # When the step, a count or what is inside the step last moved, and since when the command has worked alone
        # with nothing to show for it (alone()), or None while something works for it.
        self.moved = self.began
        self.alone_since = None
        self.took = []  # each finished step's length, in seconds
        self.state = "running"
        # Each step's estimate, and whether it is a median of earlier runs (estimate_known).
        self.estimates, self.known = map(list, zip(*[estimate(command, phase, repo, default)
                                                     for phase, _, default in self.steps]))
        # A round of rework inside the current step (set_round), and why the whole command redoes work on a change that
        # already reached a later stage (reworking): known from the start, so even the first event says it.
        self.round = None
        self.rework = rework
        # The steps the command did not do, with why in plain words (skip): {step: why}.
        self.skipped = {}
        # What the agents are doing (Activity.seen): {activity, actions, last_activity, items}, or None without any
        # activity file; kept in progress.json only.
        self.seen = None
        # Its first step, and since when it has had what that step needs (begin); what it waits for now, and since when.
        self.first, self.ready = first, self.began
        self.waits = self.waiting_since = None
        if held:
            self._write()
        else:
            self.step(first)

    def held_event(self):
        """The event before the first step: what the command is and what it waits for, with no step and no clock.
        `asked`: when it was started, which only a stop is judged by (stop_noted)."""
        return {"command": self.command, "phase": None, "step": None, "of": len(self.steps), "label": None,
                "steps": [s[1] for s in self.steps], "count": None, "detail": None, "started": None,
                "command_started": None, "asked": stamp(self.began), "estimate_s": None, "estimate_known": False,
                "later_s": 0, "later_known": False, "skipped": [], "eta_s": None, "took": [],
                "last_output": stamp(self.last_output), "pid": self.pid,
                "state": "waiting" if self.state == "running" else self.state, "waits": self.waits, "round": None,
                "rework": self.rework, **self._attempt()}

    def _attempt(self):
        """What is known of the attempt itself, where it is set."""
        return {k: v for k, v in (("resumed", self.resumed), ("log", self.log), ("error", self.error)) if v}

    def event(self):
        if not self.n:
            return self.held_event()
        phase, label, _ = self.steps[self.n - 1]
        now = self.clock()
        est = self.estimates[self.n - 1]
        # The steps still to come, without the ones it will not do.
        ahead = [i for i in range(self.n, len(self.steps)) if i + 1 not in self.skipped]
        later = sum(self.estimates[i] for i in ahead)
        r = self.round
        # In a round, what is left of the step is what is left of the round: each round has its own estimate.
        left = max((r["estimate_s"] - (now - r["began"])) if r else (est - (now - self.step_began)), 0) + later
        # Waiting its turn inside a step: the step it reached, and no clock (the round's neither).
        waiting = bool(self.waits) and self.state == "running"
        return {"command": self.command, "phase": phase, "step": self.n, "of": len(self.steps), "label": label,
                "steps": [s[1] for s in self.steps], "count": self.counted, "detail": self.inside,
                "started": None if waiting else stamp(self.step_began),
                "command_started": stamp(self.began), "estimate_s": est, "estimate_known": self.known[self.n - 1],
                "later_s": later, "later_known": all(self.known[i] for i in ahead),
                "skipped": [{"step": n, "why": why} for n, why in sorted(self.skipped.items())],
                "eta_s": None if waiting else int(left) if self.state == "running" else 0, "took": list(self.took),
                "last_output": stamp(self.last_output),
                "pid": self.pid, "state": "waiting" if waiting else self.state,
                **({"waits": self.waits} if waiting else {}),
                "round": dict({k: r[k] for k in ROUND_FIELDS}, started=None if waiting else stamp(r["began"]))
                if r else None,
                "rework": self.rework, **self._attempt()}

    def _changed(self):
        self.moved = self.clock()
        ev = self.event()
        # Held with nothing to wait for (yet): there is no news in that, only progress.json says the command is there.
        if self.emit and (self.n or self.waits or self.state != "running"):
            try:
                self.emit(ev)
            except Exception:  # noqa: BLE001 - progress never fails the command
                pass
        self._write(ev)

    def _write(self, ev=None):
        paths = [Path(p) for p in [self.path] + self.also if p]
        if not paths:
            return
        out = dict(ev or self.event(), written=stamp(self.clock()),
                   alone_since=stamp(self.alone_since) if self.alone_since else None)
        seen = self.seen
        if seen:
            out.update(activity=seen["activity"], actions=seen["actions"], last_activity=seen["last_activity"],
                       busy=seen.get("busy", False))
            items, d = seen.get("items") or {}, out.get("detail")
            if items and isinstance(d, dict) and isinstance(d.get("items"), list):
                out["detail"] = dict(d, items=[dict(i, activity=items[i["id"]])
                                               if isinstance(i, dict) and i.get("id") in items else i
                                               for i in d["items"]])
        for path in paths:
            try:
                tmp = Path(str(path) + ".tmp")
                tmp.write_text(json.dumps(out) + "\n")
                os.replace(str(tmp), str(path))
            except OSError:
                pass
        if self.wrote:
            try:
                self.wrote()
            except Exception:  # noqa: BLE001 - progress never fails the command
                pass

    def activity(self, seen):
        """What the agents are doing now (Activity.seen): progress.json is written again only when it changed."""
        with self.lock:
            if seen != self.seen and self.state == "running":
                self.seen = seen
                self._write()
                return True
            return False

    def wait(self, waits):
        """The command waits its turn for `waits` ({res, what, eta_s, behind}): it says what for, and shows no clock
        until `go()`. An event when what it waits for changes; how long is left of that only in progress.json."""
        with self.lock:
            if self.state != "running" or not waits or waits == self.waits:
                return
            before, self.waits = self.waits, dict(waits)
            if before is None:
                self.waiting_since = self.clock()
            if before and (before.get("res"), before.get("what")) == (waits.get("res"), waits.get("what")):
                self._write()
            else:
                self._changed()

    def go(self):
        """The command has what it waited for: the clocks go on without the time it waited, so a step that did nothing
        but wait starts from zero. Before its first step nothing starts yet: `begin()` starts it."""
        with self.lock:
            if self.waits is None or self.state != "running":
                return
            now, since = self.clock(), self.waiting_since
            self.waits = self.waiting_since = None

            def on(began):
                return now if began >= since else began + (now - since)
            self.ready, self.last_output = now, max(self.last_output, now)
            if self.n:
                self.step_began = on(self.step_began)
                if self.round:
                    self.round["began"] = on(self.round["began"])
            self._changed()

    def begin(self):
        """The command holds what its first step needs: that step and its clock start, from when it did (`ready`).
        Nothing once it has begun, or while it waits. Returns whether it began."""
        with self.lock:
            if self.n or self.waits or self.state != "running":
                return False
            self.began = self.step_began = self.ready
            if self.round:
                self.round["began"] = self.ready
            self.step(self.first)
            return True

    def step(self, n, spans=None):
        """Moves to step `n` (1-based); a step already passed is never gone back to. `spans` is {step: (seconds,
        ran)} for the steps whose length their own work says (see `_close`)."""
        with self.lock:
            if not self.n and n > self.first and not self.begin():
                return
            n = max(1, min(int(n), len(self.steps)))
            # Never onto a step the command skipped: the one before it stays until a later one is reached.
            if n <= self.n or self.state != "running" or n in self.skipped:
                return
            now = self.clock() if self.n else self.began
            if self.n:
                self._close(now, spans or {})
                # Steps passed over without being seen count as taking no time, unless their work says otherwise.
                self.took += [int((spans or {}).get(i, (0,))[0]) for i in range(self.n + 1, n)]
            if self.round and n > self.round["step"]:
                self._close_round(now)
            self.n, self.counted, self.inside, self.step_began = n, None, None, now
            if self.seen:
                # The new step's own actions only: nothing until its agents do something (Activity.seen).
                self.seen = dict(self.seen, activity=None, actions=[], items={})
            self._changed()

    def reach(self, phase):
        """Moves to the step whose phase is `phase` (a command that moves its own steps); a phase it does not have,
        or a step already passed, changes nothing."""
        n = self.number(phase)
        if n:
            self.step(n)

    def number(self, phase):
        """The 1-based step whose phase is `phase`, or None."""
        return next((i + 1 for i, s in enumerate(self.steps) if s[0] == phase), None)

    def skip(self, phase, why):
        """The command does not do the step of `phase`, and `why` in plain words (a follow-up round's end-to-end pass
        while Flow may not run the PR's code): the event says so, so the step shows as skipped with its reason, never
        as running or done. One event; a phase it does not have changes nothing."""
        with self.lock:
            n = self.number(phase)
            if not n or self.state != "running" or self.skipped.get(n) == why:
                return
            self.skipped[n] = str(why)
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
            est, known = estimate(self.command, key, self.repo, ROUND_DEFAULTS.get(key, 600))
            self.round = {"kind": kind, "n": int(n), "of": of, "why": why, "doing": doing, "count": count,
                          "step": max(at, self.n), "began": now, "key": key, "estimate_s": est, "estimate_known": known}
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
            if self.state == "running" and self.n and seconds and int(seconds) != self.estimates[self.n - 1]:
                self.estimates[self.n - 1], self.known[self.n - 1] = int(seconds), True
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

    def output(self, at=None):
        """The command wrote something (at `at`, epoch seconds): when, kept in progress.json, not as an event. Never
        what it wrote: a status says what a command is doing from what it knows (the step, its detail, its agents'
        actions), and an agent's own words (a reviewer's unchecked finding among them) stay in its log."""
        with self.lock:
            at = self.clock() if at is None else at
            if at > self.last_output + 1:
                self.last_output = at
                self._write()

    def alone(self, since):
        """Nothing works for the command but itself (no agent, no process it started, no turn it waits for), and it
        has had nothing to show since `since` (epoch seconds): kept in progress.json, where judge() calls the step
        stalled once that has lasted LIMITS["work"]["quiet_s"]. None once something works for it again."""
        with self.lock:
            since = max(since, self.moved) if since is not None else None
            if since != self.alone_since and self.state == "running":
                self.alone_since = since
                self._write()

    def end(self, state="done", spans=None, error=None):
        with self.lock:
            if self.state != "running":
                return
            self.error = error
            self.waits = self.waiting_since = None
            if not self.n and state == "done":
                # It ended well with nothing to do in any step: past them all, in no time.
                self.n, self.took, self.step_began = len(self.steps), [0] * (len(self.steps) - 1), self.clock()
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

    def __init__(self, stages, procs, pending, began, now=None, names=None, lanes=None):
        self.stages, self.procs, self.pending, self.began = stages or {}, procs or [], pending, began
        self.now = time.time() if now is None else now
        # Each stage's name in plain words, where it is not a built-in lane (a person's own lanes: bin/flow).
        self.names = names or {}
        # The review lanes this change runs (state.json `lanes`, or a review's `selected`), or None when it does not
        # say: a lane that is off never shows, though state.json keeps it pending.
        self.lanes = set(lanes) if isinstance(lanes, (list, tuple, set)) else None

    def lane_on(self, name):
        """Whether a review stage ("review-security", "review-bugs@api") is one of this change's lanes."""
        return self.lanes is None or name.split("@", 1)[0] in self.lanes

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
    """Each review of this run (the stages `names` among the change's lanes, a review not needed for the change left
    out), in the order the lanes run: {unit: "reviews", items: [{id, name, state: running|done|failed|waiting|skipped,
    started, took, runner, why}]}, or None before any has run. `took` is a finished one's length in seconds;
    `started`, when a running one began; `runner`, the tool a finished one ran on (Code review's, or the Second
    look's). A lane that is needed but could not run here (bin/flow lane_cannot_run: the second look with no second AI
    tool) is listed `skipped`, with `why`."""
    items = []
    started_any = False
    for n, x in s.stages.items():
        x = x or {}
        stranded = x.get("skipped_code") == "second_tool"
        if not _named(n, names) or (x.get("skipped") and not stranded) or not s.lane_on(n):
            continue
        status, finished, began = x.get("status"), seconds(x.get("finished")), seconds(x.get("started"))
        if stranded:
            if finished and finished >= s.began - 1:
                items.append({"id": n, "name": lane_name(n, s.names), "state": "skipped", "started": None, "took": None,
                              "why": x.get("skipped")})
            continue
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
                      and finished >= began else None,
                      "runner": x.get("ran_on") if state in ("done", "failed") else None})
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
        ran = [i for i in d["items"] if i["state"] != "skipped"]
        return sum(1 for i in ran if i["state"] in ("done", "failed")), len(ran), "reviews"
    return count


def _parts(s):
    jobs = s.agents("doc-")
    return (sum(1 for j in jobs if j.get("end")), len(jobs), "parts") if jobs else None


def _confirming(s):
    """Whether the findings of a build's checks are being checked against the code (the confirm-findings agent)."""
    return any(p.get("label") == "confirm-findings" for p in s.procs)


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
    # A build lists only the steps its lanes make it run (steps_for): the simplicity step with the gate on, the
    # reviews step with a review lane on.
    "run": [("implement", "Build it", 1200, None, None),
            # A run resumed after its checks (only their findings checked against the code, confirm-findings) is at
            # the last of them it lists, never still "Build it".
            ("simplicity", "Check it is as simple as it can be", 300,
             lambda s: s.reached("gate") or _confirming(s), None, ("gate",)),
            ("reviews", "Review it", 600, lambda s: s.reached("review-") or _confirming(s),
             _reviews("review-"), ("review-",)),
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
    # A follow-up round on someone else's PR (flow followup), moved by the round itself from what it has finished
    # (bin/flow RoundSteps): the step shown is the earliest work not yet done, so it is always work that is running.
    # The round's reviews run in a task of their own, whose stages the round's progress reads beside the card's. A
    # pass it may not run is skipped with its reason (Progress.skip), and the walkthrough's check has its own name.
    "followup": [("check", "Check your comments", 300, None, None),
                 ("reviews", "Review the new commits", 600, None, _reviews("review-", "gate"), ("review-", "gate")),
                 ("confirm", "Confirm findings", 300, None, None),
                 ("doc", "Update the walkthrough", 300, None, None),
                 ("test", "Try it end to end", 900, None, None),
                 ("doc-check", "Check the walkthrough", 300, None, None)],
    # Run their code on a card already reviewed (flow review --run-code): the pass that was skipped, and nothing else.
    "run-code": [("test", "Try it end to end", 900, None, None)],
    # Started by `flow comments --draft-only` itself (not by its name): posting is not drafting.
    "draft-comments": [("draft", "Write a comment for each finding raised", 90, None, None)],
    # Post (`flow comments`): the drafts written first when they are not yet, then the review posted. Moved by the
    # command itself (bin/flow progress_to); it runs beside the card's other commands, so it keeps DRAFTING_FILE.
    "comments": [("draft", "Write a comment for each finding raised", 90, None, None),
                 ("post", "Post the comments", 20, None, None)],
    # Opening the PR (`flow pr`), and Open the PR now (`flow pr --now`), moved by the command itself.
    "pr": [("check", "Check it is ready to open", 20, None, None),
           ("open", "Push and open the PR", 30, None, None)],
    "pr-now": [("draft", "Write the PR description", 180, None, None),
               ("commit", "Commit the change", 15, None, None),
               ("open", "Push and open the PR", 30, None, None)],
    # Posting the replies to reviewers' comments on the person's own PR (`flow replies`, the app's Post), with their
    # fixes pushed first when asked (--push). Kept on the build card, whose comments they answer.
    "replies": [("check", "Check each reply still waits", 20, None, None),
                ("post", "Post the replies", 20, None, None)],
    "replies-push": [("push", "Push your fixes", 60, None, None),
                     ("check", "Check each reply still waits", 20, None, None),
                     ("post", "Post the replies", 20, None, None)],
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
    # The check of edits made in a discussion, a chat or Fix it (bin/flow run_fix_check), as its own entry's progress
    # on the card: its reviews, what they found checked against the code (the findings' wording is part of that), then
    # the fixes of what holds, each later round reviewing just those fixes (a "fix" round, doing "reviewing").
    "fix-check": [("reviews", "Review the edits", 600, None, _reviews("review-", "gate"), ("review-", "gate")),
                  ("confirm", "Check what they found against the code", 180,
                   lambda s: bool(s.agents("confirm-findings")), None),
                  ("autofix", "Fix what they found", 600, lambda s: s.reached("autofix"), None)],
    "app": [("building", "Get the app image", 30, None, None),
            ("restoring", "Restore its data", 60, None, None),
            ("starting", "Start it", 60, None, None),
            ("waiting", "Wait for it to answer", 60, None, None)],
    "glance": [("read", "Read the PR and its diff", 10, None, None),
               ("glance", "Say what it changes", 45, None, None)],
    "review-start": [("clone", "Get the code", 120, None, None),
                     ("card", "Make the review card", 20, None, None)],
}


def steps_for(command, lanes=None):
    """A command's steps (STEPS), or None when it has none. A build (`run`) told its review `lanes` (bin/flow
    report_stages) lists only the steps it will run: no simplicity step without the gate, no reviews step without a
    review lane. A step left out is not in the list at all, so the count, the positions and the time left follow;
    it is never one shown as skipped. Without lanes, and for every other command, the full list."""
    steps = STEPS.get(command)
    if command != "run" or lanes is None:
        return steps
    lanes = [str(n).split("@", 1)[0] for n in lanes]
    off = ([] if "gate" in lanes else ["simplicity"]) + \
        ([] if any(n.startswith("review-") for n in lanes) else ["reviews"])
    return [s for s in steps if s[0] not in off]


class Ticker:
    """Keeps a task's running command's progress current: every TICK_S, and at once on poke() (a stage change).
    `stages()` reads the task's stages, `procs()` the agents the command started; `logs` and `pending` are the task's
    folders, whose newest file is the last output."""

    def __init__(self, command, task_dir, logs, pending, stages, procs, emit, repo=None, clock=time.time, name=FILE,
                 names=None, rework=None, lanes=None, also=(), wrote=None, helped=None, resumed=None, log=None,
                 waits=None, steps=None):
        # `steps`: the command's steps when they are not all of STEPS' (a build's, steps_for with its lanes). One
        # list for the rules and for the Progress, so a step's place is the same in both.
        self.rules = steps or steps_for(command)
        # waits() -> what the command waits its turn for now ({res, what, eta_s, behind}), or None (bin/flow
        # command_waits). With it, no step starts until the command holds what its first one needs (turn), or its
        # work shows.
        self.waits, self.turning = waits, threading.Lock()
        # helped() -> whether anything works for the command besides itself now: an agent or a live turn it waits on,
        # a process it started, or a turn it waits for (bin/flow start_progress). The last time it said so.
        self.helped = helped
        self.last_help = clock()
        self.task_dir, self.logs, self.pending = Path(task_dir), logs, pending
        self.stages, self.procs, self.names = stages, procs, names
        # lanes() -> the change's review lanes (Snap.lanes), or None.
        self.lanes = lanes
        # How many agents the command had started at the last look: a new one is looked at in full at once.
        self.started = 0
        self.progress = Progress(command, self.rules, emit=emit, repo=repo,
                                 path=self.task_dir / name if name else None, clock=clock, rework=rework, also=also,
                                 wrote=wrote, resumed=resumed, log=log, held=waits is not None)
        # A count the command knows itself, by step (flow test: the scenarios its progress file has results for):
        # count_from(phase) -> (done, of, unit) | None, for a step whose rule has no count of its own.
        self.count_from = None
        # What is going on inside a step the command knows itself (flow test: each scenario and the one being tried):
        # detail_from(phase) -> {unit, now?, items} | None, for a step whose work is not a set of reviews.
        self.detail_from = None
        # The agents' activity files, read by offset (look()).
        self.reader = Activity()
        self.reading = threading.Lock()
        self.stop_event = threading.Event()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def snap(self):
        # Before its first step, what counts as this command's is what came once it had nothing left to wait for:
        # a stage another command finished meanwhile is not its own.
        p = self.progress
        return Snap(self.stages(), self.procs(), self.pending, p.began if p.n else p.ready, now=p.clock(),
                    names=self.names, lanes=self.lanes() if self.lanes else None)

    def spans(self, snap):
        """{step: (seconds, ran)} for the steps whose work is a set of stages that have run (STEPS)."""
        out = {}
        for i, rule in enumerate(self.rules):
            names = rule[5] if len(rule) > 5 else None
            took = snap.span(*names) if names else None
            if took is not None:
                out[i + 1] = (took, bool(snap.ran(*names)))
        return out

    def turn(self, begins=False):
        """Says what the command waits its turn for, or that it goes on; `begins`: it now holds what its next step
        needs, so a command with no step yet starts its first. What it waits for is read and said in one piece, so a
        look from the progress thread never puts back a wait that has just ended. Returns whether it waits."""
        with self.turning:
            waits = self.waits() if self.waits else None
            if waits:
                self.progress.wait(waits)
                return True
            self.progress.go()
            if begins:
                self.progress.begin()
            return False

    def poke(self):
        try:
            self.look_alone()
        except Exception:  # noqa: BLE001 - progress never fails the command
            pass
        try:
            if self.turn():
                return
            snap = self.snap()
            if not self.progress.n:
                # Not begun by a hold: its work shows (an agent, a stage), or it has had nothing to wait for all along.
                if not self.procs() and not any(r[3] and r[3](snap) for r in self.rules) \
                        and self.progress.clock() - self.progress.ready < TICK_S:
                    return
                self.progress.begin()
            reached = max([i for i, r in enumerate(self.rules) if i == 0 or (r[3] and r[3](snap))])
            if reached + 1 > self.progress.n:
                self.progress.step(reached + 1, self.spans(snap))
            rule = self.rules[self.progress.n - 1]
            counted = rule[4](snap) if rule[4] else None
            if not counted and self.count_from:
                counted = self.count_from(rule[0])
            # A round reviewing the last round's fixes shows its reviews as the reviews step does.
            reviewing = self.progress.round and self.progress.round.get("doing") == "reviewing"
            names = next((r[5] for r in self.rules if r[0] == "reviews" and len(r) > 5), None) if reviewing else None
            if rule[0] == "reviews" and len(rule) > 5:
                inside = review_detail(snap, rule[5])
            elif names:
                inside = review_detail(snap, names)
            else:
                inside = self.detail_from(rule[0]) if self.detail_from else None
            self.progress.detail(inside, counted)
            newest, path = latest_file([self.logs, self.pending])
            if newest:
                self.progress.output(newest)
            # The step or its detail may have changed which agents and items the activity belongs to.
            self.look(force=True)
        except Exception:  # noqa: BLE001 - progress never fails the command
            pass

    def look_alone(self):
        """Says since when the command has worked alone with nothing to show (Progress.alone). The card's logs folder
        is every command's (a chat's turn, a check after a reply write there too), so its newest file is no sign
        that this command works once nothing works for it: then only what it shows itself counts, which is what it
        printed (its own output, when that goes to a file), its pending files, and its step, count and detail."""
        if self.helped is None:
            return
        now = self.progress.clock()
        if self.helped():
            self.last_help = now
            self.progress.alone(None)
            return
        own = [self.last_help, latest_file([self.pending])[0] or 0]
        for fd in (1, 2):
            try:
                st = os.fstat(fd)
                own.append(st.st_mtime if stat.S_ISREG(st.st_mode) else 0)
            except OSError:
                pass
        self.progress.alone(min(max(own), now))

    def look(self, force=False):
        """The light look, every ACTIVITY_S: reads what the agents' activity files gained since the last look, and
        writes progress.json when what they are doing changed. Returns whether it wrote."""
        with self.reading:
            procs = self.procs()
            if not self.reader.read(procs) and not force:
                return False
            p = self.progress
            return p.activity(self.reader.seen(procs, since=p.step_began, detail=p.inside))

    def _loop(self):
        full = time.monotonic()
        while not self.stop_event.wait(ACTIVITY_S):
            try:
                started = len(self.procs())
            except Exception:  # noqa: BLE001 - progress never fails the command
                started = self.started
            # An agent just started may be a later step's (a resumed run's first agent): its step shows at once.
            if time.monotonic() - full >= TICK_S or started != self.started:
                full, self.started = time.monotonic(), started
                self.poke()
                continue
            try:
                if not self.turn():
                    self.look()
            except Exception:  # noqa: BLE001 - progress never fails the command
                pass

    def end(self, state, error=None):
        self.stop_event.set()
        self.poke()
        try:
            spans = self.spans(self.snap())
        except Exception:  # noqa: BLE001 - progress never fails the command
            spans = {}
        self.progress.end(state, spans, error)


def latest_file(folders):
    """(mtime, path) of the newest file in these folders, or (None, None). An agent's activity file
    (`.activity.jsonl`) counts toward the time but is never the file whose lines are shown: those are JSON, and the
    activity is shown in words of its own (`activity`, `actions`)."""
    newest, path, shown = 0, None, 0
    for folder in folders:
        try:
            for e in os.scandir(str(folder)):
                try:
                    if not e.is_file():
                        continue
                    at = e.stat().st_mtime
                    newest = max(newest, at)
                    if not e.name.endswith(".activity.jsonl") and at > shown:
                        shown, path = at, e.path
                except OSError:
                    pass
        except OSError:
            pass
    return (newest or None), path


# ------------------------------------------------------------------------------------------------ what the agents do

def activity_path(log):
    """The activity file beside an agent's log (logs/implement-1.log: logs/implement-1.activity.jsonl)."""
    return Path(str(log)).with_suffix(".activity.jsonl")


# A line longer than this with no end yet is not an action: it is dropped rather than held.
LINE_MAX = 65536


class Activity:
    """What a command's agents are doing, from their activity files: each line an action {t, text, kind, open} (`open`
    the id of a tool call whose result has not come yet) or the end of one {t, close}. read() takes only what each
    file gained since the last look (by offset; a line not finished yet waits for its end); seen() says it for
    progress.json."""

    def __init__(self):
        self.files = {}

    def read(self, procs):
        """Reads what the agents' files gained. `procs` are the command's agents ({label, log, start, end}). Returns
        whether anything changed: a new line, or an agent that ended (its open actions no longer count)."""
        changed = False
        for p in procs:
            if not p.get("log"):
                continue
            path = str(activity_path(p["log"]))
            st = self.files.get(path)
            if st is None:
                st = self.files[path] = {"offset": 0, "rest": b"", "actions": [], "open": {}, "last": None,
                                         "ended": False}
            changed = self._grow(st, path) or changed
            if p.get("end") and not st["ended"]:
                st["ended"] = True
                changed = True
        return changed

    @staticmethod
    def _grow(st, path):
        try:
            size = os.stat(path).st_size
        except OSError:
            return False
        if size == st["offset"]:
            return False
        if size < st["offset"]:  # written again from the start
            st.update(offset=0, rest=b"", actions=[], open={}, last=None)
        try:
            with open(path, "rb") as f:
                f.seek(st["offset"])
                data = f.read(size - st["offset"])
        except OSError:
            return False
        st["offset"] += len(data)
        lines = (st["rest"] + data).split(b"\n")
        st["rest"] = lines.pop()
        if len(st["rest"]) > LINE_MAX:
            st["rest"] = b""
        for raw in lines:
            try:
                x = json.loads(raw.decode("utf-8", "replace"))
            except ValueError:
                continue
            if not isinstance(x, dict) or not isinstance(x.get("t"), (int, float)) or isinstance(x.get("t"), bool):
                continue
            t = float(x["t"])
            st["last"] = t if st["last"] is None else max(st["last"], t)
            if x.get("close") is not None:
                st["open"].pop(str(x["close"]), None)
                continue
            text = " ".join(str(x.get("text") or "").split())[:200]
            if not text:
                continue
            a = {"t": t, "text": text, "kind": x.get("kind") if x.get("kind") in ACTION_KINDS else "say",
                 "open": str(x["open"]) if x.get("open") else None, "in": str(x["in"]) if x.get("in") else None}
            st["actions"] = (st["actions"] + [a])[-AGENT_ACTIONS:]
            if a["open"]:
                st["open"][a["open"]] = a
        return True

    @staticmethod
    def _now(st, running):
        """An agent's action now: its newest. An older one still going counts only while everything after it is
        still going too, at the same level: tool calls made together (a test run and a read beside it), whose results
        come back in order, are the first of them until one returns. Once a later action is over, or the calls inside
        an older one (a helper's, a skill's: `in`) have begun, the older one is no longer what it is doing, even
        while its result has not come (a skill run for 40 s, the reads made with it held back until it ends).
        (action, open) or (None, False)."""
        acts = st["actions"]
        if not acts:
            return None, False
        going = st["open"] if running else {}
        newest = acts[-1]
        if newest["open"] not in going:
            return newest, False
        first = newest
        for a in reversed(acts[:-1]):
            if a["open"] not in going or a.get("in") != first.get("in"):
                break
            first = a
        return first, True

    @staticmethod
    def shape(action, going):
        return {"text": action["text"], "at": stamp(action["t"]), "kind": action["kind"], "open": going,
                "since": stamp(action["t"]) if going else None}

    def seen(self, procs, since=None, detail=None):
        """{activity, actions, last_activity, items} for progress.json, or None while no agent has written an
        action. `activity` and `actions` are the step's agents' (running, or started since `since`, the step's
        start), never an earlier step's: until the step's agents do something, `activity` is None and `actions`
        empty (the app shows the step starting). `activity` is the newest action, one still going first; `actions`
        the latest ACTIONS_KEPT, newest last, a repeat right after the same action folded into it. `last_activity`
        is the last line any agent wrote. `items` is each running review's (by its stage, the agent's label) or
        tried scenario's (the test pass's agent) own action, for `detail` ({unit, items})."""
        agents = []
        for p in procs:
            st = self.files.get(str(activity_path(p["log"]))) if p.get("log") else None
            if st and st["last"] is not None:
                agents.append((p, st))
        if not any(st["actions"] for _, st in agents):
            return None
        step = [(p, st) for p, st in agents if (not p.get("end") or (p.get("start") or 0) >= (since or 0) - 1)
                and st["actions"]]
        now = [self._now(st, not p.get("end")) for p, st in step]
        now = [x for x in now if x[0]]
        if not now:
            action, going = None, False
        else:
            action, going = max(now, key=lambda x: (x[1], x[0]["t"]))
        merged = sorted((a for _, st in step for a in st["actions"]), key=lambda a: a["t"])
        folded = []
        for a in merged:
            if folded and folded[-1]["text"] == a["text"]:
                folded[-1] = a
            else:
                folded.append(a)
        items = {}
        if isinstance(detail, dict) and isinstance(detail.get("items"), list):
            newest = {}
            for p, st in agents:
                label = str(p.get("label") or "")
                if label not in newest or (p.get("start") or 0) >= (newest[label][0].get("start") or 0):
                    newest[label] = (p, st)
            for i in detail["items"]:
                if not isinstance(i, dict):
                    continue
                label = i.get("id") if detail.get("unit") == "reviews" and i.get("state") == "running" else \
                    "test" if detail.get("unit") == "scenarios" and i.get("state") == "trying" else None
                if label in newest:
                    p, st = newest[label]
                    a, on = self._now(st, not p.get("end"))
                    if a:
                        items[i["id"]] = self.shape(a, on)
        return {"activity": self.shape(action, going) if action else None,
                "actions": [{"text": a["text"], "at": stamp(a["t"]), "kind": a["kind"]} for a in folded[-ACTIONS_KEPT:]],
                "last_activity": stamp(max(st["last"] for _, st in agents)), "items": items,
                # Any tool call of a running agent whose result has not come, shown or not (a test run started beside a
                # read that came back): never stalled while one is going, whatever `activity` shows.
                "busy": any(st["open"] for p, st in step if not p.get("end"))}


# ------------------------------------------------------------------------------------------------ reading it

# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
alive = flowpid.alive


def judge(working, now=None, is_alive=alive):
    """progress.json as status shows it: the same fields, with `state` running, waiting (its turn, with `waits`), stalled
    (nothing written and no action for STALL_S while the process lives, and no action still going), stopped (the
    process is gone before it ended), done or failed; `idle_s`; `eta_s` counted down to now; `over` once the step has run past its estimate, `late` once
    it has run far past it (late()), `usual_s` that estimate (a round's, in a round), and `late` on each running review
    against the step's estimate. Nothing is stopped for being late. An action
    still open (`activity.open`: a tool call whose result has not come, a 10-minute test suite) is running however
    long it takes; a run with no activity file (an older engine, a tool that does not stream) is judged by its files
    alone (`last_output`)."""
    if not isinstance(working, dict) or not working.get("command"):
        return None
    out = dict(working)
    out.pop("written", None)
    out.pop("output", None)  # a progress.json an earlier version wrote: its agents' last lines are never sent
    now = time.time() if now is None else now
    last = max([x for x in (seconds(out.get("last_output")), seconds(out.get("last_activity"))) if x] or
               [seconds(out.get("started")) or now])
    out["idle_s"] = max(0, int(now - last))
    if out.get("state") == "waiting" and not is_alive(out.get("pid")):
        out["state"] = "stopped"
    if out.get("state") != "running":
        # Ended, or waiting its turn: neither late nor stalled, however long the wait.
        out["over"] = out["late"] = False
        return out
    going = (isinstance(out.get("activity"), dict) and out["activity"].get("open") is True) or out.get("busy") is True
    quiet = LIMITS["work"]["quiet_s"]
    alone = seconds(out.get("alone_since"))
    if not is_alive(out.get("pid")):
        out["state"] = "stopped"
    elif alone and now - alone >= quiet:
        # Nothing works for it but itself, and it has shown nothing for that long: stalled, whatever the card's other
        # commands wrote meanwhile (Ticker.look_alone).
        out["state"], out["idle_s"] = "stalled", max(0, int(now - alone))
    elif out["idle_s"] >= quiet and not going:
        out["state"] = "stalled"
    began = seconds(out.get("started")) or now
    est = out.get("estimate_s")
    r = out.get("round")
    if isinstance(r, dict) and isinstance(r.get("estimate_s"), (int, float)) and seconds(r.get("started")):
        # In a round of rework, longer than usual and time left are against that round's estimate, not the step's.
        began, est = seconds(r["started"]), r["estimate_s"]
    took = max(0, now - began)
    out["over"] = bool(est) and took > est
    out["late"] = late(took, est)
    out["usual_s"] = est
    if isinstance(est, (int, float)):
        out["eta_s"] = int(max(est - took, 0) + (out.get("later_s") or 0))
    d = out.get("detail")
    if isinstance(d, dict) and isinstance(d.get("items"), list):
        # A running review far past the step's estimate is late on its own, whatever the others do.
        step_est = out.get("estimate_s")
        out["detail"] = dict(d, items=[
            dict(i, late=late(now - seconds(i["started"]), step_est))
            if isinstance(i, dict) and i.get("state") == "running" and seconds(i.get("started")) else i
            for i in d["items"]])
    return out


def late(took, est):
    """Whether `took` seconds is far past an estimate of `est`: LATE_FACTOR times it and at least LATE_MIN_S past."""
    return isinstance(est, (int, float)) and est > 0 and took >= LATE_FACTOR * est and took - est >= LATE_MIN_S


def free(task_dir, pid=None, name=FILE):
    """Whether this process may keep the task's progress.json (`name`: DRAFTING_FILE, the one beside it): no other
    live process's command is running there."""
    w = read(task_dir, name=name)
    return not w or w.get("state") not in ON or w.get("pid") == (pid or os.getpid())


def read(task_dir, now=None, is_alive=alive, name=FILE):
    """The task's current progress as judge() says it, or None when no command has kept one. `name`: DRAFTING_FILE
    for the comments' drafting. A command that did not finish because the person stopped it (stop_noted) carries
    `chosen` {by, at}: the fact that tells its end from one nobody chose (its `state` stays as the command or judge()
    left it, stopped or failed, which is all an app from before this reads)."""
    try:
        w = judge(json.loads((Path(task_dir) / name).read_text()), now=now, is_alive=is_alive)
    except (OSError, ValueError):
        return None
    if w and w.get("state") in ("stopped", "failed"):
        chose = stop_noted(task_dir, w.get("pid"), w.get("command_started") or w.get("asked"))
        if chose:
            w["chosen"] = chose
    return w


# ------------------------------------------------------------------------------------------------ a stop someone chose

def stop_file(pid):
    """Where a stop the person chose is noted for the command of process `pid`, beside its own progress."""
    return "%s/stop-p%d.json" % (ENTRY_DIR, int(pid))


def note_stop(task_dir, pid, by="you", now=None):
    """Records that the person chose to stop the command of process `pid` on this card, and when: written where the
    stop is carried out (lib/flowapi.py interrupt for the app's Stop and Cancel, bin/flow main for Ctrl+C in a
    terminal), before the process is told, so it holds even for a process that never gets to write how it ended.
    Never fails the stop."""
    try:
        path = Path(task_dir) / stop_file(pid)
        path.parent.mkdir(exist_ok=True)
        tmp = Path(str(path) + ".tmp")
        tmp.write_text(json.dumps({"by": by, "at": stamp(now)}) + "\n")
        os.replace(str(tmp), str(path))
    except (OSError, ValueError, TypeError):
        pass


def stop_noted(task_dir, pid, since):
    """{by, at} when the person chose to stop the work process `pid` began at `since` (note_stop), else None. A note
    from before the work began is another process's that had the same number."""
    try:
        note = json.loads((Path(task_dir) / stop_file(pid)).read_text())
    except (OSError, ValueError, TypeError):
        return None
    at, began = seconds(note.get("at")) if isinstance(note, dict) else None, seconds(since)
    if not at or not began or at < began:
        return None
    return {"by": str(note.get("by") or "you"), "at": note["at"]}


def attempts(task_dir, now=None, is_alive=alive):
    """Each command's latest run on the card, newest first, as read() says it: the commands' own progress files, kept
    ENTRY_KEEP_S after they end. What a card says of a last attempt that did not finish comes from here. One that only
    ever waited its turn did nothing, so it is no attempt: the one before it still stands."""
    latest = {}
    try:
        names = os.listdir(str(Path(task_dir) / ENTRY_DIR))
    except OSError:
        return []
    for n in names:
        if not re.match(r"^p\d+\.json$", n):
            continue
        w = read(task_dir, now, is_alive, name="%s/%s" % (ENTRY_DIR, n))
        if w and w.get("step") and (w.get("command_started") or "") >= (latest.get(w["command"], {}).get("command_started") or ""):
            latest[w["command"]] = w
    return sorted(latest.values(), key=lambda w: w.get("command_started") or "", reverse=True)


def entry_file(pid=None):
    """Where a command keeps its own progress, as its entry on the card's registry names it (lib/flowres.py): one
    file per process, so two commands running side by side never hide each other's. progress.json stays the card's
    lead command's, for older apps."""
    return "%s/p%d.json" % (ENTRY_DIR, pid or os.getpid())


ENTRY_DIR = "progress"
# A finished command's own progress file is kept this long, then removed by the next command that starts.
ENTRY_KEEP_S = 86400


def prune_entries(task_dir, now=None):
    """Removes the per-command progress files of commands long gone."""
    now = time.time() if now is None else now
    d = Path(task_dir) / ENTRY_DIR
    try:
        names = os.listdir(str(d))
    except OSError:
        return
    for n in names:
        m = re.match(r"^(?:stop-)?p(\d+)\.json$", n)
        if not m or alive(m.group(1)):
            continue
        try:
            if now - os.stat(str(d / n)).st_mtime > ENTRY_KEEP_S:
                os.unlink(str(d / n))
        except OSError:
            pass


def current_all(task_dir, now=None, is_alive=alive):
    """Every command's own progress on the card that has not ended (ON: {file: judged progress}), newest first: two at
    once when two run side by side."""
    d = Path(task_dir) / ENTRY_DIR
    out = []
    try:
        names = sorted(os.listdir(str(d)))
    except OSError:
        return {}
    for n in names:
        if not re.match(r"^p\d+\.json$", n):
            continue
        w = read(task_dir, now, is_alive, name="%s/%s" % (ENTRY_DIR, n))
        if w and w.get("state") in ON:
            out.append(("%s/%s" % (ENTRY_DIR, n), w))
    return dict(sorted(out, key=lambda x: x[1].get("command_started") or x[1].get("asked") or "",
                       reverse=True))


def current(task_dir, now=None, is_alive=alive):
    """What status shows as the card's running command: the card's command while it runs, else the comments' drafting
    while that runs, else whichever of the two was written last (how the last one ended). One at work goes before one
    that waits its turn."""
    main = read(task_dir, now, is_alive)
    side = read(task_dir, now, is_alive, DRAFTING_FILE)
    if not side:
        return main

    def rank(w):
        return 0 if w["state"] in ("running", "stalled") else 1 if w["state"] in ON else 2
    if not main or rank(side) < rank(main):
        return side
    if rank(main) < 2:
        return main

    def written(name):
        try:
            return os.stat(str(Path(task_dir) / name)).st_mtime
        except OSError:
            return 0
    return side if written(DRAFTING_FILE) > written(FILE) else main
