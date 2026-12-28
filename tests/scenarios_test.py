#!/usr/bin/python3
"""Tests the test cases a person adds to a card in plain words (lib/flowscenarios.py, skills/draft-scenario):
python3 tests/scenarios_test.py

Claude drafts the words into a scenario (steps, checks, what it is about), or into one check on a scenario already
there; the person keeps it or corrects it in a line; a kept case runs with every later test pass under its own id
(H1, ...), its checks each with a result, and one that fails is a stop that does not hold the card. The unit part
runs lib/flowscenarios.py on a bare folder; the cli part runs `flow test --add/--keep/--remove/--only` and the API's
/api/tasks/<task>/scenarios routes on a real card, with tests/fake_agent.py drafting and testing.
"""
import json
import os
import re
import shutil
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowapi  # noqa: E402
import flowops  # noqa: E402
import flowscenarios as fs  # noqa: E402

check = rt.check


def refused(fn, *a, **kw):
    try:
        fn(*a, **kw)
    except fs.ScenarioError as e:
        return str(e)
    return None


def unit_test():
    print("== scenarios: drafting, keeping, correcting and removing a case, and the lines the test pass gets")
    d = os.path.join(rt.TMP, "scenarios-unit")
    os.makedirs(d)
    report = [{"id": "T1", "name": "average", "did": "opened the page", "result": "pass"}]
    behaviours = [{"id": "A1", "statement": "The average shows"}]
    decisions = [{"id": "plan:Q1", "question": "Round?", "chosen": "half up"}]
    check(refused(fs.draft_input, "  ") == "say in a few words what to try"
          and "no scenario T9" in refused(fs.draft_input, "also this", check_of="T9", report=report),
          "empty words, and a check on a scenario the card does not have, are refused")
    given = fs.draft_input("a name with an emoji should be accepted", report=report, behaviours=behaviours,
                           decisions=decisions)
    check(given["asks_for"] == "scenario" and given["scenarios"][0]["id"] == "T1" and given["behaviours"] == behaviours,
          "the pass is given the words and the card's scenarios, behaviours and decisions")
    drafted = fs.parse({"scenario": {"name": "Emoji names", "via": "browser", "steps": ["Open", " ", "Save"],
                                     "checks": [{"what": "It is accepted"}, "No error shows", ""],
                                     "proves": ["A1", "Z9"], "decisions": ["plan:Q1/E2", "nope:Q9"]}}, given)
    check(drafted == {"name": "Emoji names", "via": "ui", "steps": ["Open", "Save"],
                      "checks": [{"what": "It is accepted"}, {"what": "No error shows"}], "proves": ["A1"],
                      "decisions": ["plan:Q1/E2"]},
          "a draft keeps its steps and checks (a check may be a bare line), and links only to the card's own ids")
    check("at least one check" in refused(fs.parse, {"scenario": {"name": "x", "steps": ["a"], "checks": []}}, given),
          "a scenario with nothing to check is refused")
    h1 = fs.store_draft(d, drafted, given)
    h2 = fs.store_draft(d, drafted, given)
    check(h1["id"] == "H1" and h2["id"] == "H2" and h1["status"] == "draft" and h1["added_by"] == "you"
          and h1["asked"] == given["words"], "drafts are H1, H2, ..., kept as the person's, with their words")
    fixed = fs.draft_input("use the API", correct="H1", report=report, added=fs.load(d))
    again = fs.store_draft(d, dict(drafted, name="Emoji names over the API", via="api"), fixed, correct="H1")
    check(again["id"] == "H1" and again["via"] == "api" and again["corrections"] == ["use the API"]
          and fixed["correcting"]["name"] == "Emoji names" and len(fs.load(d)["scenarios"]) == 2,
          "a correction replaces its draft under the same id and remembers what was said")
    check_given = fs.draft_input("also check that no request is sent", check_of="T1", report=report)
    c = fs.store_draft(d, fs.parse({"check": {"what": "No request is sent"}}, check_given), check_given, check_of="T1")
    check(c["id"] == "T1+1" and c["of"] == "T1" and c["what"] == "No request is sent",
          "a check on a scenario is named after it (T1+1)")
    check(fs.prompt_lines(d) == [], "nothing runs until it is kept")
    fs.keep(d, "H1")
    fs.keep(d, "T1+1")
    lines = fs.prompt_lines(d)
    check(lines[0].startswith("- Scenarios the person added") and json.loads(lines[1].strip()[2:])["id"] == "H1"
          and lines[2].startswith("- Checks the person added")
          and json.loads(lines[3].strip()[2:]) == {"of": "T1", "added": "T1+1", "what": "No request is sent"}
          and "H2" not in "".join(lines), "kept cases and checks are what the test pass is told to run")
    check(fs.prompt_lines(d, only=["T1"]) == lines[2:] and "small test in the suite copy" in fs.prompt_lines(d, suite=True)[0],
          "a rerun of some scenarios gets only theirs; with no app, each case becomes a test in the suite copy")
    own = fs.prompt_lines(d, suite=True, command=True)[0]
    check("run the project's own command in the copy" in own and "small test" not in own,
          "and with no tests either, each is seen by running the project's command")
    kept_check = fs.kept(d)[1][0]
    check(fs.check_reported(kept_check, {"id": "T1", "checks": [{"what": "The form sends nothing to /orders/42", "added": "T1+1",
                                                           "result": "pass"}]}),
          "a pass that reports an added check in its own words, with its id copied, has reported it")
    check(fs.check_reported(kept_check, {"id": "T1", "checks": [{"what": "no request  is sent", "result": "pass"}]})
          and not fs.check_reported(kept_check, {"id": "T1", "checks": [{"what": "The total shows", "added": "T1+2"}]})
          and not fs.check_reported(kept_check, None),
          "without the id, only the same words count; another check, or no run, has not reported it")
    check(refused(fs.keep, d, "H9") == "there is no added case H9 on this card", "an unknown case is refused")
    fs.remove(d, "H1")
    check([s["id"] for s in fs.view(d)["scenarios"]] == ["H2"], "a removed case is off the card")
    progress = os.path.join(d, "test-progress.md")
    open(progress, "w").write("Set up acme.\n- T1: pass, the average shows\n- **H2**: fail - refused\nX1 untestable\n")
    check(fs.progress(progress) == {"T1": "pass", "H2": "fail", "X1": "untestable"},
          "a running pass's progress file gives each scenario's result so far")
    check(fs.counted(progress, ["T1", "H2", "T3"]) == (2, 3, "scenarios") and fs.counted(progress, []) is None
          and fs.counted(progress, ["T1"], since=time.time() + 60) == (0, 1, "scenarios"),
          "the count for the pass's progress line: the ones it must report that have a result, none from an older file")
    # A pass writes its lines in many shapes; each one missed is a scenario that looks still running, and the count
    # stops short ("9 of 12") while the pass goes on. Twelve scenarios: nine as the skill asks, three otherwise.
    twelve = ["T%d" % i for i in range(1, 13)]
    shapes = "".join("- T%d: pass, the export of /orders/%d works\n" % (i, 40 + i) for i in range(1, 10)) + \
        "10. T10: passed, the CSV has a header row\n### T11: Export as CSV for shop\n\n**Result:** FAILED\n" + \
        "| T12 | Large export for acme | ✅ |\n"
    open(progress, "w").write(shapes)
    check(fs.counted(progress, twelve) == (12, 12, "scenarios")
          and fs.progress(progress)["T10"] == "pass" and fs.progress(progress)["T11"] == "fail"
          and fs.progress(progress)["T12"] == "pass",
          "two-digit scenarios count whatever shape their line takes: numbered, a heading with its result below, a table")
    each = {
        "1. T1: pass": "pass", "### T1 — fail": "fail", "- [x] T1: pass": "pass", "| T1 | Export | needs you |": "needs-you",
        "- ✅ T1 Export members": "pass", "- ❌ T1 Export members": "fail", "- `T1`: untestable": "untestable",
        "- Scenario T1: Passed": "pass", "- **T1:** FAILED, refused": "fail", "\x1b[32m✓\x1b[0m T1 export": "pass",
        "- T1: running\r- T1: pass": "pass", "- T1: fail, it passes nothing": "fail",
        "- T1: an empty name fails validation → pass": "pass", "### T1 Export\nStatus: not testable": "untestable",
        "- T1+1: pass": "pass", "- T1+1: fail\n- T1: pass": "pass",
    }
    wrong = {line: fs.progress_of(line).get("T1") for line, want in each.items() if fs.progress_of(line).get("T1") != want}
    check(not wrong, "each shape of a result line gives its scenario's result%s" % ("" if not wrong else ": %r" % wrong))
    unsaid = ["| ID | Scenario | Result |", "Set up acme with tester@example.com.",
              "### T1 Export\nThe form fails when the name is empty.\n### Setup\nResult: pass", "- T1: started"]
    check(all("T1" not in fs.progress_of(t) for t in unsaid),
          "a table's header, a setup note, a result word in a sentence, or one under another heading gives none")
    import flowprogress as fp
    fp.TICK_S = 3600  # poked by hand
    events, stages = [], {"test": {"status": "running"}}
    ticker = fp.Ticker("test", d, os.path.join(d, "logs"), os.path.join(d, "pending"), lambda: stages, lambda: [],
                       emit=events.append)
    ticker.count_from = lambda step: fs.counted(progress, ["T1", "H2", "T3"]) if step == "test" else None
    ticker.poke()
    ticker.end("done")
    seen = [e for e in events if e.get("phase") == "test" and e.get("count")]
    check(seen and seen[0]["count"] == {"done": 2, "of": 3, "unit": "scenarios"},
          "flow test's progress says how many scenarios are done")
    check(flowops.API_LEVEL >= 6, "the routes' level is raised for the scenarios routes")


