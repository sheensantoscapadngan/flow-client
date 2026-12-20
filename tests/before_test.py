#!/usr/bin/env python3
"""The Before pass's evidence (lib/flowbefore.py): the report Flow reads (stamped with the base commit, or none), a
before's evidence as a frame's twin only from a file inside the card, the pass's own state apart from state.json,
whether a before is out of date once the base moved on, and whether a test took the before's browser steps again. All
data is invented.

    python3 tests/before_test.py
"""
import json
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowbefore as fb  # noqa: E402
import flowcast  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="flow-before-tests-"))
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def report(card, data):
    (card / fb.REPORT).write_text("# Before\n\n- B1: the total\n\n```json\n%s\n```\n" % json.dumps(data))


def recording(sid, actions, replayable=True):
    rec = {"replay": 1, "id": sid, "name": "the order's total", "recorded": "2026-12-20T10:00:00Z",
           "replayable": replayable}
    if replayable:
        rec.update(start="http://slot1.localhost:8101/orders/42", lead_in=[],
                   steps=[{"name": "open the order", "actions": actions}])
    else:
        rec["why"] = "a dialog was answered"
    return rec


def write_rec(card, folder, rec):
    (card / folder).mkdir(exist_ok=True)
    (card / folder / ("%s.json" % rec["id"])).write_text(json.dumps(rec))


OPEN = {"do": "goto", "url": "http://slot1.localhost:8101/orders/42"}
TOTAL = {"do": "click", "target": [{"by": "role", "role": "button", "name": "Show total"}]}
NAME = {"do": "fill", "target": [{"by": "label", "text": "Customer"}], "text": "flow-test-acme-1"}


def report_test():
    print("== the before report")
    card = TMP / "card"
    (card / fb.SHOTS).mkdir(parents=True)
    report(card, {"report": "before", "befores": [{"id": "B1", "name": "the total", "seen": "No tax line"}]})
    check(fb.read(card) is None, "a report Flow did not stamp with the base commit is no report")
    report(card, {"report": "before", "base": "abc123", "befores": [
        {"id": "B1", "name": "the total", "what": "the total shows", "seen": "No   tax\nline", "via": "ui",
         "shot": "before-shots/B1-1-total.png", "about": ["A2"]},
        {"id": "B1", "name": "a second B1"}, {"id": "T3", "name": "not a before"}, {"name": "no id"},
        {"id": "B2", "name": "the order answers", "via": "carrier pigeon",
         "exchange": {"kind": "http", "http": "test-http/B2-order.http"}}]})
    got = fb.read(card)
    check(got and got["base"] == "abc123" and list(got["befores"]) == ["B1", "B2"]
          and got["befores"]["B1"]["seen"] == "No tax line" and got["befores"]["B1"]["name"] == "the total"
          and got["befores"]["B2"]["via"] is None and got["none"] is None,
          "befores are read by their own B ids, the first of an id kept, words tidied, anything else dropped (%r)" % got)
    report(card, {"report": "before", "base": "abc123", "befores": [], "none": "the change only adds an export"})
    check(fb.read(card)["none"] == "the change only adds an export", "a report with no befores says why")


def evidence_test():
    print("== a before's evidence, as the twin of the check that repeats it")
    card = TMP / "evidence"
    (card / fb.SHOTS).mkdir(parents=True)
    (card / fb.SHOTS / "B1-1-total.png").write_bytes(b"\x89PNG")
    (TMP / "outside.png").write_bytes(b"\x89PNG")
    reader = flowcast.reader(card)
    shot = fb.evidence(card, {"id": "B1", "seen": "No tax line", "shot": "before-shots/B1-1-total.png"}, reader)
    check(shot == {"kind": "shot", "src": "before-shots/B1-1-total.png", "caption": "No tax line"},
          "a screenshot in the card's before-shots folder is its twin, captioned with what was seen")
    for bad in ("../outside.png", "/etc/passwd", "before-shots/../../outside.png", "test-shots/B1-1-total.png",
                "before-shots/missing.png", "before-shots/notes.txt"):
        check(fb.evidence(card, {"id": "B1", "shot": bad}, reader) is None, "no twin from %s" % bad)
    check(fb.evidence(card, {"id": "B2", "exchange": {"kind": "http", "http": "test-http/missing.http"}}, reader)
          is None, "nor from a request Flow never saved")


