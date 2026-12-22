#!/usr/bin/python3
"""Tests when a test asks the person for something (Your step, app/docs/design.md section 19): python3 tests/step_test.py

Whether a test needs the person belongs to that test's own latest result, never to the pass around it: a rerun of one
test that passed only with a stand-in asks for the real check while the last full pass is out of date, and after the
pull request is open. What Open the PR now passed over stays quiet, there to do on its row; what the person asked for
since is new, and shows without holding the card. The same holds for the other stops it passes over. The cards are real
ones run with tests/fake_agent.py.
"""
import json
import os
import subprocess
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowapi  # noqa: E402
import flowcarry  # noqa: E402
import flowintent  # noqa: E402
import flowproof  # noqa: E402
import flowscenarios as fs  # noqa: E402

check = rt.check
ASKS = {"service": "Acme Cloud", "sign_in": "acme auth login",
        "details": [{"id": "project", "label": "Project"}, {"id": "bucket", "label": "Storage bucket to write to"}]}
FIELDS = {"proves": ["A1"], "stand_in": "Acme Cloud", "asks": ASKS, "checks": [
    {"id": "c1", "what": "The order is sent", "result": "pass", "seen": "The order went through"},
    {"id": "c2", "what": "Acme Cloud itself takes it"}]}
NOTE = "Flow is not signed in to Acme Cloud. Send order 42 to the real one and check it arrives."
STAND_IN = {"FAKE_T2": "needs-you", "FAKE_T2_NOTE": NOTE, "FAKE_T2_FIELDS": json.dumps(FIELDS)}


def edit_code(e, line):
    with open(e.repo + "/calc.js", "a") as f:
        f.write(line + "\n")


def status(e):
    return e.json("status", "--json")


def stops(s, code="test_needs_you"):
    return [x for x in s.get("needs_you") or [] if x.get("code") == code]


def steps(s):
    return [i for i in (s.get("open") or {}).get("items") or [] if i["kind"] == "step"]


def scenario(s, sid="T2"):
    return next(x for x in s["test"]["scenarios"] if x["id"] == sid)


def state_edit(folder, change):
    path = os.path.join(folder, "state.json")
    data = json.load(open(path))
    change(data)
    json.dump(data, open(path, "w"), indent=2)


