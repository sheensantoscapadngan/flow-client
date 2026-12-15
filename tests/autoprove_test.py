#!/usr/bin/python3
"""Tests that `flow home` tests the behaviours that are not proven by itself once the code has settled
(lib/flowautoprove.py, lib/flowapi.py Api.prove_later): python3 tests/autoprove_test.py

The settle window is FLOW_DOC_SETTLE_SECONDS, so nothing waits 30 real minutes; times are given as stand-in clocks
where the logic takes them. `flow test` and `flow doc` are a stand-in script that holds the card's lock for a moment
and says what it was started with. Task folders and statuses are written by hand. HOME is a throwaway folder from the
first line on.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-autoprove-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_CONFIG_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_DOC_SETTLE_SECONDS"):
    os.environ.pop(var, None)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowautodoc  # noqa: E402
import flowautoprove  # noqa: E402
import flowautoshow  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


WORK = TMP / "work"
WORK.mkdir()
RAN = TMP / "ran"
RAN.mkdir()
# The stand-in `flow`: holds the card's lock (`.lock` for test, `.lock-doc` for doc) for STUB_SECONDS and notes what
# it was started with.
STUB = TMP / "flow-stub.py"
STUB.write_text("""import os, sys, time
from pathlib import Path
task = Path(os.environ["STUB_WORK"]) / os.environ["FLOW_APP_TASK"]
lock = task / (".lock-doc" if sys.argv[1] == "doc" else ".lock")
lock.write_text("%d %s" % (os.getpid(), sys.argv[1]))
with open(os.path.join(os.environ["STUB_RAN"], os.environ["FLOW_APP_TASK"]), "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
time.sleep(float(os.environ.get("STUB_SECONDS", "1")))
lock.unlink()
""")
API = flowapi.Api([sys.executable, str(STUB)], WORK, "token", "test",
                  env={"STUB_WORK": str(WORK), "STUB_RAN": str(RAN), "STUB_SECONDS": "1.5"})


def task(name):
    """A build card whose worktree is a real git worktree with one commit."""
    main = TMP / "repos" / name
    main.mkdir(parents=True)
    git("init", "-q", "-b", "main", cwd=main)
    (main / "calc.js").write_text("a\n")
    git("add", ".", cwd=main)
    git("commit", "-qm", "init", cwd=main)
    wt = TMP / "repos" / (name + "-worktree")
    git("worktree", "add", "-q", "-b", name, str(wt), cwd=main)
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(wt), "branch": name, "stages": {}}))
    return d, wt


def ev(sid, fresh=True, result="holds", raw=None, proves=()):
    return {"id": "test:%s" % sid, "kind": "test", "scenario": sid, "fresh": fresh, "result": result,
            "raw_result": raw or {"holds": "pass", "fails": "fail"}.get(result), "proves": list(proves)}


def behaviour(bid, evidence=(), status="built", **over):
    return dict({"id": bid, "statement": bid, "origin": "built", "status": status, "evidence": list(evidence),
                 "criteria": []}, **over)


def status(name, **over):
    """A built card's status as `flow status --json` gives it, with a stack: A1 proven by T1, A2 out of date (T2 ran on
    older code), A3 not tested at all, A4 that T4 could not test, A5 failing, A6 only a code check shows."""
    s = {"task": {"name": name, "kind": "build"}, "phase": "ready_to_test",
         "stages": [{"name": "implement", "status": "done", "finished": "2026-12-01T09:00:00"},
                    {"name": "test", "status": "done", "started": "2026-12-01T09:40:00",
                     "finished": "2026-12-01T10:00:00"}],
         "walkthrough": {"fresh": True, "generated": "2026-12-01 09:30"}, "pr": None, "done": None,
         "slot": {"number": "1", "url": "http://localhost:3001", "running": True},
         "test": {"status": "done", "skipped": None, "scenarios": []},
         "plan": {"scenarios": [{"id": "T1", "proves": ["A1"]}, {"id": "T2", "proves": ["A2"]},
                                {"id": "T4", "proves": ["A4"]}, {"id": "T5", "proves": ["A5"]}]},
         "record": {"behaviours": [behaviour("A1", ["test:T1"], "proven"), behaviour("A2", ["test:T2"]),
                                   behaviour("A3"), behaviour("A4", ["test:T4"]),
                                   behaviour("A5", ["test:T5"], "threatened"), behaviour("A6", ["codex:x"]),
                                   behaviour("S1", ["test:T2"], shows=["A2"])],
                    "evidence": [ev("T1"), ev("T2", fresh=False), ev("T4", result="unsure", raw="untestable"),
                                 ev("T5", result="fails"),
                                 {"id": "codex:x", "kind": "codex", "fresh": False, "result": "holds"}]}}
    s.update(over)
    return s


def ran(name, count=0):
    p = RAN / name
    lines = lambda: p.read_text().splitlines() if p.exists() else []
    for _ in range(100):
        if len(lines()) >= count:
            break
        time.sleep(0.05)
    return lines()


def wait_gone(d, seconds=10):
    for _ in range(int(seconds / 0.05)):
        if not API.lock_holders(d):
            return True
        time.sleep(0.05)
    return False


def targets_test():
    print("== what Flow tests by itself")
    b, sc, plain = flowautoprove.targets(status("X"))
    check(b == ["A2", "A3"], "the out of date and the never tested behaviours; not the proven, the untestable, the "
          "failing, one only a code check shows, or a facet (%s)" % b)
    check(sc == ["T2"] and plain, "T2 again, and a plain pass for A3, which has no scenario yet")
    s = status("X")
    s["record"]["behaviours"] = [x for x in s["record"]["behaviours"] if x["id"] != "A3"]
    check(flowautoprove.targets(s) == (["A2"], ["T2"], False), "without A3: just --only T2")
    s["plan"]["scenarios"].append({"id": "T7", "proves": ["A7"]})
    s["record"]["behaviours"].append(behaviour("A7"))
    check(flowautoprove.targets(s) == (["A2", "A7"], ["T2", "T7"], False), "a planned scenario never run is run")
    s["record"]["evidence"] = [ev("T2"), ev("T4", result="unsure", raw="needs-you"), ev("T7", result="unsure",
                                                                                         raw="needs-you")]
    s["record"]["behaviours"] = [behaviour("A2", ["test:T2"], "proven"), behaviour("A4", ["test:T4"]),
                                 behaviour("A7", ["test:T7"])]
    check(flowautoprove.targets(s) == ([], [], False), "a step only the person can do is not retried by itself")
    s["record"]["behaviours"].append(behaviour("C1", [], context=True))
    s["record"]["behaviours"].append(behaviour("F1", [], origin="threatened"))
    check(flowautoprove.targets(s) == ([], [], False), "context rows and review findings are not tested by themselves")


RESET = "Already set up by an earlier pass; to rerun it for real, run flow stack reset, then sign up again."


def self_status(name="X"):
    """A card whose T4 waits on the person for a step Flow can do itself (a slot reset), on the code as it is, and
    whose T7 waits on a code from the person's phone."""
    s = status(name)
    s["plan"]["scenarios"].append({"id": "T7", "proves": ["A7"]})
    s["record"]["behaviours"] = [behaviour("A1", ["test:T1"], "proven"), behaviour("A4", ["test:T4"]),
                                 behaviour("A7", ["test:T7"])]
    s["record"]["evidence"] = [ev("T1"), ev("T4", result="unsure", raw="needs-you"),
                               ev("T7", result="unsure", raw="needs-you")]
    s["test"] = {"status": "done", "scenarios": [
        {"id": "T4", "result": "needs-you", "note": RESET, "fresh": True},
        {"id": "T7", "result": "needs-you", "note": "Enter the code sent to your phone.", "fresh": True}]}
    return s


