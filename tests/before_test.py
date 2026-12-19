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


def main():
    try:
        report_test()
        evidence_test()
        status_test()
        stale_test()
        steps_test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
