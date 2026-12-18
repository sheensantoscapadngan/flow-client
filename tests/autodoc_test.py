#!/usr/bin/python3
"""Tests that `flow home` writes a stale walkthrough again by itself once the code has settled (lib/flowautodoc.py,
lib/flowapi.py Api.doc_later): python3 tests/autodoc_test.py

The settle window is FLOW_DOC_SETTLE_SECONDS, so nothing waits 30 real minutes; times are given as stand-in clocks
where the logic takes them. `flow doc` is a stand-in script that holds the card's doc lock for a moment and says it
ran. Task folders and statuses are written by hand. HOME is a throwaway folder from the first line on.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-autodoc-tests-")))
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
# The stand-in `flow`: `doc` holds the card's doc lock for STUB_SECONDS, notes that it ran (and "(gives way)" when it
# was started as Flow's own run, flowautodoc.AUTO_ENV), and fails (the walkthrough stays stale, as when `flow doc`
# stops on an error).
STUB = TMP / "flow-stub.py"
STUB.write_text("""import os, sys, time
from pathlib import Path
task = Path(os.environ["STUB_WORK"]) / os.environ["FLOW_APP_TASK"]
lock = task / ".lock-doc"
lock.write_text("%d doc" % os.getpid())
with open(os.path.join(os.environ["STUB_RAN"], os.environ["FLOW_APP_TASK"]), "a") as f:
    f.write(" ".join(sys.argv[1:] + (["(gives way)"] if os.environ.get("FLOW_AUTO_DOC") else [])) + "\\n")
time.sleep(float(os.environ.get("STUB_SECONDS", "1")))
lock.unlink()
sys.exit(1)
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


def status(name, **over):
    """A card's status as `flow status --json` gives it: past planning, a test pass after its walkthrough."""
    s = {"task": {"name": name, "kind": "build"}, "phase": "ready_to_test",
         "stages": [{"name": "implement", "status": "done", "finished": "2026-12-01T09:00:00"},
                    {"name": "test", "status": "done", "finished": "2026-12-01T10:00:00"}],
         "walkthrough": {"fresh": False, "generated": "2026-12-01 09:30"}, "pr": None, "done": None}
    s.update(over)
    return s


def ran(name, count=0):
    """What the stand-in flow doc was started with for the card, after waiting up to 5 s for `count` runs to say so."""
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


def settle_test():
    print("== the settle window: FLOW_DOC_SETTLE_SECONDS, else the setting, else 30 minutes")
    check(flowautodoc.settle_seconds({}, {}) == 30 * 60, "30 minutes by default")
    check(flowautodoc.settle_seconds({"walkthrough_settle_minutes": 10}, {}) == 600, "walkthrough_settle_minutes sets it")
    check(flowautodoc.settle_seconds({"walkthrough_settle_minutes": 10}, {"FLOW_DOC_SETTLE_SECONDS": "5"}) == 5,
          "FLOW_DOC_SETTLE_SECONDS wins, for tests")
    check(flowautodoc.settle_seconds({"walkthrough_settle_minutes": "soon"}, {"FLOW_DOC_SETTLE_SECONDS": "x"}) == 1800,
          "a setting that is not a number is ignored")


