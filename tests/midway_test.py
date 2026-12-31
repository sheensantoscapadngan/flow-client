#!/usr/bin/python3
"""Tests a change the person decides while the review-fix loop of the first build runs (app/docs/design.md section 51,
bin/flow let_yours_in): python3 tests/midway_test.py [name ...]

It goes in between a round's reviews and its fixes, made and checked by the card's own service as Fix it does, gets one
review of just itself, and the loop goes on from the reports it has. Whatever becomes of it, the build ends as it would
have. Whole builds with tests/fake_agent.py, the real service in this process and a throwaway HOME, as
tests/change_test.py's.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import change_test as ct  # noqa: E402

rt = ct.rt
sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowapi  # noqa: E402
import flowres  # noqa: E402

check = rt.check


class Card:
    """A planned card whose build is held at one of its reviews until release(), and its service."""

    def __init__(self, name, n):
        self.branch = "TEST-%d" % n
        self.e, self.dir, self.talk, self.answer, self.shown = ct.planned_card("midway-" + name, self.branch)
        self.go = os.path.join(self.e.count, "go")
        self.api = None

    def start(self, held="review-security", service=True, service_env=None, **env):
        env = dict(self.e.env, PYTHONUNBUFFERED="1", **dict({"FAKE_AUTOFIX": "applyall"}, **env))
        if held:
            env.update(FAKE_SLOW=held, FAKE_SLOW_UNTIL=self.go)
        self.run = subprocess.Popen([rt.FLOW, "approve"], cwd=self.e.repo, stdout=open(self.e.count + "/run.log", "w"),
                                    stderr=subprocess.STDOUT, env=env)
        check(rt.wait_for(lambda: self.stage("review-security") == "running" and self.stage("review-bugs") == "done", 60),
              "the build is written and a review of it still runs")
        if service:
            self.api = flowapi.Api([sys.executable, rt.FLOW], self.e.work, "t", "test",
                                   env=dict(self.e.env, **(service_env or {})))
        return self

    def stage(self, name):
        return json.load(open(self.dir + "/state.json"))["stages"].get(name, {}).get("status")

    def yes(self, words="an empty list is an error"):
        """The person says yes to a change: recorded at once, and its service makes it as soon as it can."""
        key = "ask:ffff000%d" % (len(self.agents()) % 9)
        self.talk(key, ct.FIRST + "Change this: " + words, ct.EMPTY)
        cid = self.shown(key)[0]["id"]
        out = self.answer(cid, "make", about=["A1"])
        if self.api:
            # The card is looked at, as the app does, and its service puts the change in line.
            self.api.route("GET", "/api/tasks/%s" % self.branch, {}, None)
            check(rt.wait_for(lambda: [h for h in flowres.holders(self.dir) if h.get("kind") == "fix.make"], 30), "it is in line")
        return out

    def holder(self, pid):
        """What a command holds on the card now, and waits for: its registry entry, or {}."""
        return next((h for h in flowres.holders(self.dir) if h.get("pid") == pid and not h.get("reserve")), {})

    def release(self):
        open(self.go, "w").close()
        return self

    def end(self, secs=150):
        try:
            return self.run.wait(timeout=secs)
        except subprocess.TimeoutExpired:
            self.run.kill()
            return "never ended"

    def settled(self):
        """Waits until the service has nothing of the card's under way."""
        return rt.wait_for(lambda: not self.api.owner.card(self.branch).work, 90)

    def agents(self):
        path = os.path.join(self.e.count, "agents-log")
        return [json.loads(x) for x in open(path)] if os.path.exists(path) else []

    def read(self, of, skill="review-security"):
        return [a for a in self.agents() if a["skill"] == skill and a["of"] == of and not a["fixer"]]

    def log(self):
        return open(self.e.count + "/run.log").read()

    def points(self):
        return [p for p in self.e.json("status", "--json")["discuss"]["points"] if p.get("decision") == "change"]

    def close(self):
        if self.run.poll() is None:
            self.run.kill()
        if self.api:
            self.settled()
            self.api.owner.close()


def made(code):
    return next((n for n, l in enumerate(code) if l.startswith("made ")), None)


