#!/usr/bin/python3
"""Progress for long commands (lib/flowprogress.py): steps, counts, estimates from history, and what status says
about a command that is still going, stalled or gone: python3 tests/progress_test.py

Runs with a throwaway state folder; nothing outside a temp folder is read or written."""
import json
import os
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TMP = Path(tempfile.mkdtemp(prefix="flow-progress-"))
os.environ["FLOW_STATE_DIR"] = str(TMP / "state")
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowprogress as fp  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class Clock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


def history(*rows):
    path = fp.history_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))


def estimate_test():
    print("== estimates: this repository's median, then every repository's, then the step's default")
    history()
    check(fp.estimate("finish", "retest", "acme/app", 600) == (600, False), "no history: the default, not known")
    history({"command": "finish", "phase": "retest", "repo": "acme/web", "s": 100},
            {"command": "finish", "phase": "retest", "repo": "acme/web", "s": 300},
            {"command": "finish", "phase": "verify", "repo": "acme/app", "s": 999})
    check(fp.estimate("finish", "retest", "acme/app", 600) == (200, True), "no runs here: every repository's median")
    history({"command": "finish", "phase": "retest", "repo": "acme/web", "s": 100},
            {"command": "finish", "phase": "retest", "repo": "acme/app", "s": 400},
            {"command": "finish", "phase": "retest", "repo": "acme/app", "s": 500},
            {"command": "finish", "phase": "retest", "repo": "acme/app", "s": 9000})
    check(fp.estimate("finish", "retest", "acme/app", 600) == (500, True), "runs here: their median, so one slow run does not swing it")
    fp.history_path().write_text("not json\n" + json.dumps({"command": "finish", "phase": "retest", "s": "x"}) + "\n")
    check(fp.estimate("finish", "retest", None, 42) == (42, False), "lines it cannot read are skipped")


def progress_test():
    print("== a command's progress: one event per step and count, history at each step's end, eta from estimates")
    history()
    clock = Clock()
    events = []
    path = TMP / "task" / fp.FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    p = fp.Progress("finish", fp.STEPS["finish"], emit=events.append, repo="acme/app", path=path, clock=clock)
    first = events[-1]
    check(first["step"] == 1 and first["of"] == 3 and first["label"] == "Run the tests again"
          and first["steps"] == ["Run the tests again", "Check what changed", "Write the PR description"]
          and first["state"] == "running" and first["pid"] == os.getpid(),
          "it starts at step 1 of the command's fixed steps (%r)" % first)
    check(first["eta_s"] == 600 + 300 + 180 and first["estimate_s"] == 600 and first["later_s"] == 480,
          "time left is every step's estimate at the start")
    clock.t += 120
    p.count(3, 8, "scenarios")
    check(events[-1]["count"] == {"done": 3, "of": 8, "unit": "scenarios"} and events[-1]["eta_s"] == 480 + 480,
          "a count is an event, and time left counts down")
    n = len(events)
    p.count(3, 8, "scenarios")
    p.output()
    check(len(events) == n, "the same count again, or output, adds no event")
    clock.t += 30
    p.output()
    on_disk = json.loads(path.read_text())
    check(on_disk["last_output"] == fp.stamp(clock.t) and on_disk["count"]["done"] == 3,
          "output keeps progress.json's last_output current")
    clock.t += 150
    p.step(2)
    check(events[-1]["step"] == 2 and events[-1]["count"] is None and events[-1]["label"] == "Check what changed",
          "the next step clears the count")
    p.step(1)
    check(events[-1]["step"] == 2, "a command never goes back a step")
    clock.t += 60
    p.step(3)
    clock.t += 30
    p.end("done")
    check(events[-1]["state"] == "done" and events[-1]["eta_s"] == 0, "the end is an event with its state")
    check(events[-1]["took"] == [300, 60, 30], "and with how long each step took")
    rows = [json.loads(l) for l in fp.history_path().read_text().splitlines()]
    check([(r["phase"], r["s"]) for r in rows] == [("retest", 300), ("verify", 60), ("pr", 30)]
          and all(r["repo"] == "acme/app" and r["command"] == "finish" for r in rows),
          "each step's length is kept for later estimates (%r)" % rows)
    p2 = fp.Progress("finish", fp.STEPS["finish"], emit=None, repo="acme/app", clock=clock)
    check(p2.estimates == [300, 60, 30], "the next finish here estimates from them")
    p2.end("failed")
    check(len(fp.history_path().read_text().splitlines()) == 3, "a step that failed is not kept as its length")
    plain = fp.Progress("tests", ["Read the change", "Write the scenarios"], clock=clock)
    check(plain.event()["phase"] == "Read the change" and plain.event()["of"] == 2, "plain labels work as steps")


def judge_test():
    print("== judge: running, stalled, stopped; time left and longer than usual")
    now = 1_800_000_000.0
    base = {"command": "finish", "phase": "verify", "step": 2, "of": 3, "label": "Check what changed",
            "started": fp.stamp(now - 100), "estimate_s": 300, "later_s": 180, "last_output": fp.stamp(now - 10),
            "pid": 4242, "state": "running", "written": fp.stamp(now - 10)}
    w = fp.judge(base, now=now, is_alive=lambda pid: True)
    check(w["state"] == "running" and w["idle_s"] == 10 and w["eta_s"] == 200 + 180 and not w["over"]
          and "written" not in w, "running: time left counted down to now (%r)" % w)
    w = fp.judge(dict(base, last_output=fp.stamp(now - 360)), now=now, is_alive=lambda pid: True)
    check(w["state"] == "stalled" and w["idle_s"] == 360, "nothing written for 6 min while it lives: stalled")
    w = fp.judge(dict(base, last_output=fp.stamp(now - 299)), now=now, is_alive=lambda pid: True)
    check(w["state"] == "running", "under the threshold it is still running")
    w = fp.judge(base, now=now, is_alive=lambda pid: False)
    check(w["state"] == "stopped", "its process gone before it ended: stopped")
    w = fp.judge(dict(base, started=fp.stamp(now - 400)), now=now, is_alive=lambda pid: True)
    check(w["over"] and w["eta_s"] == 180, "past its estimate: longer than usual, and only the later steps are left")
    w = fp.judge(dict(base, state="done"), now=now, is_alive=lambda pid: False)
    check(w["state"] == "done" and not w["over"], "a command that ended is what it ended as, alive or not")
    check(fp.judge(None) is None and fp.judge({}) is None, "nothing kept: nothing to say")
    check(fp.read(TMP / "nowhere") is None, "a task with no progress.json reads as None")

    print("== judge: a step far past its usual time is late; nothing is stopped for it")
    alive = lambda pid: True  # noqa: E731
    ten = dict(base, estimate_s=600, last_output=fp.stamp(now - 5))
    w = fp.judge(dict(ten, started=fp.stamp(now - 1800)), now=now, is_alive=alive)
    check(w["late"] and w["over"] and w["usual_s"] == 600 and w["state"] == "running",
          "3x a 10-minute estimate (30 min): late, still running, usually 10 min (%r)" % w)
    w = fp.judge(dict(ten, started=fp.stamp(now - 1740)), now=now, is_alive=alive)
    check(not w["late"] and w["over"], "2.9x (29 min): longer than usual, not late")
    five = dict(base, estimate_s=300, last_output=fp.stamp(now - 5))
    w = fp.judge(dict(five, started=fp.stamp(now - 900)), now=now, is_alive=alive)
    check(not w["late"] and w["over"], "3x a 5-minute estimate is only 10 min past it: not late, within the 15 min")
    w = fp.judge(dict(five, started=fp.stamp(now - 1199)), now=now, is_alive=alive)
    check(not w["late"], "a second short of 15 min past it: not late")
    w = fp.judge(dict(five, started=fp.stamp(now - 1200)), now=now, is_alive=alive)
    check(w["late"] and w["usual_s"] == 300, "15 min past a 5-minute estimate (4x): late")
    w = fp.judge(dict(ten, started=fp.stamp(now - 1800), estimate_s=None), now=now, is_alive=alive)
    check(not w["late"] and not w["over"], "no estimate: never late")
    w = fp.judge(dict(ten, started=fp.stamp(now - 9000), state="done"), now=now, is_alive=alive)
    check(not w["late"] and "usual_s" not in w, "a command that ended is not late")
    w = fp.judge(dict(ten, started=fp.stamp(now - 9000)), now=now, is_alive=lambda pid: False)
    check(w["state"] == "stopped" and w["late"], "a late step whose process is gone says stopped (and was late)")
    # Inside a round, late and usual are the round's, never the hour-long step's.
    step_late = dict(five, started=fp.stamp(now - 3000))
    w = fp.judge(dict(step_late, round={"kind": "fix", "n": 2, "estimate_s": 1200, "estimate_known": True,
                                        "started": fp.stamp(now - 2000)}), now=now, is_alive=alive)
    check(not w["late"] and w["usual_s"] == 1200, "a round 2000 s into a 20-minute estimate is not late, though the step is")
    w = fp.judge(dict(ten, started=fp.stamp(now - 1300), round={"kind": "fix", "n": 2, "estimate_s": 300,
                                                                "started": fp.stamp(now - 1200)}), now=now, is_alive=alive)
    check(w["late"] and w["usual_s"] == 300, "a round 4x its own 5-minute estimate is late, though the step is not")
    # Each running review against the step's estimate; the others as they were.
    items = [{"id": "review-bugs", "name": "Bugs", "state": "running", "started": fp.stamp(now - 1800), "took": None},
             {"id": "review-security", "name": "Security", "state": "running", "started": fp.stamp(now - 60), "took": None},
             {"id": "review-impact", "name": "Impact", "state": "done", "started": None, "took": 120},
             {"id": "review-usability", "name": "Usability", "state": "running", "started": None, "took": None}]
    held = dict(ten, started=fp.stamp(now - 1800), detail={"unit": "reviews", "items": items})
    w = fp.judge(held, now=now, is_alive=alive)
    got = {i["id"]: i.get("late") for i in w["detail"]["items"]}
    check(got == {"review-bugs": True, "review-security": False, "review-impact": None, "review-usability": None},
          "a running review 30 min into a 10-minute step is late on its own; a new one is not (%r)" % got)
    check("late" not in items[0], "judging never changes the progress it read")

    print("== estimate_known: whether the estimate is a median of earlier runs")
    history()
    clock = Clock(now)
    p = fp.Progress("finish", fp.STEPS["finish"], repo="acme/app", clock=clock)
    check(p.event()["estimate_known"] is False, "no earlier run: the step's default, not known")
    p.set_round("fix", 1, "retest", "fixing", of=3)
    check(p.event()["round"]["estimate_known"] is False, "a round with no earlier round like it: not known")
    p.expect(240)
    check(p.event()["estimate_known"] is True and p.event()["estimate_s"] == 240,
          "an estimate the work itself gives (an image build's last time) is known")
    p.end("stopped")
    history({"command": "finish", "phase": fp.STEPS["finish"][0][0], "repo": "acme/web", "s": 120},
            {"command": "finish", "phase": "round-fix-fixing", "repo": "acme/app", "s": 400})
    p = fp.Progress("finish", fp.STEPS["finish"], repo="acme/app", clock=clock)
    check(p.event()["estimate_known"] is True and p.event()["estimate_s"] == 120, "an earlier run anywhere: known")
    p.set_round("fix", 1, "retest", "fixing", of=3)
    check(p.event()["round"]["estimate_known"] is True and p.event()["round"]["estimate_s"] == 400,
          "a round like an earlier one: known")
    p.end("stopped")
    history()