def status_test():
    print("== the pass's own state, apart from the card's")
    card = TMP / "status"
    card.mkdir()
    check(fb.status(card) == {}, "no state before any pass")
    fb.set_status(card, status="running", base="abc123")
    fb.set_status(card, status="done", count=2)
    check(fb.status(card) == {"status": "done", "base": "abc123", "count": 2} and not (card / "state.json").exists(),
          "each update keeps the rest, in a file of its own")
    (card / fb.STATUS).write_text("{half")
    check(fb.status(card) == {}, "a file that does not read is no state")


def stale_test():
    print("== out of date once the base moved on")
    check(not fb.stale("abc123", ["abc123"]) and fb.stale("abc123", ["def456"])
          and fb.stale("abc123", ["def456", "0a1b2c"]) and not fb.stale("abc123", ["0a1b2c", "abc123"]),
          "a before is current only while the change starts from the commit it was seen on, in any of its repositories")
    check(not fb.stale("abc123", None) and not fb.stale(None, ["abc123"]),
          "when either is unknown, it is never called out of date by guess")


def steps_test():
    print("== the same steps, or the steps changed")
    card = TMP / "steps"
    card.mkdir()
    write_rec(card, fb.REPLAYS, recording("B1", [OPEN, TOTAL]))
    write_rec(card, "test-replays", recording("T1", [dict(OPEN, url="http://slot2.localhost:8102/orders/42"), TOTAL,
                                                     dict(NAME, text="flow-test-acme-2")]))
    check(fb.steps(card, "B1", "T1") == "same",
          "the before's actions, in order, on another slot and with other typed text, are the same steps")
    write_rec(card, "test-replays", recording("T2", [OPEN, {"do": "click", "target": [
        {"by": "role", "role": "button", "name": "Show total and tax"}]}]))
    check(fb.steps(card, "B1", "T2") == "changed", "a button the change renamed makes the steps changed")
    write_rec(card, "test-replays", recording("T3", [], replayable=False))
    check(fb.steps(card, "B1", "T3") is None and fb.steps(card, "B9", "T1") is None,
          "a test Flow can't replay, or a before with no recording, says nothing about the steps")
    lines = fb.step_lines(recording("B1", [OPEN, TOTAL, dict(NAME, text="flow-test-acme-1")]))
    check(lines == ["start on /orders/42", "open the order: open /orders/42; click the “Show total” button; "
                                           "fill the label “Customer” with “flow-test-acme-1”"],
          "the steps the test pass is given read plainly, with no address of the slot (%r)" % lines)
    check(fb.step_lines(recording("B1", [], replayable=False)) == [], "and none for a recording Flow can't replay")


def liveness_test():
    print("== a pass reads as running only while its process holds it")
    import subprocess
    card = TMP / "alive"
    card.mkdir()
    fb.set_status(card, status="running", base="abc123")
    check(fb.status(card)["status"] == "stopped" and fb.status(card)["why"] == fb.STOPPED_WHY
          and fb.set_status(card, count=1)["status"] == "running",
          "a running status no process holds reads stopped, and is never written back so")
    with fb.running_pass(card):
        check(fb.status(card)["status"] == "running" and fb.pass_running(card), "held, it reads running")
    code = "import sys, time; sys.path.insert(0, %r); import flowbefore as fb\nwith fb.running_pass(%r):\n" \
           "    print('in', flush=True); time.sleep(60)" % (str(ROOT / "lib"), str(card))
    proc = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    proc.stdout.readline()
    alive = fb.status(card)["status"]
    proc.kill()
    proc.wait()
    check(alive == "running" and fb.status(card)["status"] == "stopped",
          "held by another process, it reads running; once that process is killed, stopped (%s)" % alive)


def linked_test():
    print("== a check's link pairs only with the run of the pass it was given")
    rep = {"base": "abc", "pass": "run-2", "befores": {"B1": {"id": "B1"}}}
    check(fb.linked(rep, "B1", "run-2") == {"id": "B1"}, "the same run pairs")
    check(fb.linked(rep, "B1", "run-1") is None and fb.linked(rep, "B1", None) is None,
          "another run, or a link never stamped, does not")
    check(fb.linked(dict(rep, **{"pass": None}), "B1", None) == {"id": "B1"},
          "a report and a link from before runs were stamped still pair")
    check(fb.linked(rep, "B9", "run-2") is None and fb.linked(None, "B1", "run-2") is None,
          "a before the report doesn't have, or no report, is no pair")


