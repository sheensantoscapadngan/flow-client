#!/usr/bin/python3
"""Tests the first tests, which a build runs beside its reviews (lib/flowearly.py, app/docs/design.md section 51):
python3 tests/early_test.py [name ...]

The unit part picks tests from a hand-made plan and joins hand-made results to a report. The cli part runs whole builds
with tests/fake_agent.py, tests/fake_stack.py (a real little app per slot, which logs every start) and a throwaway HOME.
Whatever becomes of the first tests, the build must end as it does without them.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import traceback

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowearly as fe  # noqa: E402
import flowres  # noqa: E402

check = rt.check


# ------------------------------------------------------------------------------------------------ which tests, and joining

def few_test():
    print("== the first tests: the main few of the plan's")
    criteria = [{"id": "A1", "question": "rules"}, {"id": "A2", "question": "behaves"}, {"id": "A3", "question": "looks"},
                {"id": "A4", "question": "behaves"}]
    tests = [{"id": "T1", "proves": ["A1"]}, {"id": "T2", "proves": ["A2"]}, {"id": "T3", "proves": ["A2", "A4"]},
             {"id": "T4", "proves": ["A3"]}, {"id": "T5", "proves": ["A1"]}]
    check(fe.main_few(criteria, tests) == ["T1", "T3", "T4"],
          "what it does first, each by the test that proves the most, in the plan's order (%s)" % fe.main_few(criteria, tests))
    check(fe.main_few(criteria, tests, most=1) == ["T3"], "with room for one, the one that shows the most of what it does")
    check(fe.main_few([], tests) == ["T1", "T2", "T3"] and fe.main_few(criteria, [{"id": "T1"}, {"name": "none"}]) == ["T1"],
          "a plan that doesn't say what its tests prove: its first ones")
    check(fe.main_few(criteria, [{"id": "T%d" % n, "proves": ["A9"]} for n in range(1, 9)]) == ["T1", "T2", "T3"],
          "never more than three")
    up, down = {"running": True}, {"running": False}
    check(fe.spare([down]) and fe.spare([up, down, down]) and not fe.spare([up, down]) and not fe.spare([up]) and not fe.spare([]),
          "a slot is left to another change that has its app running")


def join_test():
    print("== the first tests: joined to the final pass's report")
    card = tempfile.mkdtemp(dir=rt.TMP)
    folder, pending = os.path.join(card, fe.FOLDER), os.path.join(card, ".pending")
    for d in ("test-shots", "test-videos", "test-casts"):
        os.makedirs(os.path.join(folder, d))
        os.makedirs(os.path.join(pending, d))

    def put(root, rel, text):
        open(os.path.join(root, rel), "w").write(text)
    for rel in ("test-shots/a.png", "test-shots/b.png", "test-videos/T1.webm", "test-casts/T1-x.cast", "test-casts/T1-x.base.cast"):
        put(folder, rel, "early")
    put(pending, "test-shots/a.png", "final")
    put(card, "secret.png", "outside")
    first = {"scenarios": [
        {"id": "T1", "result": "pass", "screenshots": ["test-shots/a.png", "test-shots/../../secret.png"],
         "exchanges": [{"cast": "test-casts/T1-x.cast"}], "checks": [{"id": "c1", "shot": "test-shots/a.png"}]},
        {"id": "T2", "result": "fail", "screenshots": ["test-shots/b.png"]}, {"id": "T3", "result": "pass"}],
        "logins": [{"user": "a"}, {"user": "b"}]}
    put(folder, fe.REPORT, "# Tests\n\n```json\n%s\n```\n" % json.dumps(first))
    data = {"scenarios": [{"id": "T3", "result": "fail"}, {"id": "T4", "result": "pass"}], "logins": [{"user": "b"}]}
    added = fe.join(card, pending, data, ["T1", "T3"])
    t1 = data["scenarios"][-1]
    check(added == ["T1"] and [s["id"] for s in data["scenarios"]] == ["T3", "T4", "T1"] and data["scenarios"][0]["result"] == "fail",
          "one the final pass ran itself keeps that result, and one it wasn't asked to take stays out")
    check(t1["screenshots"][0] == t1["checks"][0]["shot"] == "test-shots/early-a.png"
          and open(os.path.join(pending, "test-shots/a.png")).read() == "final"
          and open(os.path.join(pending, "test-shots/early-a.png")).read() == "early",
          "a picture whose name the final pass used too comes in under another, wherever the result names it")
    check(os.path.exists(os.path.join(pending, "test-casts/T1-x.base.cast")) and os.path.exists(os.path.join(pending, "test-videos/T1.webm"))
          and not os.path.exists(os.path.join(pending, "secret.png")) and [x["user"] for x in data["logins"]] == ["b", "a"],
          "with its video, its command's two recordings and its logins, and no file from outside its folder")


def alive_test():
    print("== the first tests: under way only while their process lives")
    card = tempfile.mkdtemp(dir=rt.TMP)
    check(fe.status(card) == {}, "none: nothing is said")
    fe.set_status(card, status="running", tests=[{"id": "T1", "name": "average"}])
    check(fe.status(card)["status"] == "stopped" and fe.status(card)["why"] == "stopped", "a killed process reads stopped")
    with fe.running(card) as held:
        with fe.running(card) as again:
            check(held and not again and fe.status(card)["status"] == "running", "one at a time, and running while held")
    json.dump({"scenarios": {"T1": {"name": "average", "result": None}}}, open(os.path.join(card, fe.REPORTED), "w"))
    check([(x["trying"], x["result"]) for x in fe.results(card)] == [(True, None)], "what the tester says shows before there is a report")
    json.dump({"scenarios": {"T1": {"result": "pass", "summary": "It shows 3."}}}, open(os.path.join(card, fe.REPORTED), "w"))
    got = fe.results(card)[0]
    check((got["trying"], got["result"], got["saw"], got["name"]) == (False, "pass", "It shows 3.", "average"), "and each result as it comes")
    os.makedirs(os.path.join(card, fe.FOLDER))

    def report(result):
        sc = {"id": "T1", "name": "average", "result": result, "actual": "200, body 3", "checks": [{"result": result, "seen": "It showed 4"}]}
        open(os.path.join(card, fe.FOLDER, fe.REPORT), "w").write("```json\n%s\n```\n" % json.dumps({"scenarios": [sc]}))
        return fe.results(card)[0]["saw"]
    check([report("pass"), report("fail")] == ["It shows 3.", "It showed 4"],
          "its report keeps the line it was told in, unless the result it gave then changed")
    fe.clear(card)
    check(fe.status(card) == {} and not [n for n in os.listdir(card) if n.startswith("early") and not n.endswith(".lock")], "cleared, nothing is left")


def tile_test():
    """What a card's tile carries of them (GET /api/tasks), which the app tells the person once."""
    import flowapi
    tests = [{"id": "T1", "result": "pass"}, {"id": "T2", "result": "fail"}, {"id": "T3", "result": None}]
    early = {"status": "done", "finished": "2026-01-02T10:00:00+00:00", "tests": tests}

    def tile(view):
        item = {"kind": "build"}
        flowapi.Api.board_item(item, {"task": {"title": "Orders export"}, "early": view})
        return item.get("first_tests")
    check(tile(early) == {"at": early["finished"], "worked": 1, "failed": 1}, "a tile says when they were in and what they showed (%s)" % tile(early))
    quiet = [None, dict(early, status="running", finished=None), dict(early, status="failed"), dict(early, status="skipped", tests=[]),
             dict(early, tests=[{"id": "T1", "result": "untestable"}])]
    check(all(tile(v) is None for v in quiet), "and nothing while they run, when they gave nothing, or could not tell")