def zone_test():
    print("== progress times carry the machine's offset; both forms read back as the same moment")
    import re
    now = 1_800_000_000.0
    s = fp.stamp(now)
    check(re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$", s) is not None, "stamp has an offset (%s)" % s)
    check(fp.seconds(s) == now, "an offset time reads back as the moment it was")
    naive = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now))
    check(fp.seconds(naive) == now, "an older flow's naive local time reads as before")
    check(fp.seconds(naive + ".123") == now, "a fraction is left out")
    # 05:00 on a machine at UTC and 13:00 on one at UTC+8 are the same moment, wherever this runs.
    check(fp.seconds("2026-12-18T05:00:00+00:00") == fp.seconds("2026-12-18T13:00:00+08:00")
          == fp.seconds("2026-12-18T05:00:00Z") == fp.seconds("2026-12-18T00:00:00-05:00"),
          "offsets east and west, and Z, name one moment")
    check(fp.seconds("2026-12-18T05:00:00+0000") == fp.seconds("2026-12-18T05:00:00+00:00"), "an offset without a colon")
    check(fp.seconds(None) is None and fp.seconds("soon") is None and fp.seconds("") is None, "anything else is None")
    w = fp.judge({"command": "test", "phase": "test", "step": 2, "of": 2, "label": "Try each scenario",
                  "started": fp.stamp(now - 13 * 60), "estimate_s": 900, "later_s": 0, "last_output": fp.stamp(now - 20),
                  "pid": 4242, "state": "running"}, now=now, is_alive=lambda pid: True)
    check(w["idle_s"] == 20 and w["eta_s"] == 120 and not w["over"], "judge reads offset times (%r)" % w)
    old = fp.judge({"command": "test", "phase": "test", "step": 2, "of": 2, "label": "Try each scenario",
                    "started": naive, "estimate_s": 900, "later_s": 0, "last_output": naive, "pid": 4242,
                    "state": "running"}, now=now + 30, is_alive=lambda pid: True)
    check(old["idle_s"] == 30 and old["eta_s"] == 870, "and an older engine's naive ones as before")
    ev = fp.Progress("test", fp.STEPS["test"], clock=Clock(now)).event()
    check(all(fp.ZONED.match(ev[k]) for k in ("started", "command_started", "last_output")),
          "a progress event's times all carry the offset")


def ticker_test():
    print("== a task's command: the step from its stages and files, reviews counted, last output from its logs")
    history()
    d = TMP / "card"
    shutil.rmtree(str(d), ignore_errors=True)
    for sub in ("logs", "pending"):
        (d / sub).mkdir(parents=True)
    events, stages, procs = [], {}, []
    fp.TICK_S = 3600  # the test pokes it by hand
    began = time.time()
    t = fp.Ticker("finish", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, repo="r")
    check(events[-1]["step"] == 1 and (d / fp.FILE).exists(), "it starts at step 1 and writes progress.json")
    (d / "pending" / "test-report.md").write_text("x")
    t.poke()
    check(events[-1]["step"] == 2 and events[-1]["label"] == "Check what changed",
          "finish: the test report written moves it to checking what changed")
    (d / "pending" / "pr.md").write_text("# x")
    t.poke()
    check(events[-1]["step"] == 3, "finish: the PR draft written moves it to the last step")
    log = d / "logs" / "finish.log"
    log.write_text("line")
    later = time.time() + 30
    os.utime(str(log), (later, later))
    t.poke()
    kept = json.loads((d / fp.FILE).read_text())
    check(kept["last_output"] == fp.stamp(later) and "line" not in json.dumps(kept),
          "the newest log is when it last wrote; what it wrote stays in the log")
    earlier = dict(kept, output=["a line an agent wrote"])
    check("output" not in fp.judge(earlier), "and a progress file an earlier version kept its last lines in is sent without them")
    t.end("done")
    check(events[-1]["state"] == "done" and fp.read(d)["state"] == "done", "the end is kept")

    events.clear()
    stages = {"implement": {"status": "done", "finished": fp.stamp(began + 1)}}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append)
    stages.update({"gate": {"status": "running"}})
    t.poke()
    check(events[-1]["phase"] == "simplicity", "run: the gate running is the simplicity step")
    stages.update({"gate": {"status": "done", "finished": fp.stamp(time.time())},
                   "review-bugs": {"status": "running"}, "review-security": {"status": "running"},
                   "review-impact": {"status": "pending"},
                   "review-old": {"status": "done", "finished": fp.stamp(began - 3600)}})
    t.poke()
    check(events[-1]["phase"] == "reviews" and events[-1]["count"] == {"done": 0, "of": 3, "unit": "reviews"},
          "run: reviews counted, one from an earlier run left out (%r)" % events[-1].get("count"))
    stages["review-bugs"] = {"status": "done", "finished": fp.stamp(time.time())}
    t.poke()
    check(events[-1]["count"] == {"done": 1, "of": 3, "unit": "reviews"}, "a review done counts up")
    stages["review-bugs@api"] = {"status": "running"}
    t.poke()
    check(events[-1]["count"]["of"] == 4, "a linked repository's review counts too")
    t.end("stopped")
    check(fp.read(d, is_alive=lambda pid: True)["state"] == "stopped", "interrupted: stopped")

    events.clear()
    procs = [{"label": "doc-outline", "start": 1, "end": 2}, {"label": "doc-overview", "start": 2, "end": None},
             {"label": "review-bugs", "start": 1, "end": None}]
    t = fp.Ticker("doc", d, d / "logs", d / "pending", lambda: {}, lambda: procs, emit=events.append)
    t.poke()
    check(events[-1]["count"] == {"done": 1, "of": 2, "unit": "parts"}, "doc: the walkthrough's parts counted")
    t.end("done")

    events.clear()
    procs, stages = [{"label": "writing-plan", "start": 1, "end": None}], {}
    t = fp.Ticker("approve", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append)
    check(events[-1]["label"] == "Tidy the plan's wording" and events[-1]["of"] == 2
          and events[-1]["steps"] == ["Tidy the plan's wording", "Review the plan"] and events[-1]["estimate_s"] == 300,
          "approve: it starts tidying the plan's wording, with an estimate, before the review")
    t.poke()
    check(events[-1]["step"] == 1, "approve: the writing pass running is still the first step")
    procs.append({"label": "plan-review", "start": 2, "end": None})
    t.poke()
    check(events[-1]["step"] == 2 and events[-1]["label"] == "Review the plan", "approve: the review's agent moves it on")
    t.end("done")
    events.clear()
    procs = []
    stages = {"plan-review": {"status": "done", "finished": fp.stamp(time.time() + 1)}}
    t = fp.Ticker("approve", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append)
    t.poke()
    check(events[-1]["step"] == 2, "approve: a review that ended between two looks still counts as reached")
    t.end("done")


def review_span_test():
    print("== the reviews step took as long as the reviews ran, not as long as this command spent in it")
    fp.TICK_S = 3600  # the tests poke by hand
    d = TMP / "review-card"
    shutil.rmtree(str(d), ignore_errors=True)
    for sub in ("logs", "pending"):
        (d / sub).mkdir(parents=True)
    at = lambda clock, s: fp.stamp(clock.t + s)
    kept = lambda: [(r["command"], r["phase"], r["s"]) for r in
                    (json.loads(l) for l in fp.history_path().read_text().splitlines())] \
        if fp.history_path().exists() else []

    # A first review: a review not needed is marked skipped before the others start, while the walkthrough's agents
    # already run beside them. That is not the reviews over.
    history()
    clock, events = Clock(), []
    stages, procs = {}, [{"label": "doc-outline", "start": 1, "end": None}]
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  repo="acme/shop", clock=clock)
    clock.t += 4
    stages["review-cross-repo"] = {"status": "done", "skipped": "not linked", "finished": at(clock, 0)}
    t.poke()
    check(events[-1]["step"] == 1, "a review marked skipped before the others start leaves it reviewing (step %s)"
          % events[-1]["step"])
    clock.t += 8
    for name in ("review-bugs", "review-security", "review-impact", "gate"):
        stages[name] = {"status": "running", "started": at(clock, 0)}
    t.poke()
    for name, s in (("review-bugs", 240), ("review-security", 400), ("gate", 300), ("review-impact", 539)):
        stages[name] = dict(stages[name], status="done", finished=at(clock, s))
    clock.t += 540
    stages["test"] = {"status": "running", "started": at(clock, 0)}
    t.poke()
    check(events[-1]["step"] == 2 and events[-1]["took"] == [539],
          "first review: Review it took from the first review starting to the last finishing (%r)" % events[-1]["took"])
    check(kept() == [("review", "reviews", 539)], "and that is kept for later estimates (%r)" % kept())
    t.end("stopped")

    # Run again later: the reviews are current, so this command passes their step in seconds. It still took them
    # as long as they ran, and those seconds are no estimate of a review.
    history()
    clock.t += 3600
    events.clear()
    stages["test"] = {"status": "failed", "started": at(clock, -3000)}
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  repo="acme/shop", clock=clock)
    clock.t += 5
    stages["test"] = {"status": "running", "started": at(clock, 0)}
    t.poke()
    check(events[-1]["step"] == 2 and events[-1]["took"] == [539],
          "a rerun that found the reviews done: Review it still took 539 s, not 5 (%r)" % events[-1]["took"])
    check(kept() == [], "and the rerun's 5 s is not kept as how long reviews take (%r)" % kept())
    t.end("stopped")

    # A review that only ran one lane again later: the latest run is that lane's own.
    stages["review-bugs"] = {"status": "done", "started": at(clock, 100), "finished": at(clock, 220)}
    snap = fp.Snap(stages, [], None, clock.t, now=clock.t + 300)
    check(snap.span("review-", "gate") == 120, "an earlier run of the other reviews is not part of the latest")
    stages["review-bugs"] = {"status": "running", "started": at(clock, 100)}
    snap = fp.Snap(stages, [], None, clock.t, now=clock.t + 300)
    check(snap.span("review-") == 200, "one still running counts until now")
    check(fp.Snap({}, [], None, clock.t).span("review-") is None, "no reviews: no span")

    # A build resumed past its reviews: the step passed over took what they took, not no time.
    history()
    events.clear()
    stages = {"implement": {"status": "done", "started": at(clock, -5000), "finished": at(clock, -4000)},
              "gate": {"status": "done", "started": at(clock, -4000), "finished": at(clock, -3900)},
              "review-bugs": {"status": "done", "started": at(clock, -3800), "finished": at(clock, -3500)},
              "review-security": {"status": "done", "started": at(clock, -3800), "finished": at(clock, -3200)}}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock)
    clock.t += 10
    stages["autofix"] = {"status": "running", "started": at(clock, 0)}
    t.poke()
    check(events[-1]["phase"] == "autofix" and events[-1]["took"][1:] == [100, 600],
          "build resumed at the fixes: the simplicity check and Review it took what their stages did, not 0 (%r)"
          % events[-1]["took"])
    t.end("stopped")


