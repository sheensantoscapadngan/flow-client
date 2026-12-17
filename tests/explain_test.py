#!/usr/bin/python3
"""Tests failing tests written up as findings, and later findings matched to earlier ones (lib/flowexplain.py,
skills/explain-failure, skills/same-finding): python3 tests/explain_test.py

The unit part runs lib/flowexplain.py on bare folders. The engine part loads bin/flow in-process with the cheap pass
stubbed (claude_exec answers from the input it was given) on a hand-made task folder: explanations replace the test's
own words and keep the finding's key, are kept per failure and code, are never asked twice, and a failed pass leaves
the finding as the test saw it; later findings, from a review run again or a follow-up round, are matched by meaning to
what was decided or posted before. The cli part runs `flow test` on a real card with tests/fake_agent.py, whose
background pass writes the failure up.
"""
import importlib.machinery
import importlib.util
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowexplain as fe  # noqa: E402

check = rt.check


def folder(name):
    d = Path(rt.TMP) / name
    d.mkdir(parents=True)
    return d


def failing(sid, name, actual="it was refused", **kw):
    return dict({"id": sid, "name": name, "via": "ui", "did": "Orders page, Cancel on order 42",
                 "expected": "the order shows as cancelled", "actual": actual, "result": "fail",
                 "note": "the list still said active", "file": "src/orders.js", "line": 10}, **kw)


def report(task, scenarios):
    (task / "test-report.md").write_text("# Tests\n\n```json\n%s\n```\n" % json.dumps(
        {"report": "test-report", "scenarios": scenarios}))


def unit_test():
    print("== explain: the input, parsing an answer, keeping it, and a finding told from it")
    sc = failing("H3", "a cancelled order shows as cancelled", checks=[{"what": "the badge says Cancelled",
                                                                        "result": "fail"}],
                 exchanges=[{"kind": "http", "request": "POST /orders/42/cancel", "status": 200, "response": "x" * 5000}])
    key = fe.scenario_key(sc, "d1")
    check(key == fe.scenario_key(dict(sc), "d1") and key != fe.scenario_key(sc, "d2")
          and key != fe.scenario_key(dict(sc, actual="it crashed"), "d1")
          and key == fe.scenario_key(dict(sc, screenshots=["test-shots/H3-1.png"]), "d1"),
          "an explanation is kept per the failure as reported and the code it ran on, nothing else")
    given = fe.explain_input([sc], {"H3": {"id": "H3", "steps": ["Open the orders page", "Cancel order 42"]}},
                             {"diff": "/x/change.diff", "manifest": "/x/manifest.md", "intent": None})
    item = given["failures"][0]
    check(item["added_by_you"] and item["steps"] == ["Open the orders page", "Cancel order 42"]
          and item["failed_checks"] == ["the badge says Cancelled"] and item["got"] == "it was refused"
          and len(item["requests"][0]["response"]) <= 1500 and given["change"] == {"diff": "/x/change.diff",
                                                                                     "manifest": "/x/manifest.md"},
          "the pass reads the case the person added in their own steps, its failed checks, and a short request")
    answer = {"explanations": [
        {"id": "H3", "title": "H3 A cancelled order still shows as active fails end to end",
         "failure_scenario": "A customer cancels an order. The list still shows it as active.", "who": "every customer",
         "context": "The orders list shows each of a customer's orders with its status.", "cause": "The list keeps its first answer.", "file": "./src/OrderList.tsx", "line": 42, "fix": "Refetch.",
         "reach": "everyday", "impact": "huge", "kind": "defect"},
        {"id": "H3", "title": "a second answer for H3", "failure_scenario": "ignored"},
        {"id": "T9", "title": "Not given", "failure_scenario": "x"}]}
    got = fe.parse_explanations(answer, given)
    e = got.get("H3") or {}
    check(list(got) == ["H3"] and e["title"] == "A cancelled order still shows as active"
          and e["file"] == "src/OrderList.tsx" and e["line"] == 42 and e["reach"] == "everyday" and "impact" not in e,
          "the title loses the test id and \"fails end to end\"; only the first answer per given failure counts, and "
          "a likelihood outside the scale is left out")
    bad = fe.parse_explanations({"explanations": [
        {"id": "H3", "title": "Orders", "failure_scenario": "x", "file": "/etc/passwd", "line": 3},
        ]}, given)["H3"]
    check("file" not in bad and "line" not in bad and fe.clean_title("t2: Empty list fails e2e.", "T2") == "Empty list"
          and not fe.parse_explanations({"explanations": [{"id": "H3", "title": "", "failure_scenario": "x"}]}, given),
          "a place outside the worktree is dropped, and an entry with no title is left out")
    try:
        fe.parse_explanations({"verdict": "clear"}, given)
        check(False, "an answer with no explanations list is refused")
    except fe.ExplainError:
        check(True, "an answer with no explanations list is refused")

    d = folder("explain-unit")
    fe.keep_explanations(d, {"k1": e, "k2": dict(e, title="Other")}, {"k1", "k2"})
    fe.keep_explanations(d, {}, {"k1"})
    check(set(fe.explained(d)) == {"k1"} and fe.explained(d)["k1"]["title"] == e["title"],
          "an explanation whose failure went, or whose code changed, goes; the others stay")

    flow = load_flow()
    f = {"id": "TEST-1", "scenario": "H3", "severity": "high", "review": "test", "file": "src/orders.js", "line": 10,
         "title": "H3 a cancelled order shows as cancelled fails end to end", "problem": "the list still said active",
         "fix": "", "consequence": "", "confirmation_kind": "defect",
         "failure_scenario": "Orders page: expected the order shows as cancelled, but it was refused."}
    told = fe.as_finding(f, dict(e, impact="moderate", impact_why="they cancel twice"))
    check(told["title"] == e["title"] and told["failure_scenario"].startswith("A customer cancels")
          and told["trigger"] == "every customer" and told["fix"] == "Refetch." and told["problem"] == e["cause"]
          and (told["file"], told["line"]) == ("src/OrderList.tsx", 42) and told["confirmation_reach"] == "everyday"
          and told["confirmation_impact"] == "moderate" and told["explained"]
          and told["confirmation_evidence"] == "Seen in the running app: " + f["failure_scenario"],
          "the finding says what goes wrong, who it hits, why, where and the fix; what the test saw is its evidence")
    check(flow.finding_key(told) == flow.finding_key(f),
          "its key stays the one it had before it was explained, so a decision made on it stays on it")
    check(told["context"] == "The orders list shows each of a customer's orders with its status."
          and told["who"] == "every customer",
          "it says what this part of the product does, and who it hits in plain words, for a reader with no context")


