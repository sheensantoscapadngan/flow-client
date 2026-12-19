#!/usr/bin/python3
"""Tests how Flow decides which tests show a card's behaviours working (lib/flowshowplan.py, bin/flow show_scenarios,
design.md section 19): python3 tests/showplan_test.py

The one planning pass's answer is parsed and kept; a test that already ran is linked to the rows it shows, and the
record counts it; a row that is a file's text is proven by Flow reading the file; the walkthrough's `scenarios` link
Flow's own test pass to its rows. Task folders are written by hand; no agent runs (tests/run.py show_plan_test runs
`flow test --show` with the stand-in agent).
"""
import json
import time
import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowrecord as fr  # noqa: E402
import flowshowplan as fp  # noqa: E402

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-showplan-tests-")))
failures = []


def read_only(status):
    """The behaviours whose only proof is a reading of the code (the app's shared/showit.ts proofKind 'code'): what
    Show it working is offered for. Since 0.5.0 such a row is `built`, never proven (only what was seen proves)."""
    rec = status.get("record") or {}
    ev = {e.get("id"): e for e in rec.get("evidence") or []}
    seen = lambda e: e.get("kind") in ("test", "observation", "read") and e.get("fresh") is not False \
        and e.get("result") == "holds"  # noqa: E731
    return [b["id"] for b in rec.get("behaviours") or []
            if b.get("status") in ("proven", "built") and not (b.get("shows") or b.get("context") or b.get("origin") == "threatened")
            and [ev[i] for i in b.get("evidence") or [] if i in ev]
            and not any(seen(ev[i]) for i in b.get("evidence") or [] if i in ev)]


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


ROWS = {"S2": {"id": "S2", "statement": "The orders page lists each order", "screen": "S2", "kind": "screens"},
        "FC1": {"id": "FC1", "statement": 'Shows "No orders yet"', "after": "No orders yet", "where": "Orders page",
                "screen": "S2", "code": ["web/orders/List.tsx:12"], "kind": "copy"},
        "FC2": {"id": "FC2", "statement": 'Says "Orders ship within 2 days"', "where": "Shipping docs",
                "code": ["docs/shipping.md:3"], "kind": "copy"},
        "FC3": {"id": "FC3", "statement": 'Says "Returns take 5 days"', "where": "Shipping docs",
                "code": ["docs/shipping.md:9"], "kind": "copy"},
        "R4": {"id": "R4", "statement": "Order numbers match ABC-123", "code": ["lib/ids.py:4"], "kind": "rules"},
        "J1": {"id": "J1", "statement": "A shopper places an order", "kind": "journeys"}}
REPORT = [{"id": "T1", "name": "Orders list", "via": "ui", "did": "opened Orders", "actual": "No orders yet shows",
           "result": "pass", "screenshots": ["test-shots/T1-1.png"], "checks": [{"what": "The list shows", "result": "pass"}]},
          {"id": "T2", "name": "Place an order", "via": "ui", "did": "ordered a lamp", "result": "pass"}]
KEPT = [{"id": "H1", "name": "Order with a note", "via": "ui", "steps": ["Open Orders", "Add a note"],
         "checks": [{"what": "The note shows"}], "proves": ["J1"]}]


