#!/usr/bin/python3
"""Tests lib/flowpreview.py (a task's app for the desktop app's browser pane): python3 tests/preview_test.py

HOME is a throwaway folder from the first line on. `flow stack` is tests/fake_stack.py (FLOW_STACK_BIN), which serves
a real little web app per slot on loopback ports of its own, so start, stop, restart, a failed start, a repository
without a stack, and every slot in use all run for real without Docker. Task folders are written by hand: a
state.json naming a git worktree, as flow writes them.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-preview-tests-")))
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
import threading  # noqa: E402
import time  # noqa: E402
import urllib.request  # noqa: E402

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = Path(HERE).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowpreview  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def free_base(count=4):
    """A port base with `count` free ports above it, picked at random: macOS hands out bind(0) ports in sequence, so
    test runs going at once (the parallel pool) would pick overlapping bases and serve each other's slots."""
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
BIN = TMP / "bin"
BIN.mkdir()
(BIN / "flow-stack").write_text('#!/bin/sh\nexec %s %s "$@"\n' % (sys.executable, ROOT / "tests" / "fake_stack.py"))
os.chmod(str(BIN / "flow-stack"), 0o755)
os.environ.update(FLOW_STACK_BIN=str(BIN / "flow-stack"), FAKE_STACK_DIR=str(STACK), FAKE_STACK_PORT=str(free_base()))
STACK.mkdir()
(STACK / "delay").write_text("0.05")
WORK = TMP / "work"
WORK.mkdir()


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


def worktree(name):
    wt = TMP / "repos" / name
    wt.mkdir(parents=True)
    git("init", "-q", "-b", name, cwd=wt)
    (wt / "calc.js").write_text("a\n")
    git("add", ".", cwd=wt)
    git("commit", "-qm", "init", cwd=wt)
    return wt


def task(name, kind="build", request=None, linked=()):
    wt = worktree(name)
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": kind, "worktree": str(wt), "branch": name, "stages": {},
                                              "request": request or "Change %s" % name,
                                              "linked": [{"name": "x", "worktree": str(l)} for l in linked]}))
    return d, wt


def flag(name, value=None):
    p = STACK / name
    if value is None:
        if p.exists():
            p.unlink()
    else:
        p.write_text(value)


def drain(lines):
    return list(lines)


def events(d, kind="slot"):
    p = d / "events.jsonl"
    return [json.loads(l) for l in p.read_text().splitlines() if l.strip()] if p.exists() else []


def answers(url):
    try:
        with urllib.request.urlopen(url, timeout=3) as r:
            return r.status, r.read().decode()
    except Exception as e:
        return None, str(e)


def stack_calls():
    p = STACK / "calls.log"
    calls = [json.loads(l)["argv"] for l in p.read_text().splitlines()] if p.exists() else []
    return [c for c in calls if c[:1] != ["ls"]]


# How long a slot's app may take to answer, and a start to finish: generous, since each wait polls and returns as soon
# as it is met, and a loaded Mac (the parallel pool) can take seconds where an idle one takes a fraction of one.
WAIT = 60
P = flowpreview.Preview([sys.executable, str(ROOT / "bin" / "flow")], WORK, env=lambda: dict(os.environ),
                        health_wait=WAIT)