def self_step_test():
    print("== a step left for the person that Flow can do itself, Flow does: once per change")
    s = self_status()
    check(flowautoprove.self_steps(s) == ["T4"], "the slot reset is Flow's; the phone code is not")
    check(flowautoprove.targets(s) == (["A4"], ["T4"], False), "so T4 is rerun by itself, T7 is not")
    check(flowautoprove.targets(s, skip_self={"T4"}) == ([], [], False), "unless Flow already did it for this code")
    last = flowautodoc.parse_time("2026-12-01T10:00:00")
    v = flowautoprove.decide(s, [], last, 1800, last + 1800, None)
    check(v["state"] == "due" and v["scenarios"] == ["T4"] and v["doing"] == ["T4"],
          "settled code: due, and the card says Flow does T4's step itself (doing)")
    old = {"change": last, "at": last + 100, "pid": 1, "behaviours": ["A2"]}
    v = flowautoprove.decide(s, [], last, 1800, last + 9999, old)
    check(v["state"] == "due" and v["scenarios"] == ["T4"] and v["behaviours"] == ["A4"] and v["doing"] == ["T4"],
          "already tried for this code before the step was seen as Flow's: just T4, now, without another wait")
    check(flowautoprove.decide(s, [{"lock": ".lock-discuss", "pid": 3}], last, 1800, last + 9999, old)["state"]
          == "held", "behind whatever else runs for the card")
    did = dict(old, selfdo=["T4"], doing=["T4"])
    v = flowautoprove.decide(s, [], last, 1800, last + 9999, did)
    check(v["state"] == "idle" and v["doing"] == [], "done once for this code and still waiting: the person's now")
    v = flowautoprove.decide(s, [], last + 60, 1800, last + 9999, did)
    check(v["state"] == "due" and v["doing"] == ["T4"], "after the code changes, Flow does it again")
    v = flowautoprove.decide(s, [{"lock": ".lock", "pid": 1}], last, 1800, last + 9999, did, alive=lambda p: True)
    check(v["state"] == "testing" and v["doing"] == ["T4"], "while it runs, the card says which steps Flow is doing")
    stops = [{"code": "test_needs_you", "scenarios": ["T4", "T7"], "detail": "T4, T7",
              "items": [{"key": "T4", "label": "a"}, {"key": "T7", "label": "b"}]}, {"code": "no_stack"}]
    check(flowautoprove.without_doing(stops, ["T4"]) == [dict(stops[0], scenarios=["T7"], detail="T7",
                                                               items=[{"key": "T7", "label": "b"}]), stops[1]]
          and flowautoprove.without_doing(stops[:1], ["T4", "T7"]) == [],
          "the card asks the person only for the steps Flow does not do itself")
    d = TMP / "self-tried"
    d.mkdir()
    flowautoprove.save_tried(d, last, 5, ["A4"], doing=["T4"], tried=dict(old, selfdo=["T9"]))
    saved = flowautoprove.load_tried(d)
    check(saved["doing"] == ["T4"] and saved["selfdo"] == ["T9", "T4"], "a try keeps the steps done before for this code")