def plan_unit_test():
    print("== the planning pass's question and answer")
    q = fp.given(["FC1", "FC2", "FC3", "R4", "J1", "Z9"], ROWS, REPORT + [REPORT[0]], KEPT, "review")
    check([r["id"] for r in q["rows"]] == ["FC1", "FC2", "FC3", "R4", "J1"] and q["asks_for"] == "show",
          "the rows it asks about, in order, and only the card's")
    check(q["rows"][0]["screen"] == {"id": "S2", "what": "The orders page lists each order"}
          and q["rows"][0]["code"] == ["web/orders/List.tsx:12"] and q["rows"][0]["after"] == "No orders yet",
          "each row with the screen it is on and the code that says it")
    check([(t["id"], t.get("added", False)) for t in q["tests"]] == [("T1", False), ("T2", False), ("H1", True)]
          and q["tests"][0]["checks"] == ["The list shows"] and q["tests"][0]["screenshots"] == 1,
          "every test the card has, once each: the pass's own and the kept ones, with their checks")
    answer = {"plan": [
        {"how": "use", "rows": ["FC1", "Z9"], "scenario": "T1"},
        {"how": "use", "rows": ["J1"], "scenario": "T9"},
        {"how": "read", "rows": ["FC2", "FC3"], "file": "`docs/shipping.md:3`", "quote": "Orders ship within 2 days"},
        {"how": "read", "rows": ["FC3"], "file": "docs/shipping.md", "quote": "abc"},
        {"how": "skip", "rows": ["R4"], "why": "a pattern inside the code"},
        {"how": "new", "rows": ["FC1", "J1"], "scenario": {"name": "Place an order", "via": "suite", "steps": ["Order"],
                                                          "checks": ["It is placed"], "proves": ["R4", "Q1"]}},
        {"how": "new", "rows": ["J1"], "scenario": {"name": "Again", "via": "ui", "steps": ["Order"],
                                                   "checks": ["It is placed"]}},
        {"how": "check", "rows": ["FC3"], "scenario": "T1", "what": ""},
        {"how": "guess", "rows": ["FC3"]}]}
    got = fp.parse(answer, q)
    check([(e["how"], e["rows"]) for e in got] == [("use", ["FC1"]), ("read", ["FC2"]), ("skip", ["R4"]),
                                                   ("new", ["J1"])],
          "each row in one entry at most: a test the card lacks, a second draft of a row, a quote too short to find, a "
          "check that says nothing and an unknown answer are dropped")
    read, made = got[1], got[3]["scenario"]
    check(read["file"] == "docs/shipping.md" and read["quote"] == "Orders ship within 2 days",
          "a reading names the file without its line")
    check(made["via"] == "ui" and made["proves"] == ["J1", "R4"] and made["checks"] == [{"what": "It is placed"}],
          "a new test runs in the app and proves its rows first; links to ids the card lacks are dropped")
    try:
        fp.parse({"scenario": {}}, q)
        check(False, "an answer with no plan is refused")
    except fp.PlanError:
        check(True, "an answer with no plan is refused")


def cache_unit_test():
    print("== the answers are kept: the same question is never asked twice")
    d = TMP / "cache"
    d.mkdir()
    q = fp.given(["FC2", "R4"], ROWS, REPORT, [], "build")
    answer = fp.parse({"plan": [{"how": "read", "rows": ["FC2"], "file": "docs/shipping.md", "quote": "Orders ship"},
                                {"how": "skip", "rows": ["R4"], "why": "inside the code"}]}, q)
    check(fp.asked(d, q) is None, "nothing kept yet")
    fp.keep_answer(d, q, answer, ROWS, "2026-12-01T10:00:00")
    check(fp.asked(d, q) == answer and fp.asked(d, dict(q, tests=[])) is None, "kept for that very question only")
    rem = fp.remembered(d, ["FC2", "R4", "J1"], ROWS)
    check(sorted(rem) == ["FC2", "R4"] and rem["FC2"]["how"] == "read" and rem["FC2"]["rows"] == ["FC2"],
          "a row's reading or skip is reused in any later run, without asking")
    changed = dict(ROWS, FC2=dict(ROWS["FC2"], after="Orders ship within 3 days"))
    check(sorted(fp.remembered(d, ["FC2", "R4"], changed)) == ["R4"], "until the row's words change")
    for n in range(fp.ASKED_MAX + 5):
        fp.keep_answer(d, dict(q, n=n), [], ROWS, "2026-12-02T10:%02d:00" % n)
    check(len(fp.load(d)["asked"]) == fp.ASKED_MAX, "only the latest answers are kept")