def same_unit_test():
    print("== same-as: what was decided is kept, a later finding is compared once, and an undone decision goes")
    d = folder("same-unit")
    a = fe.settled_entry("BUG-1@aaaaaa", {"id": "BUG-1", "title": "Guests open cancelled orders", "file": "a.js",
                                          "line": 3}, "posted", "review", "Guests can still open a cancelled order.")
    b = fe.settled_entry("BUG-2@bbbbbb", {"id": "BUG-2", "title": "Slow list"}, "drop", "review")
    kept = fe.remember(d, [a, b], {"BUG-1@aaaaaa", "BUG-2@bbbbbb"})
    check({e["key"] for e in kept} == {"BUG-1@aaaaaa", "BUG-2@bbbbbb"} and kept[0]["comment"].startswith("Guests"),
          "each decided or posted finding is kept with its words and the comment that went up")
    kept = fe.remember(d, [], {"SEC-9@cccccc"})
    check(len(kept) == 2, "findings Flow no longer shows stay kept: a later round is compared with them")
    kept = fe.remember(d, [a], {"BUG-1@aaaaaa", "BUG-2@bbbbbb"})
    check([e["key"] for e in kept] == ["BUG-1@aaaaaa"], "a decision taken back on a finding still shown goes")
    later = {"BUG-7@dddddd": ({"id": "BUG-7", "title": "Cancelled orders still open for guests"}, ["BUG-1@aaaaaa"]),
             "SEC-2@eeeeee": ({"id": "SEC-2", "title": "Tokens in logs"}, ["BUG-1@aaaaaa"])}
    given = fe.same_input(later, fe.settled(d))
    check([e["key"] for e in given["earlier"]] == ["BUG-1@aaaaaa"] and given["earlier"][0]["decision"] == "posted"
          and given["later"][0]["compare_with"] == ["BUG-1@aaaaaa"], "the pass gets the earlier findings it may restate")
    found = fe.parse_matches({"matches": [{"key": "BUG-7@dddddd", "same_as": "BUG-1@aaaaaa"},
                                          {"key": "BUG-9@ffffff", "same_as": "BUG-1@aaaaaa"}]}, given)
    check(found == {"BUG-7@dddddd": "BUG-1@aaaaaa"}, "only later findings it was given count; one left out stays unanswered")
    check(fe.parse_matches({"matches": [{"key": "SEC-2@eeeeee", "same_as": "BUG-2@bbbbbb"}]}, given)
          == {"SEC-2@eeeeee": None}, "an earlier finding it was not compared with counts as none")
    fe.keep_matches(d, given, found)
    check(set(fe.unchecked(d, later)) == {"SEC-2@eeeeee"}, "an answered later finding is not asked again")
    grown = dict(later, **{"BUG-7@dddddd": (later["BUG-7@dddddd"][0], ["BUG-1@aaaaaa", "round1:UX-1@111111"])})
    check("BUG-7@dddddd" in fe.unchecked(d, grown), "it is asked again once there is more to compare it with")
    check(fe.same_as(d) == {"BUG-7@dddddd": "BUG-1@aaaaaa"}, "the answer is read back")
    fe.remember(d, [a, fe.settled_entry("BUG-7@dddddd", {"id": "BUG-7"}, "drop", "review")], {"BUG-7@dddddd"})
    check(fe.same_as(d) == {}, "a later finding the person decided themselves is their own decision")
    fe.remember(d, [], {"BUG-1@aaaaaa", "BUG-7@dddddd"})
    check(fe.same_as(d) == {}, "and one whose earlier finding was taken back is new again")