def detail_test():
    print("== inside a step: each review with its state and time, and what a test pass is doing")
    fp.TICK_S = 3600  # poked by hand
    history()
    d = TMP / "detail-card"
    shutil.rmtree(str(d), ignore_errors=True)
    for sub in ("logs", "pending"):
        (d / sub).mkdir(parents=True)
    clock, events = Clock(), []
    at = lambda s: fp.stamp(clock.t + s)
    stages, procs = {}, []
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  repo="acme/shop", clock=clock, names={"review-lane-rate-limits": "Rate limits"})
    check(events[-1]["detail"] is None, "before any review starts there is nothing inside to say")
    clock.t += 5
    stages.update({"review-cross-repo": {"status": "done", "skipped": "not linked", "finished": at(0)},
                   "review-security": {"status": "running", "started": at(0)},
                   "review-bugs": {"status": "done", "started": at(0), "finished": at(0)},
                   "gate": {"status": "running", "started": at(0)},
                   "review-impact": {"status": "pending"},
                   "review-lane-rate-limits": {"status": "running", "started": at(0)},
                   "review-bugs@api": {"status": "running", "started": at(0)},
                   "review-old": {"status": "done", "started": at(-9000), "finished": at(-8000)}})
    stages["review-bugs"]["finished"] = at(240)
    clock.t += 300
    t.poke()
    detail = events[-1]["detail"]
    rows = [(i["name"], i["state"], i["took"]) for i in detail["items"]]
    check(detail["unit"] == "reviews" and rows == [
        ("Bugs", "done", 240), ("Bugs (api)", "running", None), ("Simplicity", "running", None),
        ("Security", "running", None), ("Impact", "waiting", None), ("Rate limits", "running", None)],
        "each review of this run by its plain name, in the order the lanes run: the gate in a review, a person's own "
        "lane by its name, a linked repository's named; one not needed, or from an earlier run, left out (%r)" % rows)
    running = [i for i in detail["items"] if i["state"] == "running"]
    check(all(i["started"] == fp.stamp(clock.t - 300) for i in running), "a running review says when it started")
    check(events[-1]["count"] == {"done": 1, "of": 6, "unit": "reviews"}, "and the count is of the same reviews")
    check(json.loads((d / fp.FILE).read_text())["detail"] == detail, "progress.json keeps it too")
    n = len(events)
    clock.t += 30
    t.poke()
    check(len(events) == n, "time passing alone adds no event: a running review's time counts up in the app")
    stages["review-security"] = dict(stages["review-security"], status="done", finished=at(0))
    t.poke()
    security = next(i for i in events[-1]["detail"]["items"] if i["id"] == "review-security")
    check(len(events) == n + 1 and security["state"] == "done" and security["took"] == 330,
          "a review done is an event, with how long it took (%r)" % security)
    for name in ("gate", "review-impact", "review-lane-rate-limits", "review-bugs@api"):
        stages[name] = {"status": "done", "started": at(0), "finished": at(10)}
    clock.t += 20
    stages["test"] = {"status": "running", "started": at(0)}
    t.detail_from = lambda phase: {"unit": "scenarios", "now": "setup", "items": []} if phase == "test" else None
    t.poke()
    check(events[-1]["phase"] == "test" and events[-1]["detail"] == {"unit": "scenarios", "now": "setup", "items": []},
          "the next step drops the reviews and says what the test pass is doing, from the command")
    t.end("stopped")

    # Run again later with the reviews current: only the test pass runs, then the walkthrough is written. That is
    # the walkthrough step, not still "Try it end to end".
    history()
    stages["test"] = {"status": "done", "started": at(0), "finished": at(60)}
    clock.t += 3600
    events.clear()
    procs = [{"label": "doc-outline", "start": 1, "end": 2}]
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  clock=clock)
    clock.t += 5
    t.poke()
    check(events[-1]["step"] == 1, "the page's agents alone, before the test pass runs again, move nothing")
    stages["test"] = {"status": "running", "started": at(0)}
    t.poke()
    check(events[-1]["step"] == 2, "the test pass running again: trying it end to end")
    clock.t += 600
    stages["test"] = {"status": "done", "started": at(-600), "finished": at(0)}
    procs = [{"label": "doc-outline", "start": 1, "end": 2}, {"label": "doc-feel", "start": 3, "end": None}]
    t.poke()
    check(events[-1]["step"] == 3 and events[-1]["phase"] == "doc",
          "its test pass done and the page being written: the walkthrough step (%s)" % events[-1]["phase"])
    t.end("done")


def drafting_beside_test():
    print("== drafting the comments beside a test pass: its own file, and the card's command is the one that runs")
    d = TMP / "beside"
    d.mkdir()
    now = time.time()

    def keep(name, command, state, ago):
        (d / name).write_text(json.dumps({"command": command, "state": state, "pid": os.getpid(), "step": 1, "of": 1,
                                          "started": fp.stamp(now - 5), "last_output": fp.stamp(now)}))
        os.utime(str(d / name), (now - ago, now - ago))
    keep(fp.FILE, "test", "running", 20)
    keep(fp.DRAFTING_FILE, "draft-comments", "running", 10)
    check(fp.current(d)["command"] == "test" and fp.read(d, name=fp.DRAFTING_FILE)["command"] == "draft-comments",
          "both running: the card shows the test pass, and the drafting is read on its own")
    keep(fp.FILE, "test", "done", 5)
    check(fp.current(d)["command"] == "draft-comments", "the test pass done and the drafting still going: the drafting")
    keep(fp.DRAFTING_FILE, "draft-comments", "failed", 30)
    check(fp.current(d)["command"] == "test", "both ended: the one that ended last")
    keep(fp.DRAFTING_FILE, "draft-comments", "failed", 1)
    check(fp.current(d)["command"] == "draft-comments" and fp.current(d)["state"] == "failed",
          "drafting that failed after the test pass ended is what the card says last")
    (d / fp.FILE).unlink()
    check(fp.current(d)["command"] == "draft-comments", "only the drafting kept one: the drafting")


def test_gap_test():
    print("== a review's test pass holds the walkthrough step until it ends, even before it starts")
    fp.TICK_S = 3600  # the tests poke by hand
    d = TMP / "gap-card"
    shutil.rmtree(str(d), ignore_errors=True)
    for sub in ("logs", "pending"):
        (d / sub).mkdir(parents=True)
    at = lambda clock, s: fp.stamp(clock.t + s)
    history()
    clock, events = Clock(), []
    # The walkthrough's drafts are written beside the reviews, so its agents exist from the start.
    stages, procs = {}, [{"label": "doc-outline", "start": 1, "end": None}]
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  repo="acme/shop", clock=clock)
    # The command queues its test pass before the reviews run (bin/flow cmd_review), then runs the reviews.
    stages["test"] = {"status": "pending", "queued_at": at(clock, 1)}
    clock.t += 2
    stages["review-bugs"] = {"status": "running", "started": at(clock, 0)}
    t.poke()
    check(events[-1]["step"] == 1, "queued, with the reviews running: still Review it (step %s)" % events[-1]["step"])
    # The last review ends; the test stage is still pending for a moment. Nothing runs.
    clock.t += 700
    stages["review-bugs"] = dict(stages["review-bugs"], status="done", finished=at(clock, 0))
    t.poke()
    check(events[-1]["step"] == 1,
          "reviews done, test still pending: not on to the walkthrough (step %s)" % events[-1]["step"])
    clock.t += 1
    stages["test"] = dict(stages["test"], status="running", started=at(clock, 0))
    t.poke()
    check(events[-1]["step"] == 2, "the pass starts: Try it end to end (step %s)" % events[-1]["step"])
    clock.t += 1800
    t.poke()
    check(events[-1]["step"] == 2, "half an hour into the pass: still Try it end to end (step %s)" % events[-1]["step"])
    stages["test"] = dict(stages["test"], status="done", finished=at(clock, 0))
    clock.t += 1
    t.poke()
    check(events[-1]["step"] == 3 and events[-1]["took"][1] >= 1800,
          "the pass done: Write the walkthrough, and Try it end to end took its real length (%r)" % events[-1]["took"])
    t.end("stopped")

    # A test stage queued by an earlier command that stopped never holds the step: a rerun that only writes the page.
    clock.t += 3600
    events.clear()
    stages.clear()
    stages["test"] = {"status": "pending", "queued_at": at(clock, -3000)}
    stages["review-bugs"] = {"status": "done", "started": at(clock, -2000), "finished": at(clock, -1500)}
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  repo="acme/shop", clock=clock)
    clock.t += 5
    stages["review-bugs"] = {"status": "done", "started": at(clock, -4), "finished": at(clock, 0)}
    t.poke()
    check(events[-1]["step"] == 3,
          "a rerun with no test pass this time reaches Write the walkthrough (step %s)" % events[-1]["step"])
    t.end("stopped")

    # A queued pass that is skipped (no slot, code not run) is over: the walkthrough follows.
    snap = fp.Snap({"test": {"status": "done", "skipped": "no slot", "queued_at": fp.stamp(clock.t),
                             "finished": fp.stamp(clock.t)}}, [], None, clock.t - 10, now=clock.t + 1)
    check(not snap.waiting("test"), "a queued pass that was skipped is not waited for")
    snap = fp.Snap({"test": {"status": "failed", "queued_at": fp.stamp(clock.t)}}, [], None, clock.t - 10, now=clock.t + 1)
    check(not snap.waiting("test"), "nor one that failed")