def start_stop_test():
    print("== start, stop, restart")
    d, wt = task("alpha", request="Let people export members")
    s = P.state(d)
    check(s["state"] == "none" and s["url"] is None and s["stack"] == "acme" and s["holders"] == [],
          "a task that never ran its app is none, with the stack's name")
    n = len(events(d))
    P.state(d)
    check(len(events(d)) == n and events(d)[-1]["type"] == "slot" and events(d)[-1]["state"] == "none",
          "the state goes to events.jsonl once, not on every read")
    lines = drain(P.act(d, "start", {}))
    steps = [l["step"] for l in lines if l.get("event") == "step"]
    end = lines[-1]
    check(lines[0]["event"] == "slot" and lines[0]["slot"]["state"] == "starting",
          "the stream opens with the starting state")
    check(steps == ["restoring", "starting", "waiting"], "steps stream in order: %s" % steps)
    check(any(l.get("event") == "output" and "starting the app" in l["text"] for l in lines),
          "flow stack's own lines come through as output")
    check(end["event"] == "exit" and end["code"] == 0 and end["error"] is None and end["slot"]["state"] == "running"
          and end["slot"]["url"].startswith("http://slot1.localhost:") and end["slot"]["slot"] == 1,
          "it ends running, with the slot's URL")
    check(end["log"].startswith("logs/app-slot-start-") and (d / end["log"]).is_file(),
          "the start's log is kept in the task folder")
    progress = [l for l in lines if l.get("event") == "progress"]
    check(progress and all(p["command"] == "app" and p["of"] == 4 for p in progress)
          and [p["step"] for p in progress] == sorted(p["step"] for p in progress)
          and {p["phase"] for p in progress} >= {"restoring", "starting", "waiting"} and progress[-1]["state"] == "done"
          and lines.index(progress[-1]) < len(lines) - 1,
          "the start streams the progress lines every long command does, step by step, ending done before its exit")
    kept = json.loads((d / "progress.json").read_text())
    check(kept["command"] == "app" and kept["state"] == "done" and len(kept["took"]) == 4,
          "the card's progress.json has the start too, with how long each step took")
    code, body = answers(end["slot"]["api"])
    check(code == 200 and "alpha" in body, "the slot answers with the worktree's app")
    s = P.state(d)
    check(s["state"] == "running" and s["changed"] is False and s["reloads"] is True, "state says running")
    seen = [e["state"] for e in events(d)]
    check(seen[-2:] == ["starting", "running"] or ("starting" in seen and seen[-1] == "running"),
          "events record starting, then running: %s" % seen)
    check([e["step"] for e in events(d) if e.get("state") == "starting"][-3:] == ["restoring", "starting", "waiting"],
          "each step is an event too")
    lines = drain(P.act(d, "stop", {}))
    check(lines[-1]["code"] == 0 and lines[-1]["slot"]["state"] == "stopped" and P.state(d)["state"] == "stopped",
          "stop leaves it stopped")
    check(answers(end["slot"]["api"])[0] is None, "the stopped slot no longer answers")
    drain(P.act(d, "start", {}))
    check(stack_calls()[-1][:2] == ["up", "--keep-data"], "starting again keeps the slot's data (and sign-ins)")
    drain(P.act(d, "stop", {}))
    flag("build-about", "4")
    lines = drain(P.act(d, "start", {}))
    flag("build-about")
    built = [l for l in lines if l.get("event") == "progress" and l["phase"] == "building"]
    check(built and built[-1]["estimate_s"] == 240,
          "a build that says how long it should take sets the building step's estimate (about 4 min)")
    lines = drain(P.act(d, "restart", {}))
    check([l["step"] for l in lines if l.get("event") == "step"] == ["starting", "waiting"]
          and lines[-1]["slot"]["state"] == "running" and stack_calls()[-1] == ["restart"],
          "restart runs flow stack restart and waits for the app")
    drain(P.act(d, "start", {"reset": True}))
    check(stack_calls()[-1] == ["up"], "start with reset asks for fresh data")
    drain(P.act(d, "stop", {}))


def web_apps_test():
    print("== several web apps in one slot: a tab each")
    import flowmulti
    flag("web_apps", "vote,result")
    try:
        d, wt = task("webapps", request="Show the results live")
        drain(P.act(d, "start", {}))
        s = P.state(d)
        check([a["name"] for a in s.get("web_apps") or []] == ["vote", "result"],
              "a running slot carries its profile's web apps from flow stack ls")
        g = flowmulti.Group(P).state(d)
        tabs = [(a["repo"], a.get("label"), a.get("of"), a["role"], a["url"]) for a in g["apps"]]
        main = s["url"]
        check(tabs == [(tabs[0][0], "vote", None, "app", main),
                       ("%s/result" % tabs[0][0], "result", tabs[0][0], "app", main.replace("//", "//result.", 1))],
              "the group's apps are a tab per web app: the main one is the repository's, named after the app")
        check(flowmulti.test_lines(g["apps"]) == [], "a repository's other web apps are not repositories to the test pass")
        drain(P.act(d, "stop", {}))
    finally:
        flag("web_apps")