def slots_test():
    print("== the card's slot: the old app never runs on anyone's data, and the change's app keeps its own")
    import itertools
    card = TMP / "slots"
    (card / fb.CHECKOUTS / "abc123def456" / "k1" / "shop").mkdir(parents=True)
    wt, mine_old, theirs_old = "/w/shop-ABC-1", str(card / fb.CHECKOUTS / "abc123def456" / "k1" / "shop"), \
        "/flow/tasks/other/base-checkout/0123456789ab/k2/shop"
    holders = [None, wt, mine_old, theirs_old, "/w/shop-ABC-2", "/w/gone"]
    bad = []
    count = 0
    # Every listing of three slots, each held by any of them, running or not.
    for combo in itertools.product(itertools.product(holders, (False, True)), repeat=3):
        slots = [{"number": n + 1, "worktree": h, "running": r and h is not None, "gone": h == "/w/gone"}
                 for n, (h, r) in enumerate(combo)]
        # A worktree holds one slot at most (flow stack set_holder), and one card's checkout one too.
        if [s["worktree"] for s in slots].count(wt) > 1 or [s["worktree"] for s in slots].count(mine_old) > 1:
            continue
        own = next((s for s in slots if s["worktree"] == wt), None)
        if own and own["running"]:
            continue  # the pass never starts while the change's app runs (it stops it first, or is skipped)
        old_running = [s for s in slots if s["worktree"] == mine_old and s["running"]]
        if old_running:
            continue  # before_app stops the card's own old app left running first
        count += 1
        got = fb.old_app_slot(slots, wt, card)
        s = next((x for x in slots if x["number"] == got), None)
        if s is None:
            if own is None and any(not x["running"] for x in slots) or any(
                    not x["running"] and (not x["worktree"] or x["gone"] or x["worktree"] in (mine_old, theirs_old))
                    for x in slots):
                bad.append(("none, though a slot was free", slots))
            continue
        if s["running"]:
            bad.append(("a running slot", slots, got))
        elif s["worktree"] == wt:
            bad.append(("the worktree's own slot, with its data", slots, got))
        elif own and s["worktree"] and not s["gone"] and s["worktree"] not in (mine_old, theirs_old):
            bad.append(("another worktree's data, though the card has its own", slots, got))
    check(count > 100 and not bad, "in %d listings the old app takes no running slot, never the worktree's own, and "
                                   "another worktree's stopped one only while the card holds none (%r)" % (count, bad[:2]))
    slots = [{"number": 1, "worktree": "/w/shop-ABC-2", "running": False}, {"number": 2, "worktree": mine_old,
                                                                           "running": False},
             {"number": 3, "worktree": None, "running": False}]
    check(fb.old_app_slot(slots, wt, card) == 2, "the slot the card's checkout holds is taken first")
    check(fb.old_app_slot([dict(slots[0], running=True), {"number": 2, "worktree": "/w/shop-ABC-3", "running": True}],
                          wt, card) is None, "with every slot running, there is none")
    # Where the change's app starts.
    plan = fb.change_app([{"number": 1, "worktree": wt, "running": False},
                          {"number": 2, "worktree": mine_old, "running": False}], wt, card)
    check(plan == {"wait": False, "stop": [], "keep": True, "prefer": None},
          "the worktree's own slot, its data kept (%r)" % plan)
    plan = fb.change_app([{"number": 2, "worktree": mine_old, "running": True}], wt, card)
    check(plan == {"wait": False, "stop": [2], "keep": False, "prefer": 2},
          "with no pass running, an old app left running is stopped, and its slot taken back (%r)" % plan)
    with fb.running_pass(card):
        plan = fb.change_app([{"number": 2, "worktree": mine_old, "running": True}], wt, card)
    check(plan["wait"] and not plan["stop"], "while a pass runs its old app, the change's app waits for it")
    check(fb.is_checkout(mine_old, card) and not fb.is_checkout(theirs_old, card) and fb.is_checkout(theirs_old)
          and not fb.is_checkout(wt), "a base checkout is told by its folder, the card's own or any card's")


def main():
    try:
        report_test()
        evidence_test()
        status_test()
        stale_test()
        steps_test()
        liveness_test()
        linked_test()
        slots_test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