def last_change_test():
    print("== when the last change landed: stages, commits, edits, never before the walkthrough")
    s = status("X")
    at = lambda text: flowautodoc.parse_time(text)
    check(flowautodoc.last_change(s, [], times=lambda wt: []) == at("2026-12-01T10:00:00"),
          "the test pass after the walkthrough is the last change")
    review = dict(s, stages=s["stages"] + [{"name": "review-bugs", "status": "done", "finished": "2026-12-02T10:00:00"},
                                           {"name": "doc", "status": "done", "finished": "2026-12-03T10:00:00"}])
    check(flowautodoc.last_change(review, [], times=lambda wt: []) == at("2026-12-01T10:00:00"),
          "a review or the walkthrough itself finishing is not a change")
    skipped = dict(s, stages=[{"name": "test", "status": "done", "skipped": True, "finished": "2026-12-05T10:00:00"}])
    check(flowautodoc.last_change(skipped, [], times=lambda wt: []) == at("2026-12-01T09:30:00"),
          "a skipped stage is not a change; the walkthrough's own time is the floor")
    check(flowautodoc.last_change(s, [str(TMP)], times=lambda wt: [at("2026-12-04T08:00:00")]) == at("2026-12-04T08:00:00"),
          "a newer commit or edit in a worktree is the last change")
    d, wt = task("TIMES-1")
    commit = float(git("log", "-1", "--format=%ct", cwd=wt))
    check(flowautodoc.tree_times(wt) == [commit], "a clean worktree changed when its HEAD commit was made")
    (wt / "new.js").write_text("b\n")
    os.utime(str(wt / "new.js"), (commit + 500, commit + 500))
    check(max(flowautodoc.tree_times(wt)) == commit + 500, "an untracked file not committed yet counts, by its mtime")


def decide_test():
    print("== what the card shows, and when it starts")
    s = status("X")
    last = flowautodoc.parse_time("2026-12-01T10:00:00")
    decide = lambda st=s, locks=(), now=last + 60, tried=None, settle=1800: \
        flowautodoc.decide(st, list(locks), last, settle, now, tried)
    v = decide()
    check(v and v["state"] == "waiting" and v["due"] == "2026-12-01T10:30:00" and v["settle"] == 1800,
          "quiet for a minute of 30: waiting, until 30 minutes after the last change")
    check(decide(now=last + 1800)["state"] == "due", "quiet for the whole window, nothing running: due")
    check(decide(now=last + 1800, locks=[{"lock": ".lock-discuss"}])["state"] == "held",
          "a chat turn holds it")
    check(decide(now=last + 1800, locks=[{"lock": ".lock"}])["state"] == "held", "a build or test pass holds it")
    check(decide(now=last + 60, locks=[{"lock": ".lock-doc"}])["state"] == "writing", "flow doc running: writing")
    check(decide(now=last + 9999, tried={"change": last})["state"] == "failed",
          "tried for this code and still stale: failed, not tried again")
    check(decide(now=last + 9999, tried={"change": last - 1})["state"] == "due", "a try for older code does not hold it")
    check(decide(st=dict(s, walkthrough=dict(s["walkthrough"], fresh=True))) is None, "a fresh walkthrough: nothing")
    check(decide(st=dict(s, walkthrough=None)) is None, "no walkthrough yet: nothing")
    check(decide(st=dict(s, task={"kind": "review"}), now=last + 1800)["state"] == "due",
          "a review card's walkthrough is kept up the same way")
    check(decide(st=dict(s, task={"kind": "review"}, pr={"state": "closed"})) is None, "a closed review: nothing")
    check(decide(st=dict(s, phase="planning")) is None, "a card in planning: nothing")
    check(decide(st=dict(s, replan={"open": True})) is None, "a plan open to change: nothing")
    check(decide(st=dict(s, done={"state": "running"})) is None, "a card being cleaned up: nothing")
    check(decide(st=dict(s, pr={"state": "MERGED"})) is None, "a merged card: nothing")
    check(decide(st=dict(s, phase="finished"))["state"] == "waiting", "a card whose PR is open still gets it")