def pages_test():
    print("== the running slot's pages beyond the app: the pane's named tabs")
    import flowmulti
    pages = [{"id": "mail", "name": "Mail inbox", "kind": "mail", "url": "http://mail.localhost:841{slot}", "count": 2},
             {"id": "database-admin", "name": "Database admin", "kind": "tool",
              "url": "http://database-admin.localhost:843{slot}"}]
    flag("pages", json.dumps(pages))
    try:
        d, wt = task("pages")
        check("pages" not in P.state(d), "a slot that is not running has no pages")
        drain(P.act(d, "start", {}))
        s = P.state(d)
        n = str(s["slot"])
        check(s["state"] == "running" and s.get("pages") == json.loads(json.dumps(pages).replace("{slot}", n)),
              "a running slot carries its pages from flow stack ls, as they are")
        check(flowmulti.Group(P).state(d).get("pages") == s["pages"],
              "a card of one repository gives them unchanged, without a repo")
        drain(P.act(d, "stop", {}))
        check("pages" not in P.state(d), "and loses them when it stops")
    finally:
        flag("pages")


def home_test():
    print("== an app with nothing at /: the pane opens its home page")
    import flowmulti
    flag("home", "/articles")
    flag("web_apps", "api,docs")
    try:
        d, wt = task("home")
        drain(P.act(d, "start", {}))
        s = P.state(d)
        check(s["home"] == s["url"] + "/articles", "a running slot carries its profile's home page from flow stack ls")
        g = flowmulti.Group(P).state(d)
        check(g["apps"][0]["home"] == s["home"] and g["apps"][1]["home"] is None,
              "the repository's tab opens the home page; another web app's tab opens that app's own root")
        drain(P.act(d, "stop", {}))
    finally:
        flag("home")
        flag("web_apps")


def kind_test():
    print("== what the software is: Try it opens what fits it")
    d, wt = task("kinds")
    drain(P.act(d, "start", {}))
    s = P.state(d)
    check(s.get("kind") == "web" and s.get("try_commands") == [],
          "a stack whose profile names no kind (every profile from before it) is a web app")
    flag("kind", "cli")
    try:
        P.forget()
        s = P.state(d)
        check(s.get("kind") == "cli" and s.get("try_commands") == ["acme --help", "acme list"],
              "a CLI's slot says so, with the commands worth trying it with")
    finally:
        flag("kind")
        P.forget()
        drain(P.act(d, "stop", {}))


def concurrency_test():
    print("== one action at a time, and it outlives the app")
    d, wt = task("beta")
    flag("delay", "0.6")
    lines = P.act(d, "start", {})
    first = next(lines)
    try:
        P.act(d, "start", {})
        refused = None
    except flowpreview.PreviewError as e:
        refused = e
    check(first["slot"]["state"] == "starting" and refused is not None and refused.code == 409,
          "a second start while one runs is refused (409)")
    s = P.state(d)
    check(s["state"] == "starting", "the state says starting while it runs")
    del lines  # the app went away mid-start
    deadline = time.time() + WAIT
    while P.state(d)["state"] != "running" and time.time() < deadline:
        time.sleep(0.1)
    check(P.state(d)["state"] == "running", "the start finishes after the app stops listening")
    flag("delay", "0.05")
    drain(P.act(d, "stop", {}))
    try:
        P.act(d, "dance", {})
        bad = None
    except flowpreview.PreviewError as e:
        bad = e
    check(bad is not None and bad.code == 400, "an unknown action is refused")


def failed_test():
    print("== a start that fails")
    d, wt = task("gamma")
    flag("fail", "the app's container exited (code 3)")
    lines = drain(P.act(d, "start", {}))
    end = lines[-1]
    check(end["code"] == 1 and end["error"] == "It stopped while it was starting."
          and end["slot"]["state"] == "failed" and end["slot"]["error"] == end["error"],
          "it fails with flow stack's reason in one plain line, the exit code left to the log")
    check([l for l in lines if l.get("event") == "progress"][-1]["state"] == "failed",
          "its progress ends failed")
    s = P.state(d)
    log = P.log_text(d)
    check(s["state"] == "failed" and s["log"] == end["log"] and "something broke" in log["text"]
          and log["log"] == end["log"], "the state keeps the reason, and Show log has the whole output")
    drain(P.act(d, "stop", {}))
    s, log = P.state(d), P.log_text(d)
    check(s["state"] == "failed" and s["log"] == end["log"] and log["log"] == end["log"]
          and "something broke" in log["text"], "after a Stop, Show log is still the failed start's own log")
    flag("fail")
    lines = drain(P.act(d, "start", {}))
    check(lines[-1]["code"] == 0 and P.state(d)["state"] == "running" and P.state(d)["error"] is None,
          "Retry works and clears the reason")
    drain(P.act(d, "stop", {}))
    check(flowpreview.reason("Cannot connect to the Docker daemon at unix:///x. Is the docker daemon running?")
          == "Docker isn't running. Start Docker, then try again.", "Docker being off reads plainly")
    check(flowpreview.reason("", 2) == "Starting it stopped without saying why.", "no output still gives a reason")
    check(flowpreview.reason("flow stack: slot 1 started, but the app is not ready: /api/health answers 502, not 200.\n"
                             "Read why with `flow stack logs backend`.\nbackend is missing @acme/widgets, even after its "
                             "image was built again from this worktree. Its log says: Error: Cannot find module "
                             "'@acme/widgets'", 1) == "Backend can't find @acme/widgets, even after a rebuild.",
          "a service that stopped on a missing module says which, not only where to read the logs")