def round_test():
    print("== rounds of rework inside a step: another build attempt, a fix round, each with its own estimate")
    history()
    clock = Clock()
    events = []
    path = TMP / "rounds" / fp.FILE
    path.parent.mkdir(parents=True, exist_ok=True)
    p = fp.Progress("run", fp.STEPS["run"], emit=events.append, repo="acme/shop", path=path, clock=clock)
    check(events[-1]["round"] is None and events[-1]["rework"] is None, "a first build has no round and no rework")
    clock.t += 600
    p.step(2)
    clock.t += 120
    p.set_round("build", 2, "simplicity", "building", of=3, why="simplicity")
    r = events[-1]["round"]
    check(events[-1]["step"] == 2 and r["kind"] == "build" and r["n"] == 2 and r["why"] == "simplicity"
          and r["doing"] == "building" and r["estimate_s"] == 600 and r["started"] == fp.stamp(clock.t),
          "the simplicity check sending the build back is attempt 2 inside the step, with its own start (%r)" % r)
    check(events[-1]["eta_s"] == 600 + sum(p.estimates[2:]), "time left is the round's estimate and the later steps'")
    clock.t += 400
    p.set_round("build", 2, "simplicity", "checking", of=3, why="simplicity")
    check(events[-1]["round"]["doing"] == "checking" and events[-1]["round"]["estimate_s"] == 300,
          "checking that attempt is a round of its own, with its own estimate")
    n = len(events)
    p.set_round("build", 2, "simplicity", "checking", of=3, why="simplicity")
    check(len(events) == n, "the same round again adds no event")
    clock.t += 100
    p.step(3)
    check(events[-1]["round"] is None, "moving past the step ends its round")
    clock.t += 300
    p.step(4)
    p.set_round("fix", 1, "autofix", "fixing", of=3, count=4)
    check(events[-1]["round"]["kind"] == "fix" and events[-1]["round"]["count"] == 4, "a fix round says how many findings")
    clock.t += 500
    p.set_round("fix", 1, "autofix", "reviewing", of=3, count=3)
    clock.t += 200
    p.set_round("fix", 2, "autofix", "fixing", of=3, count=2)
    check(events[-1]["step"] == 4 and events[-1]["round"]["n"] == 2, "the next round stays in the same step")
    rows = [(r["phase"], r["s"]) for r in map(json.loads, fp.history_path().read_text().splitlines())]
    check(("round-build-building", 400) in rows and ("round-build-checking", 100) in rows
          and ("round-fix-fixing", 500) in rows and ("round-fix-reviewing", 200) in rows,
          "each round's length is kept for the next estimate of a round like it (%r)" % rows)
    p2 = fp.Progress("run", fp.STEPS["run"], emit=None, repo="acme/shop", clock=clock)
    p2.step(4)
    p2.set_round("fix", 1, "autofix", "reviewing", of=3, count=1)
    check(p2.event()["round"]["estimate_s"] == 200, "the next run's fix round is estimated from the last one's")
    # A round past its estimate is longer than usual against that round, not the step.
    w = json.loads(path.read_text())
    clock.t += 700
    j = fp.judge(w, now=clock.t, is_alive=lambda pid: True)
    check(j["over"] and j["eta_s"] == w["later_s"], "past the round's estimate: longer than usual, against the round")
    j = fp.judge(w, now=fp.seconds(w["round"]["started"]) + 100, is_alive=lambda pid: True)
    check(not j["over"] and w["round"]["estimate_s"] == 500 and j["eta_s"] == 400 + w["later_s"],
          "inside it: time left counts the round down, from the last round like it (500 s)")
    p.reworking("edits")
    check(events[-1]["rework"] == "edits", "a run on a change already in Discussion says it is rework")
    first = []
    fp.Progress("run", fp.STEPS["run"], emit=first.append, repo="acme/shop", clock=clock, rework="edits").end("stopped")
    check(first and first[0]["rework"] == "edits" and first[0]["step"] == 1,
          "a re-check's very first progress event already says it is rework")
    p.end("done")
    check(events[-1]["state"] == "done" and events[-1]["round"]["n"] == 2, "the end keeps the round it ended in")
    p2.end("stopped")


def card(name):
    d = TMP / name
    shutil.rmtree(str(d), ignore_errors=True)
    for sub in ("logs", "pending"):
        (d / sub).mkdir(parents=True)
    return d


def agent(d, label, start, end=None):
    """An agent as bin/flow's PROC_INFO gives it to the Ticker, with its log (its activity file beside it)."""
    return {"label": label, "start": start, "end": end, "log": d / "logs" / ("%s-20261218-101010.log" % label)}


def act(p, *lines, partial=""):
    """Appends lines to an agent's activity file, as the runner side writes them; `partial`, a line not ended yet."""
    with open(str(fp.activity_path(p["log"])), "a") as f:
        f.write("".join(json.dumps(x) + "\n" for x in lines) + partial)


def activity_test():
    print("== what the agents are doing: the latest action, the last few, an open one going, from the activity files")
    fp.TICK_S = fp.ACTIVITY_S = 3600  # looked at by hand
    history()
    d = card("activity")
    clock, events, procs = Clock(), [], []
    t0 = clock.t
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: {}, lambda: procs, emit=events.append, clock=clock)
    imp = agent(d, "implement", t0)
    procs.append(imp)
    t.poke()
    kept = json.loads((d / fp.FILE).read_text())
    check("activity" not in kept and "actions" not in kept and "last_activity" not in kept,
          "an agent with no activity file (an older path, a tool that does not stream): none of the new fields")
    act(imp, {"t": t0 + 1, "text": "Reading orders.ts", "kind": "read", "open": "tu1"}, {"t": t0 + 2, "close": "tu1"},
        {"t": t0 + 3, "text": "Running the tests", "kind": "run", "open": "tu2"})
    check(t.look(), "a file that grew is read on the light look, without waiting for the full tick")
    kept = json.loads((d / fp.FILE).read_text())
    check(kept["activity"] == {"text": "Running the tests", "at": fp.stamp(t0 + 3), "kind": "run", "open": True,
                               "since": fp.stamp(t0 + 3)}
          and [a["text"] for a in kept["actions"]] == ["Reading orders.ts", "Running the tests"]
          and kept["last_activity"] == fp.stamp(t0 + 3),
          "the newest action, open while its tool call has no result, and the actions newest last (%r)" % kept)
    check(not [e for e in events if "activity" in e or "actions" in e],
          "the progress events do not carry them: progress.json only")
    before = (d / fp.FILE).read_text()
    clock.t += 30
    check(not t.look() and (d / fp.FILE).read_text() == before,
          "nothing new: progress.json is not written again")
    act(imp, partial='{"t": %s, "text": "Editing ord' % (t0 + 4))
    check(not t.look() and (d / fp.FILE).read_text() == before, "a line not finished yet waits for its end")
    with open(str(fp.activity_path(imp["log"])), "a") as f:
        f.write('ers.ts", "kind": "edit", "open": null}\n')
    t.look()
    kept = json.loads((d / fp.FILE).read_text())
    check(kept["activity"]["text"] == "Editing orders.ts" and not kept["activity"]["open"]
          and kept["actions"][-1]["text"] == "Editing orders.ts",
          "the line read whole once it ends; the newest action is what it is doing, though the test run before it "
          "has no result yet (%r)" % kept["activity"])
    act(imp, {"t": t0 + 5, "close": "tu2"}, {"t": t0 + 6, "text": "Editing orders.ts", "kind": "edit", "open": None},
        {"t": t0 + 7, "text": "Editing orders.ts", "kind": "edit", "open": None}, "not json",
        {"t": "soon", "text": "no time"}, {"t": t0 + 8, "text": "  ", "kind": "say"})
    t.look()
    kept = json.loads((d / fp.FILE).read_text())
    check([a["text"] for a in kept["actions"]] == ["Reading orders.ts", "Running the tests", "Editing orders.ts"]
          and kept["actions"][-1]["at"] == fp.stamp(t0 + 7)
          and kept["activity"] == {"text": "Editing orders.ts", "at": fp.stamp(t0 + 7), "kind": "edit", "open": False,
                                   "since": None} and kept["last_activity"] == fp.stamp(t0 + 8),
          "the test run closed: the newest action; a repeat folded into the one before; lines that are not actions "
          "skipped (%r)" % kept["actions"])
    act(imp, *[{"t": t0 + 10 + i, "text": "Reading part%d.ts" % i, "kind": "weird", "open": None} for i in range(20)])
    t.look()
    kept = json.loads((d / fp.FILE).read_text())
    check(len(kept["actions"]) == fp.ACTIONS_KEPT and kept["actions"][-1]["text"] == "Reading part19.ts"
          and kept["actions"][0]["text"] == "Reading part8.ts" and kept["actions"][-1]["kind"] == "say",
          "at most %d actions, newest last; a kind it does not know is said as words" % fp.ACTIONS_KEPT)

    # A second agent in a later step: the step's agents are what it is doing now.
    imp["end"] = t0 + 40
    gate = agent(d, "gate", t0 + 50)
    procs.append(gate)
    t.progress.step(2)
    kept = json.loads((d / fp.FILE).read_text())
    check(kept["step"] == 2 and kept["activity"] is None and kept["actions"] == [],
          "the step change itself writes none of the last step's actions, before any look (%r)" % kept["activity"])
    t.look(force=True)
    kept = json.loads((d / fp.FILE).read_text())
    check(kept["activity"] is None and kept["actions"] == [] and kept["last_activity"] == fp.stamp(t0 + 29),
          "before the next step's agent does anything, nothing of the last step shows: the step starts (%r)"
          % kept.get("activity"))
    act(gate, {"t": t0 + 51, "text": "Checking the diff is as simple as it can be", "kind": "say", "open": None})
    t.look()
    kept = json.loads((d / fp.FILE).read_text())
    check(kept["activity"]["text"].startswith("Checking the diff") and [a["text"] for a in kept["actions"]] ==
          ["Checking the diff is as simple as it can be"],
          "the next step's agent: its actions, not the build's (%r)" % kept["actions"])
    t.end("done")


