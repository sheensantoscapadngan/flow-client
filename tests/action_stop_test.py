#!/usr/bin/python3
"""Tests the API's Stop of a card's running command (POST /api/tasks/<id>/actions/stop, lib/flowapi.py): it answers
once the command has gone, and says what happened. python3 tests/action_stop_test.py

The "command" holding the card is a small Python process that writes the card's .lock as flow does; one of them
ignores SIGINT, as a command under a `flow home` started with nohup does (proof run, F24).
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


WORK = Path(tempfile.mkdtemp(prefix="flow-stop-tests-"))
api = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "token", "test")


def card(name):
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": "build", "stages": {}}))
    return d


def holder(d, ignore_int=False):
    """A process holding the card's lock, as `flow run` would, in a session of its own."""
    code = ("import signal, time\n" + ("signal.signal(signal.SIGINT, signal.SIG_IGN)\n" if ignore_int else "")
            + "time.sleep(120)\n")
    proc = subprocess.Popen([sys.executable, "-c", code], start_new_session=True)
    # Reaped as flow home reaps the commands it starts, so a process that has exited is gone.
    threading.Thread(target=proc.wait, daemon=True).start()
    (d / ".lock").write_text("%d run\n" % proc.pid)
    time.sleep(0.3)
    return proc


def gone(proc, wait=5):
    deadline = time.time() + wait
    while proc.poll() is None and time.time() < deadline:
        time.sleep(0.05)
    return proc.poll() is not None


try:
    d = card("idle")
    check(api.stop("idle") == {"stopped": [], "result": "not running"}, "Stop with nothing running says so")

    d = card("polite")
    p = holder(d)
    out = api.stop("polite")
    check(out == {"stopped": ["run"], "result": "stopped"} and gone(p, 1), "Ctrl+C stops a command that takes it")

    d = card("nohup")
    p = holder(d, ignore_int=True)
    began = time.time()
    out = api.stop("nohup", wait=1.0)
    check(out["result"] == "stopped" and gone(p, 1) and time.time() - began < 5,
          "a command that ignores Ctrl+C gets SIGTERM, and is gone before Stop answers")

    d = card("stubborn")
    code = "import signal, time\nfor s in (signal.SIGINT, signal.SIGTERM): signal.signal(s, signal.SIG_IGN)\ntime.sleep(120)\n"
    p = subprocess.Popen([sys.executable, "-c", code], start_new_session=True)
    (d / ".lock").write_text("%d run\n" % p.pid)
    time.sleep(0.3)
    try:
        api.stop("stubborn", wait=0.5)
        check(False, "a command that outlives Stop is an error")
    except flowapi.ApiError as e:
        check(e.code == 500 and "did not stop" in str(e), "a command that outlives Stop is an error, never stopped")
    p.kill()
    p.wait()
finally:
    import shutil
    shutil.rmtree(str(WORK), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