def eligible_test():
    print("== which cards Flow proves by itself")
    s = status("X")
    check(flowautoprove.eligible(s), "a built card with a stack")
    check(not flowautoprove.eligible(dict(s, task={"kind": "review"})), "not a review card")
    check(not flowautoprove.eligible(dict(s, phase="planning")), "not a card in planning")
    check(not flowautoprove.eligible(dict(s, replan={"open": True})), "not while its plan is open to change")
    check(not flowautoprove.eligible(dict(s, done={"state": "running"})), "not a card being cleaned up")
    check(not flowautoprove.eligible(dict(s, pr={"state": "MERGED"})), "not a merged card")
    check(not flowautoprove.eligible(dict(s, stages=[{"name": "implement", "status": "running"}])), "not before it is built")
    check(not flowautoprove.eligible(dict(s, needs_you=[{"code": "no_stack"}])), "not with no way to run it")
    check(not flowautoprove.eligible(dict(s, slot=None, test={"status": "done", "skipped": "no stack",
                                                              "skipped_code": "no_stack"})),
          "not when the last pass was skipped for want of a stack")
    check(flowautoprove.eligible(dict(s, slot=None, test={"status": "done", "suite_only": True})),
          "the project's own suites are a way to test")


def decide_test():
    print("== what the card shows, and when it starts")
    s = status("X")
    last = flowautodoc.parse_time("2026-12-01T10:00:00")
    decide = lambda st=s, locks=(), now=last + 60, tried=None, alive=lambda pid: False: \
        flowautoprove.decide(st, list(locks), last, 1800, now, tried, alive)
    v = decide()
    check(v["state"] == "waiting" and v["due"] == "2026-12-01T10:30:00" and v["behaviours"] == ["A2", "A3"]
          and v["scenarios"] is None, "quiet for a minute of 30: waiting, with what it will test (a plain pass)")
    check(decide(now=last + 1800)["state"] == "due", "quiet for the whole window, nothing running: due")
    check(decide(now=last + 1800, locks=[{"lock": ".lock-discuss", "pid": 7}])["state"] == "held", "a chat turn holds it")
    check(decide(now=last + 1800, locks=[{"lock": ".lock-doc", "pid": 7}])["state"] == "held",
          "the walkthrough being written holds it")
    tried = {"change": last, "at": last + 1800, "pid": 42, "behaviours": ["A2"]}
    check(decide(now=last + 1801, tried=tried, locks=[{"lock": ".lock", "pid": 42}], alive=lambda p: True)
          == dict(v, state="testing", behaviours=["A2"], due=None, changed=None),
          "its own pass holds the card: testing, with the behaviours it set out to prove")
    check(decide(now=last + 1801, tried=tried, alive=lambda p: True)["state"] == "testing",
          "a moment after it started, before the pass takes the lock: testing")
    check(decide(now=last + 9999, tried=tried)["state"] == "tried",
          "tried for this code and still unproven: not tried again")
    check(decide(now=last + 9999, tried=dict(tried, change=last - 1))["state"] == "due",
          "a try for older code does not hold it")
    after = dict(s, stages=s["stages"][:1] + [{"name": "test", "status": "done", "started": "2026-12-01T10:30:05",
                                               "finished": "2026-12-01T10:40:00"}])
    later = flowautodoc.parse_time("2026-12-01T10:39:00")
    check(flowautoprove.decide(after, [], later, 1800, later + 9999, dict(tried, at=last + 1804))["state"] == "tried",
          "what the try's own pass left in the worktree before it finished is part of the try")
    check(flowautoprove.decide(s, [], later, 1800, later + 9999, dict(tried, at=last + 1804))["state"] == "due",
          "a change after a try whose pass never ran is a new change")
    proven = dict(s, record={"behaviours": [behaviour("A1", ["test:T1"], "proven")], "evidence": [ev("T1")]})
    check(decide(st=proven, now=last + 9999)["state"] == "idle", "everything proven: idle, nothing starts")
    check(decide(st=dict(s, phase="planning")) is None, "a card in planning: nothing")
    check(decide(st=dict(s, task={"kind": "review"})) is None, "a review card: nothing")
    check(flowautoprove.command_args({"scenarios": ["T2", "T7"]}) == ["--only", "T2,T7"]
          and flowautoprove.command_args({"scenarios": None}) == [], "--only the scenarios, or a plain pass")


