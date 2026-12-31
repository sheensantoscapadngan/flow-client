#!/usr/bin/python3
"""Resources (lib/flowres.py): which holds clash, all-or-nothing taking, waiting in order, a killed holder freeing at
once, no deadlocks, no lock kept by a child, the card of a folder, and the old named locks: python3 tests/res_test.py

Runs in a temp folder with invented cards; nothing outside it is read or written."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(os.path.dirname(HERE), "lib")
TMP = Path(tempfile.mkdtemp(prefix="flow-res-"))
sys.path.insert(0, LIB)
import flowres as fr  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def card(name):
    d = TMP / "work" / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "state.json").write_text("{}")
    return d


# A process that takes `wants` on a folder through flowres.phase, says "held" once it holds them, and keeps them
# until its stdin closes (or it is killed).
HOLDER = r"""
import json, os, sys
sys.path.insert(0, %r)
import flowres
folder, wants, extra = sys.argv[1], json.loads(sys.argv[2]), json.loads(sys.argv[3])
steps = extra.pop("steps", None)
if steps:
    # A command going through its steps: each line on stdin is the next step's wants (JSON), "-" none.
    entry = flowres.work(folder, "running.review", command=extra.get("command"), label=extra.get("label"))
    print("held", flush=True)
    before = {}
    for line in sys.stdin:
        entry.set_holds({})
        if line.strip() != "-":
            entry.take(json.loads(line), "running.review.reviews")
        print("step", flush=True)
    sys.exit(0)
with flowres.phase(folder, wants, {"code": extra.pop("what", "running.test")}, **extra):
    print("held", flush=True)
    try:
        sys.stdin.read()
    except KeyboardInterrupt:
        pass
""" % LIB


def hold(folder, wants, **extra):
    p = subprocess.Popen([sys.executable, "-c", HOLDER, str(folder), json.dumps(wants), json.dumps(extra)],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    line = p.stdout.readline().strip()
    p.said = line
    return p


def let_go(p):
    try:
        p.stdin.close()
    except OSError:
        pass
    p.wait(timeout=10)


def compat_test():
    pairs = [(("code", "read"), ("code", "read"), True), (("code", "read"), ("code", "write"), False),
             (("code", "write"), ("code", "write"), False), (("app", "drive"), ("app", "drive"), False),
             (("app", "drive"), ("app", "restart"), False), (("profile", "read"), ("profile", "read"), True),
             (("profile", "read"), ("profile", "write"), False), (("browser", "tab"), ("browser", "tab"), True),
             (("browser", "tab"), ("browser", "whole"), False), (("conversation:a", "turn"), ("conversation:b", "turn"), True),
             (("conversation:a", "turn"), ("conversation:a", "turn"), False), (("post", "x"), ("post", "x"), False),
             (("walkthrough", "x"), ("walkthrough", "x"), False), (("merge-check", "x"), ("merge-check", "x"), False),
             (("walkthrough", "x"), ("app", "drive"), True), (("code", "write"), ("app", "drive"), True)]
    for (ra, ma), (rb, mb), ok in pairs:
        check(fr.conflict(ra, ma, rb, mb) is (not ok), "%s:%s beside %s:%s %s" % (ra, ma, rb, mb,
                                                                               "runs" if ok else "waits"))
    # Every pair of every mode is symmetric.
    every = [(k + (":x" if k == "conversation" else ""), m) for k, ms in fr.MODES.items() for m in ms]
    check(all(fr.conflict(a, b, c, d) == fr.conflict(c, d, a, b) for a, b in every for c, d in every),
          "the compatibility table is symmetric")
    try:
        fr.check_wants({"card": "x"})
        check(False, "the card is never a resource")
    except ValueError:
        check(True, "the card is never a resource")


def all_or_nothing_test():
    d = card("shop-orders")
    a = hold(d, {"app": "drive"})
    try:
        try:
            fr.acquire(d, {"code": "read", "app": "drive"}, {"code": "running.test"}, wait=False)
            check(False, "a set with one busy resource is refused without waiting")
        except fr.Busy as e:
            check(fr.blocking_res(e.blockers[0], {"code": "read", "app": "drive"}) == "app",
                  "the one resource in the way is named: the app")
        held = [h for h in fr.holders(d) if h.get("pid") == os.getpid()]
        check(not held, "nothing of the set is kept when one is busy (all or nothing)")
        c = fr.acquire(d, {"code": "read"}, {"code": "running.review.reviews"}, wait=False)
        check(c.entry["holds"] == {"code": "read"}, "what is free is taken beside the holder")
        c.release()
    finally:
        let_go(a)


def wait_turn_test():
    d = card("shop-cart")
    a = hold(d, {"app": "drive", "code": "read"}, what="running.review.test")
    try:
        said = []
        got = {}

        def waiter():
            c = fr.acquire(d, {"app": "drive", "code": "read"}, {"code": "running.test"},
                           on_wait=lambda b, w: said.append(w))
            got["at"] = time.time()
            got["claim"] = c

        t = threading.Thread(target=waiter)
        t.start()
        deadline = time.time() + 5
        while time.time() < deadline and not said:
            time.sleep(0.02)
        waiting = [h for h in fr.holders(d) if h.get("waits")]
        check(len(said) == 1 and said[0]["res"] == "app" and (said[0]["what"] or {}).get("code") == "running.review.test",
              "a waiter says once what it waits for: the app, behind the review's test pass")
        check(len(waiting) == 1 and waiting[0]["waits"]["res"] == "app", "the waiter is on the card's registry as waiting")
        check(fr.waiting_now(), "and this process knows it waits its turn (its silence meanwhile is no stall)")
        time.sleep(0.3)
        check("at" not in got, "it does not start while the holder holds")
        freed = time.time()
        let_go(a)
        t.join(5)
        check("at" in got and got["at"] - freed < 0.5, "it starts within half a second of the holder ending (%.2fs)"
              % (got.get("at", 99) - freed))
        check(len(said) == 1, "it said it waits only once")
        check(not fr.waiting_now(), "once it has its turn it no longer waits")
        got["claim"].release()
    finally:
        if a.poll() is None:
            let_go(a)


def order_test():
    """Waiters take their turn in order, the person's before Flow's own."""
    d = card("shop-queue")
    log = TMP / "order.log"
    script = r"""
