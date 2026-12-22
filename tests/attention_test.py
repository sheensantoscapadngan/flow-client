#!/usr/bin/env python3
"""Decisions by what needs attention (lib/flowattention.py, app/docs/shapes-decisions.md), on the invented shop-orders
card (tests/fixtures/decisions/shop-orders, an overlay on tests/fixtures/page/shop-orders): each a check on what the
person is shown, never on a model.

    python3 tests/attention_test.py                       the checks
    python3 tests/attention_test.py --write-app-fixture   writes app/fixtures/record/shop-orders-decisions.json too
    ATTENTION_LIB=<an older lib folder> python3 tests/attention_test.py --guards
                                                          the guards alone, against that engine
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
# ATTENTION_LIB runs the guards against another engine's lib folder (an older release's, to see each guard fail there).
if os.environ.get("ATTENTION_LIB"):
    sys.path.insert(0, os.environ["ATTENTION_LIB"])
import flowrecord as fr  # noqa: E402
import flowpage  # noqa: E402,F401
import flowplain  # noqa: E402,F401
import page_test  # noqa: E402
try:
    import flowattention as fa  # noqa: E402
except ImportError:
    fa = None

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


def keep_answers(d, status, variant):
    """Builds the card once to gather what the passes are asked, answers them from the fixture's answer files as the
    passes would, and keeps the answers (lib/flowattention.py keep)."""
    asks = {}
    build(d, status, asks)
    path = FIXTURE / variant / "same-decisions-answer.json"
    if asks.get("same_decisions") and path.exists():
        fa.keep(d, fa.SAME_FILE, fa.parse_same(json.loads(path.read_text()), asks["same_decisions"]))
    return asks


def fold_test():
    print("== one decision, one entry: links, then words, then the same-decisions pass")
    d, status = card("build")
    asks = {}
    ds = by_id(build(d, status, asks))
    check("walkthrough:DC1" not in ds and [a["id"] for a in ds["plan:Q1"]["also"]] == ["walkthrough:DC1"]
          and ds["plan:Q1"]["also"][0]["role"] == "same_as" and ds["plan:Q1"]["also"][0]["same_as"] == "plan:Q1",
          "a walkthrough row that names the plan answer it restates is folded into it, with no model (%s)"
          % ds["plan:Q1"].get("also"))
    asked = [a["given"]["id"] for a in asks.get("same_decisions") or []]
    check("plan:Q1|rec:1" in asked and ds["rec:1"]["status"] == "current" and ds["plan:Q1"]["status"] == "current",
          "a chat decision in other words about the same behaviour is asked of the pass, and stays apart until it "
          "answers (%s)" % asked)
    check(not [a for a in asked if a.split("|")[0].startswith("walkthrough:") and a.split("|")[1].startswith(
        "walkthrough:")], "two of the walkthrough's own rows are never asked about each other")
    fa.keep(d, fa.SAME_FILE, fa.parse_same(json.loads((FIXTURE / "build" / "same-decisions-answer.json").read_text()),
                                           asks["same_decisions"]))
    asks = {}
    ds = by_id(build(d, status, asks))
    rec1 = ds["rec:1"]
    check(rec1["status"] == "current" and ds["plan:Q1"]["superseded_by"] == "rec:1"
          and [a["id"] for a in rec1["also"]] == ["walkthrough:DC1"] and not asks.get("same_decisions"),
          "once the pass says they are one, the person's newest answer leads, the plan answer is its earlier answer, "
          "and the walkthrough's restatement is in its also; nothing is asked again (%s)"
          % {k: ds[k].get("superseded_by") for k in ("plan:Q1", "rec:1")})
    # A pair the pass says disagrees is a conflict on the newer one.
    d, status = card("build")
    asks = {}
    build(d, status, asks)
    given = next(a for a in asks["same_decisions"] if a["given"]["id"] == "plan:Q1|rec:1")
    fa.keep(d, fa.SAME_FILE, fa.parse_same({"pairs": [{"a": "plan:Q1", "b": "rec:1", "same": "disagree",
                                                       "why": "One runs it on the server, the other avoids it."}]},
                                           [given]))
    rec = build(d, status)
    ds = by_id(rec)
    check(ds["rec:1"]["conflicts"] == ["plan:Q1"] and fr.conflict_groups(rec)
          and "server" in ds["rec:1"]["conflict_details"][0]["why"],
          "a pair the pass says disagrees is a conflict to settle (%s)" % ds["rec:1"]["conflicts"])
    # A walkthrough row that says it goes against the person's answer is a conflict too, with no model.
    walk = json.loads((d / "walkthrough.json").read_text())
    rows = next(s for s in walk["sections"] if s["id"] == "flows")["data"]["decisions"]
    rows[3]["against"] = "plan:Q3"
    (d / "walkthrough.json").write_text(json.dumps(walk))
    ds = by_id(build(d, status))
    check("plan:Q3" in ds["walkthrough:DC4"]["conflicts"], "a row that goes against an answer conflicts with it")
    # The person answers a row's own question the other way, in its words: the row says how the code goes, so the
    # change does not follow the answer. One conflict, on the person's answer, and the row nowhere else; never folded.
    d, status = card("build")
    row = by_id(build(d, status))["walkthrough:DC4"]
    said = fr.add_decision(d, {"question": row["question"], "chosen": "A new paging helper", "who": "user"})
    rec = build(d, status)
    ds = by_id(rec)
    folded = [x["id"] for x in rec["decisions"] for a in x.get("also") or [] if a["id"] == "walkthrough:DC4"]
    check(ds[said["id"]]["status"] == "current" and ds.get("walkthrough:DC4", {}).get("status") == "current"
          and not folded
          and ds[said["id"]]["conflicts"] == ["walkthrough:DC4"],
          "the person's answer the other way to a row's question leads, with the row as its conflict, never folded "
          "into it (%s, folded into %s)" % (ds[said["id"]]["conflicts"], folded))
    att = rec["attention"]
    look = {x["id"]: x for x in att["look"]}
    shown = [x["id"] for x in att["look"]] + att["rest"]["ids"]
    check(look.get(said["id"], {}).get("why") == "conflict" and look[said["id"]]["with"] == ["walkthrough:DC4"]
          and "walkthrough:DC4" not in shown,
          "the conflict is shown once, on the person's answer, and the row only in it (%s)" % shown)
    # The pass's answer counts only for the pairs it was given, each once.
    got = fa.parse_same({"pairs": [{"a": "plan:Q1", "b": "rec:1", "same": "maybe"},
                                   {"a": "plan:Q1", "b": "x", "same": "decision"},
                                   {"a": "rec:1", "b": "plan:Q1", "same": "different", "extra": 1},
                                   {"a": "plan:Q1", "b": "rec:1", "same": "decision"}], "row": "nope"}, [given])
    check(list(got.values()) == [{"same": "different", "why": ""}],
          "a pair it was not given, a made-up answer, an extra field or a second answer for a pair changes nothing, "
          "and a pair counts either way round (%s)" % got)


def answered(variant, name=None):
    """The fixture's card with both passes answered from its answer files, as `flow record --plain` leaves it:
    (task folder, status, record)."""
    d, status = card(variant, name)
    if fa is not None:
        keep_answers(d, status, variant)
        asks = {}
        build(d, status, asks)
        look = json.loads((FIXTURE / variant / "second-look-answer.json").read_text())
        fa.keep(d, fa.LOOK_FILE, fa.parse_look(look, asks.get("second_look")),
                [fa.input_key(a["given"]) for a in asks.get("second_look") or []])
    return d, status, build(d, status)


# ---------------------------------------------------------------------------------------------- record.attention

def attention_test():
    print("== record.attention: what needs the person, what is worth a second look, and the rest")
    d, status, rec = answered("review")
    att = rec["attention"]
    look = {x["id"]: x for x in att["look"]}
    check(set(look) == {"walkthrough:DC4", "walkthrough:DC5"} and look["walkthrough:DC4"]["effect"]
          and all(x["why"] == "unasked" and x["judged"] for x in look.values()),
          "on a review, the author's choices a reviewer would want to look at again are listed with what would "
          "differ: one people see, one costly and contested (%s)" % sorted(look))
    check(att["rest"]["ids"] == ["walkthrough:DC6", "rec:1"] and att["notes"] == ["rec:2"],
          "the choice nothing is wrong with and the person's answer wait under the rest; the note apart (%s)"
          % att["rest"]["ids"])
    check(att["needs"] == ["TEST-3@6d7e8f", "SEC-1@9f8e7d", "fault:DC2", "raise:RP3"],
          "what needs the person: the findings no Doesn't work row decides, the fault no point is at, and the "
          "point a fault is at (%s)" % att["needs"])
    check(rec["summary"]["attention"] == {"look": 2, "rest": 2, "unseen": 0}, "the summary counts the groups")
    d, status, rec = answered("build")
    att = rec["attention"]
    look = {x["id"]: x for x in att["look"]}
    check(set(look) == {"deviation:1", "SEC-1@9f8e7d"} and look["SEC-1@9f8e7d"]["why"] == "set_aside"
          and look["deviation:1"]["why"] == "unasked",
          "on a build, the deviation people would notice, and the serious finding the fix loop set aside (%s)"
          % {k: v["why"] for k, v in look.items()})
    check(att["rest"]["count"] == 5 and att["rest"]["unseen"] == 1 and "walkthrough:DC3" in att["rest"]["ids"],
          "a contested choice nobody sees and nothing costly is in the rest; one not seen running yet is counted "
          "(%s)" % att["rest"])
    broken = rec["page"]["broken"]
    check([r["against"] for r in broken] == [["plan:Q2"]] and "plan:Q2" not in look
          and "plan:Q2" not in att["rest"]["ids"],
          "the person's answer the running app breaks is on its Doesn't work row, and only there (%s)"
          % [r["against"] for r in broken])
    check(broken[0]["cause"] and all(set(c) == {"file", "line"} for c in broken[0]["cause"]),
          "a Doesn't work row says where its cause is (%s)" % broken[0]["cause"])


def faults_test():
    print("== a fault is never a choice: it is on the Behaviour page, or it needs the person")
    d, status, rec = answered("review")
    att = rec["attention"]
    of = {f["id"]: f["fault_of"] for f in att["faults"]}
    check(of == {"walkthrough:DC1": "TEST-2@3a4b5c", "walkthrough:DC2": "fault:DC2", "walkthrough:DC3": "raise:RP3"},
          "each choice that is a fault goes to what shows it: a finding at its code, itself, or the point worth "
          "raising it is about (%s)" % of)
    check({o["key"]: o["fault_of"] for o in att["off_page"]} == {"fault:R9": "raise:RP3", "fault:DC2": None},
          "a fault the page does not show is listed with where it is raised (%s)" % att["off_page"])
    ds = by_id(rec)
    check(not [i for i in att["look"] + [{"id": i} for i in att["rest"]["ids"]] if ds[i["id"]]["role"] == "fault"],
          "no fault is listed as a choice")
    line = lambda r: next(x for x in fa.text(r).splitlines() if "Clear the search when Older is pressed (" in x)
    check(line(rec).endswith("(needs you)"), "the CLI says a fault no one answered needs you (%s)" % line(rec))
    # Answered under its key, it no longer needs the person.
    fr.add_decision(d, {"subject": "fault:DC2", "question": "Clear the search when Older is pressed",
                        "chosen": "Comment on it", "who": "user"}, "abc")
    after = build(d, status)
    check("fault:DC2" not in after["attention"]["needs"], "a fault answered under its key is answered")
    check(line(after).endswith("(answered)"), "and the CLI says it is answered, not that it needs you (%s)" % line(after))


# One problem the walkthrough stated twice, as a rule and as a limit, in other words and in other files, and a risk that
# says it a third way. Each row a person answers is one item (`fault:R20`, `risk:RK2`).
CLICKS = "A shopper who clicks Refund two times gets the money back twice"
AT_ONCE = "Nothing locks an order while its refund is paid, so requests that arrive together each pay it out"
PAID_TWICE = "One order can be refunded more than once"


def problems_card(name, risk=False, faults=((CLICKS, "src/refunds/button.js:12"), (AT_ONCE, "src/refunds/pay.js:40"))):
    """The build card with `faults` (statement, code) as the walkthrough's rules R20, R21, ..., and with `risk` the risk
    RK2 to decide beside them: (task folder, status, the faults' keys)."""
    d, status = card("build", name)
    walk = json.loads((d / "walkthrough.json").read_text())
    section = lambda i: next(s for s in walk["sections"] if s["id"] == i)
    keys = []
    for n, (says, at) in enumerate(faults, 20):
        section("rules")["data"]["rules"].append({"id": "R%d" % n, "kind": "limit", "change": "new", "statement": says,
                                                  "evidence": {"scenarios": [], "refs": [at]}, "fault": True})
        keys.append("fault:R%d" % n)
    if risk:
        part = section("risk")
        part["md"] = part["md"].replace("\n\n<details>", "\n| %s | Needs attention | The shop loses money. |\n\n<details>"
                                        % PAID_TWICE, 1)
        part["data"]["decide"].append({"id": "RK2", "risk": PAID_TWICE, "level": "Needs attention",
                                       "what": "The shop loses money."})
    (d / "walkthrough.json").write_text(json.dumps(walk))
    return d, status, keys


def answer(d, key, says, chosen, replaces=(), covers=(), **more):
    """The person's answer to an item, with what its check said it answers again: the decision's id."""
    kind = {"fault": "Fault", "risk": "Risk", "raise": "Raise"}[key.split(":")[0]]
    options = ["Fix it first", "Accept it"] if kind == "Risk" else ["Raise it", "Drop it"]
    body = dict({"subject": key, "question": "%s: %s" % (kind, says), "options": options, "chosen": chosen}, **more)
    if covers:
        body["covers"] = [{"id": k, "title": t} for k, t in covers]
    out = fr.add_decision(d, body, "abc")
    fr.set_check(d, out["id"], {"at": "2026-12-23T09:00:00", "verdict": "clear"}, replaces=list(replaces))
    return out["id"]


def say_same(d, status, same="decision"):
    """Keeps the same-decisions pass's answers for the pairs it is asked: `same` for two of the problem's own items
    (problems_card's), `different` for one of them beside anything else on the card."""
    asks = {}
    build(d, status, asks)
    ours = {"fault:R20", "fault:R21", "risk:RK2"}
    fa.keep(d, fa.SAME_FILE, {fa.input_key(a["given"]): {
        "same": same if set(a["given"]["id"].split("|")) <= ours else "different", "why": "x"}
        for a in asks.get("same_decisions") or [] if "fault:" in a["given"]["id"]})


def stays_answered_test():
    print("== an answered item stays answered: an answer to one item never takes away another item's")
    d, status, (a, b) = problems_card("crossed")
    before = set(build(d, status)["attention"]["needs"])
    check({a, b} <= before, "two faults no failure showed both need an answer (%s)" % sorted(before))
    one = answer(d, a, CLICKS, "Raise it")
    two = answer(d, b, AT_ONCE, "Raise it", replaces=[one])
    rec = build(d, status)
    ds, att = by_id(rec), rec["attention"]
    check(ds[one]["status"] == ds[two]["status"] == "current" and not {a, b} & set(att["needs"])
          and set(att["needs"]) == before - {a, b},
          "the second fault's check says it answers the first again: both stay answered, and neither is asked again "
          "(%s, needs %s)" % ({k: ds[k]["status"] for k in (one, two)}, att["needs"]))
    # A card caught in the loop: each answer's check named the other's, over and over, then one of each.
    d, status, (a, b) = problems_card("caught")
    last = answer(d, a, CLICKS, "Drop it", replaces=["BUG-1@a1b2c3"])
    for key, says, chosen in ((b, AT_ONCE, "Drop it"), (a, CLICKS, "Drop it"), (b, AT_ONCE, "Drop it")):
        last = answer(d, key, says, chosen, replaces=[last])
    one = answer(d, a, CLICKS, "Raise it")
    two = answer(d, b, AT_ONCE, "Raise it", replaces=[one])
    rec = build(d, status)
    now = {x["subject"]: x["id"] for x in rec["decisions"] if x.get("subject") in (a, b) and x["status"] == "current"}
    check(now == {a: one, b: two} and not {a, b} & set(rec["attention"]["needs"]),
          "a record with the crossed answers reads as answered, each with its newest answer (%s, needs %s)"
          % (now, rec["attention"]["needs"]))
    # A risk and a fault, either way round.
    for first in ("fault", "risk"):
        d, status, (a, b) = problems_card("risk-%s" % first, risk=True)
        items = [(a, CLICKS, "Raise it"), ("risk:RK2", PAID_TWICE, "Fix it first")]
        (k1, t1, c1), (k2, t2, c2) = items if first == "fault" else items[::-1]
        one = answer(d, k1, t1, c1)
        two = answer(d, k2, t2, c2, replaces=[one])
        rec = build(d, status)
        ds, cards = by_id(rec), rec["choices"]["cards"]
        check(ds[one]["status"] == ds[two]["status"] == "current" and a not in rec["attention"]["needs"]
              and (cards["risk:RK2"].get("carried") or {}).get("chosen") == "Fix it first",
              "a %s and then the other answered, with a check that says it answers the first again: both stay answered "
              "(%s)" % (first, {k: ds[k]["status"] for k in (one, two)}))


def replaced_test():
    print("== the same question answered again still replaces the earlier answer")
    d, status, (a, _) = problems_card("again", risk=True)
    one = answer(d, a, CLICKS, "Raise it")
    two = answer(d, a, CLICKS + ", again", "Drop it", replaces=[one])
    asked = lambda q, c, **more: fr.add_decision(d, dict({"question": q, "chosen": c}, **more), "abc")["id"]  # noqa: E731
    keeps = asked("How long are exported files kept?", "30 days")
    longer = asked("When does an export expire?", "After 90 days")
    fr.set_check(d, longer, {"verdict": "clear"}, replaces=[keeps])
    change = asked(fr.CHANGE_QUESTIONS[0], "Leave out archived orders", after_build="asked")
    other = asked(fr.CHANGE_QUESTIONS[0], "Show the shop's name", after_build="asked")
    back = asked(fr.CHANGE_QUESTIONS[0], "Keep archived orders after all", after_build="asked")
    fr.set_check(d, back, {"verdict": "clear"}, replaces=[change])
    ds = by_id(build(d, status))
    check(ds[one]["superseded_by"] == two and ds[two]["status"] == "current",
          "a fault answered again under its key: the newer answer stands (%s)" % ds[one]["superseded_by"])
    check(ds[keeps]["superseded_by"] == longer, "a decision on no item that its check says answers another again takes "
          "its place (%s)" % ds[keeps]["superseded_by"])
    check(ds[change]["superseded_by"] == back and ds[other]["status"] == "current",
          "a change to what's built replaces the one its check names, and no other (%s)"
          % {k: ds[k]["status"] for k in (change, other, back)})
    check(fr.replaced_ids(fr.own(d)["decisions"]) == {keeps, change, one},
          "the commands that read the record's file alone go by the same rule (%s)"
          % sorted(fr.replaced_ids(fr.own(d)["decisions"])))
    # A decision on no item takes a risk's answer's place in the record, and the risk is still not asked again.
    risk = answer(d, "risk:RK2", PAID_TWICE, "Accept it")
    later = asked("Can an order be refunded two times?", "No, the second one is refused")
    fr.set_check(d, later, {"verdict": "clear"}, replaces=[risk])
    rec = build(d, status)
    standing = rec["choices"]["cards"]["risk:RK2"]
    check(by_id(rec)[risk]["superseded_by"] == later and (standing.get("carried") or {}).get("id") == risk
          and not rec["choices"]["orphans"],
          "a decision on no item replaces a risk's answer, and the risk stays answered (%s)" % standing)


def one_problem_test():
    print("== one problem, one row: a fault that restates another, or a risk, goes under it, and one answer settles both")
    d, status, (a, b) = problems_card("twice")
    asks = {}
    att = build(d, status, asks)["attention"]
    asked = [x["given"]["id"] for x in asks["same_decisions"] if "fault:" in x["given"]["id"]]
    check({a, b} <= set(att["needs"]) and "%s|%s" % (a, b) in asked,
          "two faults in other words, in other files, stay apart until the same-decisions pass has judged them (%s)"
          % asked)
    off = lambda r: {o["key"]: o for o in r["attention"]["off_page"]}  # noqa: E731
    pair = next(x for x in asks["same_decisions"] if x["given"]["id"] == "%s|%s" % (a, b))
    fa.keep(d, fa.SAME_FILE, fa.parse_same({"pairs": [{"a": b, "b": a, "same": "decision", "why": "One lock settles both."}]},
                                           [pair]))
    rec = build(d, status)
    check(a in rec["attention"]["needs"] and b not in rec["attention"]["needs"] and off(rec)[b]["fault_of"] == a
          and off(rec)[a]["choices"] == [{"id": b, "kind": "fault", "title": AT_ONCE}],
          "once it says they are one problem, they are one row, which says what else it covers (%s)" % off(rec)[a])
    check("the same problem as \u201c%s\u201d: needs you" % CLICKS in fa.text(rec), "and the CLI says so too")
    one = answer(d, a, CLICKS, "Raise it", covers=[(b, AT_ONCE)])
    rec = build(d, status)
    check(not {a, b} & set(rec["attention"]["needs"]) and off(rec)[b]["fault_of"] == a, "one answer settles both")
    # Both keep that answer when a later walkthrough words them so that nothing says they are one any more.
    os.remove(str(d / fa.CHECKS / fa.SAME_FILE))
    rec = build(d, status)
    check(not {a, b} & set(rec["attention"]["needs"]),
          "and both stay answered once nothing folds them any more (%s)" % rec["attention"]["needs"])
    # Answered again on its own, only that one changes.
    two = answer(d, b, AT_ONCE, "Drop it")
    ds = by_id(build(d, status))
    check(ds[one]["status"] == ds[two]["status"] == "current" and {k: x["id"] for k, x in fr.answers_now(
        list(ds.values())).items() if k in (a, b)} == {a: one, b: two},
          "an answer that covered two stands on the one not answered again")
    three = answer(d, a, CLICKS, "Drop it", covers=[(b, AT_ONCE)])
    ds = by_id(build(d, status))
    check(ds[one]["superseded_by"] == ds[two]["superseded_by"] == three,
          "a newer answer whose row covered both replaces each one's earlier answer")

    # Either was answered before they were known to be one: that answer settles the other, whichever leads.
    d, status, (a, b) = problems_card("second-first")
    answer(d, b, AT_ONCE, "Drop it")
    say_same(d, status)
    rec = build(d, status)
    check(off(rec)[a]["fault_of"] == b and not {a, b} & set(rec["attention"]["needs"]),
          "the fault the person answered leads the one they did not (%s)" % off(rec)[a]["fault_of"])

    # A risk leads a fault; an answered fault leads the risk.
    d, status, (a, b) = problems_card("with-risk", risk=True)
    say_same(d, status)
    rec = build(d, status)
    cards = rec["choices"]["cards"]
    check(off(rec)[a]["fault_of"] == off(rec)[b]["fault_of"] == "risk:RK2" and "risk:RK2" in rec["attention"]["needs"]
          and not {a, b} & set(rec["attention"]["needs"])
          and [c["id"] for c in cards["risk:RK2"]["choices"]] == [a, b],
          "faults that restate a risk go under it, and the risk's row says so (%s)" % cards["risk:RK2"])
    d, status, (a, b) = problems_card("before-risk", risk=True)
    answer(d, a, CLICKS, "Raise it")
    say_same(d, status)
    rec = build(d, status)
    check(rec["choices"]["cards"]["risk:RK2"]["under"] == {"choice": a} and off(rec)[b]["fault_of"] == a
          and not {a, b, "risk:RK2"} & set(rec["attention"]["needs"]),
          "a risk that restates a fault already answered goes under the fault, not asked again (%s)"
          % rec["choices"]["cards"]["risk:RK2"])


def different_answers_test():
    print("== two items answered differently keep both answers, and a weak sign folds nothing")
    d, status, (a, b) = problems_card("differ")
    one, two = answer(d, a, CLICKS, "Raise it"), answer(d, b, AT_ONCE, "Drop it")
    say_same(d, status)
    fr.set_check(d, two, {"verdict": "clear"}, replaces=[one])
    rec = build(d, status)
    ds, off = by_id(rec), {o["key"]: o for o in rec["attention"]["off_page"]}
    check(ds[one]["status"] == ds[two]["status"] == "current" and off[a]["fault_of"] is None and off[b]["fault_of"] is None
          and not {a, b} & set(rec["attention"]["needs"]) and not fr.conflict_groups(rec),
          "one problem answered two ways: both rows stay, each with its own answer, and nothing is asked (%s)"
          % {k: off[k]["fault_of"] for k in (a, b)})
    # Answered alike, the check's word that one answers the other again folds them, until the pass says otherwise.
    d, status, (a, b) = problems_card("alike")
    one = answer(d, a, CLICKS, "Raise it")
    answer(d, b, AT_ONCE, "Raise it", replaces=[one])
    off = {o["key"]: o for o in build(d, status)["attention"]["off_page"]}
    check(off[b]["fault_of"] == a, "answered alike, with a check that says one answers the other again: one row (%s)"
          % off[b]["fault_of"])
    say_same(d, status, "different")
    off = {o["key"]: o for o in build(d, status)["attention"]["off_page"]}
    check(off[b]["fault_of"] is None, "the pass, asked exactly that, has the last word")
    # Words alone: at one place or the same, never a sentence alike about something else.
    archived, cancelled = "A shop with archived orders gets no export", "A shop with cancelled orders gets no export"
    for name, faults, one_row in (
            ("alike elsewhere", ((archived, "src/a.js:10"), (cancelled, "src/b.js:90")), False),
            ("same words", ((archived, "src/a.js:10"), (archived + ".", "src/b.js:90")), True),
            ("one place", (("A shop with archived orders gets an empty export", "src/a.js:10"),
                           ("The export of a shop with archived orders is empty", "src/a.js:11")), True),
            ("another number", (("An export over 10 MB is empty", "src/a.js:10"),
                                ("An export over 100 MB is empty", "src/a.js:11")), False)):
        d, status, (a, b) = problems_card("words " + name, faults=faults)
        needs = set(build(d, status)["attention"]["needs"])
        check((b not in needs) is one_row and a in needs, "%s: %s until the pass answers" % (
            name, "one row" if one_row else "two rows"))
        say_same(d, status, "different")
        check({a, b} <= set(build(d, status)["attention"]["needs"]), "%s: two rows once the pass says so" % name)


def keep_test():
    print("== Keep it / Fine as is: a choice kept as it is leaves Worth a second look until it changes")
    d, status, rec = answered("review")
    dc4 = by_id(rec)["walkthrough:DC4"]
    stale = fr.decision_key(dict(dc4, chosen="Keep the search in a cookie"))
    try:
        fr.keep_choice(d, rec["decisions"], "walkthrough:DC4", stale)
        refused = False
    except fr.RecordError:
        refused = True
    check(refused, "a choice that changed since the person saw it is refused")
    for bad in ("rec:2", "TEST-3@6d7e8f", "rec:9"):
        try:
            fr.keep_choice(d, rec["decisions"], bad)
            refused = False
        except fr.RecordError:
            refused = True
        check(refused, "only a current choice is kept as it is (%s refused)" % bad)
    out = fr.keep_choice(d, rec["decisions"], "walkthrough:DC4", fr.decision_key(dc4))
    rec = build(d, status)
    check(out["id"] == "walkthrough:DC4" and by_id(rec)["walkthrough:DC4"]["accepted"]
          and "walkthrough:DC4" not in [x["id"] for x in rec["attention"]["look"]]
          and "walkthrough:DC4" in rec["attention"]["rest"]["ids"],
          "kept, it moves to the rest, marked kept")
    walk = json.loads((d / "walkthrough.json").read_text())
    rows = next(s for s in walk["sections"] if s["id"] == "flows")["data"]["decisions"]
    rows[3]["choice"] = "Keep the search in the page address and in a cookie"
    (d / "walkthrough.json").write_text(json.dumps(walk))
    rec = build(d, status)
    check(not by_id(rec)["walkthrough:DC4"].get("accepted"), "a choice rewritten since is not kept any more")


def look_test():
    print("== the second look: only the choices made without the person, judged once per input, and robust")
    d, status = card("review")
    asks = {}
    rec = build(d, status, asks)
    given = asks["second_look"]
    check(sorted(a["given"]["id"] for a in given) == ["walkthrough:DC4", "walkthrough:DC5", "walkthrough:DC6"]
          and all(a["given"]["by"] == "author" for a in given),
          "only the author's current choices are asked, never a fault, a finding or the person's answer (%s)"
          % [a["given"]["id"] for a in given])
    check([x["id"] for x in rec["attention"]["look"] if not x["judged"]] == [
        i for i in ("walkthrough:DC4", "walkthrough:DC5", "walkthrough:DC6")
        if by_id(rec)[i]["kind"] == "behaviour"],
          "until it answers, a choice about what people see is listed, marked not judged")
    got = fa.parse_look({"choices": [{"id": "walkthrough:DC4", "sees": "yes", "costly": 1, "effect": 5},
                                     {"id": "walkthrough:DC4", "sees": True}, {"id": "x", "sees": True},
                                     {"id": "walkthrough:DC6", "sees": False, "effect": "See `src/a.js` (DC6)"}]},
                        given)
    check(list(got.values()) == [{"sees": False, "costly": False, "contested": False, "effect": ""}] * 2,
          "a flag is yes only when it says true; one answer per choice; an unknown id is dropped; an effect with code "
          "or ids is left out (%s)" % got)
    fa.keep(d, fa.LOOK_FILE, {}, [fa.input_key(a["given"]) for a in given])
    asks = {}
    rec = build(d, status, asks)
    check(not asks.get("second_look") and [x["judged"] for x in rec["attention"]["look"]] == [
        False] * len(rec["attention"]["look"]),
          "a choice it was asked and left out is not asked again, and stays listed as not judged")


def text_test():
    print("== flow record --attention says it in plain words")
    _, _, rec = answered("review")
    words = fa.text(rec)
    check("Needs you (4)" in words and "Worth a second look (2)" in words and "Decided, nothing wrong (2)" in words,
          "each group with its count")
    check(not re.search(r"\b(?:walkthrough|rec|plan|raise|fault|deviation):\w|[A-Z]+-\d+@", words),
          "no id reaches the person (%s)" % re.findall(r"\b\w+:\w+", words)[:5])


def one_place_test():
    print("== one place: the open list has the last word on what needs the person")
    _, _, rec = answered("build")
    check("SEC-1@9f8e7d" in [x["id"] for x in rec["attention"]["look"]],
          "on its own, the record lists the serious finding the fix loop set aside as worth a second look")
    items = [{"kind": "finding", "key": "SEC-1@9f8e7d", "title": "A search reads every shop's orders",
              "tab": "decisions", "needs": True},
             {"kind": "conflict", "key": "deviation:1|plan:Q3", "decision": "deviation:1", "title": "x",
              "tab": "decisions", "needs": True},
             {"kind": "finding", "key": "UX-2@4c5d6e", "title": "y", "tab": "decisions", "needs": False}]
    fa.one_place(rec, items)
    att = rec["attention"]
    check(att["needs"] == ["SEC-1@9f8e7d", "deviation:1|plan:Q3"] and not att["look"]
          and rec["summary"]["attention"]["look"] == 0,
          "once the open list says the finding and a conflict wait on the person, they are only under needs (%s)"
          % {"needs": att["needs"], "look": [x["id"] for x in att["look"]]})
    words = fa.text(rec, items)
    check("A search reads every shop's orders" in words and "Worth a second look (0)" in words,
          "the plain words name them by the open list's titles")


# ---------------------------------------------------------------------------------------------- guards
# The four ways the old Decisions tab failed the person, each checked on the record as the app reads it: what it shows
# by default is record.attention's needs and look; a record from before it had them shows every current decision.

def default_view(rec):
    att = rec.get("attention")
    if isinstance(att, dict):
        return list(att["needs"]) + [x["id"] for x in att["look"]]
    return [d["id"] for d in rec["decisions"] if d.get("status") in ("current", "open")]


def guards_test():
    print("== guards: what the Decisions tab shows by default")
    for variant in ("review", "build"):
        _, _, rec = answered(variant, "guard-" + variant)
        ds = by_id(rec)
        shown = default_view(rec)
        why = {x["id"]: x["why"] for x in (rec.get("attention") or {}).get("look") or []}
        made = [i for i in shown if i in ds and ds[i].get("status") == "current" and why.get(i) is None]
        check(not made, "%s: no made choice with nothing wrong is shown by default (%s)" % (variant, made))
        if variant == "build":
            # The plan's answer, the walkthrough's row that restates it, and the chat that says it again in other words.
            same = [i for i in ("plan:Q1", "walkthrough:DC1", "rec:1") if i in ds and ds[i].get("status") == "current"]
            check(same == ["rec:1"], "build: one decision said three times is listed once (%s)" % same)
        page = rec.get("page") or {}
        on_rows = {i for r in page.get("broken") or [] for i in (r.get("against") or [])} | set(
            page.get("claimed_findings") or [])
        both = sorted(on_rows & set(shown))
        check(not both, "%s: nothing is both on a Doesn't work row and on Decisions (%s)" % (variant, both))
        # The fixture's build card: the person's answer its failing test names (plan:Q2) is broken by the running
        # app; it must stand out, in one place: on its Doesn't work row, or listed as not followed.
        broken = ["plan:Q2"] if variant == "build" else []
        lost = [i for i in broken if (why.get(i) == "not_followed") + sum(
            i in (r.get("against") or []) for r in page.get("broken") or []) != 1]
        check(not lost, "%s: a decision the running app breaks stands out, once (%s)" % (variant, lost))
        check("rec:2" not in shown, "%s: a note never asks for attention" % variant)
        att = rec.get("attention") or {}
        twice = set(att.get("needs") or []) & {x["id"] for x in att.get("look") or []}
        check(isinstance(rec.get("attention"), dict) and not twice,
              "%s: what needs the person's answer is never also worth a second look (%s)" % (variant, sorted(twice)))


def open_list(variant, rec):
    """The open list's items that only the record knows (bin/flow open_from_record), as the card's status has them."""
    ds = by_id(rec)
    att = rec["attention"]
    off = {o["key"]: o for o in att["off_page"]}
    items = []
    for k in att["needs"]:
        if k in ds:
            items.append({"kind": "finding", "key": k, "title": ds[k]["question"], "tab": "decisions",
                          "source": "review", "needs": True, "blocks": []})
        elif k in off:
            items.append(dict({"kind": "fault", "key": k, "title": off[k]["title"], "tab": "decisions",
                               "source": "record", "needs": True, "blocks": [],
                               "ask": "finding" if variant == "review" else "decision"},
                              **{f: off[k][f] for f in ("detail", "refs") if off[k].get(f)}))
        else:
            items.append({"kind": "choice", "key": k, "title": next(
                c["title"] for c in fr.walk_choices(json.loads((ROOT / "tests" / "fixtures" / "page" / "shop-orders"
                                                                / "walkthrough.json").read_text())) or []
                if c["id"] == k), "tab": "decisions", "source": "walkthrough", "needs": True, "blocks": [],
                "choice": "raise"})
    return items


def placed(rec, items):
    """Where each key the Decisions tab, the Findings rows and the Behaviour page could show is, as the card shows it
    with its open list: {key: [places]}. A conflict's item stands for the decision it is on."""
    att = rec["attention"]
    page = rec.get("page") or {}
    ds = by_id(rec)
    out = {}

    def put(key, where):
        out.setdefault(key, []).append(where)
    conflicts = {i["key"]: i.get("decision") for i in items if i.get("kind") == "conflict"}
    needs = [conflicts.get(k) or k for k in att["needs"]]
    for k in needs:
        put(k, "needs")
    for x in att["look"]:
        put(x["id"], "look")
    for i in att["rest"]["ids"]:
        put(i, "rest")
    for k in set(page.get("claimed_findings") or []) | {i for r in page.get("broken") or [] for i in
                                                         r.get("against") or []}:
        put(k, "behaviour")
    # A call on a finding lives with its finding (the Findings rows, the fix loop's ledger), unless it is listed above.
    for d in rec["decisions"]:
        key = d.get("subject") or d["id"]
        if d.get("role") == "finding" and d.get("status") in ("current", "open") and key not in out \
                and d["id"] not in out:
            put(key, "findings")
    return out


def one_place_guard_test():
    print("== guard: on the built cards, every key is in exactly one place")
    for variant in ("review", "build"):
        _, _, rec = answered(variant, "one-place-" + variant)
        items = open_list(variant, rec)
        if variant == "build":
            # And a conflict the open list says waits on the person (its stop), on a decision the record would list as
            # worth a second look or in the rest.
            items.append({"kind": "conflict", "key": "deviation:1|plan:Q3", "decision": "deviation:1",
                          "title": "Sorted by date goes against the plan's best match", "tab": "decisions",
                          "source": "record", "needs": True, "blocks": []})
        fa.one_place(rec, items)
        where = placed(rec, items)
        twice = {k: v for k, v in where.items() if len(v) != 1}
        check(not twice, "%s: no key is in two places across needs, look, the rest, Behaviour rows and Findings (%s)"
              % (variant, twice))
        ds = by_id(rec)
        lost = [d["id"] for d in rec["decisions"] if d.get("status") == "current"
                and d.get("role") in ("choice", "answer") and d["id"] not in where]
        check(not lost, "%s: every current choice and answer is somewhere (%s)" % (variant, lost))
        hidden = [d["id"] for d in rec["decisions"] if d.get("role") in ("fault", "note") and d["id"] in where]
        check(not hidden, "%s: a fault or a note is in none of them (%s)" % (variant, hidden))
        if variant == "build":
            check(where.get("deviation:1") == ["needs"],
                  "build: a conflict waiting on the person is only under what needs them (%s)" % where.get("deviation:1"))
        check(all(ds[i]["role"] != "fault" for i in where if i in ds), "%s: no fault is placed" % variant)


def raw_ids_test():
    print("== guard: no review comment id reaches the person in a decision's words")
    d, status = card("build", "raw-ids")
    fr.add_decision(d, {"question": "What should the export button say?",
                        "chosen": "Download. Answers review comment r1234567890.", "who": "user"}, "abc")
    status = dict(status, discuss={"points": [{"id": "D9", "decision": "change", "status": "applied",
                                               "note": "Name the export button Download (comment r2233445566)",
                                               "summary": "The button says Download"}]})
    status["decisions"] = list(status.get("decisions") or []) + [
        {"subject": "discuss:D9", "source": "discuss", "question": "Name the export button Download (comment "
         "r2233445566)", "answer": "change", "reason": "The button says Download"}]
    rec = build(d, status)
    att = rec["attention"]
    shown = set(att["needs"]) | {x["id"] for x in att["look"]} | set(att["rest"]["ids"])
    raw = re.compile(r"\br\d{6,}\b")
    said = [(x["id"], k, x.get(k)) for x in rec["decisions"] for k in ("question", "chosen", "why")
            if x["id"] in shown and raw.search(str(x.get(k) or ""))]
    check(not said, "nothing shown in the decisions view names a review comment by its id (%s)" % said)
    check(any(x.get("chosen") == "Download." for x in rec["decisions"]),
          "the sentence that only named the comment goes; the answer stays")
    store = Path(TMP) / "store-raw"
    (store / fr.CARDS).mkdir(parents=True)
    (store / fr.CARDS / "kept.json").write_text(json.dumps({"name": "kept", "saved": "2026-12-01", "record": {
        "decisions": [{"id": "rec:1", "question": "Export name", "chosen": "Download",
                       "why": "Short. Answers review comment r9876543210."}]}}))
    kept = fr.load_cards([store])[0]["record"]["decisions"][0]
    check(kept["why"] == "Short.", "a card kept before reads the same, without the id (%r)" % kept["why"])


def write_app_fixture():
    """app/fixtures/record/shop-orders-decisions.json: both cards' records as the engine builds them, with the open
    list's items that only the record knows (bin/flow open_from_record), for lane DA's tests."""
    out = {}
    for variant in ("build", "review"):
        _, status, rec = answered(variant, NAMES[variant])
        items = open_list(variant, rec)
        fa.one_place(rec, items)
        out[variant] = {"kind": variant, "record": rec, "open": {"items": items}}
    APP_FIXTURE.write_text(json.dumps(out, indent=1) + "\n")
    print("wrote %s" % APP_FIXTURE.relative_to(ROOT))


def main():
    try:
        if "--guards" not in sys.argv:
            roles_test()
            basis_test()
            weightless_test()
            fold_test()
            attention_test()
            faults_test()
            stays_answered_test()
            replaced_test()
            one_problem_test()
            different_answers_test()
            keep_test()
            look_test()
            text_test()
            one_place_test()
        guards_test()
        one_place_guard_test()
        raw_ids_test()
        if "--write-app-fixture" in sys.argv:
            write_app_fixture()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