def failed_over_test():
    print("== a failed start is said until the app has come up since, by any route")
    stack = lambda wt, *args: subprocess.run([os.environ["FLOW_STACK_BIN"]] + list(args), cwd=str(wt),  # noqa: E731
                                             capture_output=True, text=True)
    record = lambda d: json.loads((d / flowpreview.RECORD).read_text())  # noqa: E731
    d, wt = task("gamma-since")
    flag("fail", "the app's container exited (code 3)")
    end = drain(P.act(d, "start", {}))[-1]
    flag("fail")
    drain(P.act(d, "stop", {}))
    check(P.state(d)["state"] == "failed" and P.state(d)["log"] == end["log"],
          "the pane's start failed, and says so, after a Stop too")
    # The same app started another way (a test pass, a build, `flow stack up` in a terminal), then stopped.
    up = stack(wt, "up", "--keep-data")
    P.forget()
    check(up.returncode == 0 and P.state(d)["state"] == "running", "started another way, it runs")
    stack(wt, "down")
    P.forget()
    kept = record(d)
    s, log = P.state(d), P.log_text(d)
    check(s["state"] == "stopped" and s["error"] is None,
          "once it has started since and stopped again, it is stopped, not failed for the old reason (%s: %s)"
          % (s["state"], s["error"]))
    check(s["log"] != end["log"] and log["log"] == s["log"], "and Show log is no longer the failed attempt's")
    now = record(d)
    check(now.get("error") == kept.get("error") and now.get("error_log") == kept.get("error_log"),
          "reading it decides that from what is recorded, and leaves the stored record to the next start")
    P.forget()
    check(P.state(d)["state"] == "stopped", "and it stays so on every later read")
    # A start that fails after that is said again: the app coming up before a failure says nothing about it.
    flag("fail", "the app's container exited (code 3)")
    end = drain(P.act(d, "start", {}))[-1]
    flag("fail")
    P.forget()
    check(end["slot"]["state"] == "failed" and P.state(d)["state"] == "failed",
          "a start that fails after it came up is said, as before")
    drain(P.act(d, "start", {}))
    check(P.state(d)["state"] == "running" and record(d).get("error") is None,
          "and the pane's own next start clears it")
    drain(P.act(d, "stop", {}))
    # It came up for flow stack, then never answered the pane: that it came up is from before the failure.
    quiet = flowpreview.Preview([sys.executable, str(ROOT / "bin" / "flow")], WORK, env=lambda: dict(os.environ),
                                health_wait=0)
    quiet.answers = lambda url, stop=lambda: False: False
    d, wt = task("gamma-quiet")
    end = drain(quiet.act(d, "start", {}))[-1]
    stack(wt, "down")
    quiet.forget()
    s = quiet.state(d)
    check(end["error"] == "It started but isn't answering." and s["state"] == "failed" and s["error"] == end["error"],
          "an app that came up and then never answered is still said once it stops: nothing started it since (%s)"
          % s["state"])