def links_unit_test():
    print("== a test that already showed a row is linked to it")
    d = TMP / "links"
    d.mkdir()
    fp.link(d, ROWS, [{"how": "use", "rows": ["FC1", "Z9"], "scenario": "T1"},
                      {"how": "check", "rows": ["J1"], "scenario": "T2", "what": "The order shows its number"}])
    behaviours = list(ROWS.values())
    check(fp.linked(d, behaviours, REPORT) == {"T1": ["FC1"]},
          "a use links at once; one more check links only once a run of the test reported it")
    ran = [REPORT[0], dict(REPORT[1], checks=[{"what": "the order  shows its number", "result": "pass"}])]
    check(fp.linked(d, behaviours, ran) == {"T1": ["FC1"]}, "the check's words must be the same")
    ran = [REPORT[0], dict(REPORT[1], checks=[{"what": "The order shows its number", "result": "pass"}])]
    check(fp.linked(d, behaviours, ran) == {"T1": ["FC1"], "T2": ["J1"]}, "then it links")
    reworded = [dict(b, statement="Something else") if b["id"] == "FC1" else b for b in behaviours]
    check(fp.linked(d, reworded, REPORT) == {} and fp.linked(d, behaviours, REPORT[1:]) == {},
          "a link holds while the row's words and the test are the same")
    check(fp.linked(TMP / "none", behaviours, REPORT) == {}, "no file, no links")
    # A later pass numbered every test anew: T1 now names another test, so the link made against the old T1 is dropped.
    check(all(isinstance(ln.get("at"), str) for ln in fp.load(d)["links"].values()), "each link keeps when it was made")
    fs = fp.flowscenarios
    fs.record(d, [dict(REPORT[0], name="Refund an order twice", did="opened an order, refunded it twice")],
              at="2000-01-01T00:00:00")
    check(fp.linked(d, behaviours, REPORT) == {"T1": ["FC1"]}, "a link made after the test's id took its meaning holds")
    fs.record(d, [dict(REPORT[0], name="Refund an order twice", did="opened an order, refunded it twice")],
              at="2999-01-01T00:00:00", before={"items": {"T1": dict(REPORT[0], since="2000-01-01T00:00:00",
                                                                     epoch=1)}})
    check(fs.registry(d)["items"]["T1"]["epoch"] == 2 and fp.linked(d, behaviours, REPORT) == {},
          "a link made before the test's id took another meaning no longer counts")


def found_unit_test():
    print("== Flow reads the file for a row's words")
    wt = TMP / "wt"
    (wt / "docs").mkdir(parents=True)
    (wt / "docs" / "shipping.md").write_text("# Shipping\n\nOrders ship\nwithin 2 days — “usually”.\n")
    (TMP / "outside.md").write_text("Orders ship within 2 days")
    os.symlink(str(TMP / "outside.md"), str(wt / "docs" / "link.md"))
    check(fp.found_in([TMP / "other", wt], "./docs/shipping.md", 'Orders ship within 2 days - "usually"')
          == (str(wt), "docs/shipping.md"), "found across lines, with plain quote marks and dashes, in any of the worktrees")
    check(fp.found_in([wt], "docs/shipping.md", "Orders ship within 3 days") is None, "words that are not there")
    check(fp.found_in([wt], "../outside.md", "Orders ship") is None
          and fp.found_in([wt], str(TMP / "outside.md"), "Orders ship") is None
          and fp.found_in([wt], "docs/link.md", "Orders ship") is None,
          "never a file outside the worktrees, by a path or a link")
    check(fp.found_in([wt], "docs/shipping.md", "Or") is None, "a quote too short to mean anything")


