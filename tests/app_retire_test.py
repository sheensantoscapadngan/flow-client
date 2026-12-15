#!/usr/bin/python3
"""Tests that `flow home` stops a card's app once the card is done with it (lib/flowapi.py Api.retire_app):
python3 tests/app_retire_test.py

A build card's app stops when the card finishes (its PR is open), a review's when the review is done (its comments
are posted), and any card's when a worktree it ran from is removed; each once, so an app started again afterwards
keeps running. `flow stack` is tests/fake_stack.py (FLOW_STACK_BIN), which serves a real little web app per slot,
as in preview_test.py. Task folders are written by hand. HOME is a throwaway folder from the first line on.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-retire-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_STACK_BIN", "FLOW_CONFIG_DIR", "GIT_DIR", "GIT_WORK_TREE"):
    os.environ.pop(var, None)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import shutil  # noqa: E402
import socket  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def free_base(count=4):
    """At random, not bind(0): macOS hands those out in sequence, so runs going at once would overlap."""
    import random
    for _ in range(200):
        base = random.randrange(20000, 60000)
        if all(free(base + i) for i in range(1, count + 1)):
            return base
    raise SystemExit("no free ports")


def free(port):
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


STACK = TMP / "stack"
STACK.mkdir()
(STACK / "delay").write_text("0.05")
BIN = TMP / "bin"
BIN.mkdir()
(BIN / "flow-stack").write_text('#!/bin/sh\nexec %s %s "$@"\n' % (sys.executable, ROOT / "tests" / "fake_stack.py"))
os.chmod(str(BIN / "flow-stack"), 0o755)
os.environ.update(FLOW_STACK_BIN=str(BIN / "flow-stack"), FAKE_STACK_DIR=str(STACK), FAKE_STACK_PORT=str(free_base()))
WORK = TMP / "work"
WORK.mkdir()


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


def task(name, kind="build"):
    """A card whose worktree is a real `git worktree` of its own main checkout."""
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
    (d / "state.json").write_text(json.dumps({"kind": kind, "worktree": str(wt), "branch": name, "stages": {},
                                              "request": "Change %s" % name}))
    return d, main, wt


API = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "token", "test")


def start(d):
    lines = list(API.apps().act(d, "start", {}))
    return lines[-1] if lines else {}


def state(d):
    API.apps().preview.forget()
    return API.apps().state(d)["state"]


def item(d, kind, phase):
    return {"name": d.name, "kind": kind, "phase": phase, "slot": API.apps().state(d)}


def settle(d):
    for _ in range(200):
        if d.name not in API._retiring:
            return
        time.sleep(0.05)


def retire(d, kind, phase):
    API.apps().preview.forget()
    API.retire_app(d, item(d, kind, phase))
    settle(d)


def finished_test():
    print("== a build card's app stops when the card finishes, once")
    d, main, wt = task("FIN-1")
    check(start(d).get("code") == 0 and state(d) == "running", "the card's app runs")
    retire(d, "build", "ready_to_test")
    check(state(d) == "running", "a card still in progress keeps its app")
    retire(d, "build", "finished")
    check(state(d) == "stopped", "a finished card's app stops")
    check(json.loads((d / flowapi.APP_DONE).read_text())["stopped"] == ["finished"],
          "and the card remembers why")
    again = list(API.apps().act(d, "start", {}))
    check(again[-1].get("code") == 0 and not any("from the baseline" in (l.get("text") or "") for l in again),
          "the stop kept the slot's data, as `flow stack down` does: starting again does not restore the baseline")
    retire(d, "build", "finished")
    check(state(d) == "running", "an app started again after the card finished keeps running")
    API.apps().act(d, "stop", {})


def review_test():
    print("== a review's app stops when the review is done")
    d, main, wt = task("REV-1", kind="review")
    start(d)
    retire(d, "review", "ready_to_read")
    check(state(d) == "running", "a review being read keeps its app")
    retire(d, "review", "waiting_on_author")
    check(state(d) == "stopped", "a review whose comments are posted stops its app")


def worktree_gone_test():
    print("== a card's app stops when its worktree is removed")
    d, main, wt = task("GONE-1")
    other, _, _ = task("KEEP-1")
    start(d)
    start(other)
    retire(d, "build", "building")
    retire(other, "build", "building")
    known = json.loads((d / flowapi.APP_DONE).read_text())["worktrees"]
    check(known == {str(wt): str(main)}, "while the app runs, the card remembers its worktree's main checkout")
    rows = json.loads((STACK / "slots.json").read_text())
    slot = next(n for n, r in rows.items() if r["worktree"] == str(wt))
    shutil.rmtree(str(wt))
    retire(d, "build", None)
    rows = json.loads((STACK / "slots.json").read_text())
    alive = subprocess.run(["kill", "-0", str(rows[slot]["pid"])], capture_output=True).returncode == 0
    check(not alive, "the slot of a removed worktree is stopped")
    check(json.loads((d / flowapi.APP_DONE).read_text())["worktrees"] == {}, "and forgotten")
    check(state(other) == "running", "another card's app keeps running")
    API.apps().act(other, "stop", {})


def queue_test():
    print("== a queued card gets the room an automatic stop frees")
    import flowmachines
    checks = []
    API.queue_check = lambda: checks.append(time.time()) or {"started": [], "waiting": 1}
    try:
        d, main, wt = task("QUEUE-1")
        start(d)
        retire(d, "build", "finished")
        check(state(d) == "stopped" and checks == [], "with no card waiting, a stop looks at no queue")
        flowmachines.Queue(WORK / ".card-queue.json").add({"repo": str(main)}, [str(main)], "every slot is in use")
        start(d)
        (d / flowapi.APP_DONE).unlink()
        retire(d, "build", "finished")
        for _ in range(100):
            if checks:
                break
            time.sleep(0.05)
        check(state(d) == "stopped" and len(checks) == 1, "with a card waiting, the stop runs the queue check")
    finally:
        del API.queue_check


def broken_card_test():
    print("== a card whose state cannot be read is left alone")
    d = WORK / "BROKEN-1"
    d.mkdir()
    (d / "state.json").write_text('["not a task"]')
    API.retire_app(d, {"name": d.name, "kind": "build", "phase": "finished", "slot": {"state": "running"}})
    check(not (d / flowapi.APP_DONE).exists(), "nothing is stopped or written for it")


try:
    for t in (finished_test, review_test, worktree_gone_test, queue_test, broken_card_test):
        t()
finally:
    rows = {}
    try:
        rows = json.loads((STACK / "slots.json").read_text())
    except (OSError, ValueError):
        pass
    for r in rows.values():
        try:
            os.killpg(r["pid"], 15)
        except (OSError, KeyError, TypeError):
            pass
    shutil.rmtree(str(TMP), ignore_errors=True)

print()
print("ALL PASSED" if not failures else "%d FAILED" % len(failures))
sys.exit(1 if failures else 0)