def stop_test():
    print("== Stop says what it did")
    d, wt = task("stopper")
    before = len(stack_calls())
    end = drain(P.act(d, "stop", {}))[-1]
    check(end["result"] == "not running" and end["code"] == 0 and end["error"] is None
          and not any(c[:1] == ["down"] for c in stack_calls()[before:]),
          "Stop with nothing running says so, and runs nothing")
    drain(P.act(d, "start", {}))
    end = drain(P.act(d, "stop", {}))[-1]
    check(end["result"] == "stopped" and end["error"] is None and end["slot"]["state"] in ("stopped", "none"),
          "Stop of a running app says it stopped, and it has")
    end = drain(P.act(d, "stop", {}))[-1]
    check(end["result"] == "not running", "Stop again: it was not running")
    drain(P.act(d, "start", {}))
    flag("down-fail", "the slot's containers would not stop")
    end = drain(P.act(d, "stop", {}))[-1]
    check(end["result"] == "error" and end["error"] == "The slot's containers would not stop" and end["code"] == 1,
          "a Stop that fails says why, not that it stopped")
    flag("down-fail")
    drain(P.act(d, "stop", {}))

    # Stop while the app is starting: the start ends, without an error, and the slot goes down.
    flag("delay", "2")
    started = []
    t = threading.Thread(target=lambda: [started.append(l) for l in P.act(d, "start", {"reset": True})])
    t.start()
    deadline = time.time() + 20
    while time.time() < deadline and not any(l.get("event") == "step" for l in list(started)):
        time.sleep(0.05)
    while time.time() < deadline and P.state(d)["state"] != "starting":
        time.sleep(0.05)
    began = time.time()
    end = drain(P.act(d, "stop", {}))[-1]
    t.join(30)
    flag("delay", "0.05")
    check(end["result"] == "stopped" and end["error"] is None and time.time() - began < 15,
          "Stop during a start stops it (%.1fs): %s" % (time.time() - began, end.get("error")))
    check(started and started[-1]["event"] == "exit" and started[-1]["stopped"] is True
          and started[-1]["error"] is None, "the start's own stream ends stopped, not failed")
    check(P.state(d)["state"] in ("stopped", "none"), "and the app is not running: %s" % P.state(d)["state"])


def no_setup_test():
    print("== no stack profile")
    d, wt = task("delta")
    flag("no-setup", "")
    s = P.state(d)
    check(s["state"] == "no_setup" and s["error"] is None, "a repository without a stack profile is no_setup")
    lines = drain(P.act(d, "start", {}))
    check(lines[-1]["code"] == 1 and "no stack profile" in lines[-1]["error"] and lines[-1]["slot"]["state"] == "no_setup",
          "Start app says what is missing")
    flag("no-setup")
    # A change to a repository without an app runs the server repository it spans.
    server = worktree("delta-server")
    d2, wt2 = task("delta-cli", linked=[server])
    (wt2 / ".fake-no-stack").write_text("")
    end = drain(P.act(d2, "start", {}))[-1]
    rows = json.loads((STACK / "slots.json").read_text())
    check(end["slot"]["state"] == "running" and any(r["worktree"] == str(server) for r in rows.values()),
          "a task without a stack runs its linked worktree's app")
    drain(P.act(d2, "stop", {}))


def busy_test():
    print("== every slot in use")
    flag("slots", "2")
    a, _ = task("one", request="Holder one")
    b, _ = task("two", kind="review", request=None)
    st = json.loads((b / "state.json").read_text())
    st["review"] = {"pr": {"title": "Fix the login"}}
    st.pop("request")
    (b / "state.json").write_text(json.dumps(st))
    me, _ = task("three")
    for d in (a, b):
        P.forget()
        drain(P.act(d, "start", {}))
    P.forget()
    s = P.state(me)
    holders = {h["slot"]: h for h in s["holders"]}
    check(s["state"] == "busy" and len(s["holders"]) == 2, "with every slot running for others it is busy")
    check(holders[1]["task"] == "one" and holders[1]["title"] == "Holder one" and holders[2]["task"] == "two"
          and holders[2]["title"] == "Fix the login" and holders[2]["kind"] == "review",
          "holders name each slot's card")
    end = drain(P.act(me, "start", {}))[-1]
    check(end["code"] != 0 and end["error"] is None and end["slot"]["state"] == "busy",
          "Start app while every slot is in use ends busy, not failed")
    before = len(events(a))
    end = drain(P.act(me, "stop", {"slot": 1}))[-1]
    check(end["code"] == 0 and end["slot"]["state"] == "none", "Stop on a holder frees its slot")
    check(len(events(a)) > before and events(a)[-1]["state"] == "stopped", "the holder's card hears its app stopped")
    end = drain(P.act(me, "start", {}))[-1]
    check(end["slot"]["state"] == "running" and end["slot"]["slot"] == 1, "then Start app takes the free slot")
    for d in (me, b):
        drain(P.act(d, "stop", {}))
    flag("slots")
    try:
        P.act(me, "stop", {"slot": "1"})
        bad = None
    except flowpreview.PreviewError as e:
        bad = e
    check(bad is not None and bad.code == 400, "slot must be a number")