def over_test():
    """Whatever goes wrong as the reviews end and the first tests are ended, the build goes on."""
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("flow_for_early", rt.FLOW)
    flow = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(flow)
    signals, card = [], tempfile.mkdtemp(dir=rt.TMP)

    class T:
        dir = card

        def diff_hash(self):
            return "d1"

    def broken(t, proc):
        raise OSError("no space left on the disk")
    flow.early_due = lambda t: [("T1", "average")]
    flow.start_background = lambda *a, **k: "the first tests"
    flow.early_signal = lambda proc, sig: signals.append(sig)
    flow.early_over = broken
    done = []
    try:
        with flow.beside_reviews(T(), first=True):
            done.append("reviews")
        done.append("fixes")
    except OSError as e:
        done.append(e)
    check(done == ["reviews", "fixes"] and signals == [signal.SIGINT], "an error as they are ended stops them, never the build (%s)" % done)

    class Ending:
        """Their process, still there as the build comes to end it; stopped, it says so as any does."""
        pid = 0
        gone = False

        def poll(self):
            return 0 if self.gone else None

        def wait(self, timeout=None):
            self.gone = True
            if fe.status(card).get("status") != "stopped":
                fe.set_status(card, status="stopped", why="stopped")
    loader.exec_module(flow)
    flow.early_signal, flow.emit = lambda proc, sig: None, lambda *a, **k: None
    said = {}
    for how in ("stopped", "waiting"):
        # `running`: held, so that what waits reads as waiting (a status with no process behind it reads stopped).
        with fe.running(card):
            fe.set_status(card, status=how, why=how if how == "stopped" else None)
            flow.early_over(T(), Ending())
        said[how] = fe.status(card).get("why")
    check(said == {"stopped": "stopped", "waiting": "reviews_done"},
          "stopped by what the person asked for, they say so; ended by the build, that the reviews were done (%s)" % said)