def cli_test():
    print("== scenarios: `flow test --add`, keep, run with the pass, a failure as a stop, and the API's routes")
    e = rt.Env("scenarios")
    rt.new_card(e, "TEST-70")
    task = os.path.join(e.work, "TEST-70")
    e.run("approve")
    events = lambda: [json.loads(l) for l in open(os.path.join(task, "events.jsonl")) if l.strip()]  # noqa: E731
    before = len([x for x in events() if x.get("type") == "command"])
    out = e.json("test", "--add", "a name with an emoji should be accepted", "--json")
    h1 = out.get("draft") or {}
    check(h1.get("id") == "H1" and h1.get("status") == "draft" and h1.get("checks") == [
        {"what": "It is accepted"}, {"what": "No error shows"}] and "Z9" not in h1.get("proves", ["Z9"])
        and e.n("draft-scenario") == 1, "flow test --add drafts the words into a scenario with checks, from one pass")
    given = json.load(open(e.count + "/draft-scenario-given.json"))
    check(given["words"] == "a name with an emoji should be accepted" and {"T1", "T2"} <= {s["id"] for s in given["scenarios"]}
          and given["behaviours"], "the pass is given the words, the card's scenarios and its behaviours")
    check(len([x for x in events() if x.get("type") == "command"]) == before,
          "drafting a case is not a test pass: Activity does not show it")
    out = e.json("test", "--add", "over the API", "--correct", "H1", "--json")
    check((out.get("draft") or {}).get("id") == "H1" and out["draft"]["name"].endswith("(over the API)"),
          "a correction redrafts the same case")
    out = e.json("test", "--add", "also check that no request is sent", "--check-of", "T1", "--json")
    check((out.get("draft") or {}).get("id") == "T1+1", "a check is drafted onto an existing scenario")
    s = e.json("status", "--json")
    check([x["id"] for x in s["test"]["added"]["scenarios"]] == ["H1"] and s["test"]["added"]["checks"][0]["of"] == "T1"
          and s["test"]["running"] is None, "status lists the drafts")
    plain = e.run("test", "--keep", "H1").stdout
    e.run("test", "--keep", "T1+1")
    check("Kept H1." in plain, "flow test --keep keeps a case")
    r = e.run("test", "--add", "anything", env={"FAKE_SCENARIO": "bad"}, expect=1)
    check("could not turn that into a test case" in r.stderr, "a draft with nothing to check is refused")
    check("there is no added case H9" in e.run("test", "--keep", "H9", expect=1).stderr, "an unknown case is refused")

    profile_path = os.path.join(rt.CONFIG, "repos", "repo", "stack", "stack.json")
    profile = json.load(open(profile_path))
    seeded = {"where": "Sign-in, /login", "user": "admin@example.com", "password": "admin", "role": "admin"}
    json.dump(dict(profile, accounts=[seeded]), open(profile_path, "w"))
    admin = {"where": "Sign-in, /login", "user": "flow-test-admin@example.com", "password": "flow-test-1", "made_by": "T1"}
    e.run("test", "--only", "H1,T1", env={"FAKE_ADDED_FAIL": "H1", "FAKE_TEST_EXTRAS": json.dumps({
        "logins": [admin, dict(seeded, made_by="seeded"), {"user": "no-password", "where": "x", "made_by": "T1"}],
        "values": [{"label": "Organization name", "value": "flow-test-acme", "used_in": ["T1"]}]})})
    json.dump(profile, open(profile_path, "w"))
    prompt = open(e.count + "/test-last-prompt").read()
    check("- Dev accounts the stack seeds: `accounts` in %s" % profile_path in prompt and "admin@example.com" not in prompt,
          "the test pass is told where the stack's seeded accounts are, without their passwords in the prompt")
    report = lambda: json.load(open(os.path.join(task, "test-record.json")))  # noqa: E731
    first = report()
    check([l["user"] for l in first.get("logins", [])] == ["flow-test-admin@example.com", "admin@example.com"]
          and first.get("values", [{}])[0].get("value") == "flow-test-acme",
          "the pass's logins and values are in its report, with a malformed login dropped")
    check("- Scenarios the person added" in prompt and '"id": "H1"' in prompt and '  - {"of": "T1", "added": "T1+1", '
          '"what": "Also check that no request is sent"}' in prompt, "the test pass is told to run the kept case and the added check")
    ended = [x for x in events() if x.get("type") == "stage" and x.get("stage") == "test" and x.get("status") == "done"]
    check(ended and ended[-1].get("tested") == {"cases": 2, "again": True, "pass": 1, "fail": 1, "untestable": 0,
                                                "needs_you": 0},
          "the pass's end says what it ran, for its line in Activity")
    s = e.json("status", "--json")
    scen = {x["id"]: x for x in s["test"]["scenarios"]}
    h = scen.get("H1") or {}
    check(h.get("result") == "fail" and h.get("added_by") == "you" and h["checks"][0] == {"what": "It is accepted",
                                                                                          "result": "fail"}
          and h.get("mocks") and h.get("ran_at") and h.get("decisions") == ["plan:Q1"],
          "the case's result, each check's own, its mocks, when it ran and the decision it shows are in status")
    check({"what": "Checked: Also check that no request is sent", "added": "T1+1", "result": "pass"}
          in scen["T1"].get("checks", []),
          "the check added to T1 is reported with T1, in the pass's own words, with the id it was asked to copy")
    stop = next((x for x in s["needs_you"] if x["code"] == "added_test_failed"), {})
    check(stop.get("blocks") is False and stop.get("action") == "discuss" and stop.get("action_label") == "Fix it"
          and stop.get("scenarios") == ["H1"] and stop.get("label", "").startswith("A name with an emoji"),
          "a failing case the person added is a stop that does not hold the card, with Fix it")
    e.run("test", "--only", "H1", env={"FAKE_TEST_EXTRAS": json.dumps({
        "logins": [dict(admin, password="flow-test-2", made_by="H1"),
                   {"where": "Sign-in, /login", "user": "flow-test-guest@example.com", "password": "g", "made_by": "H1"}],
        "values": [{"label": "Invite code", "value": "482913", "used_in": ["H1"]}]})})
    s = e.json("status", "--json")
    check(not [x for x in s["needs_you"] if x["code"] == "added_test_failed"]
          and {x["id"]: x["result"] for x in s["test"]["scenarios"]}.get("H1") == "pass", "rerun and passing, it clears")
    merged = report()
    check([(l["user"], l["password"]) for l in merged.get("logins", [])] == [
        ("flow-test-admin@example.com", "flow-test-2"), ("admin@example.com", "admin"),
        ("flow-test-guest@example.com", "g")]
          and [v["label"] for v in merged.get("values", [])] == ["Organization name", "Invite code"],
          "a rerun's logins and values join the earlier ones, replacing the same account's")
    full = e.run("test", "--again")
    check(full.returncode == 0 and '"id": "H1"' in open(e.count + "/test-last-prompt").read(),
          "a whole pass runs the kept case too, and requires it in the report")

    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})
    code, out = api.route("POST", "/api/tasks/TEST-70/scenarios/draft", {}, {"words": "an empty list shows zero"})
    check(code == 201 and out["draft"]["id"] == "H2", "POST .../scenarios/draft drafts a case")
    code, out = api.route("POST", "/api/tasks/TEST-70/scenarios/H2/keep", {}, {})
    check(code == 200 and out["kept"]["status"] == "kept", "POST .../scenarios/H2/keep keeps it")
    code, out = api.route("POST", "/api/tasks/TEST-70/scenarios/H1/remove", {}, {})
    s = e.json("status", "--json")
    check(code == 200 and out["removed"]["id"] == "H1" and "H1" not in {x["id"] for x in s["test"]["scenarios"]},
          "POST .../remove takes a case off the card, and its last result leaves the list")
    codes = []
    for path, body in (("/api/tasks/TEST-70/scenarios/draft", {}), ("/api/tasks/TEST-70/scenarios/T1/keep", {}),
                       ("/api/tasks/TEST-70/scenarios/H9/keep", {})):
        try:
            api.route("POST", path, {}, body)
        except flowapi.ApiError as x:
            codes.append(x.code)
    check(codes == [400, 400, 400], "no words, a scenario that is not an added case, or an unknown one is a 400")