def api_test():
    print("== flow home starts flow test once the code has settled, once per change, then the walkthrough")
    d, wt = task("PROVE-1")
    other, owt = task("PROVE-2")
    only = lambda name: dict(status(name), record={
        "behaviours": [behaviour("A2", ["test:T2"])], "evidence": [ev("T2", fresh=False)]})
    try:
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "3600"
        v = API.prove_later(d.name, d, only(d.name))
        check(v and v["state"] == "waiting" and not ran(d.name),
              "the code changed less than the window ago (its commit is new): waiting, nothing started")
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
        v = API.prove_later(d.name, d, only(d.name))
        check(v and v["state"] == "testing" and ran(d.name, 1) == ["test --only T2"],
              "quiet long enough: flow test --only T2 starts by itself")
        tried = flowautoprove.load_tried(d)
        check(tried and tried.get("change") is not None and tried.get("behaviours") == ["A2"],
              "and the card remembers which change it tried, for which behaviours")
        for _ in range(100):
            if API.lock_holders(d):
                break
            time.sleep(0.05)
        API._cache.clear()
        v = API.prove_later(d.name, d, only(d.name))
        check(v["state"] == "testing" and ran(d.name) == ["test --only T2"], "while it runs, it is not started again")
        stale = dict(only(d.name), walkthrough={"fresh": False, "generated": "2026-12-01 09:30"})
        doc = API.doc_later(d.name, d, stale, hold=True)
        check(doc["state"] == "held" and ran(d.name) == ["test --only T2"], "the walkthrough waits for the tests")
        v = API.prove_later(other.name, other, only(other.name))
        check(v["state"] == "held" and not ran(other.name), "another card waits: one at a time on this machine")
        check(wait_gone(d), "the stand-in flow test ends")
        time.sleep(0.2)
        API._cache.clear()
        v = API.prove_later(d.name, d, only(d.name))
        check(v["state"] == "tried" and ran(d.name) == ["test --only T2"],
              "it ended with A2 still unproven: tried, and not tried again for this code")
        v = API.prove_later(other.name, other, only(other.name))
        check(v["state"] == "testing" and ran(other.name, 1) == ["test --only T2"], "the waiting card's turn comes")
        wait_gone(other)
        time.sleep(1.1)
        (wt / "calc.js").write_text("a\nb\n")
        API._cache.clear()
        plain = dict(status(d.name), record={"behaviours": [behaviour("A3")], "evidence": []})
        v = API.prove_later(d.name, d, plain)
        check(v["state"] == "testing" and ran(d.name, 2) == ["test --only T2", "test"],
              "after a new change lands, it is tried again; a behaviour with no scenario gets a plain pass")
        wait_gone(d)
        check(API.prove_later(d.name, d, dict(plain, phase="planning")) is None, "nothing for a card in planning")
        API._cache.clear()
        st = status(d.name)
        tried = flowautoprove.load_tried(d)
        st["stages"][1].update(started=flowautodoc.iso(tried["at"] + 1), finished=flowautodoc.iso(tried["at"] + 2))
        st["walkthrough"] = {"fresh": False, "generated": flowautodoc.iso(tried["change"] - 60)}
        doc = API.doc_later(d.name, d, st)
        check(doc and doc["state"] == "writing" and ran(d.name, 3)[-1] == "doc",
              "after Flow's own test pass the walkthrough follows at once: that pass is not a change to wait out")
        wait_gone(d)
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        wait_gone(d)
        wait_gone(other)


