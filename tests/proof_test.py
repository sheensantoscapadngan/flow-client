#!/usr/bin/python3
"""Tests lib/flowproof.py (a card's record of proof, test-record.json): python3 tests/proof_test.py

A pass's results merged into the record scenario by scenario, a card from before the record read from its last report,
what a result rests on worked out from the files its test went through, a pass that left out what it had to run, and
a scenario whose code left the change. Files written by hand in a throwaway folder; no agents, no git.
"""
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-proof-tests-")))
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import flowproof  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


PAGE = {"id": "T1", "name": "The orders page lists orders", "result": "pass", "parts": ["web/page.js::render"],
        "screenshots": ["test-shots/T1-1-end.png"], "video": "test-videos/T1.webm"}
API = {"id": "T2", "name": "The orders API returns orders", "result": "pass", "parts": ["api/orders.py::list_orders"]}
BARE = {"id": "T3", "name": "Sign-in still works", "result": "pass"}


def report(folder, scenarios, **beside):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "test-report.md").write_text("# Tests\n\nWhat this pass saw.\n\n```json\n%s\n```\n" % json.dumps(
        dict({"report": "test-report", "scenarios": scenarios}, **beside)))


def merge_test():
    print("== a pass's results are merged into the record, scenario by scenario")
    first, ran = flowproof.merge({}, {"report": "test-report", "scenarios": [PAGE, API, BARE], "has_app": True})
    check(ran == ["T1", "T2", "T3"] and [s["id"] for s in first["scenarios"]] == ["T1", "T2", "T3"]
          and first["v"] == flowproof.V and "report" not in first and first["has_app"] is True,
          "the first pass's scenarios are the record")
    again, ran = flowproof.merge(first, {"scenarios": [dict(API, result="fail", note="500 on an empty list")]})
    by = {s["id"]: s for s in again["scenarios"]}
    check(ran == ["T2"] and [s["id"] for s in again["scenarios"]] == ["T1", "T2", "T3"] and by["T2"]["result"] == "fail"
          and by["T1"] == PAGE and by["T3"] == BARE,
          "a pass that ran one scenario replaces that result in place; every other keeps its result, its screenshots "
          "and its recording")
    new, ran = flowproof.merge(again, {"scenarios": [{"id": "T4", "name": "Export", "result": "pass"}]})
    check([s["id"] for s in new["scenarios"]] == ["T1", "T2", "T3", "T4"] and ran == ["T4"],
          "a scenario the record did not have joins at the end")
    only, ran = flowproof.merge(first, {"scenarios": [dict(PAGE, result="fail"), dict(API, result="fail")]}, ids=["T2"])
    check(ran == ["T2"] and {s["id"]: s["result"] for s in only["scenarios"]} == {"T1": "pass", "T2": "fail", "T3": "pass"},
          "a result for a scenario the pass was not running is left out")
    kept, _ = flowproof.merge(first, {"scenarios": [API]}, kept={"T1": "the changed file is not on its path"})
    check(kept["kept"] == [{"id": "T1", "why": "the changed file is not on its path"}], "why a scenario was not rerun is kept")
    later, _ = flowproof.merge(kept, {"scenarios": [BARE]})
    check(later["kept"] == kept["kept"], "and stays while it is still not rerun")
    later, _ = flowproof.merge(kept, {"scenarios": [PAGE]})
    check("kept" not in later, "and leaves once it is")
    check(flowproof.merge(first, {"scenarios": []})[0]["scenarios"] == first["scenarios"]
          and flowproof.merge(first, {})[0]["scenarios"] == first["scenarios"],
          "a pass with no result removes nothing")