def load_flow():
    os.environ.setdefault("FLOW_CONFIG_DIR", os.path.join(rt.TMP, "inproc-config"))
    os.makedirs(os.environ["FLOW_CONFIG_DIR"], exist_ok=True)
    loader = importlib.machinery.SourceFileLoader("flow_under_test", os.path.join(rt.ROOT, "bin", "flow"))
    spec = importlib.util.spec_from_loader("flow_under_test", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


class Proc:
    def __init__(self, code):
        self.returncode = code


class FakeTask:
    def __init__(self, name, kind="build"):
        self.dir = Path(rt.TMP) / name
        self.dir.mkdir(parents=True)
        self.worktree = self.dir / "wt"
        self.worktree.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=str(self.worktree), check=True)
        (self.worktree / "orders.js").write_text("one\n")
        subprocess.run(["git", "add", "."], cwd=str(self.worktree), check=True)
        subprocess.run(["git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init"],
                       cwd=str(self.worktree), check=True)
        self.head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=str(self.worktree), capture_output=True,
                                   text=True).stdout.strip()
        (self.worktree / "orders.js").write_text("one\ntwo\n")
        self.kind, self.since, self.slot, self.branch = kind, None, None, "acme-1"
        self.state = {"kind": kind, "stages": {"test": {"scenario_diffs": {}}}, "review": {}}
        self.logs = self.dir / "logs"

    def p(self, name):
        return self.dir / name

    def manifest(self):
        return [{"path": "orders.js"}]

    def base(self):
        return self.head


def stub(flow, answer):
    """claude_exec answers each pass from the input file its prompt names; `answer(skill, given)` -> (code, JSON)."""
    calls = []

    def fake_exec(t, label, prompt, out, **kw):
        skill = re.search(r"skill:(\S+)", prompt).group(1)
        given = json.load(open(re.search(r": (\S+?)\. Your final", prompt).group(1)))
        calls.append({"label": label, "skill": skill, "given": given, "extra": kw.get("extra")})
        code, data = answer(skill, given)
        if data is not None:
            Path(out).write_text("Done.\n\n```json\n%s\n```\n" % json.dumps(data))
        return Proc(code), "log"
    flow.claude_exec = fake_exec
    flow.wait_all = lambda procs, on_done=None: None
    flow.unattended_prompt = lambda t, skill, body, extra=(), scope=None: "skill:%s %s" % (skill, body)
    return calls


