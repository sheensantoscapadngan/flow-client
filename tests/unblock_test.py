#!/usr/bin/python3
"""Tests Let Flow set it up (lib/flowunblock.py, app/docs/design.md section 19): python3 tests/unblock_test.py

A test the pass could not finish by itself (Your step) has a chat of its own, the thread `step:<id>`. Its turns make
Flow's plan, reading only; the person's go ahead sets up what the test lacks for this card only, then runs that one
test again, and the result lands on Evidence as any rerun's. A failed setup says so and leaves the person's other ways;
someone else's PR whose code Flow does not run, or a card something else is working on, is refused before anything
runs; a setup the repository needs every time is kept in its stack profile only when the person confirms it. The unit
part runs lib/flowunblock.py and the guard on their own; the cli part runs `flow thread step:T2 --turn` on real cards
with tests/fake_agent.py setting up and testing.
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
import flowdone  # noqa: E402
import flowops  # noqa: E402
import flowscenarios as fs  # noqa: E402
import flowunblock as fu  # noqa: E402

check = rt.check
GUARD = os.path.join(rt.ROOT, "hooks", "guard.py")
NOTE = ("Flow has no running payments-worker to check the refund through. Refund /orders/42 as an admin and check "
        "the order says refunded.")


def guard(command, **env):
    """The guard's verdict on a shell command: None when allowed, else its reason."""
    event = {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": rt.TMP}
    r = subprocess.run([sys.executable, GUARD], input=json.dumps(event), capture_output=True, text=True,
                       env=dict({k: v for k, v in os.environ.items() if not k.startswith("FLOW_")}, **env))
    return None if r.returncode == 0 else r.stderr.strip()


def unit_test():
    print("== unblock: go ahead, the plan and setup files, keeping a setup, cleaning up, and the guard's limits")
    said = {"Go ahead.": True, "ok, go ahead": True, "Yes, do it": True, "go ahead, but use k3d instead of kind": True,
            "Sounds good, set it up!": True, "go ahead?": False, "What would you start?": False, "no": False,
            "Don't go ahead yet": False, "": False, "Going through the plan, the second step looks wrong": False}
    wrong = {w: fu.go_ahead(w) for w, want in said.items() if fu.go_ahead(w) != want}
    check(not wrong, "the person's go ahead is an agreement that asks nothing%s" % ("" if not wrong else ": %r" % wrong))
    check(fu.scenario_of("step:T2") == "T2" and fu.scenario_of("step:H12") == "H12" and fu.scenario_of("T2") is None
          and fu.scenario_of("rules:R1") is None and fu.scenario_of("step:../x") is None,
          "a blocked test's thread is step:<scenario id>, and nothing else is")
    check(fu.prefix("TEST-80 Refunds for Acme!") == "flow-unblock-test-80-refunds-for-acme" and len(fu.prefix("x" * 90)) <= 37,
          "what a card's setup starts is named after the card, short enough for a cluster name")
    d = os.path.join(rt.TMP, "unblock-unit")
    folder = fu.folder(d, "T2")
    os.makedirs(str(folder))
    check(fu.read_plan(d, "T2") is None and fu.read_setup(d, "T2") is None and fu.proposal(d, "T2") is None,
          "a test with no plan or setup yet has none")
    json.dump({"feasible": "maybe", "summary": "  a  container ", "steps": ["one", "", 3], "needs": "a key"},
              open(str(folder / "plan.json"), "w"))
    check(fu.read_plan(d, "T2") == {"feasible": None, "summary": "a container", "missing": None, "steps": ["one", "3"],
                                    "needs": []}, "a plan is read cleaned: an unknown feasibility is none")
    stack = os.path.join(rt.TMP, "unblock-unit-stack")
    os.makedirs(stack)
    open(os.path.join(stack, "stack.json"), "w").write('{"web_port_base": 8100}\n')
    json.dump({"ready": True, "summary": "payments-worker runs", "remember": "Run payments-worker in every slot"},
              open(str(folder / "setup.json"), "w"))
    os.makedirs(str(folder / "profile" / "mocks"))
    open(str(folder / "profile" / "stack.json"), "w").write("{not json")

    def refused(*a):
        try:
            fu.remember(*a)
        except fu.UnblockError as e:
            return str(e)
        return None
    check("not valid JSON" in refused(d, "T2", stack) and open(os.path.join(stack, "stack.json")).read() == '{"web_port_base": 8100}\n',
          "a proposed stack.json that is not JSON is refused, and nothing is written")
    check("no stack profile" in refused(d, "T2", None) and "proposed no change" in refused(d, "T9", stack),
          "keeping it needs a profile to add it to, and a proposal")
    open(str(folder / "profile" / "stack.json"), "w").write('{"web_port_base": 8100, "mocks": []}\n')
    open(str(folder / "profile" / "mocks" / "worker.json"), "w").write("{}\n")
    out = fu.remember(d, "T2", stack)
    check(out["files"] == ["mocks/worker.json", "stack.json"]
          and json.load(open(os.path.join(stack, "stack.json"))) == {"web_port_base": 8100, "mocks": []}
          and open(str(folder / "profile-before" / "stack.json")).read() == '{"web_port_base": 8100}\n'
          and os.path.exists(os.path.join(stack, "mocks", "worker.json"))
          and fu.read_json(str(folder / "setup.json")).get("remembered"),
          "keeping it copies the proposed files into the profile, the ones it replaces kept first")
    ran = []

    def run(args):
        ran.append(args)
        listing = {"docker": "flow-unblock-test-80-payments-worker\n", "kind": "flow-unblock-test-80\nsomeone-else\n"}
        return subprocess.CompletedProcess(args, 0, listing.get(args[0], "") if args[1] in ("ps", "get") else "", "")
    gone = fu.cleanup("TEST-80", run=run, which=lambda tool: tool == "kind")
    check(gone == {"containers": ["flow-unblock-test-80-payments-worker"], "clusters": ["flow-unblock-test-80"]}
          and ["docker", "ps", "-a", "--filter", "label=flow.unblock=TEST-80", "--format", "{{.Names}}"] in ran
          and ["kind", "delete", "cluster", "--name", "someone-else"] not in ran,
          "Done removes exactly what the card's setups started: its labelled containers and its own clusters")
    check(fs.unblock(d, "T2", "setup", summary="payments-worker runs")["summary"] == "payments-worker runs",
          "Flow's own setup is recorded with what it set up")
    try:
        fs.unblock(d, "T3", "setup")
        nosum = None
    except fs.ScenarioError as e:
        nosum = str(e)
    check(nosum and "kind is one of stand-in, login" in nosum,
          "a setup is recorded only with what it set up; the person's unblock route never takes one")
    check(any("Flow set up what it lacked" in line and "payments-worker runs" in line
              for line in fs.step_lines(d, [{"id": "T2", "result": "needs-you", "note": NOTE}], ["T2"])),
          "the rerun is told what Flow set up, to use it rather than set it up again")
    json.dump({"T2": {"kind": "setup", "at": "x", "summary": "s"}, "T3": {"kind": "stand-in", "at": "x"}},
              open(os.path.join(d, "unblocked.json"), "w"))
    flowdone.forget_logins(__import__("pathlib").Path(d))
    check(json.load(open(os.path.join(d, "unblocked.json"))) == {"T3": {"kind": "stand-in", "at": "x"}},
          "on Done, a setup is forgotten with what it set up")

    mine = {"FLOW_UNBLOCK": "flow-unblock-test-80", "FLOW_TASK_DIR": d}
    check(guard("docker run -d --name flow-unblock-test-80-payments-worker --label flow.unblock=TEST-80 acme/worker",
                **mine) is None
          and "named flow-unblock-test-80-" in guard("docker run -d --name worker acme/worker", **mine)
          and "named flow-unblock-test-80-" in guard("docker run -d acme/worker", **mine)
          and guard("docker run -d acme/worker") is None,
          "a setup's containers carry its name (other agents' docker run is as it was)")
    check(guard("docker rm -f flow-unblock-test-80-payments-worker", **mine) is None
          and "limited to this task's slot" in guard("docker rm -f shop-db", **mine)
          and "limited to this task's slot" in guard("docker rm -f flow-unblock-test-80-payments-worker"),
          "a setup removes only its own containers")
    config = os.path.join(d, "unblock", "T2", "kubeconfig")
    check(guard("kind create cluster --name flow-unblock-test-80 --kubeconfig %s" % config, **mine) is None
          and "kubeconfig in the card's folder" in guard("kind create cluster --name flow-unblock-test-80", **mine)
          and "named flow-unblock-test-80-" in guard("kind create cluster --name dev --kubeconfig %s" % config, **mine)
          and "named flow-unblock-test-80-" in guard("kind delete cluster --name dev", **mine)
          and guard("k3d cluster create flow-unblock-test-80 --kubeconfig-update-default=false", **mine) is None
          and "kubeconfig in the card's folder" in guard("k3d cluster create flow-unblock-test-80", **mine),
          "a setup makes and removes only its own clusters, their kubeconfig in the card's folder")
    check(guard("kubectl --kubeconfig %s apply -f worker.yaml" % config, **mine) is None
          and guard("kubectl --context kind-flow-unblock-test-80 apply -f worker.yaml", **mine) is None
          and "outside the workflow" in guard("kubectl apply -f worker.yaml", **mine)
          and "outside the workflow" in guard("kubectl --context prod apply -f worker.yaml", **mine)
          and "outside the workflow" in guard("kubectl --kubeconfig %s apply -f x.yaml" % config),
          "kubectl changes only the setup's own cluster, never the person's, and only in a setup")
    check("changes the repository's stack profile" in guard("flow stack mocks add mailhog", **mine)
          and guard("flow stack env set PAYMENTS_URL=http://flow-unblock-test-80-payments-worker:8080", **mine) is None
          and guard("flow stack mocks add mailhog") is None,
          "a setup changes the slot, never the repository's profile (a test pass's mocks add is as it was)")
    check(flowops.API_LEVEL >= 13, "the routes' level is raised for Let Flow set it up")


def lines_of(out):
    found = []
    for raw in out.splitlines():
        try:
            found.append(json.loads(raw))
        except ValueError:
            pass
    return found


def notes(out):
    return [(x.get("state"), x.get("message")) for x in lines_of(out) if x.get("event") == "step_setup"]


def result(out):
    return next((x.get("step") for x in reversed(lines_of(out)) if x.get("event") == "result"), None) or {}


def blocked_card(e, branch):
    rt.new_card(e, branch)
    e.run("approve")
    e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": NOTE, "FAKE_T2_FIELDS": json.dumps({"proves": ["A1"]})})
    return os.path.join(e.work, branch)


def waiting(e):
    return [x for x in e.json("status", "--json").get("needs_you") or [] if x.get("code") == "test_needs_you"]


def cli_test():
    print("== unblock: a blocked test's chat plans, the go ahead sets it up and tests it again, kept when confirmed")
    e = rt.Env("unblock")
    task = blocked_card(e, "TEST-80")
    check(waiting(e) and waiting(e)[0]["scenarios"] == ["T2"], "the card waits on the person for T2")
    tests = e.n("test")
    out = e.run("thread", "step:T2", "--turn", "--message", "Can you set this up yourself and test it?").stdout
    turns = [json.loads(l) for l in open(os.path.join(e.count, "thread-turn-prompts"))]
    first = turns[-1]["prompt"]
    folder = os.path.join(task, "unblock", "T2")
    check(first.startswith("Step thread:") and '"id": "T2"' in first and "payments-worker" in first
          and "Do not set anything up yet" in first and "another repository's service" in first
          and os.path.join(folder, "plan.json") in first and "The user: Can you set this up yourself" in first,
          "the chat opens on the blocked test, asks for Flow's plan and whether it can be done at all")
    check("--disallowedTools NotebookEdit" in open(os.path.join(e.count, "thread-turn-args")).read()
          and result(out).get("phase") == "planned" and result(out).get("plan", {}).get("feasible") == "yes"
          and result(out)["plan"]["summary"] == "A payments-worker container beside the app"
          and not os.path.exists(os.path.join(folder, "payments-worker.started")) and e.n("test") == tests,
          "a planning turn writes only its plan: nothing is set up and nothing runs")
    out = e.run("thread", "step:T2", "--turn", "--message", "Would it touch my own Docker setup?").stdout
    check(result(out).get("phase") == "planned" and not os.path.exists(os.path.join(folder, "payments-worker.started")),
          "talking it through sets nothing up")

    out = e.run("thread", "step:T2", "--turn", "--message", "Go ahead.",
                env={"FAKE_T2": "pass", "FAKE_SETUP_REMEMBER": "1"}).stdout
    go = json.loads(open(os.path.join(e.count, "thread-turn-prompts")).read().splitlines()[-1])["prompt"]
    env = json.load(open(os.path.join(e.count, "setup-turn-env")))
    check("The user said go ahead" in go and "--label flow.unblock=TEST-80" in go and "never write the profile's" in go
          and go.rstrip().endswith("The user: Go ahead."),
          "the go ahead tells Flow what it may do: this card only, named and labelled, the profile left alone")
    check(env == {"FLOW_UNBLOCK": fu.prefix("TEST-80"), "FLOW_EDIT_ONLY": folder, "FLOW_TASK_DIR": task}
          and os.path.exists(os.path.join(folder, "payments-worker.started")),
          "it sets it up under the guard's limits for a setup, writing only its own folder")
    prompt = open(os.path.join(e.count, "test-last-prompt")).read()
    check(open(os.path.join(e.count, "test-only")).read() == "T2" and e.n("test") == tests + 1
          and "Flow set up what it lacked" in prompt and "payments-worker runs beside the app" in prompt,
          "then it runs that one test again, told what was set up")
    check([s for s, _ in notes(out)] == ["setting-up", "testing", "tested"]
          and notes(out)[-1][1] == "Tested it again: it passed." and result(out).get("result") == "pass",
          "the chat shows each step, and how the test went")
    sc = next(s for s in e.json("status", "--json")["test"]["scenarios"] if s["id"] == "T2")
    check(sc["result"] == "pass" and not waiting(e)
          and json.load(open(os.path.join(task, "unblocked.json")))["T2"]["kind"] == "setup",
          "the result lands on Evidence as any rerun's, and the person's step is gone")
    check(result(out).get("remember") == {"summary": "Run payments-worker in every slot", "files": ["stack.json"]},
          "a setup the repository needs every time is proposed for the profile, not written there")
    profile = os.path.join(rt.CONFIG, "repos", "repo", "stack", "stack.json")
    before = open(profile).read()
    check(before == open(profile).read() and "services_added" not in before, "the profile is untouched until then")
    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k in ("PATH", "HOME")})
    try:
        api.route("POST", "/api/tasks/TEST-80/scenarios/..%2Fx/remember", {}, {})
        code = 200
    except flowapi.ApiError as x:
        code = x.code
    check(code == 400, "the remember route takes only a scenario id")
    code, kept = api.route("POST", "/api/tasks/TEST-80/scenarios/T2/remember", {}, {})
    check(code == 200 and kept["remembered"]["files"] == ["stack.json"]
          and json.load(open(profile)).get("services_added") == ["payments-worker"]
          and open(os.path.join(folder, "profile-before", "stack.json")).read() == before,
          "confirmed, it goes into the repository's stack profile, the old file kept")
    open(profile, "w").write(before)

    print("== unblock: a setup that fails says so, and the person's other ways stay")
    e = rt.Env("unblock-fail")
    task = blocked_card(e, "TEST-81")
    e.run("thread", "step:T2", "--turn", "--message", "What would it take?")
    tests = e.n("test")
    out = e.run("thread", "step:T2", "--turn", "--message", "ok, go ahead", env={"FAKE_SETUP": "fail"}).stdout
    check([s for s, _ in notes(out)] == ["setting-up", "failed"]
          and notes(out)[-1][1] == "Flow couldn't set it up: the payments-worker image would not start. You can still "
                                   "give Flow what it asks for, or check it yourself."
          and e.n("test") == tests and waiting(e) and "T2" not in fs.unblocked(task),
          "a setup that isn't ready says what happened plainly, tests nothing, and the step still waits")
    out = e.run("thread", "step:T2", "--turn", "--message", "Go ahead", env={"FAKE_SETUP": "edit"}).stdout
    check(notes(out)[-1][0] == "failed" and "changed the change's own code" in notes(out)[-1][1] and e.n("test") == tests,
          "nor does one that edited the change's code")
    e.git("checkout", "--", "calc.js")

    lock = os.path.join(task, ".lock")
    open(lock, "w").write("%d review" % os.getpid())
    out = e.run("thread", "step:T2", "--turn", "--message", "Go ahead").stdout
    os.unlink(lock)
    check(notes(out) and notes(out)[0][0] == "refused" and "busy with this change (`flow review`)" in notes(out)[0][1]
          and e.n("test") == tests, "while a test pass or review runs on the card, nothing is set up to disturb it")

    print("== unblock: someone else's PR whose code Flow does not run is planned for, never set up")
    e = rt.Env("unblock-review")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_ASSOCIATION="CONTRIBUTOR", FAKE_PR_AUTHOR="outsider")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "change")
    e.run("review", "--yes", "--no-triage")
    task = os.path.join(e.work, "review-feature")
    rt.md(os.path.join(task, "test-report.md"), "Tests", {"report": "test-report", "scenarios": [
        {"id": "T2", "name": "refund", "result": "needs-you", "note": NOTE, "proves": ["A1"]}]})
    out = e.run("thread", "step:T2", "--turn", "--message", "Can you set it up?").stdout
    first = json.loads(open(os.path.join(e.count, "thread-turn-prompts")).read().splitlines()[-1])["prompt"]
    check(result(out).get("phase") == "planned" and "outsider isn't a member" in first and "Run their code" in first,
          "the plan can still be talked through, and says Run their code would be needed")
    out = e.run("thread", "step:T2", "--turn", "--message", "Go ahead").stdout
    check(notes(out) and notes(out)[0][0] == "refused" and "outsider isn't a member" in notes(out)[0][1]
          and not os.path.exists(os.path.join(e.count, "setup-turn-env")) and e.n("test") == 0,
          "the go ahead is refused before anything runs: their code is not run, nor anything set up for it")


def main():
    try:
        rt.setup_home()
        unit_test()
        cli_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