def read_test():
    print("== the record on disk, and a card from before it")
    d = TMP / "new"
    d.mkdir()
    check(flowproof.read(d) == {} and flowproof.scenarios(d) == [], "a card with no pass has no record")
    data, _ = flowproof.merge({}, {"scenarios": [PAGE, API]})
    flowproof.write(d, data)
    check(flowproof.scenarios(d) == [PAGE, API] and not (d / (flowproof.RECORD + ".tmp")).exists(), "written and read back")
    report(d, [dict(API, result="fail")])
    check({s["id"]: s["result"] for s in flowproof.scenarios(d)} == {"T1": "pass", "T2": "pass"},
          "a pass's report beside the record is never read as the record")
    flowproof.update(d, lambda r: r["scenarios"][0].update(note="seen"))
    check(flowproof.scenarios(d)[0]["note"] == "seen", "update edits the record in place")
    before = (d / flowproof.RECORD).stat().st_mtime_ns
    flowproof.update(d, lambda r: False)
    check((d / flowproof.RECORD).stat().st_mtime_ns == before, "and leaves the file alone when nothing changed")

    old = TMP / "old"
    report(old, [PAGE, API, BARE], logins=[{"where": "/login", "user": "tester@example.com"}],
           kept=[{"id": "T1", "why": "not on its path"}])
    seeded = flowproof.read(old)
    check([s["id"] for s in seeded["scenarios"]] == ["T1", "T2", "T3"] and seeded["scenarios"][0] == PAGE
          and seeded["logins"] and seeded["kept"] and "report" not in seeded and not (old / flowproof.RECORD).exists(),
          "a card from before the record reads it from its last report, which held every result then: nothing it "
          "showed is lost, and nothing is written by reading")
    merged, _ = flowproof.merge(seeded, {"scenarios": [dict(API, result="fail")]})
    flowproof.write(old, merged)
    report(old, [dict(API, result="fail")])
    check({s["id"]: s["result"] for s in flowproof.scenarios(old)} == {"T1": "pass", "T2": "fail", "T3": "pass"},
          "its next pass lands in a record that keeps the earlier results")
    stand_in = TMP / "stand-in"
    stand_in.mkdir()
    (stand_in / "test-report.md").write_text(flowproof.UNTESTED_REPORT + "the app did not start.\n\n```json\n%s\n```\n"
                                             % json.dumps({"scenarios": [dict(PAGE, result="untestable")]}))
    check(flowproof.read(stand_in) == {}, "the stand-in an older Flow wrote for a pass that did not run holds no result")
    broken = TMP / "broken"
    broken.mkdir()
    (broken / flowproof.RECORD).write_text("{not json")
    check(flowproof.read(broken) == {}, "an unreadable record is no record, never an error")


def rests_test():
    print("== what a result rests on is worked out from the files its test went through")
    check(flowproof.covers(PAGE) == ["web/page.js"] and flowproof.covers(BARE) == []
          and flowproof.covers({"parts": ["a.py::f", "a.py::g", "b.py", 3, ""]}) == ["a.py", "b.py"],
          "a scenario covers the files of the changed parts it went through, each once")
    check(flowproof.reached(PAGE, ["web/page.js", "README.md"]) and not flowproof.reached(PAGE, ["api/orders.py"])
          and flowproof.reached(API, ["api/orders.py"]) and not flowproof.reached(API, ["web/page.js"]),
          "a change reaches a scenario when it changes a file the scenario covers, and no other")
    check(flowproof.reached(BARE, ["api/orders.py"]) and not flowproof.reached(BARE, ["docs/guide.md", "tests/test_orders.py"])
          and not flowproof.reached(BARE, []),
          "a scenario with no record of what it covers is reached by any change to the app's code, never by docs or "
          "the repository's tests alone")
    check(flowproof.reached(PAGE, None) and flowproof.reached(BARE, None), "when git cannot say what changed, everything is reached")
    check(flowproof.narrowed(["T1", "T2"], {"scenarios": [API]}) == ["T1"]
          and flowproof.narrowed(["T1"], {"scenarios": [dict(PAGE, result="untestable", note="the page needs a login")]}) == []
          and flowproof.narrowed([], {"scenarios": []}) == [],
          "a pass that left out a scenario it had to run narrowed the scope; one it could not run and said why did not")


def gone_test():
    print("== a scenario whose code left the change is gone, worked out from the diff")
    record, _ = flowproof.merge({}, {"scenarios": [PAGE, API, BARE]})
    check(flowproof.gone(record, PAGE, ["web/page.js", "api/orders.py"]) is None
          and flowproof.gone(record, PAGE, ["api/orders.py"]) == flowproof.GONE_FROM_DIFF,
          "gone once no file it covers is in the change's diff, and not before")
    check(flowproof.gone(record, PAGE, None) is None, "never when git cannot say what the diff holds")
    check(flowproof.gone(record, BARE, []) is None, "a scenario with no record of what it covers is not gone by itself")
    said, _ = flowproof.merge(record, {"scenarios": [API], "gone": [
        {"id": "T1", "why": "the page was dropped"}, {"id": "T3", "why": " sign-in moved to\nanother change "},
        {"id": "T2", "why": "ran just now"}, {"id": "T9", "why": "never there"}, {"id": "T3"}]})
    check(said.get("gone") == {"T1": {"why": "the page was dropped"}, "T3": {"why": "sign-in moved to another change"}},
          "a pass may say a scenario no longer applies, with a reason; never one it just ran, or one the card never had")
    check(flowproof.gone(said, BARE, ["web/page.js"]) == "sign-in moved to another change",
          "its word counts where Flow has no record of what the scenario covers")
    check(flowproof.gone(said, PAGE, ["web/page.js"]) is None,
          "and never while a file the scenario covers is still in the diff")
    back, _ = flowproof.merge(said, {"scenarios": [BARE]})
    check("T3" not in (back.get("gone") or {}) and [s["id"] for s in back["scenarios"]] == ["T1", "T2", "T3"],
          "a pass that runs it again brings it back; gone never took it out of the record")


try:
    for suite in (merge_test, read_test, rests_test, gone_test):
        if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
            suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