# ------------------------------------------------------------------------------------------------ whole builds

# Each AI tool and the program it runs as.
TOOLS = {"claude": "claude", "codex": "codex", "antigravity": "agy", "gemini": "gemini"}
PORT = iter(range(18700, 18990, 10))
PORT_LOCK = threading.Lock()


class Card:
    """An approved-to-be card whose app runs in a stand-in stack, with settings of its own."""

    def __init__(self, name, **settings):
        self.e = e = rt.Env("early-" + name)
        config = os.path.join(rt.TMP, "early-" + name, "config")
        shutil.copytree(rt.CONFIG, config)
        json.dump(settings, open(os.path.join(config, "repos", "repo", "repo.json"), "w"))
        self.stack = os.path.join(e.count, "stack")
        os.makedirs(self.stack)
        open(self.stack + "/delay", "w").write("0")
        wrapper = os.path.join(e.count, "flow-stack")
        open(wrapper, "w").write('#!/bin/sh\nexec %s %s "$@"\n' % (sys.executable, os.path.join(HERE, "fake_stack.py")))
        os.chmod(wrapper, 0o755)
        with PORT_LOCK:
            port = next(PORT)
        e.env.update(FLOW_CONFIG_DIR=config, FLOW_STACK_BIN=wrapper, FAKE_STACK_DIR=self.stack, FAKE_STACK_PORT=str(port))
        rt.new_card(e, "TEST-1")
        self.dir = os.path.join(e.work, "TEST-1")
        self.go = os.path.join(e.count, "go")
        self.steps, self.held, self.run_proc = [], {}, None

    def start(self, held="review-security", **env):
        """The build, held at a review until release() (None: not held)."""
        env = dict(self.e.env, **env)
        if held:
            env.update(FAKE_SLOW=held, FAKE_SLOW_UNTIL=self.go)
        self.log = open(os.path.join(self.e.count, "run.log"), "a")
        self.run_proc = subprocess.Popen([rt.FLOW, "approve" if not self.approved() else "run"], cwd=self.e.repo, stdout=self.log,
                                         stderr=subprocess.STDOUT, env=env, start_new_session=True)
        threading.Thread(target=self.watch, daemon=True).start()
        return self

    def approved(self):
        return (self.stage("implement").get("status") or "pending") != "pending"

    def watch(self):
        """Every step the build's progress shows, in order, and at which of them it held its place as the card's one
        build (conversation:build)."""
        while self.run_proc.poll() is None:
            try:
                p = json.load(open(os.path.join(self.dir, "progress.json")))
            except (OSError, ValueError):
                p = {}
            if p.get("pid") != self.run_proc.pid:
                p = {}  # what an earlier build that was stopped left there
            at = (p.get("command"), p.get("step"))
            if p.get("step") is not None and (not self.steps or self.steps[-1] != at):
                self.steps.append(at)
            mine = next((h for h in flowres.holders(self.dir) if h.get("pid") == self.run_proc.pid), None)
            if mine and p.get("command") == "run":
                self.held.setdefault(p.get("step"), set()).add("conversation:build" in (mine.get("holds") or {}))
            time.sleep(0.05)

    def release(self):
        open(self.go, "w").close()
        return self

    def end(self):
        try:
            return self.run_proc.wait(timeout=170)
        except subprocess.TimeoutExpired:
            os.killpg(self.run_proc.pid, signal.SIGKILL)
            return "never ended"

    def early(self):
        return fe.status(self.dir)

    def status(self):
        return self.e.json("status", "--json")

    def stage(self, name):
        try:
            return json.load(open(os.path.join(self.dir, "state.json")))["stages"].get(name) or {}
        except (OSError, ValueError):
            return {}

    def events(self, kind):
        return [x for x in map(json.loads, open(os.path.join(self.dir, "events.jsonl"))) if x.get("type") == kind]

    def ups(self):
        """Each start of the change's app: on which data."""
        path = self.stack + "/events.jsonl"
        rows = [json.loads(x) for x in open(path)] if os.path.exists(path) else []
        return [x["data"] for x in rows if x["ev"] == "up" and "base-checkout" not in x["worktree"]]

    def app(self):
        slots = json.loads(subprocess.run([self.e.env["FLOW_STACK_BIN"], "ls", "--json"], cwd=self.e.repo, env=self.e.env,
                                          capture_output=True, text=True).stdout)["slots"]
        return [s for s in slots if s["worktree"] and os.path.realpath(s["worktree"]) == os.path.realpath(self.e.repo)]

    def prompt(self, name="test-last-prompt"):
        return open(os.path.join(self.e.count, name)).read()

    def record(self):
        return {s["id"]: s for s in json.load(open(os.path.join(self.dir, "test-record.json")))["scenarios"]}

    def as_today(self, what, code=0):
        """What must hold whatever became of the first tests: the build ends as without them, its own test pass ran once,
        the progress only went forward, no agent took a tester's marks, and nothing was asked of the person for them."""
        got = self.end()
        test = self.stage("test")
        check(got == code and test.get("status") == "done" and not test.get("skipped") and self.e.n("test") == 1
              and sorted(self.record()) == ["T1", "T2"] and {r["result"] for r in self.record().values()} == {"pass"},
              "%s: the build ends as ever, its own test pass run once (%s, %s)" % (what, got, test.get("status")))
        run = [s for c, s in self.steps if c == "run"]
        check(run == sorted(run), "%s: the progress only goes forward (%s)" % (what, self.steps))
        check(5 in self.held and all(self.held[n] == {True} for n in self.held if n and n > 1),
              "%s: it is the card's one build at every step, its tests too (%s)" % (what, self.held))
        marks = [json.loads(x) for x in open(os.path.join(self.e.count, "test-marks"))]
        # Up to the final pass, whose own marks reach the write-up beside it as they always did (its agents may start
        # first); the write-up starts only once the first tests are over.
        marks = marks[:next((n for n, m in enumerate(marks) if m["final"]), len(marks))]
        wrong = [m for m in marks if m["marked"] and not m["tests"] and m["who"] != "walkthrough-doc"]
        check(not wrong, "%s: no other agent is marked a tester (%s)" % (what, wrong))
        asked = [x for x in self.events("needs_you")]
        check(not asked, "%s: nothing is asked of the person (%s)" % (what, asked))
        check(not os.path.exists(os.path.join(self.dir, fe.FOLDER)) and not self.status()["early"],
              "%s: the first tests are gone from the card once its tests ran" % what)

    def close(self):
        rows = self.stack + "/slots.json"
        if self.run_proc is not None and self.run_proc.poll() is None:
            os.killpg(self.run_proc.pid, signal.SIGKILL)
        for row in json.load(open(rows)).values() if os.path.exists(rows) else []:
            try:
                os.killpg(row["pid"], signal.SIGTERM)
            except (OSError, TypeError, KeyError):
                pass