import sys, time
sys.path.insert(0, %r)
import flowres
c = flowres.acquire(sys.argv[1], {"app": "drive"}, {"code": "running.test"}, by=sys.argv[2])
open(sys.argv[3], "a").write(sys.argv[4] + " ")
time.sleep(0.15)
c.release()
""" % LIB
    a = hold(d, {"app": "drive"})
    ps = []
    for tag, by in (("flow", "flow"), ("you-1", "you"), ("you-2", "you")):
        ps.append(subprocess.Popen([sys.executable, "-c", script, str(d), by, str(log), tag]))
        deadline = time.time() + 5
        while time.time() < deadline and len([h for h in fr.holders(d) if h.get("waits")]) < len(ps):
            time.sleep(0.02)
    let_go(a)
    for p in ps:
        p.wait(10)
    order = log.read_text().split()
    check(order == ["you-1", "you-2", "flow"], "the person's waiting work goes first, in order; Flow's after (%s)"
          % order)


def killed_test():
    d = card("shop-killed")
    a = hold(d, {"code": "write"})
    check(a.said == "held" and fr.conflicts(d, {"code": "read"}), "a writer holds the code")
    a.kill()
    a.wait()
    check(not fr.conflicts(d, {"code": "read"}), "a killed holder frees its resources at once")
    left = list((d / ".res" / "holders").glob("*"))
    check(not left, "its claim is cleaned up by the next reader")


def deadlock_test():
    """Two processes wanting the same two resources from opposite sides, over and over, never deadlock."""
    d = card("shop-dead")
    script = r"""
import sys, time
sys.path.insert(0, %r)
import flowres
for i in range(30):
    with flowres.phase(sys.argv[1], {sys.argv[2]: "x", sys.argv[3]: "x"}, {"code": "running.test"}):
        time.sleep(0.002)
print("done", flush=True)
""" % LIB
    ps = [subprocess.Popen([sys.executable, "-c", script, str(d), a, b], stdout=subprocess.PIPE, text=True)
          for a, b in (("post", "walkthrough"), ("walkthrough", "post"))]
    try:
        outs = [p.communicate(timeout=30)[0].strip() for p in ps]
        check(outs == ["done", "done"], "two processes taking two resources in opposite orders both finish")
    except subprocess.TimeoutExpired:
        for p in ps:
            p.kill()
        check(False, "two processes taking two resources in opposite orders both finish")


def child_test():
    """A child process the holder started never keeps the resource after the holder is gone."""
    d = card("shop-child")
    script = r"""
