#!/usr/bin/python3
"""Tests changing an approved plan (design.md section 25, lib/flowreplan.py): python3 tests/replan_test.py

A change has one chat, and changing its plan stays distinct from discussing it: `flow plan --reopen` keeps the approved
plan and opens it to change (the card is back in Planning and nothing builds), the planning conversation changes it,
and it ends with `flow approve` (the new plan, with what it made outdated marked in the record) or `flow plan --keep`
(the old plan, approved as it was). A planning turn never changes an approved plan by itself. The unit part runs
lib/flowreplan.py on a hand-made task folder; the cli part runs flow with tests/fake_agent.py and a throwaway HOME (as
tests/record_test.py does).
"""
import json
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowreplan as fp  # noqa: E402

check = rt.check


def plan_md(path, criteria, answer="yes"):
    data = {"plan": "plan", "acceptance_criteria": criteria,
            "open_decisions": [{"id": "Q1", "question": "Round?", "answer": answer}],
            "test_scenarios": [{"id": "T1", "how": "x", "expected": "y", "proves": ["A1"]}]}
    open(path, "w").write("# Plan\n\n```json\n%s\n```\n" % json.dumps(data))
    return data


def unit_test():
    print("== replan: keep the approved plan, change it, approve it or keep the old one")
    d = os.path.join(rt.TMP, "replan-unit")
    os.makedirs(d)
    old = plan_md(os.path.join(d, "plan.md"), [{"id": "A1", "text": "Empty is 0."}, {"id": "A2", "text": "Others hold."}])
    open(os.path.join(d, "plan-review.md"), "w").write("approved\n")
    state = {"stages": {"approve": {"status": "done", "plan": "h1"}, "plan-review": {"verdict": "approve", "plan": "h1"},
                        "plan": {"session_id": "s1", "status": "done"}, "implement": {"status": "done"}}}
    try:
        fp.open_plan(d, {"stages": {}}, None)
        refused = ""
    except fp.ReplanError as e:
        refused = str(e)
    check("not approved yet" in refused, "a plan that is not approved yet is still open to change: nothing to reopen")
    r = fp.open_plan(d, state, "  let's   drop v2 ")
    check(fp.is_open(state) and r["why"] == "let's drop v2" and r["plan"] == "h1"
          and r["stages"]["approve"]["plan"] == "h1" and os.path.isfile(os.path.join(d, "replan", "plan.md"))
          and fp.view(state) == {"open": True, "at": r["at"], "why": "let's drop v2", "changed": False},
          "reopening keeps the approved plan, its review and its approval, and says why")
    check(fp.view(state, "h1")["changed"] is False and fp.view(state, "h2")["changed"] is True,
          "the view says whether plan.md differs from the approved plan, so the app offers Done changing only then")
    try:
        fp.open_plan(d, state, None)
        refused = ""
    except fp.ReplanError as e:
        refused = str(e)
    check("already open" in refused, "a plan already open is not reopened over itself")

    plan_md(os.path.join(d, "plan.md"), [{"id": "A1", "text": "Empty is an error."}, {"id": "A3", "text": "New."}],
            answer="no")
    open(os.path.join(d, "plan-review.md"), "w").write("revise\n")
    state["stages"]["approve"] = {"status": "done", "plan": "h2"}
    was = fp.keep_plan(d, state)
    check(not fp.is_open(state) and was["why"] == "let's drop v2" and "Empty is 0." in open(os.path.join(d, "plan.md")).read()
          and open(os.path.join(d, "plan-review.md")).read() == "approved\n"
          and state["stages"]["approve"]["plan"] == "h1" and state["stages"]["implement"] == {"status": "done"}
          and not os.path.exists(os.path.join(d, "replan")),
          "keeping the old plan puts back its file, its review and its approval, and leaves the build alone")

    fp.open_plan(d, state, None)
    new = plan_md(os.path.join(d, "plan.md"), [{"id": "A1", "text": "Empty is an error."}, {"id": "A3", "text": "New."}],
                  answer="no")
    check(fp.compare(old, new) == {"changed": ["A1"], "removed": ["A2"], "added": ["A3"], "decisions": ["Q1"]},
          "the new plan is compared with the approved one: criteria changed, removed and added, answers changed")
    state["replan"]["plan"] = "same"
    check(fp.close_plan(d, state, old, old, "same") is None and not fp.read_history(d) and not fp.is_open(state),
          "approving it unchanged records nothing")
    state["stages"]["approve"] = {"status": "done", "plan": "h1"}
    fp.open_plan(d, state, "why")
    entry = fp.close_plan(d, state, old, new, "h3")
    check(entry and entry["changed"] == ["A1"] and entry["removed"] == ["A2"] and entry["plan"] == "h3"
          and entry["was"] == "h1" and not fp.is_open(state) and fp.read_history(d)[-1] == entry,
          "approving the new plan keeps what it changed, by when, and closes it")

    at = entry["at"]
    early, late = "2000-01-01T00:00:00", "2999-01-01T00:00:00"
    behaviours = [{"id": "A1", "origin": "intended"}, {"id": "A3", "origin": "intended"}]
    evidence = [{"id": "test:T1", "proves": ["A1"], "at": early, "fresh": True},
                {"id": "test:T9", "proves": ["A1"], "at": late, "fresh": True},
                {"id": "obs:1", "proves": ["A3"], "at": early, "fresh": True}]
    decisions = [{"id": "rec:1", "source": "recorded", "about": ["A2"], "at": early, "status": "current"},
                 {"id": "rec:2", "source": "recorded", "about": ["A3"], "at": early, "status": "current"},
                 {"id": "plan:Q1", "source": "plan", "about": ["A1"], "status": "current"}]
    fp.mark_outdated(d, behaviours, decisions, evidence)
    check(evidence[0]["fresh"] is False and evidence[0]["outdated_by"] == "plan" and evidence[1]["fresh"]
          and evidence[2]["fresh"] and "outdated_by" not in evidence[2],
          "evidence taken before the plan changed what it proves is out of date; newer evidence, and evidence about "
          "what the plan left alone, stay current")
    check(decisions[0].get("outdated_by") == "plan" and "outdated_by" not in decisions[1]
          and "outdated_by" not in decisions[2] and behaviours[0].get("replanned") == at
          and "replanned" not in behaviours[1],
          "a decision recorded about a criterion the plan removed is marked, never dropped; the plan's own decisions "
          "follow the plan")
    check("already built" in fp.prompt(d, True) and "Nothing is built" in fp.prompt(d, False)
          and "Changing an approved plan" in fp.prompt(d, True),
          "the planning conversation is told what replanning means for a built change")
    check("ask what should change" in fp.prompt(d, True) and "click Done changing" in fp.prompt(d, True)
          and "Cancel" in fp.prompt(d, True),
          "it opens by saying what the plan does now and asking what should change, and names the app's real buttons")