def unit_test():
    print("== step: what a test's real check asks for is read cleaned, folded by ask, and its answer kept apart from secrets")
    sc = dict(FIELDS, id="T2", result="needs-you", note=NOTE)
    check(fs.asks(sc) == ASKS and fs.stand_in(sc) == "Acme Cloud", "the ask is read as the pass wrote it")
    for bad in ("acme login; rm -rf ~", "acme login && x", "acme login `x`", "acme login $HOME", "$(x)", "acme 'x'",
                "acme login | sh", "acme login > /etc/x", "-x", "acme\\ login"):
        check("sign_in" not in (fs.asks(dict(sc, asks=dict(ASKS, sign_in=bad))) or {}),
              "a sign-in that is not one plain command is never shown (%s)" % bad)
    many = fs.asks(dict(sc, asks={"details": [{"id": "d%d" % i, "label": "Name %d" % i} for i in range(20)]
                                  + [{"id": "../x", "label": "x"}, {"id": "y"}, "z"]}))
    check(len(many["details"]) == fs.DETAILS_MAX and "service" not in many, "the details asked for are bounded and named")
    hidden = fs.asks(dict(sc, asks={"details": [{"id": "key", "label": "API key"}, {"id": "project", "label": "Project"}]}))
    check(hidden == {"secret": "API key", "details": [{"id": "project", "label": "Project"}]},
          "a detail that is a secret by its name is asked as one (%r)" % hidden)
    check(fs.asks({"asks": "x"}) is None and fs.asks({"asks": {"service": "Acme"}}) is None, "an ask for nothing is none")
    check(fs.settled(dict(sc, result="pass"))["result"] == "needs-you"
          and fs.settled(dict(sc, result="pass", by="you"))["result"] == "pass"
          and fs.settled({"id": "T1", "result": "pass", "note": "x"})["result"] == "pass"
          and fs.settled(dict(sc, result="fail"))["result"] == "fail",
          "a pass with only a stand-in is not proven, whatever the pass called it; one the person settled is")
    d = os.path.join(rt.TMP, "step-unit")
    os.makedirs(d)
    json.dump({"v": 1, "scenarios": [dict(sc, result="pass")]}, open(os.path.join(d, flowproof.RECORD), "w"))
    check([s["result"] for s in flowproof.scenarios(d)] == ["needs-you"], "a card already holding such a pass reads right")
    groups = flowcarry.step_groups([sc, dict(sc, id="T3"), dict(sc, id="T4", asks=dict(ASKS, service="Other Cloud")),
                                    {"id": "T5", "result": "needs-you", "note": "Flow has no login for Acme Mail."}])
    check([g["scenarios"] for g in groups] == [["T2", "T3"], ["T4"], ["T5"]] and groups[0]["kind"] == "signin"
          and groups[0]["service"] == "Acme Cloud", "tests asking for the same thing are one ask (%r)" % groups)
    details = fs.given_details(sc, {"project": " shop-dev\n", "bucket": "exports", "extra": "no"})
    check(details == [{"id": "project", "label": "Project", "value": "shop-dev"},
                      {"id": "bucket", "label": "Storage bucket to write to", "value": "exports"}],
          "only what it asked for is kept, on one line")
    fs.unblock(d, "T2", "sign-in", "s3cret-key-0042", details=details, service="Acme Cloud")
    said = open(os.path.join(d, fs.UNBLOCKED)).read()
    lines = "\n".join(fs.step_lines(d, [sc], ["T2"]))
    check("s3cret" not in said + lines and open(os.path.join(d, "given", "T2")).read() == "s3cret-key-0042\n"
          and os.stat(os.path.join(d, "given", "T2")).st_mode & 0o777 == 0o600,
          "a secret given with a sign-in goes only where secrets go")
    check("signed in to Acme Cloud on this computer" in lines and "Project: shop-dev" in lines
          and "Storage bucket to write to: exports" in lines and "--given T2" in lines
          and "Never sign in or out" in lines, "the rerun is told what they set up, and its limits (%s)" % lines)
    other = {"id": "T7", "result": "needs-you", "note": "Flow has no login for Acme Mail."}
    use = fs.given_details(other, {"use": "the shop-dev account", "project": "x"})
    fs.unblock(d, "T7", "sign-in", details=use)
    check([u["value"] for u in use] == ["the shop-dev account"] and "What to use: the shop-dev account" in "\n".join(
        fs.step_lines(d, [other], ["T7"])), "a test that only said it in words takes what to use in a line")
    check("signed in to Acme Cloud" in "\n".join(fs.step_lines(d, [sc], None))
          and not fs.step_lines(d, [{"id": "T1", "result": "pass"}], None),
          "a pass of every test knows of the sign-in too")
    item = {"id": "c-1", "kind": "step.unblock", "args": {"case": "T2", "kind": "login", "value": "s3cret-key-0042"}}
    cards = os.path.join(rt.TMP, "step-intents")
    os.makedirs(cards)
    flowintent.save(cards, [dict(item, state="saved")])
    waits = flowintent.load(cards)[0]["args"].get("value")
    flowintent.save(cards, [dict(item, state="done")])
    check(waits == "s3cret-key-0042" and flowintent.load(cards)[0]["args"] == {"case": "T2", "kind": "login"},
          "a request that waits its turn keeps the secret it carries, and drops it once carried out")


