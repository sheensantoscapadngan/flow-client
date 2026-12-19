#!/usr/bin/env python3
"""Decisions by what needs attention (lib/flowattention.py, app/docs/shapes-decisions.md), on the invented shop-orders
card (tests/fixtures/decisions/shop-orders, an overlay on tests/fixtures/page/shop-orders): each a check on what the
person is shown, never on a model.

    python3 tests/attention_test.py                       the checks
    python3 tests/attention_test.py --write-app-fixture   writes app/fixtures/record/shop-orders-decisions.json too
"""
import json
import os
import re
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
sys.path.insert(0, str(ROOT / "tests"))
import flowrecord as fr  # noqa: E402
import page_test  # noqa: E402

FIXTURE = ROOT / "tests" / "fixtures" / "decisions" / "shop-orders"
APP_FIXTURE = ROOT / "app" / "fixtures" / "record" / "shop-orders-decisions.json"
TMP = tempfile.mkdtemp(prefix="flow-attention-tests-")
page_test.TMP = TMP
NAMES = {"review": "review-order-search", "build": "ABC-123"}
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def card(variant, name=None):
    """A task folder of the fixture's `variant` (review or build): the page fixture's, with the variant's overlay."""
    d, status = page_test.task(name or "%s-%s" % (variant, len(os.listdir(TMP))))
    v = FIXTURE / variant
    status.update(json.loads((v / "status.json").read_text()))
    (d / "status.json").write_text(json.dumps(status))
    (d / "record.json").write_text((v / "record.json").read_text())
    walk = json.loads((d / "walkthrough.json").read_text())
    next(s for s in walk["sections"] if s["id"] == "flows")["data"]["decisions"] = json.loads(
        (v / "flows-decisions.json").read_text())
    (d / "walkthrough.json").write_text(json.dumps(walk))
    if (v / "plan.md").exists():
        shutil.copy(str(v / "plan.md"), str(d / "plan.md"))
    if (v / "report-decisions.json").exists():
        links = json.loads((v / "report-decisions.json").read_text())
        text = (d / "test-report.md").read_text()
        block = list(re.finditer(r"```json[^\n]*\n(.*?)\n```", text, re.S))[-1]
        data = json.loads(block.group(1))
        for sc in data["scenarios"]:
            if sc["id"] in links:
                sc["decisions"] = links[sc["id"]]
        (d / "test-report.md").write_text(text[:block.start(1)] + json.dumps(data, indent=1) + text[block.end(1):])
    return d, status


def build(d, status, asks=None):
    return fr.build(d, status, diff_hash="abc", head="h1", asks=asks)


def by_id(rec):
    return {x["id"]: x for x in rec["decisions"]}


# ---------------------------------------------------------------------------------------------- roles and basis

def roles_test():
    print("== each decision is what it is: a call on a finding, a fault, an answer, a note, or a choice")
    d, status = card("review")
    ds = by_id(build(d, status))
    check(all(ds[k]["role"] == "finding" for k in ("BUG-1@a1b2c3", "TEST-3@6d7e8f", "SEC-1@9f8e7d", "UX-1@5e6f70")),
          "every triage call, open or decided, is its finding's (%s)" % {k: v["role"] for k, v in ds.items()})
    check(ds["rec:1"]["role"] == "answer", "the answer to a point worth raising is answered in place")
    check(ds["rec:2"]["role"] == "note" and ds["rec:2"]["kind"] == "process" and ds["rec:2"]["followed"] is None,
          "a remark about Flow recorded before notes existed is a note, with nothing to see running (%s)"
          % {k: ds["rec:2"].get(k) for k in ("role", "kind", "followed")})
    check(all(ds["walkthrough:DC%d" % i].get("chosen_by") == "author" for i in range(1, 7)),
          "on someone else's PR, the walkthrough's choices are the author's, as Flow read them")
    check(ds["walkthrough:DC4"]["code"] == ["src/orders/address.js:8"],
          "a walkthrough choice says where the code makes it")
    d, status = card("build")
    ds = by_id(build(d, status))
    check(ds["SEC-1@9f8e7d"]["role"] == "finding" and ds["UX-2@4c5d6e"]["role"] == "finding",
          "the fix loop's calls are their findings'")
    check(ds["rec:2"]["role"] == "note", "a remark about Flow given as about the work is a note")
    check(not ds["walkthrough:DC2"].get("chosen_by"), "on the person's own change, Flow made its choices")