def mark_test():
    print("== scenarios: a step only the person could do, marked It worked or It didn't (`flow test --mark`, the API)")
    e = rt.Env("scenarios-mark")
    rt.new_card(e, "TEST-71")
    task = os.path.join(e.work, "TEST-71")
    e.run("approve")
    e.run("test", env={"FAKE_T2": "needs-you"})
    s = e.json("status", "--json")
    check([x.get("scenarios") for x in s["needs_you"] if x["code"] == "test_needs_you"] == [["T2"]],
          "a scenario waiting on the person is the card's stop")
    r = e.run("test", "--mark", "T1", "pass", expect=1)
    check('The test "average" isn\'t waiting on a step from you: it passed' in r.stderr and "T1" not in r.stderr,
          "only a scenario waiting on the person can be marked, said by the test's name, never its id")
    r = e.run("test", "--mark", "T2", "maybe", expect=1)
    check("--mark takes pass (it worked), fail (it didn't) or skip" in r.stderr, "the result is pass, fail or skip")
    r = e.run("test", "--mark", "T9", "pass", expect=1)
    check("the last test pass doesn't have this test" in r.stderr and "T9" not in r.stderr,
          "an unknown scenario is refused, without its id")
    out = e.json("test", "--mark", "T2", "pass", "--saw", "  the  list showed 0 ", "--json")
    marked = out.get("marked") or {}
    check(marked.get("result") == "pass" and marked.get("by") == "you" and marked.get("actual") == "the list showed 0"
          and marked.get("note") == "You did the step and it worked: the list showed 0",
          "--mark records the person's result and what they saw on the scenario")
    s = e.json("status", "--json")
    t2 = {x["id"]: x for x in s["test"]["scenarios"]}["T2"]
    kept = {x["id"]: x for x in json.load(open(os.path.join(task, "test-record.json")))["scenarios"]}["T2"]
    check(not [x for x in s["needs_you"] if x["code"] == "test_needs_you"] and t2["result"] == "pass"
          and t2.get("by") == "you" and t2.get("fresh") is not False,
          "the stop clears, and status shows the scenario passed, by the person, still current")
    check(kept.get("by") == "you" and kept.get("step_asked") == "returned NaN"
          and os.path.exists(os.path.join(task, "test-report.html")),
          "the card's test record keeps the step that was asked and says the person did it; the page is written again")
    notices = [json.loads(l) for l in open(os.path.join(task, "events.jsonl")) if l.strip()]
    check(any(x.get("type") == "notice" and x.get("message") == 'You did the step the test "empty" was waiting on: it '
              "worked." for x in notices), "Activity says the person did the step, by the test's name, never its id")

    e.run("test", env={"FAKE_T2": "needs-you"})
    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})
    # While a run or a test pass holds the card: written at once, and kept for the report that pass writes.
    open(os.path.join(task, ".lock"), "w").write("%d run" % os.getpid())
    try:
        code, out = api.route("POST", "/api/tasks/TEST-71/scenarios/T2/mark", {}, {"result": "fail",
                                                                                 "saw": "--it said NaN"})
        kept = json.load(open(os.path.join(task, "test-marks.json")))
    finally:
        os.unlink(os.path.join(task, ".lock"))
    check(kept.get("T2", {}).get("result") == "fail",
          "a mark made while a run or a test pass holds the card is written at once, and kept for that pass's report")
    s = e.json("status", "--json")
    check(code == 200 and out["marked"]["result"] == "fail" and out["marked"]["actual"] == "--it said NaN"
          and s["test"]["failed"] == ["T2"] and any(f.get("review") == "test" and f.get("title", "").startswith("T2 ")
                                                 for f in s["findings"]["open"]),
          "POST .../scenarios/T2/mark {result: fail} records it failed, and it is a finding like any failed scenario")
    codes = []
    for path, body in (("/api/tasks/TEST-71/scenarios/T2/mark", {"result": "pass"}),
                       ("/api/tasks/TEST-71/scenarios/T1/mark", {"result": "skip"}),
                       ("/api/tasks/TEST-71/scenarios/..%2Fx/mark", {"result": "pass"})):
        try:
            api.route("POST", path, {}, body)
        except flowapi.ApiError as x:
            codes.append(x.code)
    check(codes == [400, 400, 400], "a scenario no longer waiting, a result that is not pass or fail, or a bad id is a 400")


def self_step_test():
    print("== scenarios: a step Flow can do itself is Flow's, and what the person unblocks lets Flow run the rest")
    check(fs.self_doable({"result": "needs-you", "note": "The slot was already initialized and this pass may not "
                          "reset it. To rerun for real: run flow stack reset on slot 1, then sign up at /admin/signup."})
          and fs.self_doable({"result": "needs-you", "note": "Create an account named Ada and sign in."})
          and not fs.self_doable({"result": "needs-you", "note": "Enter the code sent to your phone."})
          and not fs.self_doable({"result": "needs-you", "note": "Reset the slot, then sign in with your own Google "
                                                                 "account."})
          and not fs.self_doable({"result": "pass", "note": "flow stack reset"}),
          "a slot reset or a throwaway account is Flow's to do; a phone code or the person's own account is not")
    gave_up = {"id": "X1", "result": "untestable", "proves": ["A1"], "note": "Create an account named Ada and sign in."}
    check(fs.your_step(gave_up) and fs.self_doable(gave_up)
          and not fs.your_step(dict(gave_up, by="you")) and not fs.your_step(dict(gave_up, proves=[]))
          and not fs.your_step(dict(gave_up, note="You asked to skip it."))
          and fs.step_lines("/nonexistent", [gave_up], ["X1"])[1].startswith("  - X1: "),
          "a test an older pass gave up on is the person's step, and Flow's own when it can do it; never one they skipped")
    e = rt.Env("scenarios-self")
    rt.new_card(e, "TEST-72")
    task = os.path.join(e.work, "TEST-72")
    e.run("approve")
    prompt = lambda: open(e.count + "/test-last-prompt").read()  # noqa: E731
    reset_note = "Already set up by an earlier pass; to rerun it for real, run flow stack reset, then sign up again."
    e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": reset_note})
    first = prompt()
    check("run `flow stack reset` from this worktree yourself" in first
          and "Never run `flow stack reset`" not in first,
          "the test pass is told to reset its own slot itself when a scenario needs a fresh one, not forbidden to")
    e.run("test", "--only", "T2", env={"FAKE_T2": "pass"})
    check("- Steps the last pass left for the person that Flow can do itself" in prompt()
          and "  - T2: " + reset_note in prompt(), "a rerun of that scenario is told to do the step itself this time")

    # A rerun whose tester reports only in its own output: the card's list and count still move, from its log.
    open(os.path.join(task, "test-progress.md"), "w").write("Set up acme: tester@example.com.\n- T1: fail\n- T2: fail\n")
    os.utime(os.path.join(task, "test-progress.md"), (time.time() - 3600,) * 2)
    e.run("test", "--only", "T1,T2", env={"FAKE_TEST_SAYS": "1"})
    check("Record each result in the progress file as you go: First, before any scenario, append the line "
          "`- Rerunning: T1, T2`" in prompt() and "after each scenario and before you start the next" in prompt()
          and "on this rerun too" in prompt() and "continues from that file alone" in prompt()
          and "`scenario_result` with its id, result" in prompt(),
          "a rerun reusing an earlier pass's file is told to mark where its results start, and to write each one")
    w = json.load(open(os.path.join(task, "progress.json")))
    check(w["phase"] == "test" and w["count"] == {"done": 2, "of": 2, "unit": "scenarios"}
          and [(i["id"], i["state"]) for i in w["detail"]["items"]] == [("T1", "pass"), ("T2", "pass")]
          and w["detail"]["now"] == "done",
          "results said only in the tester's output fill the card's list and count (%r)" % w.get("detail"))
    check(re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$", w["started"] or "") is not None,
          "its progress times carry the machine's offset (%r)" % w["started"])
    # A pass that stopped partway, having said a result only in its output: the pass that continues it is told.
    e.run("test", env={"FAKE_TEST_STOP": "1", "FAKE_TEST_SAYS": "1"}, expect=1)
    e.run("test")
    check("stopped partway" in prompt() and "The stopped pass's own output gave results it never wrote in the "
          "progress file: T1 pass. Count one as done only where its screenshots" in prompt(),
          "the pass that continues it hears what the stopped one said, to count only where its screenshots show it")

    e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": "Flow has no login for Stripe's test mode. Pay at /pay."})
    check("can do itself" not in prompt(), "a step only the person can unblock is not one Flow does itself")
    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})
    codes = []
    for case, body in (("T2", {"kind": "magic"}), ("T2", {"kind": "login"}), ("T1", {"kind": "stand-in"})):
        try:
            api.route("POST", "/api/tasks/TEST-72/scenarios/%s/unblock" % case, {}, body)
        except flowapi.ApiError as x:
            codes.append(x.code)
    check(codes == [400, 400, 400], "an unknown way, a login with nothing given, or a scenario not waiting is a 400")
    code, out = api.route("POST", "/api/tasks/TEST-72/scenarios/T2/unblock", {},
                          {"kind": "login", "value": "sk_test_flow_123"})
    given = os.path.join(task, "given", "T2")
    check(code == 200 and out["unblocked"]["kind"] == "login" and "file" not in out["unblocked"]
          and out["started"]["started"] == "test" and os.stat(given).st_mode & 0o777 == 0o600
          and open(given).read().strip() == "sk_test_flow_123",
          "POST .../unblock with a key keeps it owner-only in the card's folder and starts the rerun")
    for _ in range(600):
        if "they gave the key or login" in prompt() and not api.lock_holders(Path(task)):
            break
        time.sleep(0.05)
    check("  - T2: they gave the key or login it needed" in prompt()
          and "`flow stack env set <NAME> --given T2`" in prompt() and "given/" not in prompt()
          and "sk_test_flow_123" not in prompt() and "Only these scenarios: T2." in prompt(),
          "Flow reruns just that scenario, told how to put the key in the slot, never the key or where it is kept")
    check(not [x for x in e.json("status", "--json")["needs_you"] if x["code"] == "test_needs_you"],
          "once it runs for real, the person's step is gone")
    check(fs.given_in(task, "const key = 'sk_test_flow_123'") == ["T2"] and fs.given_in(task, "no key here") == []
          and fs.given_in("/nonexistent", "sk_test_flow_123") == [],
          "a text that carries a key the person gave is caught")
    check(fs.given_parts("email=ada@example.com password: Hunter2024! https://dash.example.com/login") ==
          ["Hunter2024!"]
          and fs.given_parts("user=ada pass=Tr0ub4dor&3, key: 'sk_live_51Habc'") == ["Tr0ub4dor&3", "sk_live_51Habc"]
          and fs.given_parts("password letmein") == [],
          "what gives a login away is its password and key-like parts, not its email, URL or a plain word")