def record_unit_test():
    print("== the record counts Flow's own tests and readings")
    d = TMP / "rec"
    (d / "test-shots").mkdir(parents=True)
    (d / "test-shots" / "T1-1.png").write_bytes(b"png")
    report = [{"id": "T1", "name": "Orders list", "via": "ui", "result": "pass", "screenshots": ["test-shots/T1-1.png"]},
              {"id": "T2", "name": "Place an order", "via": "ui", "result": "pass"}]
    (d / "test-report.md").write_text("# Tests\n\n```json\n%s\n```\n" % json.dumps(
        {"report": "test-report", "scenarios": report}))
    sections = [
        {"id": "flows", "title": "Under the hood", "md": "", "raw": "", "check": {"claims": 2, "flagged": 0},
         "data": {"part": "flows", "journeys": [{"id": "J1", "title": "Ordering", "statement": "A shopper places an "
                                                 "order and sees its number.", "scenarios": ["T2"]}]}},
        {"id": "feel", "title": "Feel", "md": "", "raw": "", "check": {"claims": 2, "flagged": 0},
         "data": {"part": "feel", "copy": [
             {"id": "FC1", "where": "Orders page", "text": "No orders yet", "scenarios": ["T1"]},
             {"id": "FC2", "where": "Shipping docs", "text": "Orders ship within 2 days", "ref": "docs/shipping.md:3"},
             {"id": "FC3", "where": "Orders page, footer", "text": "Prices include tax"}]}}]
    # Written once the test pass had reported, as each part says (bin/flow part_written): its links hold.
    written = time.strftime("%Y-%m-%dT%H:%M:%S")
    (d / "walkthrough.json").write_text(json.dumps({"generated": "2026-12-01 10:00", "sections": [
        dict(s, written=written) for s in sections]}))
    status = {"task": {"name": "rec", "kind": "review"}, "stages": [{"name": "test", "status": "done"}],
              "walkthrough": {"fresh": True, "code_fresh": True},
              "test": {"status": "done", "scenarios": [{"id": "T1", "fresh": True}, {"id": "T2", "fresh": True}]}}
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    ev = {e["id"]: e for e in rec["evidence"]}
    check("J1" in ev["test:T2"]["proves"] and "FC1" in ev["test:T1"]["proves"],
          "a journey and the words on a page name the tests that showed them, and those tests are their proof")
    check(read_only({"record": rec}) == ["FC2", "FC3"], "so only the rows no test showed are left to show")
    rows = {b["id"]: b for b in rec["behaviours"]}
    fp.link(d, rows, [{"how": "use", "rows": ["FC3"], "scenario": "T1"}])
    wt = TMP / "rec-wt"
    (wt / "docs").mkdir(parents=True)
    (wt / "docs" / "shipping.md").write_text("Orders ship within 2 days.\n")
    fr.add_reading(d, ["FC2"], "docs/shipping.md", "Orders ship within 2 days", "abc", root=wt)
    rec = fr.build(d, status, diff_hash="abc", head="h1")
    ev = {e["id"]: e for e in rec["evidence"]}
    check("FC3" in ev["test:T1"]["proves"], "a test a show run linked to a row is its proof too")
    check(ev["read:1"]["kind"] == "read" and ev["read:1"]["proves"] == ["FC2"] and ev["read:1"]["fresh"]
          and ev["read:1"]["observed"] == "docs/shipping.md says “Orders ship within 2 days”"
          and "read:1" in {b["id"]: b for b in rec["behaviours"]}["FC2"]["evidence"],
          "Flow's reading of the docs page is FC2's evidence")
    check(read_only({"record": rec}) == [], "and nothing is left to show in the app")
    fr.add_reading(d, ["FC2"], "docs/shipping.md", "Orders ship within 2 days", "def", root=wt)
    later = fr.build(d, status, diff_hash="xyz", head="h2")
    read = {e["id"]: e for e in later["evidence"]}["read:1"]
    check([e["id"] for e in later["evidence"] if e["kind"] == "read"] == ["read:1"] and read["fresh"]
          and "root" not in read and {b["id"]: b for b in later["behaviours"]}["FC2"]["status"] == "built",
          "read again, it takes the place of the last reading; and it holds after other changes while the file still "
          "says those words")
    (wt / "docs" / "shipping.md").write_text("Orders ship within 3 days.\n")
    later = fr.build(d, status, diff_hash="xyz", head="h2")
    check(not {e["id"]: e for e in later["evidence"]}["read:1"]["fresh"],
          "once the file says something else, the reading is out of date")


def by_screen_unit_test():
    print("== the rows a test is drafted for when the planning pass gives no answer")
    check(fp.by_screen(["FC1", "FC2", "J1", "S2", "FC3", "R4"], ROWS)
          == [["FC1", "S2"], ["FC2", "FC3"], ["J1"], ["R4"]],
          "the rows on one screen are one test, and so are the words of one file; a row with neither is on its own")


try:
    plan_unit_test()
    cache_unit_test()
    links_unit_test()
    found_unit_test()
    record_unit_test()
    by_screen_unit_test()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
sys.exit(1 if failures else 0)