def nowhere_test():
    """The repository's app was never set up to run: there is nowhere to try anything, and a build is what it was."""
    c = Card("nowhere")
    shutil.rmtree(os.path.join(c.e.env["FLOW_CONFIG_DIR"], "repos", "repo", "stack"))
    try:
        c.start(held=None)
        check(c.end() == 0 and c.stage("test").get("status") == "done", "nowhere: the build ends as ever")
        check(c.e.n("test-early") == 0 and not c.events("early") and not c.status()["early"]
              and not [x for x in c.events("background") if x.get("what") == "early-tests"], "nowhere: nothing of them runs")
    finally:
        c.close()


def old_setting_test():
    """A repository that turned them off while that was a setting (0.6.2, 0.6.3): it is no setting now, and they run."""
    c = Card("setting", early_tests=False)
    try:
        c.start()
        check(rt.wait_for(lambda: c.early().get("status") == "done", 60), "setting: they run (%s)" % c.early())
        c.release().as_today("setting")
    finally:
        c.close()


def stands_test():
    """They work, and no review leads to an edit: the final pass takes them as they are."""
    c = Card("stands")
    try:
        c.start(FAKE_TEST_HTTP="1")
        check(rt.wait_for(lambda: c.early().get("status") == "done", 60), "stands: they run while a review does (%s)" % c.early())
        s = c.status()
        stages = {x["name"]: x["status"] for x in s["stages"]}
        check(stages["review-security"] == "running" and stages["test"] == "pending" and s["next"]["action"] == "run",
              "stands: the test stage is untouched, and the card still builds (%s)" % stages)
        got = s["early"]
        check([(x["id"], x["result"]) for x in got["tests"]] == [("T1", "pass"), ("T2", "pass")] and not got["changed"]
              and got["tests"][0]["shots"] == ["early/test-shots/T1-1-end.png"]
              and os.path.exists(os.path.join(c.dir, got["tests"][0]["video"])), "stands: the card has each result with its media (%s)" % got)
        said = [x for x in c.events("notice") if x.get("code") == "first_tests"]
        check(len(said) == 1 and said[0]["worked"] == 2 and said[0]["failed"] == 0, "stands: said once (%s)" % said)
        check(c.ups() == ["baseline"] and not [x for x in c.app() if x["running"]], "stands: the app is stopped again")
        check(not os.path.isdir(os.path.join(c.dir, "test-shots")) or not os.listdir(os.path.join(c.dir, "test-shots")),
              "stands: nothing of theirs is among the card's own test results yet")
        check([f for f in os.listdir(os.path.join(c.dir, "early", "test-http"))] and not os.path.exists(os.path.join(c.dir, "test-http")),
              "stands: a request they sent is kept with them")
        tree = c.early().get("finished")
        c.release().as_today("stands")
        ran = c.stage("test")["scenario_ran"]
        check("- Leave out these scenarios: T1, T2." in c.prompt() and set(ran.values()) == {tree},
              "stands: the final pass runs what is left, and each keeps when it was seen (%s)" % ran)
        rec = c.record()
        check(all(r["actual"] == "early look 1" for r in rec.values())
              and all(os.path.exists(os.path.join(c.dir, r["screenshots"][0])) for r in rec.values())
              and open(os.path.join(c.dir, "test-videos", "T1.webm")).read() == "webm early",
              "stands: their results are the card's now, with their pictures and videos (%s)" % rec)
        check(c.ups() == ["baseline", "kept"], "stands: the final pass's app has the data they made (%s)" % c.ups())
    finally:
        c.close()