def exchanges_test():
    print("== scenarios: what an API or command-line test sent and got back, credentials hidden, kept small")
    sc = {"exchanges": [
        {"kind": "http", "request": "GET /notes/search?q=list\nCookie: sid=abc123\nAuthorization: Bearer eyJhbGciOiJIUzI1NiJ9.x",
         "status": 200, "response": "HTTP/1.1 200 OK\nSet-Cookie: sid=zzz\n\n{\"token\": \"s3cr3t\", \"notes\": []}"},
        {"kind": "cli", "request": "flow status --json", "response": "{}"},
        {"request": "POST /x\n\npassword=hunter2&email=a@example.com", "status": True},
        {"request": ""}, "not a dict", {"response": "no request"},
        {"request": "GET /a"}, {"request": "GET /b"}, {"request": "GET /c"}]}
    out = fs.exchanges(sc)
    check(len(out) == 4, "at most four exchanges, the empty and malformed ones left out: %r" % out)
    first = out[0]
    check(first["kind"] == "http" and first["status"] == 200, "the kind and status are kept: %r" % first)
    check("abc123" not in first["request"] and "Cookie: <hidden>" in first["request"], "a cookie is hidden: %r" % first)
    check("eyJhbGci" not in first["request"] and "Bearer <hidden>" in first["request"], "a bearer token is hidden")
    check("zzz" not in first["response"] and "s3cr3t" not in first["response"], "a set-cookie and a token field are hidden: %r"
          % first["response"])
    check(out[1] == {"kind": "cli", "request": "flow status --json", "response": "{}"}, "a command keeps its output: %r" % out[1])
    check("hunter2" not in out[2]["request"] and "email=a@example.com" in out[2]["request"],
          "a password field is hidden, the rest kept: %r" % out[2])
    check("status" not in out[2] and out[2]["kind"] == "http" and out[2]["response"] == "",
          "a status that is not a number is left out, and a missing response is empty: %r" % out[2])
    big = fs.exchanges({"exchanges": [{"request": "GET /big", "response": "x" * 10000}]})[0]
    check(len(big["response"]) <= fs.EXCHANGE_TEXT_MAX + 2 and big["response"].endswith("…"), "a long body is cut, and says so")
    check(fs.exchanges({}) == [] and fs.exchanges(None) == [] and fs.exchanges({"exchanges": "x"}) == [],
          "no exchanges, or not a list: none")
    kept = fs.exchanges({"exchanges": [{"request": "GET /a\nAuthorization: <token>"}]})[0]
    check(kept["request"] == "GET /a\nAuthorization: <token>", "a placeholder the pass wrote stays as written: %r" % kept)


def tried_test():
    print("== what a running pass is doing, for its progress panel: each scenario by name, and the one it tries now")
    d = os.path.join(rt.TMP, "scenarios-tried")
    os.makedirs(d, exist_ok=True)
    progress = os.path.join(d, "test-progress.md")
    plan = [("T1", "Export members as CSV"), ("T2", "Export with no members"), ("T3", "Large export for acme")]
    states = lambda r: [(i["id"], i["state"]) for i in r["items"]]
    r = fs.tried(progress, plan)
    check(r["unit"] == "scenarios" and r["now"] == "setup" and states(r) == [("T1", "waiting"), ("T2", "waiting"),
                                                                             ("T3", "waiting")]
          and r["items"][0]["name"] == "Export members as CSV",
          "no progress file yet: setting up, every scenario waiting, by its plan's name (%r)" % r)
    open(progress, "w").write("Set up acme: tester@example.com, slot 2.\n")
    check(fs.tried(progress, plan)["now"] == "setup", "a setup note names no scenario: still setting up")
    open(progress, "w").write("Set up acme.\n- T1: pass, the CSV downloads\n## T2 Export with no members\n")
    r = fs.tried(progress, plan)
    check(r["now"] == "trying" and states(r) == [("T1", "pass"), ("T2", "trying"), ("T3", "waiting")],
          "a result so far, and the scenario whose heading is written without one is the one being tried (%r)" % r)
    open(progress, "w").write("- T1: pass, the CSV downloads\n- T2: fail, the file is empty\n")
    check(states(fs.tried(progress, plan)) == [("T1", "pass"), ("T2", "fail"), ("T3", "trying")],
          "every one named has a result: the next one it has to report is being tried")
    open(progress, "w").write("- T1: pass\n- T2: fail\n- T3: needs you, a code on their phone\n")
    check(fs.tried(progress, plan)["now"] == "report" and fs.tried(progress, plan, running=False)["now"] == "done",
          "every one has a result: the pass writes its report; the pass over: done")
    check(fs.tried(progress, plan, since=time.time() + 60)["now"] == "setup",
          "a file from an earlier pass counts as nothing yet")
    # A PR under review: the pass picks its own scenarios, named only in its progress file; a path on this machine
    # never makes it into a name.
    open(progress, "w").write("### T1 Sign in as tester@example.com\nResult: pass\n"
                              "| T2 | Upload /Users/tester/shop/a.csv | ❌ |\n### X1 — Rate limit on /orders/42\n")
    r = fs.tried(progress, [])
    check(states(r) == [("T1", "pass"), ("T2", "fail"), ("X1", "trying")]
          and [i["name"] for i in r["items"]] == ["Sign in as tester@example.com", "Upload", "Rate limit on /orders/42"],
          "with no list to report, the scenarios its file names, with the names it gives them, no local path (%r)" % r)
    open(progress, "w").write("- T1: pass\n")
    r = fs.tried(progress, [])
    check(r["now"] == "trying" and states(r) == [("T1", "pass")] and not r["listed"] and fs.tried(progress, plan)["listed"],
          "and none known to be tried when all it named are done; only a pass with a list says it has one")