def api_self_test():
    print("== flow home does a step Flow can do itself, once")
    d, wt = task("PROVE-3")
    try:
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
        v = API.prove_later(d.name, d, self_status(d.name))
        check(v["state"] == "testing" and v["doing"] == ["T4"] and ran(d.name, 1) == ["test --only T4"],
              "flow test --only T4 starts by itself, and the card says Flow is doing that step")
        check(flowautoprove.load_tried(d).get("selfdo") == ["T4"], "the try remembers the step it did")
        check(wait_gone(d), "the stand-in flow test ends")
        time.sleep(0.2)
        API._cache.clear()
        v = API.prove_later(d.name, d, self_status(d.name))
        check(v["state"] == "idle" and v["doing"] == [] and ran(d.name) == ["test --only T4"],
              "still waiting after Flow did it: not done again for this code, so the card asks the person")
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        wait_gone(d)


def show_status(name="X", kind="build", **over):
    """A card whose app can run, with rows only read in the code: FC1 and FC2 on screen S2, FC3 on no screen, S2 the
    screen itself; A1 shown by a test, A2 a facet, A3 out of date, FC4 a finding's row."""
    codex = {"id": "codex:feel", "kind": "codex", "fresh": True, "result": "holds"}
    s = status(name, task={"name": name, "kind": kind}, record={
        "behaviours": [behaviour("A1", ["test:T1", "codex:feel"], "proven"),
                       behaviour("FC1", ["codex:feel"], "proven", screen="S2"),
                       behaviour("FC3", ["codex:feel"], "proven"),
                       behaviour("S2", ["codex:feel"], "proven", screen="S2"),
                       behaviour("FC2", ["codex:feel"], "proven", screen="S2"),
                       behaviour("A2", ["codex:feel"], "proven", shows=["A1"]),
                       behaviour("A3", ["test:T2", "codex:feel"]),
                       behaviour("FC4", ["codex:feel"], "proven", origin="threatened")],
        "evidence": [ev("T1"), ev("T2", fresh=False), codex]})
    s.update(over)
    return s