def stall_test():
    print("== stalled only when really stuck: an open action is running however long; silence past STALL_S stalls")
    fp.TICK_S = fp.ACTIVITY_S = 3600
    history()
    d = card("stall")
    clock, procs = Clock(), []
    t0 = clock.t
    t = fp.Ticker("test", d, d / "logs", d / "pending", lambda: {}, lambda: procs, emit=None, clock=clock)
    tester = agent(d, "test", t0)
    procs.append(tester)
    act(tester, {"t": t0 + 1, "text": "Running the tests", "kind": "run", "open": "tu9"})
    t.look()
    alive = lambda pid: True  # noqa: E731
    w = json.loads((d / fp.FILE).read_text())
    # progress.json's last_output is when it was written (no log file here): an hour of silence later.
    j = fp.judge(w, now=t0 + 3600, is_alive=alive)
    check(j["state"] == "running" and j["idle_s"] >= fp.STALL_S,
          "a tool call still going (a 10-minute test suite) is running, never stalled (%s)" % j["state"])
    act(tester, {"t": t0 + 700, "close": "tu9"})
    clock.t = t0 + 700
    t.look()
    w = json.loads((d / fp.FILE).read_text())
    check(w["activity"]["open"] is False and w["last_activity"] == fp.stamp(t0 + 700),
          "the result came: the action is over, and the agent last did something then")
    check(fp.judge(w, now=t0 + 700 + fp.STALL_S - 1, is_alive=alive)["state"] == "running",
          "under STALL_S since the last action: running")
    j = fp.judge(w, now=t0 + 700 + fp.STALL_S, is_alive=alive)
    check(j["state"] == "stalled" and j["activity"]["text"] == "Running the tests",
          "real silence past STALL_S: stalled, saying what it last did and when")
    # An agent gone with its tool call still open (killed mid-call) no longer counts as going.
    act(tester, {"t": t0 + 710, "text": "Running the tests", "kind": "run", "open": "tu10"})
    t.look()
    check(json.loads((d / fp.FILE).read_text())["activity"]["open"] is True, "open again")
    tester["end"] = t0 + 720
    check(t.look(), "an agent that ended is a change, read on the light look")
    w = json.loads((d / fp.FILE).read_text())
    check(w["activity"]["open"] is False and fp.judge(w, now=t0 + 720 + fp.STALL_S, is_alive=alive)["state"] == "stalled",
          "its open action no longer holds off stalled")
    t.end("done")
    # Without any activity file the old signal holds: the newest file's time (judge_test covers the thresholds).
    base = {"command": "run", "step": 1, "of": 5, "started": fp.stamp(t0), "last_output": fp.stamp(t0), "pid": 1,
            "state": "running", "estimate_s": 600}
    check(fp.judge(base, now=t0 + fp.STALL_S, is_alive=alive)["state"] == "stalled"
          and fp.judge(dict(base, last_activity=fp.stamp(t0 + 100)), now=t0 + fp.STALL_S, is_alive=alive)["state"]
          == "running", "with no activity, files alone; an action later than the files counts as written")


def detail_activity_test():
    print("== each running review and the scenario being tried carry their own agent's latest action")
    fp.TICK_S = fp.ACTIVITY_S = 3600
    history()
    d = card("detail-activity")
    clock, procs = Clock(), []
    t0 = clock.t
    at = lambda s: fp.stamp(t0 + s)  # noqa: E731
    stages = {"review-security": {"status": "running", "started": at(1)},
              "review-bugs@api": {"status": "running", "started": at(1)},
              "review-impact": {"status": "done", "started": at(1), "finished": at(2)}}
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=None, clock=clock)
    sec, bugs, impact = agent(d, "review-security", t0), agent(d, "review-bugs@api", t0), agent(d, "review-impact", t0, t0 + 2)
    procs.extend([sec, bugs, impact])
    act(sec, {"t": t0 + 5, "text": "Reading session.ts", "kind": "read", "open": "a"})
    act(bugs, {"t": t0 + 6, "text": "Searching the code", "kind": "search", "open": None})
    act(impact, {"t": t0 + 2, "text": "Finished", "kind": "done", "open": None})
    clock.t += 10
    t.poke()
    items = {i["id"]: i.get("activity") for i in json.loads((d / fp.FILE).read_text())["detail"]["items"]}
    check(items["review-security"] == {"text": "Reading session.ts", "at": at(5), "kind": "read", "open": True,
                                       "since": at(5)}
          and items["review-bugs@api"]["text"] == "Searching the code" and items["review-impact"] is None,
          "each running review by its stage's agent, a linked repository's too; a finished one carries none (%r)" % items)
    t.end("stopped")

    d = card("detail-scenarios")
    procs = []
    t = fp.Ticker("test", d, d / "logs", d / "pending", lambda: {"test": {"status": "running"}}, lambda: procs,
                  emit=None, clock=clock)
    t.detail_from = lambda phase: {"unit": "scenarios", "now": "trying", "items": [
        {"id": "T1", "name": "Export orders", "state": "pass"}, {"id": "T2", "name": "Empty cart", "state": "trying"},
        {"id": "T3", "name": "Refund", "state": "waiting"}]} if phase == "test" else None
    tester = agent(d, "test", t0)
    procs.append(tester)
    act(tester, {"t": t0 + 20, "text": "Using the app in the browser", "kind": "browser", "open": "b1"})
    t.poke()
    items = {i["id"]: i.get("activity") for i in json.loads((d / fp.FILE).read_text())["detail"]["items"]}
    check(items["T2"]["text"] == "Using the app in the browser" and items["T1"] is None and items["T3"] is None,
          "the scenario being tried carries the test pass's latest action; the others none (%r)" % items)
    t.end("done")


def newest_action_test():
    print("== the newest action is what an agent is doing: a call made beside others, or around a skill's, never sticks")
    fp.TICK_S = fp.ACTIVITY_S = 3600
    history()
    d = card("newest-action")
    clock, procs = Clock(), []
    t0 = clock.t
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: {}, lambda: procs, emit=None, clock=clock)
    bugs = agent(d, "review-bugs", t0)
    procs.append(bugs)
    now = lambda: json.loads((d / fp.FILE).read_text())["activity"]  # noqa: E731

    def step(*lines):
        act(bugs, *lines)
        t.look()
        a = now()
        return (a["text"], a["open"]) if a else None
    # A bug review as a real one ran: a review skill run as a helper, with two reads made beside it whose results come
    # back only when the skill's run ends, 40 s later; the skill's own commands in between.
    check(step({"t": t0 + 1, "text": "Following the review steps", "kind": "plan", "open": "sk"})
          == ("Following the review steps", True), "the skill starting: following the review steps")
    check(step({"t": t0 + 2, "text": "Reading the list of changed files", "kind": "read", "open": "r1"},
               {"t": t0 + 2.2, "text": "Reading its review rules", "kind": "read", "open": "r2"})
          == ("Following the review steps", True),
          "reads made together with it, none back yet: the first of them, what takes the time")
    check(step({"t": t0 + 4, "text": "Getting the branch diff", "kind": "run", "open": "b1", "in": "sk"},
               {"t": t0 + 4.6, "text": "Getting the working-tree diff", "kind": "run", "open": "b2", "in": "sk"})
          == ("Getting the branch diff", True),
          "the skill's own commands begin: they are what it is doing, not the skill around them")
    check(step({"t": t0 + 7, "close": "b1"}) == ("Getting the working-tree diff", True), "one back: the other")
    check(step({"t": t0 + 7.3, "close": "b2"}) == ("Getting the working-tree diff", False),
          "both back: the newest, over, while the skill and its reads still have no result")
    check(step({"t": t0 + 24, "text": "Running tests and probing edge cases", "kind": "run", "open": "b3", "in": "sk"},
               {"t": t0 + 24.5, "close": "b3"}, {"t": t0 + 27, "text": "Writing the findings", "kind": "edit",
                                                  "open": "w1", "in": "sk"}, {"t": t0 + 27.1, "close": "w1"})
          == ("Writing the findings", False), "18 s on: the newest, never a read from the start held open")
    check(step({"t": t0 + 42, "close": "sk"}, {"t": t0 + 42.1, "close": "r1"}, {"t": t0 + 42.1, "close": "r2"})
          == ("Writing the findings", False), "the held results coming back change nothing")
    check(step({"t": t0 + 46, "text": "Finished", "kind": "done", "open": None}) == ("Finished", False), "then done")
    t.end("done")

    # The same without `in` (an older file, a tool that does not say): the skill until a later call is back.
    d = card("newest-action-flat")
    procs[:] = []
    t = fp.Ticker("review", d, d / "logs", d / "pending", lambda: {}, lambda: procs, emit=None, clock=clock)
    bugs = agent(d, "review-bugs", t0)
    procs.append(bugs)
    check(step({"t": t0 + 1, "text": "Following the review steps", "kind": "plan", "open": "sk"},
               {"t": t0 + 2, "text": "Reading its review rules", "kind": "read", "open": "r2"},
               {"t": t0 + 4, "text": "Getting the branch diff", "kind": "run", "open": "b1"})
          == ("Following the review steps", True), "flat: the first of the calls still going together")
    check(step({"t": t0 + 7, "close": "b1"}) == ("Getting the branch diff", False),
          "a later one back: the held calls before it are no longer what it is doing")
    # A test run with a read beside it, results in order: the test run until the read is back.
    check(step({"t": t0 + 10, "text": "Running the tests", "kind": "run", "open": "tt"},
               {"t": t0 + 10.1, "text": "Reading orders.ts", "kind": "read", "open": "rr"})
          == ("Running the tests", True), "a test run and a read made together: the test run, going")
    j = fp.judge(json.loads((d / fp.FILE).read_text()), now=t0 + 10 + fp.STALL_S * 2, is_alive=lambda pid: True)
    check(j["state"] == "running", "and never stalled while it goes")
    t.end("done")