def fixed_test():
    """A review leads to an edit: every one of them runs again, on an app that starts as if they never had."""
    c = Card("fixed")
    try:
        c.start(FAKE_AUTOFIX="applyall")
        check(rt.wait_for(lambda: c.early().get("status") == "done", 60), "fixed: they run while a review does")
        c.release().as_today("fixed")
        check("Leave out" not in c.prompt() and "test-progress.md" in c.prompt() and "starts anew" in c.prompt(),
              "fixed: the final pass runs them all again, with the setup they found")
        check(all("early" not in str(r.get("actual")) for r in c.record().values()), "fixed: and its results are the card's")
        check(c.ups() == ["baseline", "baseline"], "fixed: on an app that starts from the baseline (%s)" % c.ups())
    finally:
        c.close()


def broken_test():
    """One didn't work yet: it is shown, asks nothing, reaches no fix, and runs again; the one that worked stands."""
    c = Card("broken")
    try:
        c.start(FAKE_EARLY=json.dumps({"T2": "fail"}))
        check(rt.wait_for(lambda: c.early().get("status") == "done", 60), "didn't work: they run")
        s = c.status()
        check([x["result"] for x in s["early"]["tests"]] == ["pass", "fail"] and s["early"]["tests"][1]["saw"] == "Seen early"
              and "Seen early" not in json.dumps(s["findings"]) and not s["needs_you"],
              "didn't work: the card says so, as no finding and no stop")
        c.release().as_today("didn't work")
        fixes = c.prompt("autofix-last-prompt") if os.path.exists(os.path.join(c.e.count, "autofix-last-prompt")) else ""
        check("Seen early" not in fixes and "early/" not in fixes and "- Leave out these scenarios: T1." in c.prompt(),
              "didn't work: the fixes never hear of it, and only the one that worked is left out")
    finally:
        c.close()