def changed_test():
    print("== code changed, for a stack that does not reload")
    flag("reloads", "false")
    d, wt = task("epsilon")
    drain(P.act(d, "start", {}))
    P.forget()
    s = P.state(d)
    check(s["state"] == "running" and s["reloads"] is False and s["changed"] is False, "just started: unchanged")
    (wt / "calc.js").write_text("b\n")
    P.forget()
    check(P.state(d)["changed"] is True, "an edit marks the code changed")
    (wt / "new.js").write_text("x\n")
    drain(P.act(d, "restart", {}))
    P.forget()
    check(P.state(d)["changed"] is False, "a restart takes the change in")
    git("add", ".", cwd=wt)
    git("commit", "-qm", "edit", cwd=wt)
    P.forget()
    check(P.state(d)["changed"] is False, "committing what is running is no change")
    drain(P.act(d, "stop", {}))
    flag("reloads")


def review_test():
    print("== Run this PR")
    d, wt = task("review-7", kind="review")
    b, _ = task("zeta")
    try:
        P.act(b, "run-pr", {})
        bad = None
    except flowpreview.PreviewError as e:
        bad = e
    check(bad is not None and bad.code == 400, "Run this PR is only for reviews")
    end = drain(P.act(d, "run-pr", {}))[-1]
    check(end["code"] == 0 and end["slot"]["state"] == "running", "a review runs its PR's head in a slot")
    drain(P.act(d, "stop", {}))


def route_test():
    print("== route and older flows")
    d, wt = task("eta")
    code, s = P.route("GET", [], d, None)
    check(code == 200 and s["state"] == "none", "GET app is the state")
    code, lines = P.route("POST", [], d, {"action": "start"})
    check(code == 200 and list(lines)[-1]["slot"]["state"] == "running", "POST app streams the action")
    code, log = P.route("GET", ["log"], d, None)
    check(code == 200 and "starting the app" in log["text"], "GET app/log is the last action's output")
    drain(P.act(d, "stop", {}))
    try:
        P.route("DELETE", [], d, None)
        bad = None
    except flowpreview.PreviewError as e:
        bad = e
    check(bad is not None and bad.code == 404, "other methods are not found")
    parsed = flowpreview.Preview.parse_text("SLOT  URL  STATUS  WORKTREE\n1  http://slot1.localhost:8201  running  /w\n"
                                            "2  http://slot2.localhost:8202  stopped  -\n")
    check(parsed["slots"][0] == {"number": 1, "url": "http://slot1.localhost:8201", "api": None, "running": True,
                                 "worktree": "/w"} and parsed["slots"][1]["worktree"] is None,
          "a flow without ls --json is read from its columns")
    gone = WORK / "gone"
    gone.mkdir()
    (gone / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(TMP / "nowhere")}))
    check(P.state(gone)["state"] == "failed", "a task whose worktree is gone reads failed, not an error")