def cli_test():
    print("== replan: `flow plan --reopen`, the planning conversation, then `flow approve` or `flow plan --keep`")
    e = rt.Env("replan")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", "TEST-70")
    task = os.path.join(e.work, "TEST-70")
    e.run("plan", "--turn", "--message", "average of nothing", env={"FAKE_PLAN_ANSWER": "yes"})
    e.run("plan", "--done")
    e.run("approve")
    s = e.json("status", "--json")
    check(s.get("phase") not in ("planning", None) and s.get("replan") is None
          and any(x["name"] == "implement" and x["status"] == "done" for x in s["stages"]),
          "the change is built from the approved plan (%s)" % s.get("phase"))
    turns = e.n("plan-turn")
    r = e.run("plan", "--turn", "--message", "use errors instead", expect=1)
    # Built: a change in what it does is a decision (`flow change`); planning it again from scratch stays possible.
    check("`flow change" in r.stderr and "`flow plan --reopen`" in r.stderr and e.n("plan-turn") == turns,
          "a planning turn never changes an approved plan by itself, and a built change points to `flow change`")
    approved_plan = open(os.path.join(task, "plan.md")).read()
    built = s["stages"]
    worktree = s["task"]["worktree"]
    code = {f: open(os.path.join(worktree, f)).read() for f in os.listdir(worktree) if f.endswith(".js")}
    report = open(os.path.join(task, "test-report.md")).read() if os.path.exists(os.path.join(task, "test-report.md")) else None

    # Plan closed in the app while the plan was first written: the plan opened to change opens it again, where it
    # changes.
    e.json("chat", "plan", "--close", "--json")
    e.run("plan", "--reopen", "--open-only", "--message", "make an empty list an error")
    s = e.json("status", "--json")
    check([c for c in s["chats"] if c["id"] == "plan"] == [{"id": "plan", "session": "plan", "closed": False}],
          "reopening the plan opens the Plan chat again, closed or not")
    check(s.get("phase") == "planning" and (s.get("replan") or {}).get("open")
          and s["replan"]["why"] == "make an empty list an error" and s["next"]["action"] == "plan"
          and "keep the old plan" in s["next"]["why"],
          "reopened, the card is back in Planning, saying why, and the next step is to change the plan or keep it")
    check(s["record"]["behaviours"] and any(e_["id"].startswith("test:") for e_ in s["record"]["evidence"]),
          "the record stays while the plan is open: nothing built or proven is dropped")
    stage = {x["name"]: x["status"] for x in s["stages"]}
    check(code and s["replan"]["changed"] is False and all(stage[x["name"]] == x["status"] for x in built
                                                  if x["name"] not in ("approve",))
          and stage["implement"] == "done" and stage["test"] == "done"
          and {f: open(os.path.join(worktree, f)).read() for f in code} == code
          and (report is None or open(os.path.join(task, "test-report.md")).read() == report),
          "reopening keeps the built code, the test report and every build stage as they were: only the plan opens")
    r = e.run("run", expect=1)
    check("the current plan.md is not approved" in r.stderr, "`flow run` builds only an approved plan (%s)"
          % r.stderr.strip()[-120:])
    # Discussing and the test pass just work while the plan is open, on the code already built (0.4.3).
    tests = e.n("test")
    e.run("test")
    check(e.n("test") == tests + 1 and os.path.join(task, "replan", "plan.md") in open(e.count + "/test-last-prompt").read(),
          "the test pass runs while the plan is open, on the plan the code was built on")
    r = e.run("discuss", "--turn", "--message", "hi")
    check(r.returncode == 0 and "open to change" not in r.stderr, "discussing the change goes on while the plan is open")
    # What the discussion edited is the code Cancel must leave as it is.
    code = {f: open(os.path.join(worktree, f)).read() for f in code}

    e.run("plan", "--turn", "--message", "make an empty list an error", env={"FAKE_PLAN_CHANGE": "An empty list is an error.", "FAKE_PLAN_ANSWER": "yes"})
    prompts = [json.loads(x) for x in open(e.count + "/plan-turn-prompts")]
    check("reopened the approved plan" in prompts[-1]["prompt"] and "make an empty list an error" in prompts[-1]["prompt"]
          and prompts[-1]["resume"], "the first turn after reopening tells the conversation the change is built")
    e.run("plan", "--turn", "--message", "and keep the rest", env={"FAKE_PLAN_CHANGE": "An empty list is an error.", "FAKE_PLAN_ANSWER": "yes"})
    prompts = [json.loads(x) for x in open(e.count + "/plan-turn-prompts")]
    check("reopened the approved plan" not in prompts[-1]["prompt"], "later turns are the person's words alone")
    check("An empty list is an error." in open(os.path.join(task, "plan.md")).read()
          and open(os.path.join(task, "replan", "plan.md")).read() == approved_plan
          and e.json("status", "--json")["replan"]["changed"] is True,
          "the plan changed, and the approved one is kept beside it")
    # Finishing and opening the PR ask once, never refuse: the reason the app shows as its prompt, and in the terminal
    # both commands to run. --anyway goes past it, on with what is built.
    for cmd, again in ((("finish",), "flow finish --anyway"), (("pr",), "flow pr --anyway"),
                       (("pr", "--now"), "flow pr --now --anyway")):
        r = e.run(*cmd, expect=1)
        reason = [json.loads(x[len("flow-reason: "):]) for x in r.stderr.splitlines() if x.startswith("flow-reason: ")]
        check(reason == [{"code": "ask.plan_unapproved", "fields": {"command": " ".join(cmd)}}]
              and "The plan has changes you haven't approved." in r.stderr and "`%s`" % again in r.stderr
              and "`flow approve`" in r.stderr,
              "`flow %s` asks first while the plan has changes not approved, with both commands" % " ".join(cmd))
    r = e.run("pr", "--anyway", expect=1)
    check("haven't approved" not in r.stderr and "flow-reason: " not in r.stderr,
          "with --anyway it goes on to its own checks (%s)" % r.stderr.strip()[-120:])
    status = e.json("status", "--json")
    check(status["pr_now"] and status["pr_now"]["left"], "Open the PR now is offered while the plan is open")
    test_was = {x["name"]: x["status"] for x in status["stages"]}["test"]

    e.run("plan", "--keep")
    s = e.json("status", "--json")
    check(s.get("replan") is None and s.get("phase") != "planning" and s["plan"]["approved"]
          and open(os.path.join(task, "plan.md")).read() == approved_plan,
          "Keep the old plan: the approved plan is back, approved as it was, and the card where it was")
    check({f: open(os.path.join(worktree, f)).read() for f in code} == code
          and {x["name"]: x["status"] for x in s["stages"]}["test"] == test_was,
          "and the code and its tests are untouched: Cancel changes nothing that was built")

    e.run("plan", "--reopen", "--open-only")
    e.run("plan", "--turn", "--message", "make an empty list an error", env={"FAKE_PLAN_CHANGE": "An empty list is an error.", "FAKE_PLAN_ANSWER": "yes"})
    e.run("plan", "--done")
    implemented = e.n("implement")
    e.run("approve")
    s = e.json("status", "--json")
    hist = json.load(open(os.path.join(task, "replanned.json")))
    check(s.get("replan") is None and s["plan"]["approved"] and hist[-1]["changed"] == ["A1"]
          and not os.path.exists(os.path.join(task, "replan")),
          "Approve the new plan: it is approved, and what it changed is kept")
    modes = open(e.count + "/modes").read().split()
    check(e.n("implement") > implemented and "replan" in modes[-(e.n("implement") - implemented):],
          "the run rebuilds what the new plan changed (implement's replan mode: %s)" % modes)
    a1 = next(b for b in s["record"]["behaviours"] if b["id"] == "A1")
    check(a1.get("replanned") == hist[-1]["at"] and a1["statement"] == "An empty list is an error.",
          "the behaviour the plan changed says so, in the new plan's words")


def main():
    try:
        unit_test()
        rt.setup_home()
        cli_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