def held_up_test():
    """Behind the look at the old app when the reviews end: they never start."""
    c = Card("held", before_pass=True)
    old = os.path.join(c.e.count, "old-app")
    try:
        c.start(held=None, FAKE_BEFORE_SLOW=old, FAKE_BEFORE=json.dumps([{"id": "B1", "name": "the total", "via": "ui"}]))
        check(rt.wait_for(lambda: c.early().get("status") == "waiting", 60), "held up: they wait for the old app to go")
        check(rt.wait_for(lambda: c.early().get("why") == "reviews_done", 60), "held up: the reviews over, they are called off (%s)" % c.early())
        open(old, "w").close()
        c.as_today("held up")
        check(c.e.n("test-early") == 0 and len(c.ups()) == 1, "held up: and never ran")
    finally:
        open(old, "w").close()
        c.close()


def hangs_test():
    """A tester that never ends: the build waits so long once its reviews are done, and no longer."""
    c = Card("hangs")
    try:
        c.start(FAKE_EARLY_UNTIL=os.path.join(c.e.count, "never"), FLOW_EARLY_GRACE_S="3")
        check(rt.wait_for(lambda: c.e.n("test-early") == 1, 60), "hangs: a test is under way")
        s = c.status()
        check(s["early"]["status"] == "running" and s["early"]["tests"][0]["trying"], "hangs: the card says which (%s)" % s["early"])
        row = [x for x in flowres.holders(c.dir) if (x.get("what") or {}).get("code") == "running.run.early"]
        check(row and row[0]["by"] == "flow" and row[0]["yields"] and "early-tests" not in [r["command"] for r in s["running"]],
              "hangs: listed beside the build, which stays what the card runs (%s)" % s["running"])
        c.release()
        check(rt.wait_for(lambda: c.early().get("why") == "time", 60), "hangs: stopped once the build has waited (%s)" % c.early())
        agent = int(c.prompt("early-agent"))
        check(rt.wait_for(lambda: not rt_alive(agent), 10), "hangs: its agent with it")
        c.as_today("hangs")
        check(c.ups() == ["baseline", "baseline"], "hangs: its app was stopped and given back (%s)" % c.ups())
    finally:
        c.close()