def api_test():
    """The routes in flow home's API, when lib/flowapi.py has them."""
    import flowapi
    if not hasattr(flowapi.Api, "preview") and "flowpreview" not in open(str(ROOT / "lib" / "flowapi.py")).read():
        print("== API: flowapi has no /app route yet; skipped")
        return
    print("== API")
    api = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "t", "test")
    d, wt = task("theta")
    code, s = api.route("GET", "/api/tasks/theta/app", {}, None)
    check(code == 200 and s["state"] == "none", "GET /api/tasks/<id>/app")
    code, lines = api.route("POST", "/api/tasks/theta/app", {}, {"action": "start"})
    check(code == 200 and list(lines)[-1]["slot"]["state"] == "running", "POST /api/tasks/<id>/app streams")
    # These cards are bare state.json files; a minimal status keeps the check on the slot alone.
    api.status = lambda name, max_age=0, wait=True: {"task": {"title": name}, "stages": []}
    # The board never waits for `flow stack ls`: a card's slot shows once its stack was listed, in the background.
    deadline = time.time() + 30
    while True:
        code, listed = api.route("GET", "/api/tasks", {}, None)
        theta = [t for t in listed["tasks"] if t["name"] == "theta"]
        if (theta and theta[0].get("slot")) or time.time() > deadline:
            break
        time.sleep(0.05)
    check(code == 200 and theta and (theta[0].get("slot") or {}).get("state") == "running",
          "GET /api/tasks gives each card's slot")
    try:
        api.route("POST", "/api/tasks/theta/app", {}, {"action": "nope"})
        bad = None
    except flowapi.ApiError as e:
        bad = e
    check(bad is not None and bad.code == 400, "a wrong action is a 400")
    flag("mocks.json", json.dumps([{"name": "mailpit", "recipe": "mailpit", "url": "http://mailpit.localhost:8311",
                                    "running": True, "count": 1, "inbox": "http://mailpit.localhost:8311",
                                    "received": [{"id": "m1", "subject": "Welcome", "to": ["a@b.c"]}]}]))
    print("== API: Try it's terminal runs one command in the worktree, with the running app's URL")
    os.environ["SHELL"] = "/bin/sh"
    code, lines = api.route("POST", "/api/tasks/theta/try", {}, {"command": "pwd; echo \"url=$FLOW_URL\"; exit 3"})
    out = list(lines)
    said = [x["text"] for x in out if x["event"] == "output"]
    check(code == 200 and out[0]["event"] == "started" and bool(said) and said[0] in (str(wt), str(wt.resolve())),
          "a command runs in the change's worktree (%r)" % said[:1])
    check(said[1].startswith("url=http://slot") and out[-1] == {"type": "flow", "event": "exit", "code": 3, "stopped": False},
          "it gets the running slot's URL, and ends with its exit code")
    code, lines = api.route("POST", "/api/tasks/theta/try", {}, {"command": "echo begun; sleep 30; echo never"})
    it = iter(lines)
    first = [next(it), next(it)]
    busy = None
    try:
        api.route("POST", "/api/tasks/theta/try", {}, {"command": "echo two"})
    except flowapi.ApiError as e:
        busy = e.code
    stop = api.route("POST", "/api/tasks/theta/try/stop", {}, None)[1]
    rest = list(it)
    check(first[1]["text"] == "begun" and busy == 409 and stop == {"result": "stopped"} and rest[-1]["stopped"]
          and not any(x.get("text") == "never" for x in rest),
          "one command at a time per card, and Stop ends it (and what it started)")
    check(api.route("POST", "/api/tasks/theta/try/stop", {}, None)[1] == {"result": "not running"},
          "Stop with nothing running says so")
    print("== API: Try it follows a service's run log beside a command")
    code, lines = api.route("POST", "/api/tasks/theta/try", {}, {"command": "echo begun; sleep 30"})
    it = iter(lines)
    next(it), next(it)
    code, logged = api.route("POST", "/api/tasks/theta/try", {}, {"log": True})
    logged = list(logged)
    check(code == 200 and logged[0]["command"] == "flow stack logs --follow" and logged[-1]["event"] == "exit"
          and api.route("POST", "/api/tasks/theta/try/stop", {}, {"log": True})[1] == {"result": "not running"},
          "the run log is `flow stack logs --follow` in the worktree, and runs while a command does")
    api.route("POST", "/api/tasks/theta/try/stop", {}, None)
    list(it)
    refused = []
    for body in ({}, {"command": "  "}, {"command": "a\nb"}):
        try:
            api.route("POST", "/api/tasks/theta/try", {}, body)
        except flowapi.ApiError as e:
            refused.append(e.code)
    check(refused == [400, 400, 400], "a command is one line of text")
    code, out = api.route("GET", "/api/tasks/theta/app/mocks", {}, None)
    slot = theta[0]["slot"].get("slot") if theta else None
    check(code == 200 and [(m["repo"], m["name"], m["slot"], m["stack"]) for m in out["mocks"]]
          == [("theta", "mailpit", slot, "acme")] and out["mocks"][0]["received"][0]["subject"] == "Welcome"
          and out["errors"] == [], "GET /api/tasks/<id>/app/mocks: what the running slot's mocks received")
    check(["mocks", str(slot), "--json"] in stack_calls(), "it asks flow stack mocks for the card's own slot")
    flag("mocks-fail", "this stack has no mocks")
    code, out = api.route("GET", "/api/tasks/theta/app/mocks", {}, None)
    check(code == 200 and out["mocks"] == [] and out["errors"][0]["repo"] == "theta"
          and "no mocks" in out["errors"][0]["error"], "a slot whose mocks can't be read says why, by repository")
    flag("mocks-fail")
    flag("mocks.json")
    drain(api.route("POST", "/api/tasks/theta/app", {}, {"action": "stop"})[1])
    code, out = api.route("GET", "/api/tasks/theta/app/mocks", {}, None)
    check(code == 200 and out == {"mocks": [], "errors": []}, "a card whose app is not running has none")