def before_fixes_test():
    """Said yes to while the reviews run: made before the fixes, and reviewed once, by itself."""
    c = Card("first", 1).start()
    try:
        out = c.yes()
        check(out.get("fix") == "pending" and c.stage("review-security") == "running", "first: it is saved at once")
        check(c.points()[0]["status"] == "pending" and c.stage("review-security") == "running",
              "first: it waits for the reviews that read the code")
        c.release()
        code = c.end()
        check(code == 0, "first: the build ends well (%s)" % code)
        fixer = [a for a in c.agents() if a["fixer"] and a["of"] != "change"]
        check(len(fixer) == 1 and made(fixer[0]["code"]) is not None, "first: it is made before the review fixes are written")
        whole, change, rounds = c.read("whole"), c.read("change"), c.read("round")
        check(len(whole) == 1 and made(whole[0]["code"]) is None, "first: the whole change is reviewed once (%d)" % len(whole))
        check(len(change) == 1 and made(change[0]["code"]) is not None, "first: the change is reviewed once, by itself (%d)" % len(change))
        check(len(rounds) == 1, "first: and the fixes once (%d)" % len(rounds))
        check(c.e.n("implement") == 1, "first: the build is never written again")
        lines = open(c.e.repo + "/calc.js").read().splitlines()
        check(len([x for x in lines if x.startswith("made ")]) == 1 and c.settled() and c.points()[0]["status"] == "applied",
              "first: it is made once")
    finally:
        c.close()


def none_test():
    """Nothing said meanwhile: the loop runs as it did."""
    c = Card("none", 2).start(service=False)
    try:
        c.release()
        check(c.end() == 0 and (len(c.read("whole")), len(c.read("change")), len(c.read("round"))) == (1, 0, 1)
              and "Your change" not in c.log() and "waiting" not in c.log().lower(), "none: as today, with no wait")
    finally:
        c.close()


def one_build_test():
    """The build is the card's one build from its start to its end, whatever step it is on and whatever it gives back in
    between: another `flow run`, or a `flow finish`, waits for all of it."""
    c = Card("one", 9).start(service=False)
    seen, stop, others = [], threading.Event(), []

    def look():
        while not stop.is_set():
            e = c.holder(c.run.pid)
            if e:
                try:
                    step = json.load(open(c.dir + "/progress.json")).get("step")
                except (OSError, ValueError):
                    step = None
                rounds = c.stage("autofix") == "done" and step == 4
                seen.append(("write-up" if e.get("label") == "doc" else "fixes' review" if rounds else step,
                             "conversation:build" in (e.get("holds") or {})))
            time.sleep(0.02)
    threading.Thread(target=look, daemon=True).start()
    try:
        c.release()
        check(rt.wait_for(lambda: c.stage("autofix") == "running", 60) and not os.remove(c.go), "one: the fixes are made")
        check(rt.wait_for(lambda: c.read("round"), 60), "one: and being reviewed")
        others = [subprocess.Popen([rt.FLOW, x], cwd=c.e.repo, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                   stderr=subprocess.DEVNULL, env=c.e.env) for x in ("run", "finish")]
        check(rt.wait_for(lambda: all(c.holder(o.pid).get("waits") for o in others), 30), "one: a second run and a finish wait for it")
        started = []

        def early_start():
            while c.run.poll() is None:
                has = [o.args[1] for o in others if "conversation:build" in (c.holder(o.pid).get("holds") or {})]
                # Looked at after them: a build that has just let go of everything as it ends is not there any more.
                if has and c.holder(c.run.pid):
                    started.extend(has)
                time.sleep(0.02)
        watching = threading.Thread(target=early_start, daemon=True)
        watching.start()
        c.release()
        code = c.end()
        stop.set()
        watching.join(5)
        check(code == 0 and not started, "one: and neither starts before it ends (%s)" % sorted(set(started)))
        steps = {k for k, _ in seen}
        # Its test pass, on an app of its own: tests/early_test.py as_today.
        check({3, 4, "fixes' review", "write-up"} <= steps, "one: seen at its reviews, fixes, their review and write-up (%s)" % steps)
        lost = sorted({str(k) for k, held in seen if not held and k not in (None, 1)})
        check(not lost, "one: it holds its place at each of them (lost at %s)" % lost)
    finally:
        stop.set()
        for o in others:
            if o.poll() is None:
                o.kill()
        c.close()


def no_service_test():
    """Nobody makes it (the service is not running): the build never waits for it."""
    c = Card("alone", 3).start(service=False)
    try:
        c.yes()
        t0 = time.time()
        c.release()
        check(c.end() == 0 and len(c.read("whole")) == 1 and c.points()[0]["status"] == "pending",
              "alone: the build goes on (%.0f s), and the change waits for the service" % (time.time() - t0))
    finally:
        c.close()