def output_test():
    print("== a tester that reports only in its own output still moves the card: its log stands in for the file")
    d = os.path.join(rt.TMP, "scenarios-output")
    os.makedirs(os.path.join(d, "logs"), exist_ok=True)
    progress = os.path.join(d, "test-progress.md")
    began = time.time() - 60
    # An earlier pass's file, untouched by this pass (a rerun of some scenarios).
    open(progress, "w").write("Set up acme.\n- T1: fail\n- T2: fail\n- T3: fail\n")
    os.utime(progress, (began - 3600, began - 3600))
    plan = [("T1", "Export members as CSV"), ("T2", "Export with no members"), ("T3", "Large export for acme")]
    states = lambda r: [(i["id"], i["state"]) for i in r["items"]]
    check(fs.test_log(os.path.join(d, "logs"), began) is None, "no log of this pass yet")
    log = os.path.join(d, "logs", "test-20261218-050000.log")
    # The prompt names the scenarios too, with results of its own: only what follows "--- output ---" is said.
    open(log, "w").write("$ claude -p <prompt>\n\n--- prompt ---\n- Only these scenarios: T1, T2, T3.\n- T1: pass\n"
                         "--- output ---\nClaude session started (a model)\n\nI'll reuse the setup.\n"
                         "* Bash: grep 'T1 passed' notes.md\n  -> T1 passed\n")
    open(os.path.join(d, "logs", "review-bugs-20261218-050000.log"), "w").write("--- output ---\nT3 passed\n")
    out = fs.test_log(os.path.join(d, "logs"), began)
    check(out == log, "this pass's log, by its name and time (%r)" % out)
    r = fs.tried(progress, plan, since=began, output=out, began=began)
    check(r["now"] == "setup" and states(r) == [("T1", "waiting"), ("T2", "waiting"), ("T3", "waiting")]
          and fs.counted(progress, ["T1", "T2", "T3"], since=began, output=out) == (0, 3, "scenarios"),
          "the prompt, a tool call and what came back say nothing; the earlier pass's file counts none (%r)" % r)
    with open(log, "a") as f:
        f.write("\nNow testing T1.\n")
    r = fs.tried(progress, plan, since=began, output=out, began=began)
    check(r["now"] == "trying" and states(r)[0] == ("T1", "trying"), "starting on one: it is the one being tried")
    with open(log, "a") as f:
        f.write("T1 passed: the CSV downloads with every member.\nNext: T2\n")
    r = fs.tried(progress, plan, since=began, output=out, began=began)
    check(states(r) == [("T1", "pass"), ("T2", "trying"), ("T3", "waiting")]
          and fs.counted(progress, ["T1", "T2", "T3"], since=began, output=out) == (1, 3, "scenarios"),
          "a result it said moves the list and the count (%r)" % r)
    with open(log, "a") as f:
        f.write("Checking whether T3 passed before\nSo T2 and T3 both failed, the file is empty.\n")
    r = fs.tried(progress, plan, since=began, output=out, began=began)
    check(states(r) == [("T1", "pass"), ("T2", "fail"), ("T3", "fail")] and r["now"] == "report",
          "a list of ids with one result, and a sentence that only wonders counts for nothing (%r)" % r)
    check(fs.tried(progress, [("T1", None)], since=began, output=out, began=began)["items"] == [
        {"id": "T1", "name": None, "state": "pass"}], "only the scenarios the pass has to report")
    # The file wins once it has this pass's results: below its `- Rerunning:` line.
    open(progress, "w").write("Set up acme.\n- T1: fail\n- T2: fail\n- T3: fail\n- Rerunning: T1, T2, T3\n- T1: pass\n")
    r = fs.tried(progress, plan, since=began, output=out, began=began)
    check(states(r) == [("T1", "pass"), ("T2", "trying"), ("T3", "waiting")]
          and fs.counted(progress, ["T1", "T2", "T3"], since=began, output=out) == (1, 3, "scenarios"),
          "the file's own results for this pass, below its Rerunning line, win over what the output said (%r)" % r)
    open(progress, "w").write("Set up acme.\n- T1: fail\n- Rerunning: every scenario\n")
    check(fs.tried(progress, plan, since=began)["now"] == "setup",
          "a rerun of every scenario: the earlier results above its line count for nothing")
    # Nothing named, but output still coming long after a usual setup: trying the scenarios.
    quiet = os.path.join(d, "logs", "test-20261218-060000.log")
    open(quiet, "w").write("--- output ---\nSigning in as tester@example.com\n")
    os.utime(progress, (began - 3600, began - 3600))
    r = fs.tried(progress, plan, since=began, output=quiet, began=time.time() - fs.SETUP_S - 5)
    check(r["now"] == "trying" and all(s == "waiting" for _, s in states(r)),
          "past the usual setup with output still coming: trying, none named (%r)" % r)
    check(fs.tried(progress, plan, since=began, output=quiet, began=began)["now"] == "setup",
          "within the usual setup: still setting up")
    os.utime(quiet, (time.time() - fs.QUIET_S - 5,) * 2)
    check(fs.tried(progress, plan, since=began, output=quiet, began=time.time() - fs.SETUP_S - 5)["now"] == "setup",
          "no output for a while: not said to be trying (the card says it is quiet)")


def retest_test():
    print("== a pass after new commits: which changes are too broad, and its choice in the progress file")
    broad = fs.broad_change
    check(broad(["api/orders.py", "tests/test_orders.py", "docs/orders.md"]) is None
          and broad(["web/OrderList.tsx", "web/OrderList.test.tsx"]) is None and broad(["docs/config/setup.md"]) is None,
          "one code file with its test and a docs edit can be scoped")
    check(broad(["package-lock.json"]) == "dependencies changed (package-lock.json)"
          and broad(["requirements-dev.txt"]) == "dependencies changed (requirements-dev.txt)"
          and broad(["db/migrations/0042_add_orders.sql"]).startswith("a database migration changed")
          and broad(["config/shop.yml"]) == "configuration changed (shop.yml)"
          and broad(["web/vite.config.ts"]).startswith("configuration changed")
          and broad([".env.example"]).startswith("configuration changed")
          and broad(["src/shared/money.ts"]) == "shared code changed (money.ts)",
          "dependencies, migrations, configuration and shared code reach every scenario")
    check(broad(["api/f%d.py" % i for i in range(30)]) == "30 files changed, too many to pick from"
          and broad(["docs/p%d.md" % i for i in range(30)]) is None, "so do many code files, but not many docs")
    text = ("Set up acme: tester@example.com.\n- T1: pass\n- T2: fail, the total is wrong\n\n## This pass\n"
            "- **Rerunning:** T2, X3, T2+1\n- Keeping T1: the change is in the export, not the sign-in.\n"
            "- Keeping T4 — only the docs changed\n- T2: pass\n## X3 Refund an order\n")
    ids, kept, rest = fs.chosen(text)
    check(ids == ["T2", "X3"] and kept == {"T1": "the change is in the export, not the sign-in",
                                          "T4": "only the docs changed"} and "T1: pass" not in rest,
          "the choice is read from its line, with each kept scenario's reason; results above it are the last pass's")
    check(fs.chosen("- T1: pass\n") == (None, {}, ""), "before it has chosen, nothing is chosen")
    d = os.path.join(rt.TMP, "scenarios-retest")
    os.makedirs(d, exist_ok=True)
    progress = os.path.join(d, "test-progress.md")
    every = [("T1", "Sign in"), ("T2", "Order total"), ("T4", "Export orders"), ("X3", None)]
    open(progress, "w").write("Set up acme.\n- T1: pass\n- T2: fail\n")
    count, detail = fs.retest_progress(progress, every)
    check(count is None and detail["retest"] == {"of": 4, "rerun": None} and detail["now"] == "setup",
          "before it has chosen, it is choosing (%r)" % detail)
    open(progress, "w").write(text)
    count, detail = fs.retest_progress(progress, every)
    check(count == (1, 2, "scenarios") and detail["retest"] == {"of": 4, "rerun": 2}
          and [(i["id"], i["state"], i["name"]) for i in detail["items"]] == [("T2", "pass", "Order total"),
                                                                               ("X3", "trying", "Refund an order")],
          "then it counts only what it reruns, by this pass's results (%r, %r)" % (count, detail))
    check(fs.retest_progress(progress, every, since=time.time() + 60)[1]["retest"]["rerun"] is None,
          "a file from before this pass is no choice yet")
    # A scenario the pass adds for something no scenario covers yet is one more scenario, in both numbers: never
    # "Retesting 5 of 4 scenarios".
    open(progress, "w").write("- Rerunning: T1, T2, T4, X3, X5\n- T1: pass\n- T2: pass\n- T4: pass\n- X3: pass\n"
                              "- X5 (new, added later in the pass): Refund twice\n")
    count, detail = fs.retest_progress(progress, every)
    check(count == (4, 5, "scenarios") and detail["retest"] == {"of": 5, "rerun": 5}
          and (detail["items"][-1]["id"], detail["items"][-1]["state"], detail["items"][-1]["name"])
          == ("X5", "trying", "Refund twice"),
          "a scenario added during the pass counts in the total as it does in what is rerun, and is not passed by the "
          "note beside its id (%r, %r)" % (count, detail))
    count, detail = fs.retest_progress(progress, every, said={"chosen": {"rerun": ["T2", "X5", "X6"]}})
    check(count == (1, 3, "scenarios") and detail["retest"] == {"of": 6, "rerun": 3},
          "the same when its choice came through the tool (%r, %r)" % (count, detail))


