#!/usr/bin/python3
"""A stage saved as running shows as running only while a live process holds it: python3 tests/liveness_test.py

Loads bin/flow in-process with a throwaway HOME and work folder; nothing outside a temp folder is read or written.
"""
import importlib.machinery
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TMP = Path(tempfile.mkdtemp(prefix="flow-liveness-"))
os.environ.update(HOME=str(TMP / "home"), FLOW_CONFIG_DIR=str(TMP / "config"), FLOW_WORK_DIR=str(TMP / "work"))
(TMP / "config").mkdir(parents=True)
(TMP / "config" / "machine.json").write_text("{}")
(TMP / "work").mkdir()
(TMP / "home").mkdir()
(TMP / "home" / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
os.environ["GIT_CONFIG_NOSYSTEM"] = "1"
SHOP = TMP / "shop"
SHOP.mkdir()
for args in (["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "init"],
             ["checkout", "-q", "-b", "orders-csv"]):
    subprocess.run(["git"] + args, cwd=str(SHOP), check=True)
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def load_flow():
    loader = importlib.machinery.SourceFileLoader("flow_under_test", os.path.join(os.path.dirname(HERE), "bin", "flow"))
    spec = importlib.util.spec_from_loader("flow_under_test", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


flow = load_flow()
STARTED = "2026-01-05T09:00:00"
count = [0]


def card(stages, kind="build"):
    """A card's folder with these stages saved, and nothing running on it."""
    count[0] += 1
    folder = TMP / "work" / ("orders-csv-%d" % count[0])
    folder.mkdir()
    (folder / "state.json").write_text(json.dumps({
        "kind": kind, "branch": "orders-csv", "title": "Export orders as CSV", "worktree": str(SHOP),
        "created": STARTED, "stages": stages}))
    return folder


class held:
    """Another process on the card (a sleeper standing in for a flow command), until the block ends."""

    def __init__(self, folder, command, lock="run"):
        self.path = folder / (".lock" if lock == "run" else ".lock-" + lock)
        self.command = command

    def __enter__(self):
        self.proc = subprocess.Popen(["sleep", "120"])
        self.path.write_text("%d %s" % (self.proc.pid, self.command))
        return self.proc.pid

    def __exit__(self, *exc):
        self.proc.kill()
        self.proc.wait()
        if self.path.exists():
            self.path.unlink()


def dead_pid():
    p = subprocess.Popen(["true"])
    p.wait()
    return p.pid


def stage_kinds():
    """Every stage a card can have: the ones Flow runs, the ones its status lists, and one nobody has written yet."""
    listed = ["plan", "plan-review", "approve", "discuss", "walk", "ui", "triage", "finish", "pr", "stack-init",
              "address", "address-findings"]
    return sorted(set(flow.RUN_STAGES) | set(flow.STAGE_SPECS) | set(listed)) + ["a-stage-added-later"]


def every_stage_test():
    print("== every stage saved as running with no live process shows as stopped; a live one still shows running")
    names = stage_kinds()
    check({"implement", "gate", "autofix", "test", "finish", "ui", "stack-init"} <= set(names) and len(names) > 12,
          "the stages checked are every kind Flow has (%d)" % len(names))
    gone = dead_pid()
    for name in names:
        # Saved by an earlier Flow (no runner named), and by this one (its runner's process gone).
        for how, st in (("with no runner named", {"status": "running", "started": STARTED}),
                        ("whose runner is gone", {"status": "running", "started": STARTED,
                                                  "runner": {"pid": gone, "command": "run"}})):
            folder = card({name: st})
            shown = flow.shown_status(flow.Task.at(folder), name)
            check(shown == "stopped", "%s saved as running %s, nothing running on the card: stopped (%s)"
                  % (name, how, shown))
            # Only a chat's turn on the card: it runs no stage.
            with held(folder, "discuss", lock="discuss"):
                shown = flow.shown_status(flow.Task.at(folder), name)
            check(shown == "stopped", "%s %s, only a chat on the card: stopped (%s)" % (name, how, shown))
        folder = card({name: {"status": "running", "started": STARTED}})
        with held(folder, "run") as pid:
            legacy = flow.shown_status(flow.Task.at(folder), name)
            state = json.loads((folder / "state.json").read_text())
            state["stages"][name]["runner"] = {"pid": pid, "command": "run"}
            (folder / "state.json").write_text(json.dumps(state))
            mine = flow.shown_status(flow.Task.at(folder), name)
            # Another command is alive on the card, but the one that held this stage is gone.
            state["stages"][name]["runner"] = {"pid": gone, "command": "run"}
            (folder / "state.json").write_text(json.dumps(state))
            other = flow.shown_status(flow.Task.at(folder), name)
        check(legacy == "running" and mine == "running",
              "%s while a command runs on the card, and while its own runner does: running (%s, %s)" % (name, legacy, mine))
        check(other == "stopped", "%s whose runner is gone while another command runs: stopped (%s)" % (name, other))
    # A stage that is not running is as it was.
    folder = card({"test": {"status": "failed", "started": STARTED}, "implement": {"status": "pending"}})
    t = flow.Task.at(folder)
    check(flow.shown_status(t, "test") == "failed" and flow.shown_status(t, "implement") == "pending",
          "a stage that is not saved as running keeps its status")


def ended_meanwhile_test():
    print("== a run that ended between the read of the state and the look at who runs is not called stopped")
    folder = card({"test": {"status": "running", "started": STARTED, "runner": {"pid": dead_pid(), "command": "test"}}})
    t = flow.Task.at(folder)
    state = json.loads((folder / "state.json").read_text())
    state["stages"]["test"].update(status="done", finished="2026-01-05T09:20:00")
    (folder / "state.json").write_text(json.dumps(state))
    check(not flow.stage_stopped(t, "test") and flow.shown_status(t, "test") == "running",
          "the state on disk says the pass ended: this read shows what it read, the next one the result")
    state["stages"]["test"].update(status="running", started="2026-01-05T10:00:00")
    (folder / "state.json").write_text(json.dumps(state))
    check(not flow.stage_stopped(t, "test"), "a new pass started meanwhile: not stopped either")


def runner_named_test():
    print("== the process that sets a stage running is named on it, and only that one")
    folder = card({"implement": {"status": "done"}})
    real, flow.emit = flow.emit, lambda *a, **k: None
    try:
        t = flow.Task.at(folder)
        t.stage("test").update({"status": "running", "started": "2026-01-05T09:30:00"})
        t.save()
        saved = json.loads((folder / "state.json").read_text())["stages"]["test"]
        check((saved.get("runner") or {}).get("pid") == os.getpid() and saved["runner"].get("command"),
              "a stage set running is saved with the process that runs it (%r)" % saved.get("runner"))
        check(flow.shown_status(flow.Task.at(folder), "test") == "running", "its own process reads it as running")
        # Another process changes something else on the running stage (a queued retest): the runner stays.
        state = json.loads((folder / "state.json").read_text())
        state["stages"]["test"]["runner"] = {"pid": 1, "command": "test"}
        (folder / "state.json").write_text(json.dumps(state))
        other = flow.Task.at(folder)
        other.stage("test")["retest_queue"] = {"all": True}
        other.save()
        saved = json.loads((folder / "state.json").read_text())["stages"]["test"]
        check(saved["runner"] == {"pid": 1, "command": "test"} and saved["retest_queue"] == {"all": True},
              "a save that does not start the stage leaves its runner (%r)" % saved.get("runner"))
        # Started again after it was left running: the new run's process takes it.
        again = flow.Task.at(folder)
        again.stage("test").update({"status": "running", "started": "2026-01-05T11:00:00"})
        again.save()
        saved = json.loads((folder / "state.json").read_text())["stages"]["test"]
        check(saved["runner"]["pid"] == os.getpid(), "a stage started again is the new run's")
    finally:
        flow.emit = real


def status_test():
    print("== the card's status: a test pass killed part-way is stopped, with the way to start it again")
    stages = {"implement": {"status": "done", "started": STARTED},
              "test": {"status": "running", "started": STARTED, "session_id": "s-1"}}
    folder = card(stages)
    with held(folder, "chat", lock="chat"):
        t = flow.Task.at(folder)
        view = flow.test_view(t)
        out = {"stages": [{"name": n, "status": flow.shown_status(t, n)} for n in stages],
               "running": flow.task_locks(t), "working": None}
        stopped = flow.stopped_view(t, out)
        out["next"] = {"action": "run", "why": "", "stopped": stopped}
        state = flow.next_state(t, out)
    check(view["status"] == "stopped" and view["running"] is None,
          "the test's status is stopped and nothing is said to be running (%s, %r)" % (view["status"], view["running"]))
    check(stopped == {"command": "test", "why": "interrupted", "error": None, "action": "test"} and state == "stopped",
          "the card says the test pass was interrupted and offers to start it again (%r, %s)" % (stopped, state))
    with held(folder, "test") as pid:
        state_ = json.loads((folder / "state.json").read_text())
        state_["stages"]["test"]["runner"] = {"pid": pid, "command": "test"}
        (folder / "state.json").write_text(json.dumps(state_))
        t = flow.Task.at(folder)
        view = flow.test_view(t)
        out = {"stages": [{"name": n, "status": flow.shown_status(t, n)} for n in stages],
               "running": flow.task_locks(t), "working": None}
        stopped = flow.stopped_view(t, out)
    check(view["status"] == "running" and view["running"] is not None and stopped is None,
          "a pass that really runs is running, with what it runs, and nothing stopped (%s)" % view["status"])
    # A build's stage a run was on, saved by an earlier Flow: started again with the build.
    folder = card({"implement": {"status": "running", "started": STARTED}})
    t = flow.Task.at(folder)
    out = {"stages": [{"name": "implement", "status": flow.shown_status(t, "implement")}], "running": [], "working": None}
    check(flow.stopped_view(t, out) == {"command": "run", "why": "interrupted", "error": None, "action": "run"},
          "a build left running by a process that is gone is interrupted, and Start again runs it")
    # Run their code is one pass under its own name, though the command is the review's: named so on the stage it
    # starts, and started again as that pass, never as a whole review.
    folder = card({"reviews": {"status": "done"}}, kind="review")

    class Named:
        progress = type("P", (), {"command": "run-code"})()

        def poke(self):
            pass
    real_emit, real_progress = flow.emit, flow.PROGRESS
    flow.emit, flow.PROGRESS = (lambda *a, **k: None), Named()
    try:
        t = flow.Task.at(folder)
        t.stage("test").update({"status": "running", "started": "2026-01-05T09:30:00"})
        t.save()
    finally:
        flow.emit, flow.PROGRESS = real_emit, real_progress
    state_ = json.loads((folder / "state.json").read_text())
    named = dict(state_["stages"]["test"]["runner"])
    state_["stages"]["test"]["runner"]["pid"] = dead_pid()
    (folder / "state.json").write_text(json.dumps(state_))
    t = flow.Task.at(folder)
    out = {"stages": [{"name": "test", "status": flow.shown_status(t, "test")}], "running": [], "working": None}
    by_stage = flow.stopped_view(t, out)
    by_progress = flow.stopped_view(t, dict(out, working={"state": "stopped", "command": "run-code"}))
    want = {"command": "run-code", "why": "interrupted", "error": None, "action": "run-code"}
    check(named.get("command") == "run-code" and by_stage == want and by_progress == want,
          "Run their code killed part-way is started again as that one pass, by its stage or by its progress "
          "(%r, %r, %r)" % (named, by_stage, by_progress))


def other_records_test():
    print("== the plan's revision and the update from the base branch go by the same rule")
    folder = card({})
    t = flow.Task.at(folder)
    check(not flow.run_live(t, {"status": "running"}, ("revise-plan",)), "no process revising: not live")
    with held(folder, "revise-plan", lock="revise-plan"):
        check(flow.run_live(flow.Task.at(folder), {"status": "running"}, ("revise-plan",)), "revising: live")
        check(not flow.run_live(flow.Task.at(folder), {"state": "running"}, ("update-base",)),
              "another command's process does not hold an update")


try:
    for test in (every_stage_test, ended_meanwhile_test, runner_named_test, status_test, other_records_test):
        test()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