import subprocess, sys, time
sys.path.insert(0, %r)
import flowres
c = flowres.acquire(sys.argv[1], {"app": "drive"}, {"code": "running.test"})
child = subprocess.Popen(["sleep", "30"])
print(child.pid, flush=True)
time.sleep(30)
""" % LIB
    p = subprocess.Popen([sys.executable, "-c", script, str(d)], stdout=subprocess.PIPE, text=True)
    child = int(p.stdout.readline())
    try:
        check(fr.conflicts(d, {"app": "drive"}), "the holder holds the app")
        p.kill()
        p.wait()
        check(not fr.conflicts(d, {"app": "drive"}), "once the holder dies its child does not keep the app")
    finally:
        try:
            os.kill(child, 9)
        except OSError:
            pass


def folders_test():
    b = card("shop-orders@acme")
    a = TMP / "work" / "address-shop-orders@acme"
    a.mkdir()
    f = TMP / "work" / "fixes-shop-orders-0123456789ab@acme"
    f.mkdir()
    r = card("review-shop-cart")
    s = TMP / "work" / "review-shop-cart-since-0123456789abcdef"
    s.mkdir()
    lone = TMP / "work" / "address-nobody"
    lone.mkdir()
    check(fr.card_of(a) == b and fr.card_of(f) == b, "a round in the address folder and a check of fixes claim "
          "under the build card")
    check(fr.card_of(s) == r, "a follow-up review claims under its PR's review")
    check(fr.card_of(lone) == lone, "an address folder with no card is its own")
    p = hold(f, {"code": "read"}, what="running.fixes.check")
    try:
        entries = fr.holders(b)
        check(any(e.get("folder") == f.name and (e.get("what") or {}).get("code") == "running.fixes.check"
                  for e in entries), "the check of fixes shows on the build card's registry")
    finally:
        let_go(p)


def steps_test():
    """A command's own entry: its steps take and give back what they need, and it stays on the card between them."""
    d = card("shop-steps")
    a = hold(d, {}, steps=True, command="review", label="run")
    try:
        check(a.said == "held" and [e["command"] for e in fr.holders(d, waiting=False)] == ["review"],
              "a command shows on the card before its first step, holding nothing")
        check(fr.named(d, "run") == {"pid": str(a.pid), "command": "review"}
              and fr.lock_holders(d) == [{"lock": ".lock", "pid": a.pid, "command": "review"}],
              "older readers still see it by its old lock's name: {lock, pid, command}")
        check(not fr.conflicts(d, {"code": "write"}), "holding nothing, it is in nobody's way")
        a.stdin.write(json.dumps({"code": "read"}) + "\n")
        a.stdin.flush()
        check(a.stdout.readline().strip() == "step" and fr.conflicts(d, {"code": "write"})
              and not fr.conflicts(d, {"code": "read"}), "its reviews step holds the code for reading only")
        check(fr.holding(d, "code", ("read",)) and fr.running(d, ("review",)),
              "the registry says who holds the code, and that the review runs")
        a.stdin.write("-\n")
        a.stdin.flush()
        check(a.stdout.readline().strip() == "step" and not fr.conflicts(d, {"code": "write"})
              and fr.running(d, ("review",)), "after the step it holds nothing again, and is still on the card")
    finally:
        let_go(a)
    check(not fr.holders(d), "once the command ends, it is gone")
    # An old `.lock` file whose process still runs (a Flow from before an update) is a holder.
    sleeper = subprocess.Popen(["sleep", "30"])
    try:
        (d / ".lock-doc").write_text("%d doc" % sleeper.pid)
        check(fr.named(d, "doc") == {"pid": str(sleeper.pid), "command": "doc"},
              "a live old lock file is read as its holder")
        check(fr.conflicts(d, {"walkthrough": "x"}) and not fr.conflicts(d, {"app": "drive"}),
              "and a step waits on what it stood for, and nothing else")
    finally:
        sleeper.kill()
        sleeper.wait()
    check(fr.named(d, "doc") is None, "a dead one is not")
    # A step inside a step keeps what the outer one holds, and gives back only its own.
    e = fr.work(d, "running.thread", command="thread")
    with fr.step(d, {"conversation:thread-a": "turn"}, "running.thread"):
        with fr.step(d, {"app": "restart"}, "running.setup"):
            check(e.entry["holds"] == {"conversation:thread-a": "turn", "app": "restart"}
                  and e.entry["what"]["code"] == "running.setup", "an inner step adds to what the outer one holds")
        check(e.entry["holds"] == {"conversation:thread-a": "turn"} and e.entry["what"]["code"] == "running.thread",
              "and gives back only its own")
    check(e.entry["holds"] == {}, "the outer step gives back the rest")
    # A command waiting for one more resource still holds what it took before, and the registry says so.
    e.take({"conversation:pr": "turn"}, "running.pr")
    writer = hold(d, {"code": "write"})
    waiting = threading.Thread(target=lambda: e.take({"code": "read"}, "running.pr"))
    waiting.start()
    try:
        deadline = time.time() + 10
        while time.time() < deadline and not (e.entry.get("waits") and (d / ".res").exists()):
            time.sleep(0.05)
        check(e.entry.get("waits") and fr.holding(d, "conversation:pr", others=False)
              and [h for h in fr.holders(d, waiting=False) if h.get("id") == e.id],
              "a command waiting for the code still holds its conversation, as the registry reads it")
    finally:
        let_go(writer)
        waiting.join(10)
    check(e.entry["holds"] == {"conversation:pr": "turn", "code": "read"}, "and takes the code once it is free")
    e.release()