def lanes_detail_test():
    print("== the reviews listed are this change's lanes only: one that is off never waits")
    fp.TICK_S = 3600
    history()
    d = card("lanes-detail")
    clock, events = Clock(), []
    at = lambda s: fp.stamp(clock.t + s)  # noqa: E731
    lanes = ["gate", "review-bugs", "review-bugs-codex", "review-security", "review-maintainability"]
    # After a review-fix round state.json holds every lane's stage, the ones that are off too, as pending.
    stages = {n: {"status": "pending"} for n in ["review-conventions", "review-impact", "review-usability",
                                                 "review-robustness", "review-integration", "review-writing",
                                                 "review-cross-repo"] + lanes}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: [], emit=events.append, clock=clock,
                  lanes=lambda: lanes)
    clock.t += 5
    stages.update({"implement": {"status": "done", "started": at(-5), "finished": at(0)},
                   "gate": {"status": "done", "started": at(0), "finished": at(1)},
                   "review-security": {"status": "running", "started": at(1)},
                   "review-bugs@api": {"status": "running", "started": at(1)}})
    t.poke()
    items = [(i["id"], i["state"]) for i in events[-1]["detail"]["items"]]
    check(events[-1]["phase"] == "reviews" and items == [
        ("review-bugs", "waiting"), ("review-bugs@api", "running"), ("review-bugs-codex", "waiting"),
        ("review-security", "running"), ("review-maintainability", "waiting")],
        "the lanes this change runs, a linked repository's too; the seven that are off left out (%r)" % items)
    check(events[-1]["count"] == {"done": 0, "of": 5, "unit": "reviews"}, "and counted the same way")
    t.end("stopped")
    s = fp.Snap(stages, [], None, clock.t - 10)
    check(len(fp.review_detail(s, ("review-",))["items"]) == 12, "without lanes known, every review stage, as before")


def lane_steps_test():
    print("== a build lists only the steps its lanes make it run: the count, the places and the time left follow")
    fp.TICK_S = 3600
    full = ["Build it", "Check it is as simple as it can be", "Review it", "Fix what the reviews found",
            "Try it end to end"]
    labels = lambda lanes: [s[1] for s in fp.steps_for("run", lanes)]  # noqa: E731
    quick, simple, standard = ["review-bugs"], ["gate"], ["gate", "review-bugs", "review-security"]
    check(labels(quick) == [full[0]] + full[2:], "without the simplicity lane: no simplicity step (%r)" % labels(quick))
    check(labels(simple) == full[:2] + full[3:], "with simplicity as the only lane: no reviews step")
    check(labels(standard) == full and labels(["gate", "review-lane-flags"]) == full,
          "with simplicity and any review lane, a person's own too: the same five steps as before")
    check(labels([]) == [full[0]] + full[3:], "with no lane at all: building, fixing and trying it stay")
    check(labels(None) == full and fp.steps_for("run") is fp.STEPS["run"], "lanes not known: every step, as before")
    check(all(fp.steps_for(c, quick) is fp.STEPS[c] for c in fp.STEPS if c != "run")
          and fp.steps_for("nothing", quick) is None, "every other command keeps its own steps, whatever the lanes")

    # A build under Quick, from its first event to its end.
    history()
    d = card("lane-steps")
    clock, events, procs = Clock(), [], []
    at = lambda s: fp.stamp(clock.t + s)  # noqa: E731
    stages = {"gate": {"status": "pending"}, "review-bugs": {"status": "pending"}}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock,
                  lanes=lambda: quick, steps=fp.steps_for("run", quick))
    check(events[0]["step"] == 1 and events[0]["of"] == 4 and events[0]["steps"] == [full[0]] + full[2:],
          "Quick: four steps from the first event, 1 of 4")
    clock.t += 600
    stages.update({"implement": {"status": "done", "started": at(-600), "finished": at(0)},
                   "review-bugs": {"status": "running", "started": at(0)}})
    t.poke()
    check((events[-1]["step"], events[-1]["phase"]) == (2, "reviews"), "the reviews are step 2 of its four")
    clock.t += 300
    stages.update({"review-bugs": {"status": "done", "started": at(-300), "finished": at(0)},
                   "autofix": {"status": "running", "started": at(0)}})
    t.poke()
    t.progress.set_round("fix", 1, "autofix", "fixing", of=3, count=2)
    check((events[-1]["step"], events[-1]["phase"], events[-1]["round"]["n"]) == (3, "autofix", 1)
          and events[-1]["took"] == [600, 300],
          "the fixes are step 3, their round inside it, and each step before took what it did (%r)" % events[-1]["took"])
    clock.t += 200
    stages.update({"autofix": {"status": "done", "started": at(-200), "finished": at(0)},
                   "test": {"status": "running", "started": at(0)}})
    t.poke()
    check((events[-1]["step"], events[-1]["phase"]) == (4, "test"), "trying it end to end is step 4")
    t.end("done")
    check(events[-1]["state"] == "done" and all(e["of"] == 4 and len(e["steps"]) == 4 and not e["skipped"]
                                                 and "simple" not in " ".join(e["steps"]) for e in events),
          "no event names the simplicity step or lists it as skipped, and each counts four")

    # A build resumed at the fixes: the reviews passed over took what their stages did, found by their place of four.
    events.clear()
    old = lambda s: fp.stamp(clock.t + s)  # noqa: E731
    stages = {"implement": {"status": "done", "started": old(-5000), "finished": old(-4000)},
              "review-bugs": {"status": "done", "started": old(-3800), "finished": old(-3200)}}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock,
                  steps=fp.steps_for("run", quick))
    clock.t += 10
    stages["autofix"] = {"status": "running", "started": at(0)}
    t.poke()
    check(events[-1]["phase"] == "autofix" and events[-1]["step"] == 3 and events[-1]["took"][1:] == [600],
          "resumed at the fixes under Quick: Review it took its 600 s, read at its own place (%r)" % events[-1]["took"])
    t.end("stopped")

    # Simplicity as the only lane: the check sending the build back is attempt 2 inside step 2 of 4.
    history()
    events.clear()
    stages = {"implement": {"status": "done", "started": at(-60), "finished": at(0)},
              "gate": {"status": "running", "started": at(0)}}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock,
                  lanes=lambda: simple, steps=fp.steps_for("run", simple))
    t.poke()
    check((events[-1]["step"], events[-1]["of"], events[-1]["phase"]) == (2, 4, "simplicity")
          and events[-1]["steps"] == full[:2] + full[3:], "Simplicity alone: the check is step 2 of 4, no Review it")
    t.progress.set_round("build", 2, "simplicity", "building", of=3, why="simplicity")
    stages["implement"] = {"status": "running", "started": at(0)}
    t.poke()
    built = events[-1]
    t.progress.set_round("build", 2, "simplicity", "checking", of=3, why="simplicity")
    check((built["step"], built["round"]["n"], built["round"]["doing"]) == (2, 2, "building")
          and (events[-1]["step"], events[-1]["round"]["doing"]) == (2, "checking"),
          "sent back, it is attempt 2 inside step 2, first building then checking, never Build it again")
    clock.t += 50
    stages.update({"gate": {"status": "done", "started": at(-50), "finished": at(0)},
                   "autofix": {"status": "running", "started": at(0)}})
    t.poke()
    check((events[-1]["step"], events[-1]["phase"]) == (3, "autofix"), "and the fixes come straight after it")
    t.end("done")

    # A build resumed while its findings are checked against the code: the last check it lists, never Build it.
    long_ago = fp.stamp(clock.t - 3600)
    for lanes, phase in ((simple, "simplicity"), (standard, "reviews"), (quick, "reviews")):
        events.clear()
        procs = []
        stages = {n: {"status": "done", "started": long_ago, "finished": long_ago}
                  for n in ["implement", "autofix", "test"] + lanes}
        t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                      clock=clock, lanes=lambda: lanes, steps=fp.steps_for("run", lanes))
        clock.t += 2
        procs.append(agent(d, "confirm-findings", clock.t))
        t.poke()
        check(events[-1]["phase"] == phase and events[-1]["label"] != "Build it",
              "findings checked against the code with %s on: the %s step (%s)"
              % (", ".join(fp.lane_name(n) for n in lanes), phase, events[-1]["phase"]))
        t.end("done")

    # The time left adds up the listed steps only.
    took = {"implement": 1000, "simplicity": 300, "reviews": 500, "autofix": 700, "test": 800}
    rows = [{"command": "run", "phase": k, "repo": "acme/shop", "s": v} for k, v in took.items()]
    history(*rows)
    start = lambda lanes: fp.Progress("run", fp.steps_for("run", lanes), emit=None, repo="acme/shop",  # noqa: E731
                                      clock=clock).event()
    q, st = start(quick), start(standard)
    check(q["later_s"] == 500 + 700 + 800 and q["eta_s"] == 1000 + q["later_s"] and q["later_known"],
          "Quick: the later steps are its three, without the simplicity check's 5 minutes (%r)" % q["later_s"])
    check(st["later_s"] == 300 + 500 + 700 + 800, "Standard: the simplicity check's time is in (%r)" % st["later_s"])
    history(*[r for r in rows if r["phase"] != "simplicity"])
    q, st = start(quick), start(standard)
    check(q["later_known"] and q["later_s"] == 2000 and not st["later_known"],
          "no earlier run of the simplicity check: Quick's later times are still known, Standard's are a guess")
    history()


def resumed_run_test():
    print("== a resumed run shows the step that runs: checking the review findings is not building it")
    fp.TICK_S = 3600
    history()
    d = card("resumed-run")
    clock, events, procs = Clock(), [], []
    long_ago = fp.stamp(clock.t - 3600)
    stages = {n: {"status": "done", "started": long_ago, "finished": long_ago}
              for n in ("implement", "gate", "review-bugs", "review-security", "autofix", "test")}
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock,
                  lanes=lambda: ["gate", "review-bugs", "review-security"])
    clock.t += 2
    procs.append(agent(d, "confirm-findings", clock.t))
    t.poke()
    check(events[-1]["phase"] == "reviews" and events[-1]["label"] == "Review it" and events[-1]["detail"] is None,
          "only the findings checked again: the reviews step, no review listed as running (%s)" % events[-1]["phase"])
    t.end("done")
    events.clear()
    procs[:] = []
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock)
    procs.append(agent(d, "implement", clock.t))
    t.poke()
    check(events[-1]["phase"] == "implement", "a build resumed is still building it")
    t.end("done")