def rt_alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def one_tool_test():
    """A machine with one AI tool: the first tests run on it, and the build ends as ever."""
    def one(tool):
        c = Card("only-" + tool)
        root = os.path.dirname(c.e.repo)
        bin_dir = os.path.join(root, "bin")
        os.makedirs(bin_dir)
        for f in os.listdir(rt.BIN):
            if f not in TOOLS.values():
                os.symlink(os.path.join(rt.BIN, f), os.path.join(bin_dir, f))
        mine = os.path.join(root, TOOLS[tool])
        open(mine, "w").write('#!/bin/sh\nexec %s %s %s "$@"\n' % (sys.executable, os.path.join(HERE, "fake_agent.py"), TOOLS[tool]))
        os.chmod(mine, 0o755)
        machine = os.path.join(c.e.env["FLOW_CONFIG_DIR"], "machine.json")
        kept = json.load(open(machine)) if os.path.exists(machine) else {}
        json.dump(dict(kept, agent_tools=[tool]), open(machine, "w"))
        paths = [bin_dir] + [os.path.dirname(shutil.which(x)) for x in ("git", "python3")] + ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        c.e.env["PATH"] = ":".join(p for p in paths if p == bin_dir or not any(os.path.exists(os.path.join(p, x)) for x in TOOLS.values()))
        for x in TOOLS:
            c.e.env["FLOW_%s_BIN" % x.upper()] = mine if x == tool else "/nonexistent/" + x
        try:
            c.start()
            check(rt.wait_for(lambda: c.early().get("status") not in (None, "waiting", "running"), 60) and c.early()["status"] == "done",
                  "%s alone: they run on it (%s)" % (tool, c.early() or open(os.path.join(c.e.count, "run.log")).read()[-300:]))
            c.release().as_today("%s alone" % tool)
            log = [open(os.path.join(c.dir, "logs", f)).readline() for f in os.listdir(os.path.join(c.dir, "logs")) if f.startswith("test-early-2") and f.endswith(".log")]
            check(len(log) == 1 and "/%s " % TOOLS[tool] in log[0], "%s alone: and on nothing else (%s)" % (tool, [x[:120] for x in log]))
        finally:
            c.close()
    threads = [threading.Thread(target=one, args=(x,)) for x in TOOLS]
    [x.start() for x in threads], [x.join() for x in threads]


def limit_test():
    """Longer than they may take, while the reviews still run."""
    c = Card("limit")
    try:
        c.start(FAKE_EARLY_UNTIL=os.path.join(c.e.count, "never"), FLOW_EARLY_LIMIT_S="3")
        check(rt.wait_for(lambda: c.early().get("why") == "time", 60) and not [x for x in c.app() if x["running"]],
              "limit: they end by themselves, their app stopped (%s)" % c.early())
        c.release().as_today("limit")
    finally:
        c.close()


def cannot_test():
    """The app doesn't start, then a tester that writes no report: a word on the card, and nothing else."""
    c = Card("cannot")
    try:
        open(c.stack + "/fail", "w").write("the app's container exited")
        c.start()
        check(rt.wait_for(lambda: c.early().get("status") == "skipped", 60) and c.early()["why"] == "app",
              "can't start: they say why, on their own record (%s)" % c.early())
        os.unlink(c.stack + "/fail")
        c.release().as_today("can't start")
        check(c.e.n("test-early") == 0, "can't start: no tester ran")
    finally:
        c.close()
    c = Card("silent")
    try:
        c.start(FAKE_EARLY="stops")
        check(rt.wait_for(lambda: c.early().get("status") == "failed", 60), "no report: they failed, on their own record")
        c.release().as_today("no report")
    finally:
        c.close()