def yields_test():
    """The person's work never waits on Flow's own that yields: it is stopped."""
    d = card("shop-yields")
    a = hold(d, {"app": "drive"}, by="flow", yields=True)
    try:
        t0 = time.time()
        c = fr.acquire(d, {"app": "drive"}, {"code": "running.test"})
        check(time.time() - t0 < 5, "the person's test starts once Flow's own yielding pass stops")
        c.release()
        check(a.wait(5) is not None, "Flow's own pass was stopped")
    finally:
        if a.poll() is None:
            a.kill()


def scope_test():
    """The machine's browser is shared across cards: a replay (whole) waits on another card's tab."""
    one, two = card("shop-one"), card("shop-two")
    browser = TMP / "browser"
    a = hold(one, {"browser": "tab"}, scopes={"browser": str(browser)})
    try:
        check(fr.conflicts(two, {"browser": "whole"}, scopes={"browser": browser}),
              "a replay on another card waits for the browser")
        check(not fr.conflicts(two, {"browser": "tab"}, scopes={"browser": browser}),
              "another card's tab runs beside it")
        check(not fr.conflicts(two, {"code": "write"}, scopes={"browser": browser}),
              "a card's code is never another card's")
    finally:
        let_go(a)


BUILD = {"conversation:build": "turn", "turn": "x"}


def waiting(folder, scopes, by="you"):
    """A claim of this process's that asks for a build's turn on `folder` and takes it or waits (try_take)."""
    c = fr.Claim(fr.card_of(folder), folder, BUILD, "running.run", by=by, scopes=scopes)
    c.try_take()
    return c