def command_steps_test():
    print("== Open the PR now, opening the PR, Post and posting replies have steps of their own")
    history()
    for command, labels in (("pr-now", ["Write the PR description", "Commit the change", "Push and open the PR"]),
                            ("pr", ["Check it is ready to open", "Push and open the PR"]),
                            ("comments", ["Write a comment for each finding raised", "Post the comments"]),
                            ("replies", ["Check each reply still waits", "Post the replies"]),
                            ("replies-push", ["Push your fixes", "Check each reply still waits", "Post the replies"])):
        events = []
        p = fp.Progress(command, fp.STEPS[command], emit=events.append, clock=Clock())
        p.reach(fp.STEPS[command][-1][0])
        p.reach(fp.STEPS[command][0][0])
        p.reach("nowhere")
        check(events[0]["steps"] == labels and events[-1]["step"] == len(labels) and len(events) == 2,
              "%s: %s; moved to its last step by phase, never back (%r)" % (command, ", ".join(labels),
                                                                           [e["step"] for e in events]))


def light_read_test():
    print("== free(): either file, so a command running beside another takes the one not kept")
    d = card("light")
    now = time.time()
    (d / fp.FILE).write_text(json.dumps({"command": "run", "state": "running", "pid": os.getpid(), "step": 1, "of": 5,
                                          "started": fp.stamp(now), "last_output": fp.stamp(now)}))
    check(not fp.free(d, pid=-1) and fp.free(d, pid=-1, name=fp.DRAFTING_FILE),
          "the card's file kept by a running command; the one beside it free")


def latest_shown_test():
    d = TMP / "latest-shown"
    d.mkdir(parents=True, exist_ok=True)
    log, act = d / "implement-1.log", d / "implement-1.activity.jsonl"
    log.write_text("--- output ---\nworking\n")
    act.write_text('{"t": 1, "text": "Editing orders.ts"}\n')
    os.utime(str(log), (1000, 1000))
    os.utime(str(act), (2000, 2000))
    newest, path = fp.latest_file([d])
    check(newest == 2000, "an activity file counts toward when something last happened")
    check(path == str(log), "but the lines shown come from the log, never the activity file's JSON")
    for f in (log,):
        f.unlink()
    newest, path = fp.latest_file([d])
    check(newest == 2000 and path is None, "only an activity file: its time, and no lines to show")


def busy_beside_test():
    print("== a test run started beside a read that came back: never stalled while the test run goes")
    fp.TICK_S = fp.ACTIVITY_S = 3600
    history()
    d = card("busy-beside")
    clock, procs = Clock(), []
    t0 = clock.t
    t = fp.Ticker("run", d, d / "logs", d / "pending", lambda: {}, lambda: procs, emit=None, clock=clock)
    builder = agent(d, "implement", t0)
    procs.append(builder)
    act(builder, {"t": t0 + 1, "text": "Running the tests", "kind": "run", "open": "tu1"})
    act(builder, {"t": t0 + 2, "text": "Reading orders.ts", "kind": "read", "open": "tu2"})
    act(builder, {"t": t0 + 3, "close": "tu2"})
    clock.t = t0 + 3
    t.look()
    w = json.loads((d / fp.FILE).read_text())
    alive = lambda pid: True  # noqa: E731
    check(w.get("busy") is True, "a tool call still going counts as busy, whichever action is shown")
    j = fp.judge(w, now=t0 + 3 + fp.STALL_S * 3, is_alive=alive)
    check(j["state"] == "running", "busy past STALL_S is running, never stalled (%s)" % j["state"])
    act(builder, {"t": t0 + 900, "close": "tu1"})
    clock.t = t0 + 900
    t.look()
    w = json.loads((d / fp.FILE).read_text())
    check(w.get("busy") is False and fp.judge(w, now=t0 + 900 + fp.STALL_S, is_alive=alive)["state"] == "stalled",
          "every call back and silence past STALL_S: stalled")


def fix_check_steps_test():
    print("== the check of edits keeps its own progress: its reviews, what they found checked, its fixes and re-reviews")
    fp.TICK_S = 3600
    history()
    d = card("fix-check")
    (d / fp.ENTRY_DIR).mkdir()
    clock, events, procs = Clock(), [], []
    at = lambda s: fp.stamp(clock.t + s)  # noqa: E731
    stages = {"gate": {"status": "pending"}, "review-bugs": {"status": "pending"}}
    mine = d / fp.entry_file(999993)
    t = fp.Ticker("fix-check", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append,
                  clock=clock, name=None, also=[mine], lanes=lambda: ["gate", "review-bugs"])
    clock.t += 5
    stages.update({"gate": {"status": "running", "started": at(0)}, "review-bugs": {"status": "running",
                                                                                   "started": at(0)}})
    t.poke()
    check(events[-1]["command"] == "fix-check" and events[-1]["phase"] == "reviews"
          and events[-1]["steps"] == ["Review the edits", "Check what they found against the code", "Fix what they found"]
          and [i["state"] for i in events[-1]["detail"]["items"]] == ["running", "running"],
          "first its reviews, each listed as it runs (%r)" % events[-1].get("detail"))
    check(mine.exists() and not (d / fp.FILE).exists() and json.loads(mine.read_text())["command"] == "fix-check",
          "kept in its own entry's file only: the card's progress.json stays whoever leads it")
    clock.t += 60
    stages.update({"gate": {"status": "done", "started": at(-60), "finished": at(0)},
                   "review-bugs": {"status": "done", "started": at(-60), "finished": at(0)}})
    procs.append(agent(d, "confirm-findings", clock.t))
    t.poke()
    check(events[-1]["phase"] == "confirm", "then what they found, checked against the code")
    clock.t += 30
    stages["autofix"] = {"status": "running", "started": at(0)}
    t.poke()
    check(events[-1]["phase"] == "autofix", "then the fixes of what holds")
    clock.t += 100
    stages["autofix"] = {"status": "done", "started": at(-100), "finished": at(0)}
    stages["review-bugs"] = {"status": "running", "started": at(0)}
    t.progress.set_round("fix", 2, "autofix", "reviewing", of=3, count=2)
    t.poke()
    r, items = events[-1]["round"], (events[-1]["detail"] or {}).get("items") or []
    check(events[-1]["phase"] == "autofix" and r["kind"] == "fix" and r["doing"] == "reviewing"
          and events[-1]["detail"]["unit"] == "reviews" and ("review-bugs", "running") in [(i["id"], i["state"])
                                                                                       for i in items],
          "a round reviewing the fixes lists its reviews as the reviews step does (%r)" % items)
    t.end("done")
    check(json.loads(mine.read_text())["state"] == "done", "and ends done in its own file")


def entries_test():
    print("== each command keeps its own progress file beside progress.json: two side by side never hide each other")
    history()
    d = card("entries")
    (d / fp.ENTRY_DIR).mkdir()
    lead = fp.Progress("review", ["context", "reviews"], path=d / fp.FILE, also=[d / fp.entry_file(999991)], pid=999991)
    beside = fp.Progress("test", ["setup", "scenarios"], path=None, also=[d / fp.entry_file(999992)], pid=999992)
    check(json.loads((d / fp.FILE).read_text())["command"] == "review", "progress.json stays the lead command's")
    alive = lambda pid: int(pid) in (999991, 999992)  # noqa: E731
    running = fp.current_all(d, is_alive=alive)
    check(sorted(w["command"] for w in running.values()) == ["review", "test"],
          "current_all lists both commands running side by side (%s)" % sorted(running))
    check(fp.current(d, is_alive=alive)["command"] == "review", "current() still says the lead one")
    beside.end("done")
    check([w["command"] for w in fp.current_all(d, is_alive=alive).values()] == ["review"],
          "a finished one leaves the list")
    os.utime(str(d / fp.entry_file(999992)), (time.time() - fp.ENTRY_KEEP_S - 5,) * 2)
    fp.prune_entries(d)
    check(not (d / fp.entry_file(999992)).exists(), "a gone command's file is pruned after a day")


def chosen_stop_test():
    print("== a stop the person chose is a fact noted for the process, read with its progress; an end nobody chose has none")
    history()
    d = card("chosen")
    (d / fp.ENTRY_DIR).mkdir()
    gone = lambda pid: False  # noqa: E731
    clock = Clock()
    p = fp.Progress("review", ["context", "reviews"], path=d / fp.FILE, also=[d / fp.entry_file(999981)], pid=999981,
                    clock=clock, resumed={"mode": "carry_on", "done": 2, "of": 5, "unit": "reviews"}, log="logs/app-review.log")
    first = json.loads((d / fp.FILE).read_text())
    check(first.get("resumed") == {"mode": "carry_on", "done": 2, "of": 5, "unit": "reviews"}
          and first.get("log") == "logs/app-review.log" and "error" not in first,
          "a run says what it keeps of the attempt before and names its log from its first write")
    check(fp.stop_noted(d, 999981, first["command_started"]) is None, "nothing noted: nobody chose a stop")
    w = fp.read(d, now=clock.t, is_alive=gone)
    check(w["state"] == "stopped" and "chosen" not in w, "its process gone with no note: stopped, nobody's choice")
    fp.note_stop(d, 999981, now=clock.t + 60)
    w = fp.read(d, now=clock.t + 61, is_alive=gone)
    check(w["state"] == "stopped" and w.get("chosen", {}).get("by") == "you" and w["chosen"]["at"] == fp.stamp(clock.t + 60),
          "noted before the process was told: the same read carries who chose it and when, though it never said how it ended")
    clock.t += 61
    p.end("stopped")
    check(fp.read(d, is_alive=gone).get("chosen", {}).get("by") == "you"
          and fp.read(d, is_alive=gone, name=fp.entry_file(999981)).get("chosen"),
          "and so does one that ended cleanly as stopped, in the card's progress and in its own")
    # A note older than the work is another process's that had the same number.
    later = fp.Progress("review", ["context", "reviews"], path=d / fp.FILE, also=[d / fp.entry_file(999981)], pid=999981,
                        clock=Clock(clock.t + 3600))
    later.end("failed", error="the tool could not start")
    w = fp.read(d, is_alive=gone)
    check(w["state"] == "failed" and w.get("error") == "the tool could not start" and "chosen" not in w,
          "a note from before the work began is not about it; a failed run keeps the error it ended on")
    done = fp.Progress("test", ["setup"], path=None, also=[d / fp.entry_file(999982)], pid=999982, clock=Clock(clock.t + 10))
    fp.note_stop(d, 999982, now=clock.t + 20)
    done.end("done")
    check("chosen" not in fp.read(d, is_alive=gone, name=fp.entry_file(999982)), "a command that finished was not stopped")
    got = fp.attempts(d, is_alive=gone)
    check([(w["command"], w["state"]) for w in got] == [("review", "failed"), ("test", "done")],
          "attempts() gives each command's latest run, newest first (%r)" % [(w["command"], w["state"]) for w in got])
    for f in (fp.entry_file(999982), fp.stop_file(999982)):
        os.utime(str(d / f), (time.time() - fp.ENTRY_KEEP_S - 5,) * 2)
    fp.prune_entries(d)
    check(not (d / fp.stop_file(999982)).exists() and (d / fp.stop_file(999981)).exists(),
          "a gone command's note is pruned with its progress, after a day")