def stopped_test():
    """Stop, and a build that is killed: they end too, and the build carried on is as ever."""
    c = Card("stopped")
    never = os.path.join(c.e.count, "never")
    try:
        c.start(FAKE_EARLY_UNTIL=never)
        check(rt.wait_for(lambda: c.e.n("test-early") == 1, 60), "stop: a test is under way")
        c.run_proc.send_signal(signal.SIGINT)
        check(c.end() == 130 and rt.wait_for(lambda: c.early()["status"] == "stopped" and not [x for x in c.app() if x["running"]], 40),
              "stop: the build stops, and they do with their app (%s)" % c.early())
        c.steps = []
        c.start(FAKE_EARLY_UNTIL=never)
        check(rt.wait_for(lambda: c.e.n("test-early") == 2, 60), "stop: carried on, the build runs them again")
        os.kill(c.run_proc.pid, signal.SIGKILL)
        check(rt.wait_for(lambda: not fe.alive(c.dir) and not [x for x in c.app() if x["running"]], 40),
              "killed: with no build left they end by themselves, their app stopped (%s)" % c.early())
        c.steps = []
        c.release().start()
        c.as_today("killed")
    finally:
        c.close()


def person_test():
    """What the person asks for goes first: their own test ends the first ones, and an app they run is left alone."""
    c = Card("person")
    try:
        c.start(FAKE_EARLY_UNTIL=os.path.join(c.e.count, "never"))
        check(rt.wait_for(lambda: c.e.n("test-early") == 1, 60), "person: a first test is under way")
        r = c.e.run("test")
        check(r.returncode == 0 and c.stage("test").get("status") == "done" and c.stage("review-security").get("status") == "running"
              and c.early().get("status") in (None, "stopped"), "person: their own test runs at once, in its place (%s)" % c.early())
        c.release()
        check(c.end() == 0 and c.e.n("test") == 1, "person: and the build, tested, ends")
    finally:
        c.close()
    c = Card("trying")
    try:
        subprocess.run([c.e.env["FLOW_STACK_BIN"], "up"], cwd=c.e.repo, env=c.e.env, capture_output=True)
        c.start(held=None).as_today("their app runs")
        check(c.e.n("test-early") == 0 and c.ups() == ["baseline"], "their app runs: it is left to them")
    finally:
        c.close()


def tried_test():
    """The person starts the app themselves once the first tests are in: it and its data are theirs."""
    c = Card("tried")
    try:
        c.start(FAKE_AUTOFIX="applyall")
        check(rt.wait_for(lambda: c.early().get("status") == "done", 60), "tried: they are in")
        json.dump({"started": time.time(), "action": "start"}, open(os.path.join(c.dir, ".app-slot.json"), "w"))
        subprocess.run([c.e.env["FLOW_STACK_BIN"], "up", "--keep-data"], cwd=c.e.repo, env=c.e.env, capture_output=True)
        subprocess.run([c.e.env["FLOW_STACK_BIN"], "down"], cwd=c.e.repo, env=c.e.env, capture_output=True)
        c.release().as_today("tried")
        check(c.ups() == ["baseline", "kept", "kept"], "tried: what they put in it is kept, fixes or not (%s)" % c.ups())
    finally:
        c.close()


UNIT = (few_test, join_test, alive_test, tile_test, over_test)
BUILDS = (nowhere_test, old_setting_test, stands_test, fixed_test, broken_test, held_up_test, hangs_test, limit_test, cannot_test, stopped_test,
          person_test, tried_test, one_tool_test)


def main():
    names = sys.argv[1:]
    unknown = set(names) - {f.__name__ for f in UNIT + BUILDS}
    if unknown:
        sys.exit("Unknown tests: %s" % ", ".join(sorted(unknown)))
    chosen = [f for f in UNIT + BUILDS if not names or f.__name__ in names]
    try:
        rt.setup_home()
        [f() for f in chosen if f in UNIT]
        print("== the first tests, beside the reviews of whole builds")
        room = threading.Semaphore(4)

        def whole(test):
            with room:
                try:
                    test()
                except Exception:  # noqa: BLE001
                    check(False, "%s ran to its end:\n%s" % (test.__name__, traceback.format_exc()))
        builds = [threading.Thread(target=whole, args=(f,)) for f in chosen if f in BUILDS]
        [x.start() for x in builds], [x.join() for x in builds]
    finally:
        shutil.rmtree(rt.TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not rt.failures else "%d FAILED:\n  %s" % (len(rt.failures), "\n  ".join(rt.failures))))
    return 1 if rt.failures else 0


if __name__ == "__main__":
    sys.exit(main())
