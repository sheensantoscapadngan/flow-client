#!/usr/bin/python3
"""Progress for long commands (lib/flowprogress.py): steps, counts, estimates from history, and what status says
about a command that is still going, stalled or gone: python3 tests/progress_test.py

Runs with a throwaway state folder; nothing outside a temp folder is read or written."""
import json
import os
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
    check(fp.estimate("finish", "retest", "acme/app", 600) == 600, "no history: the default")
    history({"command": "finish", "phase": "retest", "repo": "acme/web", "s": 100},
            {"command": "finish", "phase": "retest", "repo": "acme/web", "s": 300},
            {"command": "finish", "phase": "verify", "repo": "acme/app", "s": 999})
    check(fp.estimate("finish", "retest", "acme/app", 600) == 200, "no runs here: every repository's median")
    history({"command": "finish", "phase": "retest", "repo": "acme/web", "s": 100},
            {"command": "finish", "phase": "retest", "repo": "acme/app", "s": 400},
            {"command": "finish", "phase": "retest", "repo": "acme/app", "s": 500},
            {"command": "finish", "phase": "retest", "repo": "acme/app", "s": 9000})
    check(fp.estimate("finish", "retest", "acme/app", 600) == 500, "runs here: their median, so one slow run does not swing it")
    fp.history_path().write_text("not json\n" + json.dumps({"command": "finish", "phase": "retest", "s": "x"}) + "\n")
    check(fp.estimate("finish", "retest", None, 42) == 42, "lines it cannot read are skipped")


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
    check(kept["last_output"] == fp.stamp(later) and kept["output"] == ["line"],
          "the newest log is the last output, its last lines kept with it")
    log.write_text("$ claude -p\n\n--- prompt ---\nsecret prompt\n--- output ---\n\x1b[36mRead calc.js\x1b[0m\n\nEdited calc.js\n")
    os.utime(str(log), (later + 30, later + 30))
    t.poke()
    check(json.loads((d / fp.FILE).read_text())["output"] == ["Read calc.js", "Edited calc.js"],
          "only what the agent wrote, after its prompt, without colours")
    log.write_text("$ claude -p\n\n--- prompt ---\nsecret prompt\n")
    check(fp.tail(log) == [], "a log with only its prompt so far shows nothing")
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


try:
    for suite in (estimate_test, progress_test, judge_test, zone_test, ticker_test, review_span_test, detail_test, drafting_beside_test, test_gap_test, round_test):
        suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