def show_unit_test():
    print("== the rows only read in the code, shown working by Flow itself")
    s = show_status()
    check(flowautoshow.targets(s) == ["FC1", "FC3", "S2", "FC2"],
          "only proven rows nothing ran for: not one a test shows, a facet, one out of date, or a finding")
    rows = {b["id"]: b for b in s["record"]["behaviours"]}
    check(flowautoshow.by_screen(["FC1", "FC3", "S2", "FC2"], rows) == [["FC1", "S2", "FC2"], ["FC3"]],
          "grouped by the screen each is on, so one test covers the words on one page")
    check(flowautoshow.eligible(s), "a built card with a slot")
    check(flowautoshow.eligible(show_status(kind="review", run_code={"allowed": True})),
          "a review whose PR's code Flow may run")
    check(not flowautoshow.eligible(show_status(kind="review", run_code={"allowed": False, "why": "x"})),
          "not a review whose code Flow may not run")
    check(not flowautoshow.eligible(dict(s, slot=None)), "not with no app to run (no slot)")
    check(not flowautoshow.eligible(dict(s, slot={"error": "flow-stack: not found"})), "not when the slot is broken")
    check(not flowautoshow.eligible(dict(s, phase="planning")), "not in planning")
    check(not flowautoshow.eligible(dict(s, pr={"state": "MERGED"})), "not once merged")
    check(not flowautoshow.eligible(dict(s, stages=[{"name": "implement", "status": "running"}])),
          "not a build card before it is built")
    last = flowautodoc.parse_time("2026-12-01T10:00:00")
    decide = lambda st=s, locks=(), now=last + 60, tried=None, ahead=False, alive=lambda pid: False: \
        flowautoshow.decide(st, list(locks), last, 1800, now, tried, alive, ahead=ahead)
    v = decide()
    check(v["state"] == "waiting" and v["behaviours"] == ["FC1", "FC3", "S2", "FC2"]
          and v["due"] == "2026-12-01T10:30:00", "while the code settles: waiting, with the rows it will show")
    check(decide(now=last + 1800)["state"] == "due", "settled and nothing else: due")
    check(decide(now=last + 1800, ahead=True)["state"] == "held", "Flow's own test pass, or a click, goes first")
    check(decide(now=last + 1800, locks=[{"lock": ".lock-discuss", "pid": 3}])["state"] == "held",
          "never while the person is mid-run")
    tried = {"change": last, "at": last + 1800, "pid": 9, "behaviours": ["FC1", "S2"]}
    check(decide(now=last + 1801, tried=tried, alive=lambda p: True)["state"] == "capturing"
          and decide(now=last + 1801, tried=tried, alive=lambda p: True)["behaviours"] == ["FC1", "S2"],
          "its own run: capturing, with the rows it set out to show")
    check(decide(now=last + 9999, tried=tried)["state"] == "tried", "once per change of the code")
    check(decide(now=last + 9999, tried=dict(tried, change=last - 1))["state"] == "due", "a new change: again")
    none = show_status(record={"behaviours": [behaviour("A1", ["test:T1"], "proven")], "evidence": [ev("T1")]})
    check(decide(st=none, now=last + 9999)["state"] == "idle", "nothing only read in the code: idle")
    check(flowautoshow.command_args({"behaviours": ["FC1", "S2"]}) == ["--show", "FC1,S2"], "flow test --show the rows")


def show_api_test():
    print("== flow home shows the rows only read in the code by itself, after Flow's own test pass, once per change")
    d, wt = task("SHOW-1")
    try:
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
        v = API.show_later(d.name, d, show_status(d.name), ahead=True)
        check(v["state"] == "held" and not ran(d.name), "held while something goes first")
        API.queue_save(d, {"show": ["A1"]})
        v = API.show_later(d.name, d, show_status(d.name))
        check(v["state"] == "held" and not ran(d.name), "what the person asked for goes first")
        API.queue_save(d, {})
        v = API.show_later(d.name, d, show_status(d.name))
        check(v["state"] == "capturing" and ran(d.name, 1) == ["test --show FC1,FC3,S2,FC2"],
              "settled: flow test --show every such row starts by itself")
        check(flowautoshow.load_tried(d)["behaviours"] == ["FC1", "FC3", "S2", "FC2"], "the try is remembered")
        r = API.show(d.name, ["A1"], ["--show", "A1"])
        check(r == {"queued": ["A1"]}, "a click meanwhile waits its turn, never refused")
        API.queue_save(d, {})
        check(wait_gone(d), "the stand-in run ends")
        time.sleep(0.2)
        API._cache.clear()
        v = API.show_later(d.name, d, show_status(d.name))
        check(v["state"] == "tried" and ran(d.name) == ["test --show FC1,FC3,S2,FC2"], "not again for this code")
        check(API.show_later(d.name, d, show_status(d.name, slot=None)) is None, "no slot: nothing")
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        wait_gone(d)


try:
    show_unit_test()
    show_api_test()
    targets_test()
    self_step_test()
    eligible_test()
    decide_test()
    api_test()
    api_self_test()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