def basis_test():
    print("== followed is judged only by what a decision was meant to show: never borrowed, never inverted")
    d, status = card("review")
    ds = by_id(build(d, status))
    walks = [ds["walkthrough:DC%d" % i] for i in range(1, 7)]
    check(all((w["followed"] or {}).get("state") is None and w["followed"].get("basis") is None and w["expect"] == []
              for w in walks),
          "a choice of the author's with nothing of its own to see never borrows its journey's tests (%s)"
          % [(w["id"], (w["followed"] or {}).get("state")) for w in walks])
    d, status = card("build")
    ds = by_id(build(d, status))
    check(ds["plan:Q2"]["followed"]["state"] == "not_followed" and ds["plan:Q2"]["followed"]["basis"] == "stated"
          and fr.reliably_not_followed(ds["plan:Q2"]),
          "a plan answer whose stated expectation a failing test names is not followed, reliably (%s)"
          % ds["plan:Q2"]["followed"])
    check(ds["plan:Q3"]["followed"]["state"] == "unchecked" and ds["plan:Q3"]["followed"]["basis"] == "stated",
          "the person's answer no test names yet is not seen yet (%s)" % ds["plan:Q3"]["followed"])
    check(ds["rec:1"]["followed"]["basis"] == "derived" and ds["rec:1"]["expect"][0].get("from") == "J1",
          "the person's own behaviour decision is judged by the behaviour it is about")
    check(ds["deviation:1"]["followed"]["state"] == "unchecked" and ds["deviation:1"]["followed"]["basis"] is None
          and ds["deviation:1"]["expect"] == [],
          "a deviation with nothing said to look for is not seen yet, never borrowed (%s)"
          % ds["deviation:1"]["followed"])
    check(ds["walkthrough:DC3"]["followed"]["state"] is None,
          "Flow's choice about the code, with a passing journey test, has no state (%s)"
          % ds["walkthrough:DC3"]["followed"])
    # Never from a fault: a person's decision about a behaviour that states a defect is not judged by its tests.
    plan = fr.last_block(d / "plan.md")
    plan["open_decisions"][1].pop("expect")
    plan["open_decisions"][1]["about"] = ["R1"]
    (d / "plan.md").write_text("# Plan\n\n```json\n%s\n```\n" % json.dumps(plan))
    q2 = by_id(build(d, status))["plan:Q2"]
    check(q2["expect"] == [] and q2["followed"]["state"] == "unchecked",
          "a decision only about a fault takes nothing to look for from it (%s)" % q2["followed"])


def weightless_test():
    print("== notes and faults are never weighed: the conflict check, decided before and the feed leave them out")
    d, status = card("build")
    rec = build(d, status)
    given = fr.check_input(rec, by_id(rec)["rec:1"])
    check("rec:2" not in [x["id"] for x in given["card_decisions"]] and "plan:Q3" in [x["id"] for x in
                                                                                      given["card_decisions"]],
          "the conflict check is not given the note (%s)" % [x["id"] for x in given["card_decisions"]])
    other = {"card": "shop-other", "title": "Search your orders by note", "record": rec}
    before = fr.decided_before([other], "Search orders by note: how Flow lists a test's recordings", "ABC-123")
    check(not [b for b in before if b["uid"].endswith("/rec:2")],
          "decided before never offers a note to a later plan (%s)" % [b["uid"] for b in before])
    items, _ = fr.recent([other], {})
    check(not [i for i in items if i["uid"].endswith("/rec:2")], "the feed of what changed leaves notes out")
    check(fr.check_input(rec, {"id": "rec:9"})["card_decisions"] and
          not [x for x in fr.check_input({"decisions": [{"id": "x", "status": "current", "kind": "process",
                                                          "chosen": "y"}]}, {"id": "rec:9"})["card_decisions"]],
          "a record stored before roles: a decision about the work is a note")


def main():
    try:
        roles_test()
        basis_test()
        weightless_test()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