def explain_engine_test():
    print("== explain: a failing test no finding explains is written up once, and falls back when the pass fails")
    flow = load_flow()
    t = FakeTask("explain-engine")
    report(t.dir, [failing("T1", "orders load", result="pass"), failing("T2", "cancel an order")])
    t.state["stages"]["test"]["scenario_diffs"] = {"T2": "diff-1"}
    before = flow.scenario_findings(t)[0]
    check(before["title"] == "T2 cancel an order fails end to end" and before["fix"] == "",
          "with nothing explained, a failing test reads as the test saw it")
    mode = {"code": 0}

    def answer(skill, given):
        return mode["code"], {"explanations": [{"id": f["id"], "title": "Cancelled orders still show as active",
                                                 "failure_scenario": "A customer cancels an order and still sees it "
                                                 "as active.", "who": "every customer", "fix": "Refetch the list.",
                                                 "cause": "The list is never refreshed.", "file": "orders.js",
                                                 "line": 2} for f in given["failures"]]}
    calls = stub(flow, answer)
    check(flow.explain_failures(t) == 1 and len(calls) == 1, "one pass explains the failure")
    call = calls[0]
    check(call["skill"] == "explain-failure" and call["label"] == "check-decision-failures"
          and call["extra"] == flow.READ_ONLY_PASS and [f["id"] for f in call["given"]["failures"]] == ["T2"]
          and "+two" in Path(call["given"]["change"]["diff"]).read_text(),
          "it is the cheap read-only pass, given only the failing case and the change's diff")
    after = flow.scenario_findings(t)[0]
    check(after["title"] == "Cancelled orders still show as active" and after["fix"] == "Refetch the list."
          and after["trigger"] == "every customer" and (after["file"], after["line"]) == ("orders.js", 2)
          and flow.finding_key(after) == flow.finding_key(before),
          "the finding now says what goes wrong, who it hits, where and the fix, under the same key")
    flow.explain_failures(t)
    check(len(calls) == 1, "the same failure on the same code is never asked about twice")
    t.state["stages"]["test"]["scenario_diffs"] = {"T2": "diff-2"}
    mode["code"] = 1
    flow.explain_failures(t)
    fell_back = flow.scenario_findings(t)[0]
    check(len(calls) == 2 and fell_back["title"] == "T2 cancel an order fails end to end"
          and not fe.explained(t.dir),
          "on new code it is asked again; a pass that fails leaves the test's own words, and no stale explanation")

    def boom(*a, **kw):
        raise AssertionError("a status read started a pass")
    flow.claude_exec = boom
    flow.scenario_findings(t)
    flow.with_same_as(t, [after])
    check(True, "reading findings never starts a pass")

    print("== explain: on a review, a failure that went under a finding is that finding's proof, not asked about")
    flow = load_flow()
    r = FakeTask("explain-review", kind="review")
    report(r.dir, [failing("T1", "guest opens an order"), failing("H1", "a cancelled order is hidden")])
    flow.cached_findings = lambda task: [{"id": "SEC-1", "review": "review-security", "title": "x",
                                          "scenarios": [{"id": "T1"}]}]
    calls = stub(flow, lambda skill, given: (0, {"explanations": []}))
    flow.explain_failures(r)
    check([f["id"] for f in calls[0]["given"]["failures"]] == ["H1"] and calls[0]["given"]["failures"][0]["added_by_you"]
          is False, "only the failure no finding explains is read")

    print("== explain: it runs after a pass with failures, in the background, unless turned off")
    flow = load_flow()
    started = []
    flow.findings_later = lambda task, flag: started.append(flag)
    flow.explain_later(t)
    flow.CONFIG["explain_failures"] = False
    flow.explain_later(t)
    report(t.dir, [failing("T1", "orders load", result="pass")])
    flow.CONFIG["explain_failures"] = True
    flow.explain_later(t)
    check(started == ["--explain-tests"], "once for a pass with failures; never when turned off or nothing failed")