def unchecked_test():
    """Made by hand in a terminal, with no check after it: the code is one nothing read, so it is reviewed whole, once,
    and the build is not written again over it."""
    c = Card("byhand", 4).start(service=False, FAKE_GATE_FAILS_AT="2")
    try:
        c.yes()
        fix = subprocess.Popen([rt.FLOW, "discuss", "--turn", "--edit", "--message", "Make the fixes decided in the app."],
                               cwd=c.e.repo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=c.e.env)
        check(rt.wait_for(lambda: c.holder(fix.pid).get("waits"), 30), "by hand: it waits for the reviews that read the code")
        c.release()
        check(c.end() == 0 and fix.wait() == 0, "by hand: both end well")
        whole = c.read("whole")
        check(len(whole) == 2 and made(whole[1]["code"]) is not None and c.e.n("implement") == 1,
              "by hand: the change is in what the second whole review reads (%d)" % len(whole))
        check("it had passed and the code was changed since" in c.log(), "by hand: a simplicity check that fails then never sends the build back")
        fixer = [a for a in c.agents() if a["fixer"]]
        check(len(fixer) == 1 and made(fixer[0]["code"]) is not None, "by hand: and the fixes are made on top of it")
    finally:
        c.close()


def fails_test():
    """The turn that makes it fails: the build goes on from the reports it has."""
    c = Card("fails", 5).start(service_env={"FAKE_TURN_FAIL": "1"})
    try:
        c.yes()
        c.release()
        check(c.end() == 0 and len(c.read("whole")) == 1 and len(c.read("round")) == 1, "fails: the build ends as it would have")
    finally:
        c.close()


def slow_test():
    """Making it takes far longer than it should: the build stops waiting for it while it still runs, takes its own place
    in line for the code, and ends. In line before the reviews end, so how soon a busy machine starts it tells nothing."""
    c = Card("slow", 7).start(service=False, FLOW_YOURS_LIMIT_S="6")
    try:
        c.yes()
        fix = subprocess.Popen([rt.FLOW, "discuss", "--turn", "--edit", "--message", "Make the fixes decided in the app."],
                               cwd=c.e.repo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=dict(c.e.env, FAKE_TURN_SLEEP="60"))

        def making():
            return c.holder(fix.pid).get("holds", {}).get("code") == "write"
        check(rt.wait_for(lambda: c.holder(fix.pid).get("waits"), 30), "slow: it waits for the reviews that read the code")
        c.release()
        check(rt.wait_for(making, 30), "slow: it is being made")
        check(rt.wait_for(lambda: "taking long" in c.log(), 50) and making(), "slow: the build stops waiting while it is still being made")
        fix.send_signal(signal.SIGINT)
        check(c.end() == 0 and c.e.n("implement") == 1, "slow: the build ends well")
    finally:
        c.close()


def stuck_test():
    """In line, and nobody ever starts it (its service hangs): the build goes on after a moment, and is not held up."""
    c = Card("stuck", 8).start(service=False, FLOW_YOURS_GAP_S="4")
    line = subprocess.Popen([sys.executable, "-c", """
import sys, time
sys.path.insert(0, sys.argv[1])
import flowres
claim = flowres.Claim(flowres.card_of(sys.argv[2]), sys.argv[2], {"code": "write", "conversation:discuss": "turn"},
                      {"code": "running.chat"}, intent="c-stuck", reserve=True, extra={"kind": "fix.make"})
claim.try_take()
print("in line", flush=True)
time.sleep(300)
""", os.path.join(rt.ROOT, "lib"), c.dir], stdout=subprocess.PIPE, text=True)
    try:
        check(line.stdout.readline().strip() == "in line", "stuck: it is in line")
        c.release()
        check(c.end(120) == 0 and (len(c.read("whole")), len(c.read("round"))) == (1, 1), "stuck: the build ends as it would have")
        check("taking long" in c.log(), "stuck: having waited for it a moment")
    finally:
        line.kill()
        c.close()


def later_test():
    """Said yes to while the fixes are reviewed: it waits for that review, then goes in."""
    c = Card("later", 6).start()
    try:
        c.release()
        check(rt.wait_for(lambda: c.stage("autofix") == "running", 60) and not os.remove(c.go), "later: the fixes are made")
        check(rt.wait_for(lambda: c.read("round"), 60), "later: and being reviewed")
        c.yes()
        check(c.points()[0]["status"] == "pending", "later: it waits for the review of the fixes")
        c.release()
        check(c.end() == 0 and c.settled() and c.points()[0]["status"] == "applied", "later: the build ends well, and it is made")
        change = c.read("change")
        check((len(c.read("whole")), len(change), len(c.read("round"))) == (1, 1, 1) and c.e.n("implement") == 1
              and [x for x in change[0]["code"] if "review fix" in x], "later: reviewed once, by itself, never a whole round again (%s)"
              % [(a["of"], a["code"][2:]) for a in c.agents() if a["skill"] in ("review-security", "simplicity-gate") or a["fixer"]])
    finally:
        c.close()