def old_app_test():
    print("== Try it while the card's look at the old app runs: it waits, then takes the card's slot")
    import flowbefore
    flag("slots", "6")  # the earlier tests' worktrees hold the first slots; the old app needs a free one
    d, wt = task("omega")
    checkout = d / flowbefore.CHECKOUTS / "abc123def456" / "0a1b2c3d" / "omega"
    checkout.mkdir(parents=True)
    git("init", "-q", "-b", "main", cwd=checkout)
    (checkout / "calc.js").write_text("old\n")
    git("add", ".", cwd=checkout)
    git("commit", "-qm", "base", cwd=checkout)

    def stack(*a, cwd=checkout):
        return subprocess.run([os.environ["FLOW_STACK_BIN"]] + list(a), cwd=str(cwd), capture_output=True, text=True)

    def slot_of(root):
        rows = json.loads((STACK / "slots.json").read_text())
        return next((int(n) for n, r in rows.items() if r["worktree"] == str(root)), None)

    def old_app():
        """The old app, started as the Before pass starts it (bin/flow before_app): in the slot old_app_slot picks."""
        listing = json.loads(stack("ls", "--json").stdout)["slots"]
        n = flowbefore.old_app_slot(listing, wt, d)
        stack("up", "--slot", str(n), "--if-free")
        return n
    with flowbefore.running_pass(d):
        old = old_app()
        n = len(stack_calls())
        got = []
        start = threading.Thread(target=lambda: got.extend(P.act(d, "start", {})))
        start.start()
        deadline = time.time() + WAIT
        while not any("Waiting for the look" in (l.get("text") or "") for l in got) and time.time() < deadline:
            time.sleep(0.05)
        waited = any("Waiting for the look" in (l.get("text") or "") for l in got)
        time.sleep(0.5)
        check(waited and not [c for c in stack_calls()[n:] if c[:1] == ["up"]] and slot_of(wt) is None
              and slot_of(checkout) == old and start.is_alive(),
              "while the pass runs its old app, Try it waits and says so, starting nothing")
        stack("down", "--slot", str(old))
    start.join(WAIT)
    end = got[-1] if got else {}
    check(end.get("code") == 0 and (end.get("slot") or {}).get("slot") == old and slot_of(wt) == old
          and stack_calls()[-1] == ["up", "--prefer-slot", str(old)],
          "once the pass ends, the change's app starts in the slot the old app had, from the baseline (%r)"
          % stack_calls()[-1:])
    drain(P.act(d, "stop", {}))
    # A pass cut short left its old app running: Try it stops it before the change's app starts again.
    left = old_app()
    n = len(stack_calls())
    end = drain(P.act(d, "start", {}))[-1]
    calls = stack_calls()[n:]
    check(left and left != old and calls[:1] == [["down", "--slot", str(left)]] and calls[-1] == ["up", "--keep-data"]
          and end["code"] == 0 and end["slot"]["slot"] == old,
          "an old app nobody runs a pass for is stopped first, and the change's app starts again in its own slot with "
          "its data (%r)" % calls)
    drain(P.act(d, "stop", {}))
    flag("slots")


try:
    for suite in (start_stop_test, web_apps_test, pages_test, home_test, kind_test, concurrency_test, failed_test, failed_over_test, stop_test, no_setup_test, busy_test, changed_test, review_test,
                  route_test, api_test, old_app_test):
        suite()
finally:
    # Every slot's little server goes, whatever happened.
    try:
        rows = json.loads((STACK / "slots.json").read_text())
        for r in rows.values():
            try:
                os.killpg(r["pid"], 15)
            except OSError:
                pass
    except (OSError, ValueError):
        pass
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