def skipped_step_test():
    print("== a step the command does not do is skipped with its reason, never running or done; no guess at what is left")
    history()
    events = []
    p = fp.Progress("followup", fp.STEPS["followup"], emit=events.append, repo="acme/app", clock=Clock())
    labels = ["Check your comments", "Review the new commits", "Confirm findings", "Update the walkthrough",
              "Try it end to end", "Check the walkthrough"]
    check(events[0]["steps"] == labels and events[0]["skipped"] == [] and events[0]["later_known"] is False,
          "a follow-up round's steps name its work, and with no earlier round the time of the ones ahead is not known")
    why = "tester isn't a member of this repository, so Flow hasn't run their code."
    p.reach("doc")
    before = len(events)
    p.skip("test", why)
    p.skip("test", why)
    check(len(events) == before + 1 and events[-1]["skipped"] == [{"step": 5, "why": why}] and events[-1]["step"] == 4,
          "skipping a step says so once, with why, and leaves the step that runs where it is")
    check(events[-1]["later_s"] == p.estimates[5], "what is left no longer counts the skipped step")
    p.reach("test")
    check(events[-1]["step"] == 4, "the command never moves onto a step it skipped")
    p.reach("doc-check")
    check(events[-1]["step"] == 6 and events[-1]["label"] == "Check the walkthrough"
          and events[-1]["skipped"] == [{"step": 5, "why": why}],
          "it moves past it to the next step, and the skip stays said")
    p.skip("nowhere", "no such step")
    p.end("done")
    check(events[-1]["state"] == "done" and len(events[-1]["skipped"]) == 1, "a phase it does not have skips nothing")
    history(*[{"command": "followup", "phase": s[0], "repo": "acme/app", "s": 60} for s in fp.STEPS["followup"]])
    p = fp.Progress("followup", fp.STEPS["followup"], repo="acme/app", clock=Clock())
    check(p.event()["later_known"] is True and p.event()["estimate_known"] is True,
          "once every step ahead has run before, what is left is known")
    p.end("stopped")
    history()
    check([s[1] for s in fp.STEPS["run-code"]] == ["Try it end to end"],
          "Run their code on a card already reviewed is the end-to-end pass alone")


CODE = {"res": "code", "what": {"code": "running.chat"}, "eta_s": 240, "behind": "w-1"}


def waits_test():
    print("== no work shows a step or a clock before it has what it waits for, whichever command it is")
    fp.TICK_S = fp.ACTIVITY_S = 3600  # the test pokes it by hand
    history()
    false_starts, late_clocks = [], []
    for command in fp.STEPS:
        d = card("waits-" + command)
        clock, events, waits = Clock(), [], [dict(CODE)]
        t = fp.Ticker(command, d, d / "logs", d / "pending", lambda: {}, lambda: [], emit=events.append, clock=clock,
                      waits=lambda: waits[0])
        t.turn()
        clock.t += 90
        t.poke()
        kept = json.loads((d / fp.FILE).read_text())
        if [w for w in events + [kept] if w["state"] != "waiting" or w["step"] or w["label"] or w["started"]
                or w["command_started"] or w["eta_s"] is not None or w["waits"]["res"] != "code"]:
            false_starts.append(command)
        waits[0] = None
        clock.t += 30
        t.turn(begins=True)
        w = events[-1]
        if (w["step"], w["state"], w["started"], w["command_started"]) != (1, "running", fp.stamp(clock.t),
                                                                          fp.stamp(clock.t)) or w.get("waits"):
            late_clocks.append((command, w["step"], w["state"], w["started"]))
        t.end("done")
    check(not false_starts, "while it waits every command says what for, with no step, no start and no time left (%s)"
          % ", ".join(false_starts))
    check(not late_clocks, "once it holds that, its first step starts, from zero (%r)" % late_clocks)

    print("== a wait before the first step")
    d = card("waits-first")
    clock, events, stages, procs, waits = Clock(), [], {}, [], [None]
    alive = lambda pid: True  # noqa: E731
    t = fp.Ticker("test", d, d / "logs", d / "pending", lambda: stages, lambda: procs, emit=events.append, clock=clock,
                  waits=lambda: waits[0])
    w = fp.read(d, now=clock.t, is_alive=alive)
    check(not events and w["state"] == "waiting" and not w["step"] and not w["started"],
          "started, and not yet known to hold what it needs: on the card with no step, and no event")
    waits[0] = dict(CODE)
    t.turn()
    waits[0] = dict(CODE, eta_s=200)
    t.turn()
    check(len(events) == 1 and json.loads((d / fp.FILE).read_text())["waits"]["eta_s"] == 200,
          "it says the wait once; how long is left of it is kept current without another event")
    w = fp.read(d, now=clock.t + 4 * fp.STALL_S, is_alive=alive)
    check(w["state"] == "waiting" and not w["late"], "a long wait is neither stalled nor late")
    check(fp.read(d, now=clock.t, is_alive=lambda pid: False)["state"] == "stopped", "and a gone command's wait is over")
    check(not fp.free(d, pid=1), "the card's progress file is its own while it waits")
    clock.t += 60
    stages["test"] = {"status": "done", "started": fp.stamp(clock.t - 50), "finished": fp.stamp(clock.t - 1)}
    waits[0] = None
    clock.t += 2
    t.turn(begins=True)
    t.poke()
    check(events[-1]["step"] == 1, "what another command finished while it waited is no step of its own")
    check(t.progress.event()["started"] == fp.stamp(clock.t), "its clock starts when it goes on")
    t.end("done")
    check(events[-1]["state"] == "done", "and it ends as any other")

    print("== a wait inside a step, and a command that only ever waited")
    p = fp.Progress("pr-now", fp.STEPS["pr-now"], emit=events.append, clock=clock)
    clock.t += 40
    p.wait(CODE)
    check(events[-1]["state"] == "waiting" and events[-1]["step"] == 1 and events[-1]["started"] is None
          and events[-1]["eta_s"] is None, "a wait later on keeps the step it reached, and shows no clock")
    clock.t += 300
    p.go()
    check(events[-1]["state"] == "running" and events[-1]["started"] == fp.stamp(clock.t - 40),
          "then the clock goes on without the time it waited")
    p.step(2)
    p.wait(CODE)
    clock.t += 100
    p.go()
    check(events[-1]["step"] == 2 and events[-1]["started"] == fp.stamp(clock.t) and p.took == [40],
          "a step that did nothing but wait starts from zero, and a wait is no part of how long a step took (%r)" % p.took)
    p.end("done")
    d = card("waits-only")
    (d / fp.ENTRY_DIR).mkdir()
    p = fp.Progress("test", fp.STEPS["test"], clock=clock, pid=999994, also=[d / fp.entry_file(999994)], held=True)
    p.wait(CODE)
    check([w["state"] for w in fp.current_all(d, is_alive=alive).values()] == ["waiting"],
          "the card lists it among what goes on")
    p.end("stopped")
    check(not fp.attempts(d, is_alive=alive), "one that only ever waited did nothing: no attempt to say anything about")

    print("== the card's line: one at work goes before one that waits")
    d = card("waits-beside")
    lead = fp.Progress("run", fp.STEPS["run"], path=d / fp.FILE, held=True)
    side = fp.Progress("draft-comments", fp.STEPS["draft-comments"], path=d / fp.DRAFTING_FILE)
    lead.wait(CODE)
    check(fp.current(d, is_alive=alive)["command"] == "draft-comments", "the drafting at work leads while the run waits")
    side.wait(CODE)
    check(fp.current(d, is_alive=alive)["command"] == "run", "with both waiting, the card's own command does")


def fix_turn_test():
    print("== Fix it: while the edit waits its turn it says so, and making the fixes starts with the edit")
    import flowapi
    history()
    clock, events = Clock(), []
    p = fp.Progress("fix", fp.STEPS["fix"], emit=events.append, clock=clock, held=True)
    flowapi.fix_turn(p, {"type": "flow", "event": "waiting", "message": "x", "reason": {
        "code": "wait.code", "fields": {"what": {"code": "running.test"}, "eta_s": 60}}})
    check(events[-1]["state"] == "waiting" and not events[-1]["step"] and events[-1]["waits"]["res"] == "code"
          and events[-1]["waits"]["what"] == {"code": "running.test"}, "it waits for the code, behind the test")
    clock.t += 600
    flowapi.fix_turn(p, {"type": "flow", "event": "started"})
    check(events[-1]["step"] == 1 and events[-1]["started"] == fp.stamp(clock.t), "then the fixes are made, from zero")
    p.end("done")


def every_wait_test():
    print("== guard: every command's progress is told what the command waits for")
    source = open(os.path.join(os.path.dirname(HERE), "bin", "flow")).read()
    calls = [source[m.start():source.index("\n", source.index("waits=", m.start()))]
             if "waits=" in source[m.start():m.start() + 1600] else source[m.start():m.start() + 80]
             for m in re.finditer(r"\b\w+\.Ticker\(", source)]
    check(calls and all("waits=command_waits" in c for c in calls), "each Ticker in bin/flow has it (%d)" % len(calls))
    waiting = source[source.index("def waiting_line("):source.index("def entry_of(")]
    held = source[source.index("\ndef hold("):source.index("\ndef step(") + 1400]
    check("progress_turn()" in waiting and held.count("progress_turn(begins=") == 2,
          "and where a command waits for the card's registry, its progress is told, both ways")


try:
    for suite in (waits_test, fix_turn_test, every_wait_test, entries_test, estimate_test, progress_test, judge_test, zone_test, ticker_test, review_span_test, detail_test, drafting_beside_test, test_gap_test, round_test,
                  activity_test, stall_test, detail_activity_test, newest_action_test, lanes_detail_test,
                  lane_steps_test,
                  resumed_run_test, command_steps_test, light_read_test, latest_shown_test, busy_beside_test,
                  fix_check_steps_test, chosen_stop_test, skipped_step_test):
        suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