def turns_test():
    """The machine's turns (design.md section 55): so many cards work at a time, the rest wait in line, in order."""
    print("== a machine works on so many cards at a time; the rest wait their turn")
    scope = fr.turn_scope(TMP / "cache")
    scopes = {"turn": str(scope)}
    a, b, c, d = (card("shop-line-%s" % n) for n in "abcd")
    was = fr.turn_limit
    try:
        fr.turn_limit = None
        check(not fr.conflicts(a, BUILD, scopes=scopes) and fr.turn_free(scope, a.name),
              "with no number set, nothing ever waits for a turn")
        fr.turn_limit = lambda: 2
        one, two = hold(a, BUILD, scopes=scopes), hold(b, BUILD, scopes=scopes)
        check(fr.line(scope) == {"limit": 2, "working": [a.name, b.name], "waiting": []},
              "two builds on two cards each hold a turn (%s)" % fr.line(scope))
        check(not fr.turn_free(scope, c.name) and fr.turn_free(scope, a.name),
              "a third card has no turn free; a card that holds one does")
        third = waiting(c, scopes)
        w = third.entry["waits"] or {}
        check(w.get("res") == "turn" and w.get("n") == 1 and w.get("of") == 2 and (w.get("what") or {}).get("code"),
              "the third waits for a turn: first in line, of two at a time, behind a build (%s)" % w)
        fourth = waiting(d, scopes)
        check((fourth.entry["waits"] or {}).get("n") == 2 and fr.line(scope)["waiting"] == [c.name, d.name],
              "the fourth is second in line (%s)" % fr.line(scope)["waiting"])
        again = fr.acquire(a, {"turn": "x", "walkthrough": "x"}, "running.followup", scopes=scopes, wait=False)
        check(again.entry["holds"].get("turn") == "x" and fr.line(scope)["working"] == [a.name, b.name],
              "a second command of a card that holds a turn never waits for one, and the card counts once")
        again.release()
        own = fr.Claim(fr.card_of(c), c, {"conversation:build": "turn"}, "running.run", scopes=scopes)
        check(not own.try_take(), "what wants no turn is never held up by the line")
        own.release()

        print("== Build next: a waiting card goes first; nothing that works is stopped")
        got = fr.first_in_line(scope, d.name)
        check(got["waiting"] == [d.name, c.name] and got["working"] == [a.name, b.name],
              "the card put first goes before the one that came earlier, and the two at work go on (%s)" % got)
        third.try_take(), fourth.try_take()
        check(third.entry["waits"].get("n") == 2 and fourth.entry["waits"].get("n") == 1,
              "each says its new place")
        fr.first_in_line(scope, c.name)
        check(fr.line(scope)["waiting"] == [c.name, d.name], "the last one put first is first")
        fr.first_in_line(scope, d.name)

        print("== a turn given back goes to the first in line, never to one behind it")
        let_go(one)
        check(third.try_take() and not fourth.try_take() and fourth.entry["holds"].get("turn") == "x",
              "the card behind stays waiting; the first in line takes the turn")
        check(fr.line(scope) == {"limit": 2, "working": [b.name, d.name], "waiting": [c.name]},
              "the line says so (%s)" % fr.line(scope))
        two.kill()
        two.wait()
        check(not third.try_take() and set(fr.line(scope)["working"]) == {c.name, d.name},
              "a killed build frees its turn at once")
        third.release()
        fourth.release()
        check(fr.line(scope) == {"limit": 2, "working": [], "waiting": []}, "and the line is empty when all are done")

        print("== work begun goes before work that never started")
        e, f = card("shop-line-e"), card("shop-line-f")
        fr.turn_limit = lambda: 1
        busy = hold(e, BUILD, scopes=scopes)
        fresh = waiting(f, scopes)
        back = waiting(a, scopes)
        check(fr.had_turn(a) and not fr.had_turn(f) and fr.line(scope)["waiting"] == [a.name, f.name],
              "a card that held a turn before goes ahead of one asked for earlier that never started (%s)"
              % fr.line(scope)["waiting"])
        fr.first_in_line(scope, f.name)
        check(fr.line(scope)["waiting"] == [f.name, a.name], "unless the person put the other one first")
        let_go(busy)
        busy.wait()
        check(not fresh.try_take() and fr.had_turn(f), "which then takes the turn, and has begun")
        check(f.name not in fr._order(scope), "being put first is used up once the card has its turn")
        fresh.release()
        back.release()

        print("== the number, changed while cards wait")
        fr.turn_limit = lambda: 1
        one = hold(a, BUILD, scopes=scopes)
        second = waiting(b, scopes)
        check(second.entry["waits"] and second.entry["waits"].get("of") == 1, "one at a time: the second waits")
        fr.turn_limit = lambda: 2
        check(not second.try_take(), "raised to two, the one waiting takes its turn at its next look")
        fr.turn_limit = lambda: "many"
        check(fr.limit_now() is None, "a number that is no number limits nothing")
        fr.turn_limit = lambda: 0
        check(fr.limit_now() == 1, "and never fewer than one works")
        second.release()
        let_go(one)

        print("== the person's work before Flow's own, and one held up by something else is not ahead")
        fr.turn_limit = lambda: 1
        one = hold(a, BUILD, scopes=scopes)
        flows = waiting(b, scopes, by="flow")
        yours = waiting(c, scopes)
        check(fr.line(scope)["waiting"] == [c.name, b.name], "asked later, the person's build is ahead of Flow's own")
        busy = hold(d, {"conversation:build": "turn"})
        held_up = waiting(d, scopes)
        check((held_up.entry["waits"] or {}).get("res") == "conversation:build"
              and d.name not in fr.line(scope)["waiting"],
              "a build waiting for its own card's build waits for no turn yet: it holds up nobody in line")
        for x in (flows, yours, held_up):
            x.release()
        let_go(busy)
        let_go(one)
    finally:
        fr.turn_limit = was


try:
    for suite in (compat_test, all_or_nothing_test, wait_turn_test, order_test, killed_test, deadlock_test,
                  child_test, folders_test, steps_test, yields_test, scope_test, turns_test):
        suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