def added_name_test():
    print("== a scenario added during a pass: the note beside its id is neither its name nor its result")
    for line, name, result in (
            ("- X3 (new): Export with no orders", "Export with no orders", None),
            ("- X3 (new): Export with no orders - pass", "Export with no orders", "pass"),
            ("- X3 (new): pass", None, "pass"),
            ("- X3 (new): fail, the file is empty", None, "fail"),
            ("- X4 (new, added later in the pass): Search by email", "Search by email", None),
            ("- X4 (new, added later in the pass): Search by email → fail", "Search by email", "fail"),
            ("## X3 (new) Export with no orders", "Export with no orders", None),
            ("### X4 (new, added later in the pass) — Search by email", "Search by email", None),
            ("| X3 (new) | Export with no orders | pass |", "Export with no orders", "pass"),
            ("- **X3 (new)**: Export with no orders", "Export with no orders", None),
            ("- **X3** (new) — Export with no orders: pass", "Export with no orders", "pass"),
            ("- X3 [new] Export with no orders", "Export with no orders", None),
            ("- X3: (new) Export with no orders", "Export with no orders", None),
            ("- ✅ X3 (new): Export with no orders", "Export with no orders", "pass"),
            ("- X3 Export with no orders (new): pass", "Export with no orders", "pass"),
            ("- X3 (added for the empty export)", None, None),
            # Brackets that start with a result are the result, as before.
            ("- T3 (pass)", None, "pass"),
            ("- T3 (all passed)", None, "pass"),
            ("- T3 [fail] the total is wrong", None, "fail"),
            ("- T3: pass (3 checks)", None, "pass")):
        named, _ = fs._outline(line)
        got = (next(iter(named.values()), None), next(iter(fs.progress_of(line).values()), None))
        check(got == (name, result), "%r: named %r, result %r (got %r)" % (line, name, result, got))
    text = "- X3 (new): Export with no orders\n  Result: pass\n- X4 (new, added later in the pass)\n"
    check(fs.progress_of(text) == {"X3": "pass"}, "its result on the next line is still read, and none is made up")