def rerun_test():
    print("== step: one test run again with a stand-in asks for the real check while the full pass is out of date")
    e = rt.Env("step-rerun")
    rt.new_card(e, "TEST-90")
    e.run("approve")
    e.run("test")
    check(not stops(status(e)), "the full pass asked for nothing")
    edit_code(e, "one more edit")
    e.run("test", "--only", "T2", env=STAND_IN)
    s = status(e)
    stop, step = stops(s), steps(s)
    check(s["test"]["status"] == "stale" and scenario(s, "T1")["fresh"] is False, "the full pass is out of date")
    check([x["scenarios"] for x in stop] == [["T2"]] and stop[0].get("blocks") is not False
          and [(i["id"], i["needs"]) for i in step] == [("T2", True)] and s["open"]["counts"]["needs"] >= 1,
          "T2's own result needs the person, so the card asks for its step (%r, %r)" % (stop, step))
    t2 = scenario(s)
    check(t2["stand_in"] == "Acme Cloud" and t2["asks"] == ASKS and t2["result"] == "needs-you" and t2["your_step"],
          "it says what stood in and what the real check asks for")
    page = s["record"]["page"]
    line = next((u for u in page["unseen"]["items"] if u["scenario"] == "T2"), {})
    check(not [r for r in page["working"] if set(r["obs"]) <= {"T2/c1"}] and line.get("stand_in") == "Acme Cloud"
          and line.get("action") == "step" and line.get("obs") == ["T2/c1"]
          and page["counts"] == {"working": len(page["working"]), "broken": 0, "unseen": len(page["unseen"]["items"]),
                                 "unchanged": page["unchanged"]["count"]},
          "it is not among what was seen working: one row, with what held and the step (%r)" % line)
    check("Passed with the Acme Cloud stand-in; the real check waits for setup" in e.run("record", "--page").stdout,
          "the terminal says it too")
    # Another test run again changes nothing about T2's.
    e.run("test", "--only", "T1")
    check([x["scenarios"] for x in stops(status(e))] == [["T2"]], "running another test again leaves T2's step")
    # The person signs in and names what it asked for: only T2 runs again, told what they set up.
    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k in ("PATH", "HOME")})
    before = e.n("test")
    code, out = api.route("POST", "/api/tasks/TEST-90/scenarios/T2/unblock", {},
                          {"kind": "sign-in", "value": "s3cret-key-0042",
                           "details": {"project": "shop-dev", "bucket": "exports"}})
    done = rt.wait_for(lambda: e.n("test") > before and scenario(status(e))["result"] == "pass")
    prompt = open(os.path.join(e.count, "test-last-prompt")).read()
    s = status(e)
    check(code == 200 and done and open(os.path.join(e.count, "test-only")).read() == "T2" and e.n("test") == before + 1
          and "Project: shop-dev" in prompt, "answering runs that one test again with what they gave (%r)" % (out,))
    check(not stops(s) and not steps(s) and not [r for r in s["record"]["page"]["working"] if r.get("waits")],
          "once the real check ran, nothing waits and its row is proven")
    folder = os.path.join(e.work, "TEST-90")
    leaked = [os.path.join(b, f) for b, _, fs_ in os.walk(folder) for f in fs_
              if "s3cret-key-0042" in open(os.path.join(b, f), errors="replace").read()]
    check(leaked == [os.path.join(folder, "given", "T2")] and "s3cret" not in prompt + json.dumps(s),
          "the secret is only where secrets go (%r)" % leaked)


SAY = """import importlib.machinery, importlib.util, sys
sys.dont_write_bytecode = True
loader = importlib.machinery.SourceFileLoader("flow_said", sys.argv[1])
flow = importlib.util.module_from_spec(importlib.util.spec_from_loader("flow_said", loader))
loader.exec_module(flow)
for code, more in (("test_needs_you", {"scenarios": ["T2"]}), ("rework_alarm", {})):
    flow.emit(flow.Task(kind="build"), "needs_you", code=code, **more)
"""


def said(e, folder):
    """What a command the person starts now makes of telling them about T2's step and of a rework alarm: the types of
    the two events."""
    subprocess.run([sys.executable, "-c", SAY, rt.FLOW], cwd=e.repo, env=e.env, check=True)
    with open(os.path.join(folder, "events.jsonl")) as f:
        return [json.loads(x)["type"] for x in f][-2:]