def same_engine_test():
    print("== same-as: a review run again, and a follow-up round, are matched to what was decided or posted")
    flow = load_flow()
    t = FakeTask("same-engine", kind="review")
    review = t.state["review"]
    bug1 = {"id": "BUG-1", "review": "review-bugs", "severity": "high", "title": "Guests can open cancelled orders",
            "file": "orders.js", "line": 2, "failure_scenario": "A guest opens a cancelled order's page."}
    bug2 = {"id": "BUG-2", "review": "review-bugs", "severity": "low", "title": "The list is slow", "file": "orders.js",
            "line": 9}
    current = {"list": [bug1, bug2]}
    flow.cached_findings = lambda task: list(current["list"])
    decisions = lambda *ds: t.p("triage-notes.md").write_text("# Triage notes\n\n```json\n%s\n```\n" % json.dumps(
        {"triage": "triage", "decisions": list(ds)}))
    decisions({"id": "BUG-1", "decision": "comment", "file": "orders.js", "line": 2, "note": "raise it"},
              {"id": "BUG-2", "decision": "drop", "file": "orders.js", "line": 9, "reason": "rare"})
    review["posted"] = [{"ids": ["BUG-1"], "keys": ["BUG-1|orders.js|2"], "body": "Guests can open a cancelled order."}]
    want = {}

    def answer(skill, given):
        return 0, {"matches": [{"key": x["key"], "same_as": next((k for k in x["compare_with"]
                                                                   if k.split(":")[-1].startswith(want.get(x["key"].split(":")[-1].split("@")[0], "~") + "@")), None)}
                               for x in given["later"]]}
    calls = stub(flow, answer)
    flow.match_earlier(t)
    settled = {e["id"]: e for e in fe.settled(t.dir)}
    check(settled["BUG-1"]["decision"] == "posted" and settled["BUG-1"]["comment"].startswith("Guests")
          and settled["BUG-2"]["decision"] == "drop" and not calls,
          "what was posted and dropped is kept with its words; with nothing gone, nothing is asked")
    decisions({"id": "BUG-1", "decision": "comment", "file": "orders.js", "line": 2, "note": "raise it"})
    review["posted"] = []
    flow.match_earlier(t)
    check({e["id"] for e in fe.settled(t.dir)} == {"BUG-1"}, "a decision taken back is no longer kept")
    decisions({"id": "BUG-1", "decision": "comment", "file": "orders.js", "line": 2, "note": "raise it"})
    review["posted"] = [{"ids": ["BUG-1"], "keys": ["BUG-1|orders.js|2"], "body": "Guests can open a cancelled order."}]
    flow.match_earlier(t)

    # The reviews run again on new code and write the same problem in other words.
    bug7 = {"id": "BUG-7", "review": "review-bugs", "severity": "high", "title": "Cancelled orders stay open to guests",
            "file": "orders.js", "line": 4}
    sec2 = {"id": "SEC-2", "review": "review-security", "severity": "medium", "title": "Tokens reach the logs",
            "file": "auth.js", "line": 7}
    current["list"] = [bug7, sec2]
    want.update({"BUG-7": "BUG-1"})
    flow.match_earlier(t)
    k1 = flow.finding_key(bug1)
    check(len(calls) == 1 and calls[0]["skill"] == "same-finding" and calls[0]["label"] == "check-decision-same-as"
          and sorted(x["key"].split("@")[0] for x in calls[0]["given"]["later"]) == ["BUG-7", "SEC-2"]
          and all(x["compare_with"] == [k1] for x in calls[0]["given"]["later"]),
          "one pass compares the new findings with the posted one the review no longer shows")
    marked = {f["id"]: f.get("same_as") for f in flow.with_same_as(t, current["list"])}
    check(marked == {"BUG-7": k1, "SEC-2": None}, "the one that restates it gets same_as: the earlier finding's key")
    flow.match_earlier(t)
    check(len(calls) == 1, "nothing is asked twice")

    # A follow-up round finds the same problem again, and one new one.
    rdir = t.p("followup") / "round-1"
    rdir.mkdir(parents=True)
    rob1 = {"id": "ROB-1", "review": "review-robustness", "severity": "medium", "title": "Guests reach cancelled orders",
            "file": "orders.js", "line": 5}
    ux1 = {"id": "UX-1", "review": "review-usability", "severity": "low", "title": "The Cancel button has no label",
           "file": "view.js", "line": 1}
    (rdir / "findings.json").write_text(json.dumps([rob1, ux1]))
    review["followup"] = {"rounds": [{"round": 1}]}
    want.update({"ROB-1": "BUG-1"})
    flow.match_earlier(t)
    check(len(calls) == 2 and sorted(x["key"] for x in calls[1]["given"]["later"])
          == sorted([flow.round_key(1, rob1), flow.round_key(1, ux1)]),
          "the round's findings are compared with what was settled before the round")
    written = {f["id"]: f.get("same_as") for f in json.loads((rdir / "findings.json").read_text())}
    check(written == {"ROB-1": k1, "UX-1": None}, "a round's finding that restates one gets same_as in findings.json")
    shown = {f["id"]: f.get("same_as") for f in flow.round_findings(t, review["followup"]["rounds"])}
    check(shown.get("ROB-1") == k1, "and the round's findings in status carry it")

    # The person drops the round's new finding; round 2 restates it.
    t.p("discuss-notes.md").write_text("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"points": [
        {"id": "D1", "decision": "drop", "finding": "UX-1", "round": 1}]}))
    r2 = t.p("followup") / "round-2"
    r2.mkdir()
    ux4 = {"id": "UX-4", "review": "review-usability", "severity": "low", "title": "Cancel is an unlabeled icon",
           "file": "view.js", "line": 2}
    (r2 / "findings.json").write_text(json.dumps([ux4]))
    review["followup"]["rounds"].append({"round": 2})
    want.update({"UX-4": "UX-1"})
    flow.match_earlier(t)
    later = {x["key"]: x for x in calls[-1]["given"]["later"]}
    check(set(later[flow.round_key(2, ux4)]["compare_with"]) == {k1, flow.round_key(1, ux1)}
          and json.loads((r2 / "findings.json").read_text())[0]["same_as"] == flow.round_key(1, ux1),
          "a later round is compared with the review's and the earlier rounds' decided findings")

    print("== same-as: a pass that fails leaves the later findings new")
    flow = load_flow()
    u = FakeTask("same-fail", kind="review")
    flow.cached_findings = lambda task: [bug7]
    fe.remember(u.dir, [fe.settled_entry(k1, bug1, "posted", "review")], set())
    stub(flow, lambda skill, given: (1, None))
    flow.match_earlier(u)
    k7 = flow.finding_key(bug7)
    check(not flow.with_same_as(u, [bug7])[0].get("same_as") and k7 in fe.unchecked(u.dir, {k7: (bug7, [k1])}),
          "nothing is marked, and it is asked again next time")