def resumed_test():
    """The build is stopped, the change is made while nothing runs, and the build is started again: its simplicity check,
    which had passed, never has it written again over that change."""
    c = Card("resumed", 10).start(service=False)
    try:
        check(c.stage("gate") == "done", "resumed: its simplicity check has passed")
        c.yes()
        c.run.send_signal(signal.SIGINT)
        check(c.end(60) not in (0, "never ended"), "resumed: the build is stopped")
        quiet = dict(cwd=c.e.repo, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        fix = subprocess.run([rt.FLOW, "discuss", "--turn", "--edit", "--message", "Make the fixes decided in the app."],
                             env=c.e.env, **quiet)
        check(fix.returncode == 0 and c.e.n("implement") == 1, "resumed: the change is made while nothing runs")
        again = subprocess.run([rt.FLOW, "run"], cwd=c.e.repo, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                               env=dict(c.e.env, FAKE_AUTOFIX="applyall", FAKE_GATE_FAILS_AT="2"))
        check(again.returncode == 0 and "it had passed and the code was changed since" in again.stdout,
              "resumed: the check fails on it, and the build goes on (%s)" % again.returncode)
        lines = open(c.e.repo + "/calc.js").read().splitlines()
        check(c.e.n("implement") == 1 and len([x for x in lines if x.startswith("made ")]) == 1,
              "resumed: never written again, with the change in it once (%d)" % c.e.n("implement"))
    finally:
        c.close()


def second_run_test():
    """A second `flow run` asked for while the build is being written waits for all of it, then finds it built: nothing
    is written or reviewed twice."""
    c = Card("second", 12)
    env = dict(c.e.env, PYTHONUNBUFFERED="1", FAKE_AUTOFIX="applyall")
    c.run = subprocess.Popen([rt.FLOW, "approve"], cwd=c.e.repo, stdout=open(c.e.count + "/run.log", "w"), stderr=subprocess.STDOUT,
                             env=dict(env, FAKE_SLOW="implement", FAKE_SLOW_UNTIL=c.go))
    try:
        check(rt.wait_for(lambda: c.stage("implement") == "running", 60), "second: the build is being written")
        other = subprocess.Popen([rt.FLOW, "run"], cwd=c.e.repo, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL, env=env)
        check(rt.wait_for(lambda: c.holder(other.pid).get("waits"), 30), "second: another run waits for it")
        c.release()
        check(c.end() == 0 and other.wait(timeout=150) == 0, "second: both end well")
        check((c.e.n("implement"), len(c.read("whole"))) == (1, 1), "second: written once and reviewed once (%d, %d)"
              % (c.e.n("implement"), len(c.read("whole"))))
    finally:
        c.close()


def main(names):
    rt.setup_home()
    # Every test here builds a card of its own, all at once, and none is about the machine's line (design.md section 55):
    # the machine takes them all at a time, so no card waits its turn behind another test's.
    machine = os.path.join(rt.CONFIG, "machine.json")
    json.dump(dict(json.load(open(machine)), changes_at_a_time=3 * len([n for n in globals() if n.endswith("_test")])),
              open(machine, "w"))
    unknown = [n for n in names if not (n.endswith("_test") and n in globals())]
    if unknown:
        sys.exit("Unknown tests: %s" % ", ".join(unknown))
    tests = [f for n, f in sorted(globals().items()) if n.endswith("_test") and callable(f) and (not names or n in names)]
    print("== a change decided while the review-fix loop runs")

    def one(f):
        try:
            f()
        except Exception:  # noqa: BLE001
            check(False, "%s raised:\n%s" % (f.__name__, traceback.format_exc()))
        if os.environ.get("KEEP"):
            print(f.__name__, "in", rt.TMP)
    threads = [threading.Thread(target=one, args=(f,)) for f in tests]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    print("\n%s" % ("ALL PASSED" if not rt.failures else "%d FAILED:\n  %s" % (len(rt.failures), "\n  ".join(rt.failures))))
    if not os.environ.get("KEEP"):
        shutil.rmtree(rt.TMP, ignore_errors=True)
    return 1 if rt.failures else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