def early_pr_test():
    print("== step: what Open the PR now passed over stays quiet, and what is asked for after it shows")
    e = rt.Env("step-early-pr")
    rt.new_card(e, "TEST-91", origin=True)
    folder = os.path.join(e.work, "TEST-91")
    e.run("approve")
    edit_code(e, "the change")
    e.run("test", env=STAND_IN)
    check(stops(status(e)), "before the PR the step is asked for")
    e.run("pr", "--now")
    s = status(e)
    quiet = lambda s: not stops(s) and [(i["id"], i["needs"]) for i in steps(s)] == [("T2", False)] \
        and s["open"]["counts"]["needs"] == 0  # noqa: E731
    check(quiet(s) and scenario(s)["your_step"], "opening the PR passed it over: there to do on its row, asking for "
          "nothing (%r, %r)" % (s["needs_you"], steps(s)))
    # Flow running it again by itself is not the person asking.
    e.run("test", "--only", "T2", env=dict(STAND_IN, FLOW_BY="flow"))
    check(quiet(status(e)), "a run Flow started by itself keeps it quiet")
    told = said(e, folder)
    check(told == ["notice", "notice"], "a command started since that names it again only notes it (%r)" % told)
    edit_code(e, "an edit after the PR")
    e.run("test", "--only", "T2", env=STAND_IN)
    s = status(e)
    stop = stops(s)
    check(s["test"]["status"] == "stale" and [x["scenarios"] for x in stop] == [["T2"]] and stop[0]["blocks"] is False
          and s["open"]["counts"]["needs"] == 1, "a test they ran again since is new, and shows (%r)" % stop)
    check(s["phase"] == "finished" and s["next"]["action"] == "done" and s["reached"]["stage"] == "in_review"
          and s["open"]["counts"]["blocks"] == {"approve": 0, "finish": 0, "pr": 0},
          "it holds nothing, and the card stays at its PR (%s, %s)" % (s["phase"], s["next"]))
    told = said(e, folder)
    check(told == ["needs_you", "notice"], "and a command that names it says it needs them (%r)" % told)
    # A card from before Flow kept when each was asked for: a pass of one test only is always the person's.

    def older(at):
        def change(data):
            st = data["stages"]["test"]
            st.pop("scenario_asked", None)
            st.pop("asked", None)
            st.update(only=["T2"], started=at)
        return change
    state_edit(folder, older("2099-01-01T10:00:00"))
    shown = stops(status(e))
    state_edit(folder, older("2001-01-01T10:00:00"))
    check([x["scenarios"] for x in shown] == [["T2"]] and not stops(status(e)),
          "a card already in that state comes right, by when its one test was run")
    # The same of the other stops the early PR passes over.
    e.run("test", "--only", "T2", env={"FAKE_T2": "fail"})
    s = status(e)
    high = stops(s, "high_findings")
    check(len(high) == 1 and high[0]["blocks"] is False and s["phase"] == "finished"
          and s["open"]["counts"]["blocks"]["pr"] == 0, "a test they ran since that fails is a finding to decide (%r)" % high)
    asked = json.load(open(os.path.join(folder, "state.json")))["pr_now"]["requested"]

    def each(at):
        """The stops about work asked for `at`: a review that failed, the app that didn't start, the final checks."""
        def change(data):
            st = data["stages"]
            st["review-impact"] = dict(st.get("review-impact") or {}, status="failed", error="it stopped", asked=at)
            st["test"].update(skipped="it didn't start", skipped_code="slot_failed", asked=at)
            st["finish"] = {"status": "failed", "failed_diff": diff, "asked": at}
        state_edit(folder, change)
        return {x["code"]: x.get("blocks") for x in status(e)["needs_you"]
                if x["code"] in ("review_failed", "app_not_started", "verify_failed")}
    diff = json.load(open(os.path.join(folder, "state.json")))["stages"]["test"]["scenario_diffs"]["T2"]
    check(each("2001-01-01T10:00:00") == {}, "what was run before it stays passed over")
    now_shown = each("2099-01-01T10:00:00")
    check(set(now_shown) >= {"app_not_started", "verify_failed"} and set(now_shown.values()) == {False},
          "run again since, each says what it needs and holds nothing (%r, asked %s)" % (now_shown, asked))


def review_test():
    print("== step: a review card's one test run again asks for its step too")
    e = rt.Env("step-review")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "change")
    e.run("review", "--no-triage", "--no-test")
    e.run("test")
    edit_code(e, "the author's next push")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "more")
    e.run("test", "--only", "T2", env=STAND_IN)
    s = status(e)
    check([x["scenarios"] for x in stops(s)] == [["T2"]] and [(i["id"], i["needs"]) for i in steps(s)] == [("T2", True)]
          and scenario(s)["stand_in"] == "Acme Cloud", "the review asks for T2's step (%r)" % s["needs_you"])


def main():
    try:
        rt.setup_home()
        unit_test()
        rerun_test()
        early_pr_test()
        review_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