def drop_note_test():
    print("== same-as: a drop and the person's note on it carry over to a later finding that restates it")
    flow = load_flow()
    t = FakeTask("drop-note", kind="review")
    review = t.state["review"]
    bug2 = {"id": "BUG-2", "review": "review-bugs", "severity": "low", "title": "The order list is slow",
            "file": "orders.js", "line": 9, "failure_scenario": "A shop with many orders waits for the list."}
    sec3 = {"id": "SEC-3", "review": "review-security", "severity": "low", "title": "Order ids are guessable",
            "file": "orders.js", "line": 12}
    current = {"list": [bug2, sec3]}
    flow.cached_findings = lambda task: list(current["list"])
    t.p("triage-notes.md").write_text("# Triage notes\n\n```json\n%s\n```\n" % json.dumps({"triage": "triage",
        "decisions": [{"id": "BUG-2", "decision": "drop", "file": "orders.js", "line": 9,
                       "reason": "dropped in the app", "said": "The author already said it's intended."},
                      {"id": "SEC-3", "decision": "drop", "file": "orders.js", "line": 12,
                       "reason": "uncertain, not picked from the list"}]}))
    calls = stub(flow, lambda skill, given: (0, {"matches": [
        {"key": x["key"], "same_as": flow.finding_key(bug2) if x["key"].startswith("BUG-8") else
         flow.finding_key(sec3) if x["key"].startswith("SEC-9") else None} for x in given["later"]]}))
    flow.match_earlier(t)
    settled = {e["id"]: e for e in fe.settled(t.dir)}
    check(settled["BUG-2"].get("said") == "The author already said it's intended." and "reason" not in settled["BUG-2"]
          and settled["SEC-3"].get("reason") == "uncertain, not picked from the list" and not calls,
          "a drop is kept with the person's note, and with its reason when it is more than the app's default")
    # The reviews run again on new code and raise both in other words.
    bug8 = {"id": "BUG-8", "review": "review-bugs", "severity": "low", "title": "Listing orders is slow for big shops",
            "file": "orders.js", "line": 10}
    sec9 = {"id": "SEC-9", "review": "review-security", "severity": "low", "title": "Order numbers can be guessed",
            "file": "orders.js", "line": 14}
    current["list"] = [bug8, sec9]
    flow.match_earlier(t)
    marked = flow.with_same_as(t, current["list"])
    carried = {f["id"]: flow.carried_from(t, f["same_as"]) for f in marked if f.get("same_as")}
    check(carried == {"BUG-8": {"decision": "drop", "source": "review", "said": "The author already said it's intended."},
                      "SEC-9": {"decision": "drop", "source": "review", "reason": "uncertain, not picked from the list"}},
          "the later finding carries the drop over, with the note or the reason")
    flow.write_findings_file(t, marked, stale=[], folded=[])
    text = t.p("findings.md").read_text()
    check("dropped in an earlier round: The author already said it's intended." in text
          and "## Folded" in text and "### BUG-8" not in text.split("## Folded")[0],
          "findings.md folds it for terminal triage, with the note, instead of asking again")

    # A follow-up round's finding dropped with a note in the app; the next round restates it.
    rdir = t.p("followup") / "round-1"
    rdir.mkdir(parents=True)
    ux1 = {"id": "UX-1", "review": "review-usability", "severity": "low", "title": "The Cancel button has no label",
           "file": "view.js", "line": 1}
    (rdir / "findings.json").write_text(json.dumps([ux1]))
    review["followup"] = {"rounds": [{"round": 1}]}
    t.p("discuss-notes.md").write_text("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"points": [
        {"id": "D1", "decision": "drop", "finding": "UX-1", "round": 1, "note": "dropped in the app",
         "said": "Icons only is the shop's style."}]}))
    r2 = t.p("followup") / "round-2"
    r2.mkdir()
    ux4 = {"id": "UX-4", "review": "review-usability", "severity": "low", "title": "Cancel is an unlabeled icon",
           "file": "view.js", "line": 2}
    (r2 / "findings.json").write_text(json.dumps([ux4]))
    review["followup"]["rounds"].append({"round": 2})
    stub(flow, lambda skill, given: (0, {"matches": [{"key": x["key"], "same_as": flow.round_key(1, ux1)
                                                      if "UX-4" in x["key"] else None} for x in given["later"]]}))
    flow.match_earlier(t)
    shown = {f["id"]: f for f in flow.round_findings(t, review["followup"]["rounds"])}
    check(shown["UX-1"].get("said") == "Icons only is the shop's style."
          and shown["UX-4"].get("carried") == {"decision": "drop", "source": "round1",
                                               "said": "Icons only is the shop's style."},
          "a round's drop shows its note, and the next round's finding that restates it carries both")