def mcp_session(spec):
    """Flow's reporting server (lib/flowtestmcp.py) started as an agent starts it, and a function that sends it one
    JSON-RPC request and returns the reply."""
    import subprocess
    proc = subprocess.Popen([sys.executable, os.path.join(rt.ROOT, "lib", "flowtestmcp.py"), "--spec", spec],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    n = [0]

    def ask(method, params=None):
        n[0] += 1
        proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": n[0], "method": method, "params": params or {}}) + "\n")
        proc.stdin.flush()
        return json.loads(proc.stdout.readline())
    return proc, ask


def reported_test():
    print("== the tester reports each scenario through Flow's own tools, and the card follows them exactly")
    d = os.path.join(rt.TMP, "scenarios-reported")
    os.makedirs(d, exist_ok=True)
    progress, file = os.path.join(d, "test-progress.md"), os.path.join(d, fs.REPORTED)
    plan = [("T1", "Export members as CSV"), ("T2", "Export with no members")]
    spec = os.path.join(d, fs.REPORTED_SPEC)
    json.dump({"pass": "pass-1", "file": file, "listed": True, "scoped": False,
               "scenarios": [{"id": i, "name": n} for i, n in plan]}, open(spec, "w"))
    proc, ask = mcp_session(spec)
    try:
        init = ask("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}})
        tools = {t["name"]: t for t in ask("tools/list")["result"]["tools"]}
        result = tools["scenario_result"]["inputSchema"]["properties"]["result"]
        check(init["result"]["serverInfo"]["name"] == "flow"
              and set(tools) == {"scenario_started", "scenario_result", "step_started"}
              and result["enum"] == ["pass", "fail", "needs-you", "untestable"]
              and "T1 Export members as CSV" in tools["scenario_started"]["inputSchema"]["properties"]["id"]["description"]
              and tools["scenario_result"]["inputSchema"]["required"] == ["id", "result", "summary"]
              and tools["step_started"]["inputSchema"]["required"] == ["id", "name"],
              "it offers its tools (and a step's start, for a recording) whose schemas name this pass's scenarios and "
              "the four results (%r)" % list(tools))
        # An earlier pass's results in the progress file the pass reuses: nothing of this pass's yet.
        open(progress, "w").write("Set up acme: tester@example.com.\n- T1: pass\n- T2: pass\n")
        os.utime(progress, (time.time() - 3600,) * 2)
        began = time.time()
        said = lambda: fs.reported(file, "pass-1")  # noqa: E731
        r = fs.tried(progress, plan, since=began, said=said())
        check(said() is None and r["now"] == "setup" and fs.this_pass(progress, began, said()) == {}
              and fs.counted(progress, [i for i, _ in plan], began, said=said()) == (0, 2, "scenarios"),
              "while it sets up, nothing is done, though the reused file holds an earlier pass's results (%r)" % r)
        call = lambda tool, **a: ask("tools/call", {"name": tool, "arguments": a})["result"]  # noqa: E731
        bad = call("scenario_started", id="the export", name="Export")
        check(bad.get("isError") and "T1, T2" in bad["content"][0]["text"] and said() is None,
              "an id that is not a scenario's is refused with the ones it has, and nothing is recorded")
        ok = call("scenario_started", id="t2", name="Exporting an empty list")
        r = fs.tried(progress, plan, since=began, said=said())
        t2 = r["items"][1]
        check(not ok.get("isError") and r["now"] == "trying" and t2["state"] == "trying"
              and t2["name"] == "Export with no members" and t2.get("started") and r["items"][0]["state"] == "waiting",
              "a scenario started is the one being tried at once, under the plan's name (%r)" % r)
        check(call("scenario_result", id="T2", result="passed", summary="x").get("isError")
              and fs.tried(progress, plan, since=began, said=said())["items"][1]["state"] == "trying",
              "a result outside the four is refused")
        call("scenario_result", id="T2", result="needs-you", summary="The export waits on a code sent to a phone.")
        r = fs.tried(progress, plan, since=began, said=said())
        check([(i["id"], i["state"]) for i in r["items"]] == [("T1", "waiting"), ("T2", "needs-you")]
              and r["now"] == "trying" and fs.this_pass(progress, began, said()) == {"T2": "needs-you"}
              and fs.counted(progress, ["T1", "T2"], began, said=said()) == (1, 2, "scenarios"),
              "its result counts at once; between two scenarios none is said to be tried (%r)" % r)
        call("scenario_started", id="T1", name="Export members as CSV")
        step = call("step_started", id="T1", name="download the CSV")
        check(not step.get("isError") and json.load(open(file))["scenarios"]["T1"]["step"] == "download the CSV"
              and call("step_started", id="T1", name=" ").get("isError")
              and "X9" not in json.load(open(file))["scenarios"]
              and not call("step_started", id="X9", name="a step of a scenario never started").get("isError")
              and "X9" not in json.load(open(file))["scenarios"],
              "a recorded scenario's step is noted on it; a step with no name is refused; one of a scenario never "
              "started adds nothing")
        call("scenario_result", id="T1", result="fail", summary="The file is empty.")
        r = fs.tried(progress, plan, since=began, said=said())
        check(r["now"] == "report" and fs.tried(progress, plan, since=began, running=False, said=said())["now"] == "done",
              "every one reported: it writes its report")
        state = json.load(open(file))
        check(state["pass"] == "pass-1" and state["order"] == ["T2", "T1"]
              and state["scenarios"]["T1"]["summary"] == "The file is empty."
              and not [f for f in os.listdir(d) if f.startswith(".reported-")],
              "the file holds what was reported, written whole each time (%r)" % state)
        check(fs.reported(file, "pass-2") is None, "another pass's file is nothing of this pass's")
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
    # A restarted server continues this pass's file; a tester that never calls it leaves the fallback as it was.
    proc, ask = mcp_session(spec)
    try:
        ask("initialize", {})
        ask("tools/call", {"name": "scenario_started", "arguments": {"id": "X1", "name": "Export /Users/tester/x.csv"}})
        r = fs.tried(progress, plan, since=began, said=fs.reported(file, "pass-1"))
        check([(i["id"], i["state"], i["name"]) for i in r["items"]] == [
            ("T1", "fail", "Export members as CSV"), ("T2", "needs-you", "Export with no members"), ("X1", "trying", "Export")],
            "a restarted server keeps what was reported; a scenario the pass adds shows by its name, no path (%r)" % r)
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)
    open(progress, "w").write("- T1: pass\n## T2 Export with no members\n")
    check([(i["id"], i["state"]) for i in fs.tried(progress, plan, said=None)["items"]] == [("T1", "pass"), ("T2", "trying")],
          "with no report through the tools, the progress file still moves the card")
    # A PR under review whose pass names its own scenarios: the last report's names stand in, never a bare id.
    open(progress, "w").write("- T2: pass, /orders/42 asked for a sign-in\n")
    r = fs.tried(progress, [], names={"T2": "The orders page asks a signed-out shopper to sign in"})
    check(r["items"] == [{"id": "T2", "name": "The orders page asks a signed-out shopper to sign in", "state": "pass"}],
          "a review's scenario named only by id in the file gets the name Flow knows (%r)" % r["items"])
    # A scoped retest: its choice through scenarios_chosen.
    json.dump(dict(json.load(open(spec)), scoped=True, **{"pass": "pass-3"}), open(spec, "w"))
    proc, ask = mcp_session(spec)
    try:
        ask("initialize", {})
        check("scenarios_chosen" in [t["name"] for t in ask("tools/list")["result"]["tools"]],
              "a scoped retest also gets scenarios_chosen")
        ask("tools/call", {"name": "scenarios_chosen", "arguments": {"rerun": ["T2"], "keep": [
            {"id": "T1", "why": "the change is in the empty state only"}]}})
        open(progress, "w").write("- T1: pass\n- T2: pass\n")
        count, detail = fs.retest_progress(progress, plan, said=fs.reported(file, "pass-3"))
        check(count == (0, 1, "scenarios") and detail["retest"] == {"of": 2, "rerun": 1}
              and [(i["id"], i["state"]) for i in detail["items"]] == [("T2", "waiting")],
              "its choice comes from the tool, and the file's earlier lines count for nothing (%r, %r)" % (count, detail))
    finally:
        proc.stdin.close()
        proc.wait(timeout=10)


def watchdog_test():
    print("== a browser tool call that never answers ends with an error the tester can retry, and the browser restarts")
    sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
    import io
    import threading
    import flowmcpwatch as fw
    d = os.path.join(rt.TMP, "scenarios-watchdog")
    os.makedirs(os.path.join(d, "logs"), exist_ok=True)
    activity = os.path.join(d, "logs", "test-20261218-120000.activity.jsonl")
    open(activity, "w").close()
    # A stand-in MCP server: browser_navigate to "hang" never answers; every server it starts is written down.
    server = os.path.join(d, "server.py")
    open(server, "w").write(
        "import json, os, sys\n"
        "open(%r, 'a').write('%%d\\n' %% os.getpid())\n"
        "for line in sys.stdin:\n"
        "    m = json.loads(line)\n"
        "    if 'id' not in m or 'method' not in m: continue\n"
        "    p = m.get('params') or {}\n"
        "    if m['method'] == 'tools/call' and (p.get('arguments') or {}).get('url') == 'hang': continue\n"
        "    r = {'protocolVersion': '1', 'capabilities': {}} if m['method'] == 'initialize' else "
        "{'content': [{'type': 'text', 'text': 'went to %%s' %% (p.get('arguments') or {}).get('url')}]}\n"
        "    print(json.dumps({'jsonrpc': '2.0', 'id': m['id'], 'result': r}), flush=True)\n"
        % os.path.join(d, "servers"))

    class Out(io.StringIO):
        def replies(self):
            return [json.loads(x) for x in self.getvalue().splitlines() if x.strip()]

        def wait(self, mid):
            deadline = time.time() + 30
            while time.time() < deadline:
                found = [r for r in self.replies() if r.get("id") == mid]
                if found:
                    return found[0]
                time.sleep(0.05)
            return None
    out, now = Out(), [1000.0]
    w = fw.Watch([sys.executable, server], {"browser_navigate": 90}, 120, d, out=out, clock=lambda: now[0])
    w.start()
    try:
        w.from_client({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "1"}})
        w.from_client({"jsonrpc": "2.0", "method": "notifications/initialized"})
        check(out.wait(1) is not None, "the agent's initialize goes through")
        w.from_client({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                       "params": {"name": "browser_navigate", "arguments": {"url": "hang"}}})
        now[0] += 89
        check(w.check() == [] and not [r for r in out.replies() if r.get("id") == 2],
              "under its limit, a call waits")
        first = w.proc.pid
        now[0] += 2
        ended = w.check()
        reply = out.wait(2)
        text = reply["result"]["content"][0]["text"] if reply else ""
        check(ended == [2] and reply["result"].get("isError") and "did not answer browser_navigate for 91 s" in text
              and "open the page again" in text,
              "past its limit it ends with an error that says the browser restarted and what to do (%r)" % text)
        servers = open(os.path.join(d, "servers")).read().split()
        check(len(servers) == 2 and not fw._alive(first) and w.proc.pid != first,
              "the hung server is stopped and a new one started (%r)" % servers)
        w.from_client({"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                       "params": {"name": "browser_navigate", "arguments": {"url": "http://shop.example.com/orders/42"}}})
        again = out.wait(3)
        check(again and not again["result"].get("isError") and "orders/42" in again["result"]["content"][0]["text"],
              "the retry goes to the new server, initialized with the agent's own initialize (%r)" % again)
        said = [json.loads(x) for x in open(activity).read().splitlines()]
        check(said and said[-1]["text"] == "The test browser stopped answering, so Flow restarted it"
              and said[-1]["kind"] == "error" and said[-1]["open"] is None
              and json.load(open(os.path.join(d, fw.HEALTH)))["restarts"][0]["waited"] == 91
              and json.load(open(os.path.join(d, fw.HEALTH)))["restarts"][0]["tool"] == "browser_navigate",
              "the card says it in plain words, through the pass's activity (%r)" % said)
        check(fw.waited_words(150) == "2 min" and w.limit("browser_wait_for", {"time": 300}) == 360
              and w.limit("browser_click", {}) == 120, "a wait the tester asked for gets its own time; others the default")
    finally:
        w.close()


FIXTURE = os.path.join(HERE, "fixtures", "shop-orders-renumbered")


def fixture_report(name):
    return fs.report_scenarios(os.path.join(FIXTURE, name))


def registry_test():
    print("== scenarios: an id keeps one meaning; a link made against an earlier scenario under the same id is dropped")
    d = os.path.join(rt.TMP, "scenarios-registry")
    os.makedirs(d)
    pass1, pass2 = fixture_report("pass1.md"), fixture_report("pass2.md")
    parts = json.load(open(os.path.join(FIXTURE, "walkthrough-parts.json")))
    rules = {r["id"]: r for r in parts["rules"]["rules"]}
    check(fs.record(d, pass1, at="2026-12-19T09:00:00") == [] and fs.registry(d)["next"] == {"T": 3, "X": 2},
          "the first accepted report names each scenario, and the next free ids follow")
    first = fs.registry(d)
    check(fs.holding(first, ["T1", "T2", "X1"], "2026-12-19T08:30:00") == ["T1", "T2", "X1"],
          "a walkthrough written while the first pass ran keeps its links: each id has had one meaning")
    # The rules part was written against pass 1's numbering; pass 2 ran every scenario again and swapped T1 and T2.
    written = "2026-12-19T09:30:00"
    changed = fs.record(d, pass2, at="2026-12-19T10:00:00", full=True)
    check(sorted(c["id"] for c in changed) == ["T1", "T2"] and all(c["epoch"] == 2 for c in changed),
          "a full pass that gives T1 and T2 to other scenarios starts a new epoch for each, and says so")
    reg = fs.registry(d)
    check(reg["items"]["X1"]["epoch"] == 1 and reg["items"]["X1"]["since"] == "2026-12-19T09:00:00",
          "a scenario that kept its id keeps its identity and since")
    paging = fs.holding(reg, rules["R1"]["evidence"]["scenarios"], written, rules["R1"]["statement"], pass2)
    markup = fs.holding(reg, rules["R2"]["evidence"]["scenarios"], written, rules["R2"]["statement"], pass2)
    check(paging == [] and markup == [],
          "the paging rule never carries the markup test (T1 now), nor the markup rule the paging test (T2 now)")
    check(fs.holding(reg, rules["R3"]["evidence"]["scenarios"], written) == ["X1"],
          "a link to a scenario whose id kept its meaning holds")
    check(fs.holding(reg, ["T2"], "2026-12-19T10:05:00") == ["T2"] and fs.holding(reg, ["T9"], "2026-12-19T10:05:00") == [],
          "a link made after the new epoch began holds; an id no pass reported never does")
    check(not fs.link_holds(reg["items"]["T1"], None) and fs.link_holds(reg["items"]["X1"], 1e10),
          "a link of unknown age to a renumbered id is dropped; times as numbers count too")
    # Reworded on a later pass, the same scenario keeps its identity.
    again = [dict(sc, name="Typed markup in the results heading shows as text",
                  did="Orders page, searched for <b>lamp</b> in the search box") if sc["id"] == "T1" else sc
             for sc in pass2]
    check(fs.record(d, again, at="2026-12-19T11:00:00") == []
          and fs.registry(d)["items"]["T1"]["since"] == "2026-12-19T10:00:00",
          "the same scenario reworded keeps its id's identity (alike words, flowcarry tier b)")
    check(not fs.same_scenario({"name": "Orders list", "did": "opened Orders"},
                               {"name": "Refund an order twice", "did": "opened an order, refunded it twice"})
          and not fs.same_scenario({"name": pass1[0]["name"], "did": pass1[0]["did"]}, pass2[0]),
          "two scenarios of one change that share its words are not the same scenario")
    fs.record(d, [sc for sc in pass2 if sc["id"] != "X1"], at="2026-12-19T12:00:00", full=True)
    lines = fs.registry_lines(d)
    check(fs.registry(d)["items"]["X1"]["retired"] and "X1: Searching with a percent sign" in "\n".join(lines)
          and "(retired)" in "\n".join(lines) and "T3, X2" in lines[0],
          "a scenario a full pass dropped is retired, still listed so its id is never reused, with the next free ids")
    # The person's scenarios and the plan's own ids are the card's: their meaning never moves.
    fs.record(d, [{"id": "H1", "name": "An emoji name is accepted", "did": "typed it", "result": "pass"},
                  {"id": "T5", "name": "Plan scenario", "did": "a", "result": "pass"}], at="2026-12-19T13:00:00",
              fixed=["T5"])
    fs.record(d, [{"id": "H1", "name": "Something else entirely", "did": "b", "result": "pass"},
                  {"id": "T5", "name": "Worded anew completely", "did": "c", "result": "pass"}], at="2026-12-19T14:00:00",
              fixed=["T5"])
    reg = fs.registry(d)
    check(reg["items"]["H1"]["epoch"] == 1 and reg["items"]["T5"]["epoch"] == 1
          and fs.link_holds(reg["items"]["H1"], "2026-01-01T00:00:00"),
          "the person's cases and the plan's scenarios keep their ids' meaning, and every link to them holds")
    skipped = [{"id": "X7", "name": "end-to-end pass", "did": "not run", "actual": "not run", "result": "untestable"}]
    fs.record(d, skipped, at="2026-12-19T15:00:00")
    check("X7" not in fs.registry(d)["items"], "a skipped pass's stand-in scenario names nothing")

    print("== scenarios: a card from before the registry keeps only the links whose words are about their test")
    old = os.path.join(rt.TMP, "scenarios-seeded")
    os.makedirs(old)
    shutil.copy(os.path.join(FIXTURE, "pass2.md"), os.path.join(old, "test-report.md"))
    stamp = time.mktime(time.strptime("2026-12-19T10:00:00", "%Y-%m-%dT%H:%M:%S"))
    os.utime(os.path.join(old, "test-report.md"), (stamp, stamp))
    seeded = fs.registry(old)
    check(not os.path.exists(os.path.join(old, fs.REGISTRY)) and all(e.get("seeded") for e in seeded["items"].values())
          and seeded["items"]["T1"]["since"] == "2026-12-19T10:00:00",
          "the registry is seeded in memory from the report, with the report's time, and nothing is written")
    check(fs.holding(seeded, ["T1"], written, rules["R1"]["statement"], pass2) == []
          and fs.holding(seeded, ["T2"], written, rules["R2"]["statement"], pass2) == [],
          "a link from before the seed whose words are about another test is dropped")
    check(fs.holding(seeded, ["T2"], written, rules["R1"]["statement"], pass2) == ["T2"]
          and fs.holding(seeded, ["X1"], written, rules["R3"]["statement"], pass2) == ["X1"],
          "a link from before the seed whose words are about its own test is kept")
    check(fs.holding(seeded, ["T1"], "2026-12-19T10:05:00", "anything") == ["T1"],
          "a link made after the report holds without a word check")
    # The next accepted report starts from the seeded registry as it was, so what kept its id stays seeded.
    fs.record(old, pass2, at="2026-12-19T16:00:00", before=seeded)
    kept = fs.registry(old)["items"]["X1"]
    check(kept.get("seeded") and kept["since"] == "2026-12-19T10:00:00", "the seed's identities carry into the file")


def cases_test():
    print("== scenarios: each check is a case with the picture that shows it, and only a picture the scenario has")
    sc = {"id": "T1", "name": "Search shows ten orders at a time", "result": "fail",
          "screenshots": ["test-shots/T1-1-page1.png", "test-shots/T1-2-page2.png"],
          "steps": [{"name": "search", "ms": 300}, {"name": "next page", "ms": 200}],
          "exchanges": ["junk", {"request": "GET /orders/search?q=lamp&page=2", "status": 200, "response": "[]"}],
          "checks": [{"id": "c1", "what": "page 1 shows the ten newest orders", "result": "pass",
                      "seen": "Page 1 showed orders 28 to 19, newest first", "shot": "test-shots/T1-1-page1.png",
                      "step": 0, "input": "a term with exactly ten matches"},
                     {"id": "c1", "what": "page 2 is empty", "result": "fail", "shot": "test-shots/elsewhere.png",
                      "exchange": 1, "step": 9},
                     {"what": "Older is hidden", "shot": "../../secret.png", "exchange": 0},
                     {"id": "c9", "what": "   "}, "junk"],
          "kind": "change", "main": True, "parts": ["src/db.js::searchOrders", "", 3], "on_base": "maybe"}
    got = fs.cases(sc)
    check([c["id"] for c in got] == ["c1", "c2", "c3"], "each check is a case; an id taken twice or missing gets the next free one")
    check(got[0] == {"id": "c1", "what": "page 1 shows the ten newest orders", "result": "pass",
                     "seen": "Page 1 showed orders 28 to 19, newest first", "actual": None,
                     "input": "a term with exactly ten matches", "shot": "test-shots/T1-1-page1.png", "exchange": None,
                     "step": 0}, "a case keeps its caption, input, frame and step")
    check(got[1]["shot"] is None and got[1]["exchange"] == 0 and got[1]["step"] is None and got[1]["result"] == "fail",
          "a frame the scenario does not have, or a step out of range, is dropped; an exchange points into the shown ones")
    check(got[2]["shot"] is None and got[2]["exchange"] is None and "result" not in got[2],
          "a path outside the scenario's pictures and a malformed exchange are never shown; an open check has no result")
    old = {"id": "X1", "name": "export", "expected": "a file downloads", "seen": "A file named orders.csv downloaded",
           "actual": "200, orders.csv", "result": "pass", "screenshots": ["test-shots/X1-1-done.png"]}
    check(fs.cases(old) == [{"id": "c0", "what": "a file downloads", "seen": "A file named orders.csv downloaded",
                             "actual": "200, orders.csv", "input": None, "shot": "test-shots/X1-1-done.png",
                             "exchange": None, "step": None, "result": "pass"}]
          and fs.cases(dict(old, screenshots=[]), poster="test-videos/X1.jpg")[0]["shot"] == "test-videos/X1.jpg"
          and "result" not in fs.cases(dict(old, result="needs-you"))[0],
          "an older report's scenario is one case, c0, with its first screenshot or the video's poster as its frame")
    check(fs.scenario_facts(sc) == {"kind": "change", "main": True, "parts": ["src/db.js::searchOrders"]}
          and fs.scenario_facts({"kind": "other", "main": "yes", "on_base": "pass"}) == {"on_base": "pass"},
          "kind, main, parts and how it went on the base branch are kept only when well formed")


PARTS_DIFF = """diff --git a/src/db.js b/src/db.js
index 1111111..2222222 100644
--- a/src/db.js
+++ b/src/db.js
@@ -85,3 +85,4 @@ export async function searchOrders(q, page) {
@@ -102 +103 @@ export async function searchOrders(q, page) {
@@ -140,0 +142,6 @@ function pageOf(n) {
diff --git a/src/views/Heading.jsx b/src/views/Heading.jsx
--- a/src/views/Heading.jsx
+++ b/src/views/Heading.jsx
@@ -12 +12 @@
diff --git a/src/old.js b/src/old.js
deleted file mode 100644
--- a/src/old.js
+++ /dev/null
@@ -1,20 +0,0 @@ function gone() {
diff --git a/tests/db.test.js b/tests/db.test.js
--- a/tests/db.test.js
+++ b/tests/db.test.js
@@ -5,0 +6,9 @@ describe("search", () => {
diff --git a/src/top.js b/src/top.js
--- a/src/top.js
+++ b/src/top.js
@@ -1,2 +0,0 @@
"""


def parts_test():
    print("== scenarios: the changed parts a test pass is aimed at, from the diff's hunk headers")
    parts = fs.diff_parts(PARTS_DIFF, skip={"tests/db.test.js"})
    check([p["key"] for p in parts] == ["src/db.js::searchOrders", "src/db.js::pageOf", "src/views/Heading.jsx"],
          "one part per function git names, one per file where it names none; tests, deleted files and pure "
          "deletions at the top are left out")
    check(parts[0]["lines"] == [[85, 88], [103, 103]] and parts[1]["lines"] == [[142, 147]]
          and parts[0]["function"] == "searchOrders" and parts[2]["function"] is None,
          "each part keeps the lines it changed, hunk by hunk")
    d = os.path.join(rt.TMP, "scenarios-parts")
    os.makedirs(d)
    check(fs.parts_of(d) is None, "before a pass is aimed, there are no parts")
    fs.save_parts(d, parts, "abc123")
    kept = fs.parts_of(d)
    lines = fs.parts_lines(parts)
    check(kept["code"] == "abc123" and [p["key"] for p in kept["parts"]] == [p["key"] for p in parts]
          and "give each scenario `parts`" in lines[0] and lines[1] == "  - src/db.js::searchOrders (src/db.js lines "
          "85-88, 103)", "the parts are kept for the record and listed for the pass, each by its key and lines")
    many = "".join("diff --git a/f%d.js b/f%d.js\n+++ b/f%d.js\n@@ -1 +1 @@ function a%d() {\n@@ -9 +9 @@ function b%d() {\n"
                   % ((i,) * 5) for i in range(40))
    check(len(fs.diff_parts(many)) == 40 and fs.diff_parts(many)[0] == {"key": "f0.js", "file": "f0.js",
                                                                      "function": None, "lines": [[1, 1], [9, 9]]},
          "more parts than a pass can aim at fold into their files")


def main():
    try:
        registry_test()
        cases_test()
        parts_test()
        exchanges_test()
        unit_test()
        tried_test()
        output_test()
        retest_test()
        added_name_test()
        reported_test()
        watchdog_test()
        rt.setup_home()
        cli_test()
        mark_test()
        self_step_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
