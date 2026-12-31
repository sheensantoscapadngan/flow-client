#!/usr/bin/python3
"""Tests that an app runs while something uses it and otherwise gives way (lib/flowapi.py Api.app_upkeep,
retire_app, app_idle, app_room; bin/flow ensure_slot, slot_room): python3 tests/app_retire_test.py

A card that waits on someone else (a build card whose PR is open, a review whose comments are posted) stops the app
Flow started, every time it runs there with nothing using it; an app the person started themselves stays. A card at
rest keeps its app until another card's app needs the room (every slot of the stack runs, or memory is short): then
the idle app unused longest is stopped, never one in use or one whose card is open in a window, and its slot says it
gave way. A test pass that finds every slot in use waits for one. Any card's slot stops when the worktree it ran from
is removed. `flow stack` is tests/fake_stack.py (FLOW_STACK_BIN), which serves a real little web app per slot, as in
preview_test.py. Task folders are written by hand, and Flow's own start is bin/flow's ensure_slot, run in this
process. HOME is a throwaway folder from the first line on.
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

import importlib.machinery  # noqa: E402
import importlib.util  # noqa: E402
import json  # noqa: E402
import shutil  # noqa: E402
import socket  # noqa: E402
import subprocess  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowclient  # noqa: E402
import flowowner  # noqa: E402
import flowpreview  # noqa: E402
import flowres  # noqa: E402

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
GiB = 2 ** 30

# bin/flow in this process, for Flow's own start of an app (ensure_slot). It asks the service for room over HTTP;
# here it asks this test's Api directly.
_loader = importlib.machinery.SourceFileLoader("flow_for_retire", str(ROOT / "bin" / "flow"))
flow = importlib.util.module_from_spec(importlib.util.spec_from_loader(_loader.name, _loader))
_loader.exec_module(flow)
flow.slot_worktree = lambda t: t.worktree
flow.refuse_untrusted = lambda t, trust=None: None
ASK_ROOM = flow.ask_room
flow.ask_room = lambda t: API.app_room(t.dir.name)
flow.SLOT_POLL_S = 0.2


class Card:
    """What ensure_slot needs of a task."""

    def __init__(self, d):
        self.dir, self.logs = d, d / "logs"
        self.state = json.loads((d / "state.json").read_text())
        self.worktree = Path(self.state["worktree"])

    def p(self, name):
        return self.dir / name


def flow_start(d, **kw):
    """Flow's own work starts the card's app, or takes it for a pass when it runs: bin/flow ensure_slot."""
    with open(os.devnull, "w") as quiet:
        real, sys.stdout = sys.stdout, quiet
        try:
            return flow.ensure_slot(Card(d), reset=False, **kw)
        finally:
            sys.stdout = real


def start(d):
    """The person starts the card's app: the pane's Start app, through the service."""
    lines = list(API.apps().act(d, "start", {}))
    return lines[-1] if lines else {}


def stop(d):
    return list(API.apps().act(d, "stop", {}))[-1]


def slot(d):
    API.apps().preview.forget()
    return API.apps().state(d)


def state(d):
    return slot(d)["state"]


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


def follow(d, on=True):
    """A Flow window has the card open (it follows it on GET /api/feed), or closed it."""
    if on:
        API.owner.cards[d.name] = flowowner.CardOwner(d.name, d)
        API.owner.cards[d.name].subscribers.add(object())
    else:
        API.owner.cards.pop(d.name, None)
    API.followed_now([d.name])


def events(d, kind):
    try:
        lines = (d / "events.jsonl").read_text().splitlines()
    except OSError:
        return []
    return [e for e in map(json.loads, lines) if e.get("type") == kind]


def stack_events():
    try:
        return [json.loads(l) for l in (STACK / "events.jsonl").read_text().splitlines()]
    except OSError:
        return []


def fresh_stack(slots=3):
    """Every slot stopped and held by nobody, as on a machine where nothing has run yet."""
    try:
        rows = json.loads((STACK / "slots.json").read_text())
    except (OSError, ValueError):
        rows = {}
    for r in rows.values():
        try:
            os.killpg(r["pid"], 15)
        except (OSError, KeyError, TypeError):
            pass
    for name in ("slots.json", "events.jsonl"):
        if (STACK / name).exists():
            (STACK / name).unlink()
    (STACK / "slots").write_text(str(slots))
    API.apps().preview.forget()


def waits_on_others_test():
    print("== a card that waits on someone else stops the app Flow started, every time")
    d, main, wt = task("FIN-1")
    check(flow_start(d) and state(d) == "running", "Flow's own work starts the card's app")
    retire(d, "build", "ready_to_test")
    check(state(d) == "running", "a card still in progress keeps its app")
    retire(d, "build", "finished")
    check(state(d) == "stopped", "a card whose PR is open stops its app")
    check(json.loads((d / flowapi.APP_DONE).read_text()) == {"worktrees": {str(wt): str(main)}},
          "and keeps no list of what it stopped once")
    check("gave_way" not in slot(d), "it did not give way to anyone")
    flow_start(d)
    last = [e for e in stack_events() if e["ev"] == "up"][-1]
    check(state(d) == "running" and last["data"] == "kept",
          "the stop kept the slot's data, as `flow stack down` does: a retest starts it again with its data")
    follow(d)
    retire(d, "build", "finished")
    check(state(d) == "running", "while its card is open in a window the app stays: never stopped under the person")
    follow(d, False)
    retire(d, "build", "finished")
    check(state(d) == "stopped", "and once they leave the card it stops again: every time, not once")

    again = list(API.apps().act(d, "start", {}))
    check(again[-1].get("code") == 0 and not any("from the baseline" in (l.get("text") or "") for l in again),
          "the person starts it again themselves, with its data")
    retire(d, "build", "finished")
    check(state(d) == "running", "an app the person started themselves keeps running")
    check(flow_start(d) and state(d) == "running", "a pass takes the running app")
    retire(d, "build", "finished")
    check(state(d) == "running", "and it is still the person's when that pass ends: Flow did not start it")
    stop(d)
    flow_start(d)
    retire(d, "build", "finished")
    check(state(d) == "stopped", "once the person stopped it, the app Flow starts next is Flow's again")


def in_use_test():
    print("== an app in use is never stopped")
    d, main, wt = task("USE-1")
    flow_start(d)
    with flowres.phase(d, {"app": "drive"}, "running.test", wait=False):
        check(not API.app_idle(d) and not API.app_idle(d, room=True), "work that holds the card's app uses it")
        retire(d, "build", "finished")
        check(state(d) == "running", "so the app stays while a pass holds it")
    with flowres.phase(d, {"code": "read"}, "running.chat", wait=False):
        retire(d, "build", "finished")
        check(state(d) == "running", "and while any command of the card runs")
    API.apps().preview.update_record(d, active=True, owner=os.getpid(), action="stop")
    check(not API.app_idle(d) and not API.app_idle(d, room=True), "and while the service starts or stops it")
    API.apps().preview.update_record(d, active=False)
    with API._lock:
        API._retiring.add(d.name)
    check(API.stop_retired(d, "its PR is open", {}) is True and state(d) == "stopped"
          and d.name not in API._retiring, "at rest, it stops")
    flow_start(d)
    with flowres.phase(d, {"app": "drive"}, "running.test", wait=False):
        with API._lock:
            API._retiring.add(d.name)
        check(API.stop_retired(d, "its PR is open", {}) is False and state(d) == "running",
              "work that began between the look and the stop keeps its app: the stop looks again")

    # The review of the card's own branch runs from the same worktree: its app is the same one.
    review = WORK / "review-USE-1"
    review.mkdir()
    (review / "state.json").write_text(json.dumps({"kind": "review", "worktree": str(wt), "branch": "USE-1",
                                                   "stages": {}, "request": "Review USE-1"}))
    check(API.app_sharers(d) == [review] and API.app_sharers(review) == [d], "two cards on one worktree share its app")
    with flowres.phase(review, {"app": "drive"}, "running.review.test", wait=False):
        retire(d, "build", "finished")
        check(state(d) == "running" and not API.app_idle(d, room=True),
              "so work on either card uses it: the build card's app stays while its review's test pass runs")
    follow(review)
    check(not API.app_idle(d, room=True) and not API.app_idle(d),
          "and a window open on either keeps it: it neither gives way nor stops under the person looking")
    follow(review, False)
    retire(d, "build", "finished")
    check(state(d) == "stopped", "with both at rest, it stops")
    shutil.rmtree(str(review))


def review_test():
    print("== a review's app stops when the review is done")
    d, main, wt = task("REV-1", kind="review")
    flow_start(d)
    retire(d, "review", "ready_to_read")
    check(state(d) == "running", "a review being read keeps its app")
    retire(d, "review", "waiting_on_author")
    check(state(d) == "stopped", "a review whose comments are posted stops its app")
    flow_start(d)
    retire(d, "review", "waiting_on_author")
    check(state(d) == "stopped", "and again after a later round's test pass started it")


def no_window_test():
    print("== the service stops the app by itself: with no window open, and never because the board was read")
    d, main, wt = task("BG-1", kind="review")
    flow_start(d)
    seen, real = [], API.retire_app
    API.retire_app = lambda *a: seen.append(a)
    try:
        API.tasks()
    finally:
        API.retire_app = real
    check(not seen and state(d) == "running", "reading the board looks at no app and stops none")
    looked, real = [], API.app_upkeep
    API.app_upkeep = lambda name, s: looked.append((name, s))
    try:
        API.upkeep(d.name, None)
        API.upkeep(d.name, {"phase": "waiting_on_author"})
    finally:
        API.app_upkeep = real
    check(looked == [(d.name, None), (d.name, {"phase": "waiting_on_author"})],
          "the card's upkeep looks at its app, which the card's owner runs with nobody looking (%r)" % looked)
    slot(d)
    API.app_upkeep(d.name, {"phase": "ready_to_read"})
    settle(d)
    check(state(d) == "running", "a review being read keeps its app")
    slot(d)
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    settle(d)
    check(state(d) == "stopped", "a review whose comments are posted has its app stopped, with no window and no read")
    flow_start(d)
    API.apps().preview.forget()
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    settle(d)
    for _ in range(200):
        if API.apps().listed(d):
            break
        time.sleep(0.05)
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    settle(d)
    check(state(d) == "stopped", "an app not listed yet is listed in the background and stopped at the next look")
    flow_start(d)
    follow(d)
    slot(d)
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    settle(d)
    check(state(d) == "running", "an app whose card is open in a window stays")
    follow(d, on=False)
    slot(d)
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    settle(d)
    check(state(d) == "stopped", "and stops at the next look once the card is closed")

    print("== only an app that may be running is looked at: a machine's resting cards cost no listing")
    quiet, _, quiet_wt = task("BG-2", kind="review")
    API.apps().preview.forget()
    API.app_upkeep(quiet.name, {"phase": "waiting_on_author"})
    time.sleep(0.3)
    check(str(quiet_wt) not in API.apps().preview._lists and not API.apps().preview._listing,
          "a card whose app was never started through Flow is never listed")
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    for _ in range(200):
        if d.name in API._app_seen:
            break
        time.sleep(0.05)
        API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    API.apps().preview.forget()
    API.app_upkeep(d.name, {"phase": "waiting_on_author"})
    time.sleep(0.3)
    check(d.name in API._app_seen and str(wt) not in API.apps().preview._lists and not API.apps().preview._listing,
          "once its app is seen stopped, a card is not listed again until the app is started")
    flow_start(d)
    API.apps().preview.forget()
    for _ in range(200):
        API.app_upkeep(d.name, {"phase": "waiting_on_author"})
        settle(d)
        if state(d) == "stopped":
            break
        time.sleep(0.05)
    check(state(d) == "stopped", "started again by Flow's own work, it is looked at again and stopped")

    print("== on the owner's own schedule, with nothing asking the service for anything")
    flow_start(d)
    API.apps().preview.forget()

    def downs():
        return len([e for e in stack_events() if e["ev"] == "down"])
    before, fns, owner = downs(), API.status_fns, API.owner
    API.status_fns = lambda name: (lambda: 1, lambda: {"phase": "waiting_on_author"}) if name == d.name else None
    API.owner = flowowner.Owner(API, poll=0.1, upkeep=0.3)
    API.owner.start()
    try:
        for _ in range(300):
            if downs() > before:
                break
            time.sleep(0.1)
    finally:
        API.owner.close()
        API.owner, API.status_fns = owner, fns
    check(downs() == before + 1 and state(d) == "stopped",
          "the card's owner looks after it and its app stops, with no window, no board and no request (%d stops)"
          % (downs() - before))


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
        flow_start(d)
        retire(d, "build", "finished")
        check(state(d) == "stopped" and checks == [], "with no card waiting, a stop looks at no queue")
        flowmachines.Queue(WORK / ".card-queue.json").add({"repo": str(main)}, [str(main)], "every slot is in use")
        flow_start(d)
        retire(d, "build", "finished")
        for _ in range(100):
            if checks:
                break
            time.sleep(0.05)
        check(state(d) == "stopped" and len(checks) == 1, "with a card waiting, the stop runs the queue check")
        other, _, _ = task("QUEUE-2")
        start(d)
        API.app_room(other.name)
        check(checks and len(checks) == 1, "a slot freed for another card's app is that card's, not the queue's")
        flowmachines.Queue(WORK / ".card-queue.json").path.unlink()
    finally:
        del API.queue_check


def broken_card_test():
    print("== a card whose state cannot be read is left alone")
    d = WORK / "BROKEN-1"
    d.mkdir()
    (d / "state.json").write_text('["not a task"]')
    API.retire_app(d, {"name": d.name, "kind": "build", "phase": "finished", "slot": {"state": "running"}})
    check(not (d / flowapi.APP_DONE).exists(), "nothing is stopped or written for it")


def gives_way_test():
    print("== a card at rest keeps its app until another card's app needs the room")
    fresh_stack(3)
    a, b, c = (task(n)[0] for n in ("ROOM-1", "ROOM-2", "ROOM-3"))
    new, _, new_wt = task("ROOM-4")
    for d in (a, b):
        start(d)
        time.sleep(0.05)
    check(API.app_room(new.name) == {"stopped": [], "full": False} and state(a) == state(b) == "running",
          "with a slot free and memory to spare, nothing is stopped")
    start(c)
    check([state(d) for d in (a, b, c)] == ["running"] * 3, "every slot of the stack runs, each card at rest")
    got = API.route("POST", "/api/apps/room", {}, {"card": new.name})
    check(got == (200, {"stopped": [{"card": "ROOM-1", "title": "Change ROOM-1"}], "full": False}),
          "POST /api/apps/room stops one idle app of that stack, the one unused longest (%r)" % (got,))
    check([state(d) for d in (a, b, c)] == ["stopped", "running", "running"], "and only that one")
    gave = slot(a).get("gave_way") or {}
    check(gave.get("to") == "Change ROOM-4" and isinstance(gave.get("at"), str) and set(gave) == {"at", "to"},
          "its slot says it gave way, when, and to which change (%r)" % (gave,))
    said = [e for e in events(a, "slot") if e.get("gave_way")]
    check(len(said) == 1 and said[0]["gave_way"] == gave and said[0]["state"] == "stopped",
          "and a `slot` event says so")
    check(API.app_room(new.name) == {"stopped": [], "full": False} and state(b) == "running",
          "asked again with a slot now free, nothing more is stopped")

    lines = list(API.apps().act(new, "start", {}))
    check(lines[-1].get("code") == 0 and state(new) == "running", "the app that needed the room starts")
    follow(b)
    extra, _, _ = task("ROOM-5")
    lines = list(API.apps().act(extra, "start", {}))
    check(any(l.get("text") == "Stopped the app of Change ROOM-3 to make room for this one." for l in lines)
          and lines[-1].get("code") == 0 and state(extra) == "running",
          "an app the person starts gets room made the same way, and its start says whose app was stopped")
    check(state(b) == "running" and state(c) == "busy" and slot(c)["gave_way"]["to"] == "Change ROOM-5",
          "a card open in a window is never stopped to make room, though its app was unused longer")

    with flowres.phase(new, {"app": "drive"}, "running.test", wait=False):
        follow(extra)
        last, _, _ = task("ROOM-6")
        check(API.app_room(last.name) == {"stopped": [], "full": True}
              and [state(d) for d in (b, new, extra)] == ["running"] * 3,
              "with every slot in use (open in a window, or held by work), nothing is stopped and it says full")
        end = list(API.apps().act(last, "start", {}))[-1]
        check(end["code"] != 0 and end["error"] is None and end["slot"]["state"] == "busy",
              "the person's own start then ends busy, with the holders, as before")
    follow(extra, False)
    follow(b, False)

    check(start(a).get("code") == 0 and state(a) == "running" and "gave_way" not in slot(a)
          and slot(new)["gave_way"]["to"] == "Change ROOM-1",
          "the card that gave way starts again when its person asks, room made for it in turn, and no longer says it "
          "gave way")
    stop(a)
    check(state(a) == "stopped" and "gave_way" not in slot(a), "nor once the person stops it themselves")
    stop(extra)
    flow_start(c)
    check(state(c) == "running" and "gave_way" not in slot(c), "nor while it runs again, started by Flow's own work")
    retire(c, "build", "finished")
    check(state(c) == "stopped" and "gave_way" not in slot(c),
          "nor after a later stop that made room for nobody")
    stop(b)


def stop_fails_test():
    print("== an app that would not stop is not counted as room")
    fresh_stack(2)
    a, b = (task(n)[0] for n in ("FAILS-1", "FAILS-2"))
    new, _, _ = task("FAILS-3")
    for d in (a, b):
        start(d)
        time.sleep(0.05)
    (STACK / "down-fail").write_text("could not stop the slot")
    try:
        got = API.app_room(new.name)
    finally:
        (STACK / "down-fail").unlink()
    check(got == {"stopped": [], "full": True} and state(a) == state(b) == "running"
          and "gave_way" not in slot(a) and "gave_way" not in slot(b) and not API._retiring,
          "each idle app is tried in turn, none says it gave way, and every slot still counts as in use (%r)" % (got,))
    check([x["card"] for x in API.app_room(new.name)["stopped"]] == ["FAILS-1"] and state(b) == "running",
          "asked again once stops work, one gives way")
    stop(b)


def longest_unused_test():
    print("== the idle app unused longest goes first")
    fresh_stack(3)
    a, b, c = (task(n)[0] for n in ("LAST-1", "LAST-2", "LAST-3"))
    for d in (a, b, c):
        start(d)
        time.sleep(0.05)
    check(API.app_last_used(a) < API.app_last_used(b) < API.app_last_used(c), "by when each app was last started")
    flow_start(a)
    check(API.app_last_used(a) > API.app_last_used(c), "or when Flow's work last used it")
    follow(b)
    follow(b, False)
    check(API.app_last_used(b) > API.app_last_used(a), "or when a window last had its card open")
    new, _, _ = task("LAST-4")
    check([x["card"] for x in API.app_room(new.name)["stopped"]] == ["LAST-3"] and state(c) == "stopped",
          "the later of the three counts: the app nobody came back to goes first")
    for d in (a, b):
        stop(d)


def memory_test():
    print("== short of memory, idle apps of any stack give way one at a time")
    fresh_stack(4)
    a, b, c = (task(n)[0] for n in ("MEM-1", "MEM-2", "MEM-3"))
    new, _, _ = task("MEM-4")
    for d in (a, b, c):
        start(d)
        time.sleep(0.05)
    check(API.slot_memory("acme") is None,
          "with a stand-in for flow stack, the machine's memory says nothing of its apps")
    asked = []

    def memory(free):
        def read(stack):
            asked.append(stack)
            return {"need": 4 * GiB, "free": free, "capped": False, "estimates": {"acme": 2 * GiB}}
        return read
    try:
        API.slot_memory = memory(6 * GiB)
        check(API.app_room(new.name) == {"stopped": [], "full": False} and asked == ["acme"],
              "with what one app needs free, nothing is stopped")
        follow(a)
        API.slot_memory = memory(1 * GiB)
        got = API.app_room(new.name)
        check([x["card"] for x in got["stopped"]] == ["MEM-2", "MEM-3"] and not got["full"]
              and [state(d) for d in (a, b, c)] == ["running", "stopped", "stopped"],
              "with less, idle apps stop until none is left, never one whose card is open (%r)" % (got,))
        check(slot(b)["gave_way"]["to"] == slot(c)["gave_way"]["to"] == "Change MEM-4", "each says it gave way")
        follow(a, False)
        API.slot_memory = memory(6 * GiB)
        for d in (b, c):
            start(d)
            time.sleep(0.05)
        API.slot_memory = memory(1 * GiB + 1)
        got = API.app_room(new.name)
        check([x["card"] for x in got["stopped"]] == ["MEM-1", "MEM-2"] and state(c) == "running",
              "each stop counts as its slot's estimate given back, and it ends once there is enough (%r)" % (got,))
        API.slot_memory = lambda stack: None
        check(API.app_room(new.name)["stopped"] == [] and state(c) == "running",
              "when memory cannot be read, nothing is stopped for it")

        def broken(stack):
            raise OSError("no reading")
        API.slot_memory = broken
        check(API.app_room(new.name) == {"stopped": [], "full": False} and start(new).get("code") == 0,
              "and a reading that fails is never in the way of the start")
    finally:
        del API.slot_memory
    for d in (c, new):
        stop(d)


def slot_wait_test():
    print("== a test pass waits for a slot instead of failing")
    fresh_stack(2)
    a, b = (task(n)[0] for n in ("WAIT-1", "WAIT-2"))
    new, _, new_wt = task("WAIT-3")
    for d in (a, b):
        start(d)
        follow(d)
    try:
        flow_start(new, wait=False)
        check(False, "work that never takes the last slot fails when every slot is in use")
    except flow.FlowError as e:
        check("could not start a slot" in str(e) and not events(new, "waiting"),
              "work that never takes the last slot fails when every slot is in use, without waiting")
    done = []
    thread = threading.Thread(target=lambda: done.append(flow_start(new)), daemon=True)
    thread.start()
    for _ in range(100):
        if events(new, "waiting"):
            break
        time.sleep(0.05)
    time.sleep(0.6)
    waiting = events(new, "waiting")
    check(thread.is_alive() and not done and state(new) != "running",
          "with every slot in use by cards open in a window, the pass waits")
    check(len(waiting) == 1 and waiting[0]["state"] == "started"
          and waiting[0]["reason"] == {"code": "wait.slot", "fields": {}}
          and flow.WAITING_FOR.get("slot") == {"res": "slot", "what": {}, "eta_s": None},
          "it says so once, as every wait does (%r)" % (waiting,))
    check(flow.command_waits() == {"res": "slot", "what": {}, "eta_s": None},
          "and its progress shows the wait, with no step's clock")
    follow(a, False)
    thread.join(20)
    waiting = events(new, "waiting")
    check(not thread.is_alive() and done and done[0] and done[0]["worktree"] == str(new_wt) and state(new) == "running",
          "once a card is closed its idle app gives way, and the pass starts its app")
    check(len(waiting) == 2 and waiting[1]["state"] == "done" and "slot" not in flow.WAITING_FOR,
          "and the wait is over")
    check(state(a) == "busy" and slot(a)["gave_way"]["to"] == "Change WAIT-3" and state(b) == "running",
          "the card that gave way says to which change")

    # The last slot goes to another card between the look and the start: `flow stack up` refuses, and it waits again.
    late, _, _ = task("WAIT-4")
    real = flow.stack_slots
    flow.stack_slots = lambda cwd: []
    follow(new)
    try:
        thread = threading.Thread(target=lambda: done.append(flow_start(late)), daemon=True)
        thread.start()
        for _ in range(100):
            if events(late, "waiting"):
                break
            time.sleep(0.05)
        check(thread.is_alive() and [e["state"] for e in events(late, "waiting")] == ["started"],
              "a start that finds every slot taken after all waits for one too")
        follow(b, False)
        thread.join(20)
        check(not thread.is_alive() and state(late) == "running" and state(b) == "busy",
              "and starts once one is free")
    finally:
        flow.stack_slots = real
    follow(new, False)
    for d in (new, late):
        stop(d)


def over_http_test():
    print("== a command asks this machine's flow home for room")
    import flowhome
    fresh_stack(1)
    a, new, other = (task(n)[0] for n in ("HTTP-1", "HTTP-2", "HTTP-3"))
    start(a)
    server = flowhome.ThreadingHTTPServer(("127.0.0.1", 0), flowhome.make_handler(
        str(WORK), lambda: {}, {"flow_home": True}, api=API))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    asked, found = flow.ask_room, flow.home_found
    try:
        flow.ask_room, flow.home_found = ASK_ROOM, lambda: (port, "token")
        flowclient.reset()
        got = flow_start(new)
        check(got and state(new) == "running" and slot(a).get("gave_way", {}).get("to") == "Change HTTP-2",
              "Flow's own start asks over POST /api/apps/room, and the idle app gives way to it")
        client = flowclient.Client(port, "token")
        check(client.room(other.name) == {"stopped": [{"card": "HTTP-2", "title": "Change HTTP-2"}], "full": False},
              "the answer says whose app was stopped, and whether every slot is still in use")
        check(client.room("NO-SUCH-1") is None and flowclient.Client(port, "wrong").room(other.name) is None,
              "a card the service does not have, or a refusal, is no answer")
    finally:
        server.shutdown()
        server.server_close()
        flow.ask_room = asked
        flowclient.reset()
    check(flowclient.Client(port, "token").room(other.name, timeout=2) is None and ASK_ROOM(Card(other)) is None,
          "with no service to ask, no room is made: the app starts as it would without")
    flow.home_found = found
    flowclient.reset()
    stop(other)


try:
    for t in (waits_on_others_test, in_use_test, review_test, no_window_test, worktree_gone_test, queue_test, broken_card_test,
              gives_way_test, stop_fails_test, longest_unused_test, memory_test, slot_wait_test, over_http_test):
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