def cli_test():
    print("== cli: a test pass's failure is written up in the background, and kept")
    e = rt.Env("explain-cli")
    rt.new_card(e, "ACME-7")
    e.run("approve")
    task = os.path.join(e.work, "ACME-7")
    e.run("test", env={"FAKE_T2": "fail", "FAKE_EXPLAIN": "1"})

    def explained():
        s = e.json("status", "--json")
        return next(f for f in s["findings"]["open"] if f.get("id", "").startswith("TEST-")
                    and f.get("title") == "Empty")
    ok = rt.wait_for(explained, 60)
    f = explained() if ok else {}
    check(ok and f.get("fix") == "Return 0 for an empty list." and f.get("trigger") == "every member"
          and f.get("file") == "calc.js" and f.get("confirmation_reach") == "everyday" and e.n("explain-failure") == 1,
          "the failing test reads as a finding: title, what goes wrong, who it hits, where and the fix (%r)" % f)
    given = json.load(open(e.count + "/explain-failure-given.json"))
    check([x["id"] for x in given["failures"]] == ["T2"] and os.path.exists(given["change"]["diff"]),
          "the pass was given the failure and the change's diff")
    out = e.run("findings", "--explain-tests", env={"FAKE_EXPLAIN": "1"}).stdout
    check("Explained 0 failing test cases" in out and e.n("explain-failure") == 1,
          "running it again asks nothing: the explanation is kept")
    check(os.path.exists(os.path.join(task, "test-failures.json")), "it is kept in the task folder")


def main():
    try:
        os.environ["FLOW_CONFIG_DIR"] = os.path.join(rt.TMP, "inproc-config")
        unit_test()
        same_unit_test()
        explain_engine_test()
        same_engine_test()
        drop_note_test()
        os.environ.pop("FLOW_CONFIG_DIR", None)
        rt.setup_home()
        cli_test()
    finally:
        import shutil
        time.sleep(0.5)
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