def yield_test():
    print("== Flow's own run gives way to the person, and a try that gave way is not a failed one")
    d = WORK / "YIELD-1"
    d.mkdir()
    check(flowautodoc.yield_to(d) is None, "nothing held: nothing to give way to")
    sleeper = subprocess.Popen(["sleep", "60"])
    gone = subprocess.Popen(["true"])
    gone.wait()
    try:
        (d / ".lock-doc").write_text("%d doc" % sleeper.pid)
        (d / ".lock-comments").write_text("%d comments" % sleeper.pid)
        check(flowautodoc.yield_to(d) is None, "Flow's own work (writing the walkthrough, drafting comments): not the person's")
        (d / ".lock-discuss").write_text("%d discuss" % gone.pid)
        check(flowautodoc.yield_to(d) is None, "a lock its process left behind holds nothing")
        (d / ".lock-discuss").write_text("%d discuss" % sleeper.pid)
        check(flowautodoc.yield_to(d) == {"lock": ".lock-discuss", "pid": sleeper.pid, "command": "discuss"},
              "a discussion turn: it gives way, and says to what")
        check(flowautodoc.yield_to(d, own_pid=sleeper.pid) is None, "never to its own lock")
        (d / ".lock-discuss").unlink()
        for name, command in ((".lock", "test"), (".lock-chat-c1", "chat"), (".lock-main-chat", "chat"),
                              (".lock-walk", "walk")):
            (d / name).write_text("%d %s" % (sleeper.pid, command))
            check((flowautodoc.yield_to(d) or {}).get("lock") == name, "and to %s (%s)" % (command, name))
            (d / name).unlink()
    finally:
        sleeper.kill()
        sleeper.wait()
    s = status("X")
    last = flowautodoc.parse_time("2026-12-01T10:00:00")
    flowautodoc.save_tried(d, last, 1)
    flowautodoc.mark_yielded(d, ".lock-discuss", now=last + 600)
    tried = flowautodoc.load_tried(d)
    check(tried.get("yielded_at") == last + 600 and tried.get("by") == ".lock-discuss", "the card keeps that it gave way")
    v = flowautodoc.decide(s, [], last, 1800, last + 1800, tried)
    check(v["state"] == "waiting" and v["due"] == flowautodoc.iso(last + 600 + 1800),
          "it waits a whole window from when it gave way")
    v = flowautodoc.decide(s, [], last, 1800, last + 600 + 1800, tried)
    check(v["state"] == "due", "then it is due again: a try that gave way is never shown as failed")


def api_test():
    print("== flow home starts flow doc once the code has settled, once per change, one card at a time")
    d, wt = task("AUTO-1")
    other, owt = task("AUTO-2")
    try:
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "3600"
        v = API.doc_later(d.name, d, status(d.name))
        check(v and v["state"] == "waiting" and not ran(d.name),
              "the code changed less than the window ago (its commit is new): waiting, nothing started")
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
        v = API.doc_later(d.name, d, status(d.name))
        check(v and v["state"] == "writing" and ran(d.name, 1) == ["doc (gives way)"], "quiet long enough: flow doc starts by itself")
        tried = flowautodoc.load_tried(d)
        check(tried and tried.get("change") is not None, "and the card remembers which change it tried")
        for _ in range(100):
            if API.lock_holders(d):
                break
            time.sleep(0.05)
        v = API.doc_later(d.name, d, status(d.name))
        check(v["state"] == "writing" and ran(d.name) == ["doc (gives way)"], "while it writes, it is not started again")
        v = API.doc_later(other.name, other, status(other.name))
        check(v["state"] == "held" and not ran(other.name), "another card waits: one at a time on this machine")
        check(wait_gone(d), "the stand-in flow doc ends")
        time.sleep(0.2)
        API._cache.clear()
        v = API.doc_later(d.name, d, status(d.name))
        check(v["state"] == "failed" and ran(d.name) == ["doc (gives way)"],
              "it ended with the walkthrough still stale: shown as failed, and not tried again")
        v = API.doc_later(other.name, other, status(other.name))
        check(v["state"] == "writing" and ran(other.name, 1) == ["doc (gives way)"], "the waiting card's turn comes")
        wait_gone(other)
        time.sleep(1.1)
        (wt / "calc.js").write_text("a\nb\n")
        API._cache.clear()
        v = API.doc_later(d.name, d, status(d.name))
        check(v["state"] == "writing" and ran(d.name, 2) == ["doc (gives way)", "doc (gives way)"],
              "after a new change lands (an edit), it is tried again once the code has settled")
        wait_gone(d)
        check(API.doc_later(d.name, d, status(d.name, phase="planning")) is None, "nothing for a card in planning")
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        wait_gone(d)
        wait_gone(other)


try:
    settle_test()
    last_change_test()
    decide_test()
    yield_test()
    api_test()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
