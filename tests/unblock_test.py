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
import signal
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
import flowres  # noqa: E402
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

    # A test pass's own containers: named after the card, so the pass removes exactly them when it ends or is stopped.
    passing = {"FLOW_TEST_CONTAINERS": fu.test_prefix("review-shop-search"), "FLOW_TASK_DIR": d}
    check(fu.test_prefix("review-shop-search") == "flow-test-review-shop-search", "named after the card")
    check(guard("docker run -d --name flow-test-review-shop-search-mail acme/mailcatcher", **passing) is None
          and "named flow-test-review-shop-search-" in guard("docker run -d --name agent-x acme/agent", **passing)
          and "named flow-test-review-shop-search-" in guard("docker run -d acme/agent", **passing)
          and "named flow-test-review-shop-search-" in guard("docker run -dit acme/agent", **passing)
          and guard("docker run --rm acme/curl -s http://localhost:8080/health", **passing) is None,
          "a test pass names what it starts (a one-off --rm in the foreground removes itself)")
    check(guard("docker rm -f flow-test-review-shop-search-mail", **passing) is None
          and "limited to this task's slot" in guard("docker rm -f agent-x", **passing)
          and "limited to this task's slot" in guard("docker rm -f flow-test-review-shop-search-mail"),
          "a test pass may remove its own, and only those")
    ran = []

    def docker(args):
        ran.append(args)
        out = "flow-test-review-shop-search-mail\nflow-test-review-shop-search2-x\nagent-x\n" if args[1] == "ps" else ""
        return subprocess.CompletedProcess(args, 0, out, "")
    check(fu.remove_named("flow-test-review-shop-search", run=docker) == ["flow-test-review-shop-search-mail"]
          and ["docker", "rm", "-f", "agent-x"] not in ran
          and ["docker", "rm", "-f", "flow-test-review-shop-search2-x"] not in ran,
          "a pass's end removes exactly its own containers")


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
    again = e.run("thread", "step:T2", "--turn", "--message", "Go ahead.").stdout
    named = 'The test "%s"' % sc["name"] if sc.get("name") else "This test"
    check(notes(again) == [("refused", "%s isn't waiting on you any more, so there is nothing to set up." % named)]
          and e.n("test") == tests + 1,
          "a go ahead once it no longer waits is refused, naming the test as the person knows it, never its id: %s"
          % notes(again))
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

    # A test pass or review driving the card's app: Go ahead waits for it, saying so once, never refused, and sets
    # nothing up meanwhile.
    lock = os.path.join(task, ".lock")
    holder = subprocess.Popen(["sleep", "120"])
    open(lock, "w").write("%d review" % holder.pid)
    go = subprocess.Popen([rt.FLOW, "thread", "step:T2", "--turn", "--message", "Go ahead"], cwd=e.repo, env=e.env,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
    waits = rt.wait_for(lambda: [h for h in flowres.holders(task) if h.get("pid") == go.pid
                                 and (h.get("waits") or {}).get("res") == "app"], 60)
    set_up = e.n("test")
    os.killpg(go.pid, signal.SIGTERM)  # as the app's Stop, or Ctrl+C
    said = go.communicate(timeout=60)[0]
    holder.kill()
    holder.wait()
    os.unlink(lock)
    check(waits and set_up == tests and "refused" not in [n[0] for n in notes(said)],
          "while a test pass or review drives the card's app, Go ahead waits for it, sets nothing up meanwhile, and "
          "is never refused")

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


CLIENT_NOTE = ("Flow has no client that checks the server's signed replies, so it couldn't poll /orders/42 for the "
               "new status. Poll /orders/42 with a client that checks the signature and confirm it says shipped.")


def auto_unit_test():
    print("== unblock by itself: what Flow sets up alone, what waits for the person, once per pass, and the setting")
    check(fu.buildable({"note": CLIENT_NOTE, "buildable": True}) and fu.buildable({"note": CLIENT_NOTE})
          and fu.buildable({"note": "The app's own device list needs a stand-in", "buildable": True}),
          "a client, script or stand-in Flow lacks is something it can build, whatever words the note uses")
    check(not fu.buildable({"note": "This needs a code from your phone."})
          and not fu.buildable({"note": "Sign in with the security key only you have."})
          and not fu.buildable({"note": "Only you can judge whether the chart looks right."})
          and not fu.buildable({"note": CLIENT_NOTE, "buildable": False})
          and not fu.buildable({"note": CLIENT_NOTE, "by": "you"}),
          "a phone code, a key, a judgement, or what the pass says only the person can do, is never Flow's to set up")
    check(fu.auto_go({"feasible": "yes", "needs": []})
          and not fu.auto_go({"feasible": "yes", "needs": ["a test key for the shop provider"]})
          and not fu.auto_go({"feasible": "partly", "needs": []}) and not fu.auto_go({"feasible": "no", "needs": []})
          and not fu.auto_go(None),
          "Flow goes ahead by itself only on a plan it can do here that needs nothing from the person")
    check(fu.waits_why({"feasible": "yes", "needs": ["A test key"]}) == "it needs a test key from you"
          and fu.waits_why({"feasible": "no", "needs": []}) == "Flow can't set it up here",
          "a plan that waits says why in a line")
    d = os.path.join(rt.TMP, "unblock-auto-unit")
    os.makedirs(d)
    waiting = [{"id": "T1", "result": "needs-you", "note": CLIENT_NOTE},
               {"id": "T2", "result": "needs-you", "note": "This needs a code from your phone."},
               {"id": "T3", "result": "pass"}, {"id": "X1", "result": "needs-you", "note": CLIENT_NOTE},
               {"id": "../x", "result": "needs-you", "note": CLIENT_NOTE}]
    check(fu.candidates(waiting, d, "2026-12-17T10:00:00", fs.your_step) == ["T1", "X1"],
          "after a pass, Flow tries the waiting tests whose blocker it can build, and only those")
    fu.write_auto(d, "T1", state="done", **{"pass": "2026-12-17T10:00:00"})
    check(fu.candidates(waiting, d, "2026-12-17T10:00:00", fs.your_step) == ["X1"]
          and fu.candidates(waiting, d, "2026-12-17T11:00:00", fs.your_step) == ["T1", "X1"],
          "one attempt per test per pass: a rerun in the same pass does not try again, the next pass may")
    many = [{"id": "T%d" % i, "result": "needs-you", "note": CLIENT_NOTE} for i in range(10, 20)]
    check(len(fu.candidates(many, d, "p", fs.your_step)) == fu.AUTO_MOST, "and at most a few tests per pass")
    fu.write_auto(d, "T4", state="queued", driver=999999, **{"pass": "p"})
    fu.write_auto(d, "T5", state="planning", **{"pass": "p"})
    fu.write_auto(d, "T6", state="setting-up", summary="a  stand-in   server", went_ahead="x", **{"pass": "p"})
    check(fu.auto_view(d, "T4", "p", False) is None and fu.auto_view(d, "T5", "p", False)["state"] == "failed"
          and fu.auto_view(d, "T5", "p", False)["why"] == "it stopped before it finished"
          and fu.auto_view(d, "T6", "p", True) == {"state": "setting-up", "summary": "a stand-in server", "why": None,
                                                   "went_ahead": True, "at": fu.read_auto(d, "T6")["at"]}
          and fu.auto_view(d, "T6", "another pass", True) is None,
          "status shows an attempt of this pass as it stands; one whose process is gone stopped before it finished")
    step = {"code": "test_needs_you", "scenarios": ["T1", "T2"]}
    other = {"code": "fixes_pending"}

    def board(a, b, stops=None):
        st = {"needs_you": stops or [step], "test": {"scenarios": [
            {"id": "T1", "self_setup": a and {"state": a}}, {"id": "T2", "self_setup": b and {"state": b}}]}}
        return fu.setting_up(st), [n["code"] for n in fu.board_stops(st)]
    check(board("setting-up", "queued") == (["T1", "T2"], [])
          and board("setting-up", None) == (["T1"], ["test_needs_you"])
          and board("set-up", "stopped") == ([], ["test_needs_you"])
          and board("planning", "planning", [step, other]) == (["T1", "T2"], ["fixes_pending"]),
          "the board leaves out a step stop only while Flow is setting up every test it lists, never another stop")
    conf = os.path.join(rt.TMP, "unblock-auto-conf")
    os.makedirs(conf)
    open(os.path.join(conf, "machine.json"), "w").write('{"browser": "chrome-extension"}\n')
    check(fu.set_setting(conf, False) == {"auto_setup": False}
          and json.load(open(os.path.join(conf, "machine.json"))) == {"browser": "chrome-extension", "auto_setup": False},
          "the setting is kept in this machine's settings beside the others")
    open(os.path.join(conf, "machine.json"), "w").write("{broken")
    try:
        fu.set_setting(conf, True)
        broken = None
    except fu.UnblockError as e:
        broken = str(e)
    check(broken and open(os.path.join(conf, "machine.json")).read() == "{broken",
          "a settings file that isn't JSON is never overwritten")
    api = flowapi.Api([sys.executable, rt.FLOW], rt.TMP, "t", "test", config_dir=conf,
                      settings=lambda: {"auto_setup": False})
    open(os.path.join(conf, "machine.json"), "w").write("{}\n")
    check(api.route("GET", "/api/machine/testing", {}, None) == (200, {"auto_setup": False})
          and api.route("POST", "/api/machine/testing", {}, {"auto_setup": True}) == (200, {"auto_setup": True})
          and json.load(open(os.path.join(conf, "machine.json"))) == {"auto_setup": True},
          "the app reads and changes it (GET/POST /api/machine/testing)")
    try:
        api.route("POST", "/api/machine/testing", {}, {"auto_setup": "yes"})
        code = 200
    except flowapi.ApiError as x:
        code = x.code
    check(code == 400, "and only as true or false")


def wait_auto(task, sid, most=60):
    """The attempt once it is no longer working (lib/flowunblock.py WORKING), waiting for the background run."""
    import time
    for _ in range(most * 10):
        rec = fu.read_auto(task, sid)
        if rec and rec.get("state") not in fu.WORKING:
            return rec
        time.sleep(0.1)
    return fu.read_auto(task, sid)


def transcript(task, key="step_T2"):
    info = json.load(open(os.path.join(task, "threads", "%s.json" % key)))
    return [json.loads(l) for l in open(os.path.join(task, "conversations", "thread-%s.jsonl" % info["session_id"]))]


def auto_cli_test():
    print("== unblock by itself: after a pass, Flow plans, goes ahead alone when it needs nothing, and tests again")
    fu.set_setting(rt.CONFIG, True)
    fields = json.dumps({"proves": ["A1"], "buildable": True})
    try:
        e = rt.Env("unblock-auto")
        rt.new_card(e, "TEST-82")
        e.run("approve")
        task = os.path.join(e.work, "TEST-82")
        before = e.n("test")
        e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": CLIENT_NOTE, "FAKE_T2_FIELDS": fields})
        rec = wait_auto(task, "T2")
        check(rec and rec["state"] == "set-up" and rec["went_ahead"] and rec["pass"]
              and rec["summary"] == "payments-worker runs beside the app",
              "a test whose blocker Flow can build is set up by Flow itself, with no go ahead, and kept as set up")
        auto = open(os.path.join(e.count, "auto-plan-prompt")).read()
        go = json.loads(open(os.path.join(e.count, "thread-turn-prompts")).read().splitlines()[-1])["prompt"]
        env = json.load(open(os.path.join(e.count, "setup-turn-env")))
        check(auto.startswith("Step thread:") and "Do not set anything up yet" in auto and "needs is empty" in auto
              and "another client or library" in auto,
              "it plans first, as a person's click would, told that it goes ahead only on a plan that needs nothing")
        check("Flow is going ahead by itself" in go and "--label flow.unblock=TEST-82" in go
              and "never write the profile's" in go and "Nobody said go ahead" in go
              and env == {"FLOW_UNBLOCK": fu.prefix("TEST-82"), "FLOW_EDIT_ONLY": fu.folder(task, "T2").as_posix(),
                          "FLOW_TASK_DIR": task},
              "going ahead by itself keeps every limit of a go ahead: this card only, named and labelled for cleanup")
        lines = transcript(task)
        states = [(x.get("state"), x.get("auto")) for x in lines if x.get("event") == "step_setup"]
        starts = [x.get("text") for x in lines if x.get("event") == "turn_start"]
        said = [x.get("message") for x in lines if x.get("event") == "step_setup"]
        last = [x for x in lines if x.get("event") == "result"][-1].get("step") or {}
        check(states == [("planning", True), ("going-ahead", True), ("setting-up", True), ("set-up", True)]
              and said[-1] == "Set up: payments-worker runs beside the app. Test again to check it."
              and last.get("phase") == "set-up" and last.get("auto") and all(not t for t in starts),
              "the test's chat shows each step as Flow's own, never as words the person said, and ends set up")
        check(e.n("test") == before + 1 and not os.path.exists(os.path.join(e.count, "test-only"))
              and len([x for x in os.listdir(os.path.join(task, "logs")) if x.startswith("set-up-blocked")]) == 1
              and e.n("thread-turn") == 2,
              "it stops once set up: no test runs again until the person asks (design.md section 18)")
        sc = next(s for s in e.json("status", "--json")["test"]["scenarios"] if s["id"] == "T2")
        check(sc.get("buildable") is True and sc.get("self_setup", {}).get("state") == "set-up"
              and sc["self_setup"]["went_ahead"] and sc["self_setup"]["summary"] == "payments-worker runs beside the app",
              "status says Flow set it up by itself, and what it built")

        print("== unblock by itself: a plan that needs the person waits for their go ahead; status never starts one")
        e = rt.Env("unblock-auto-wait")
        rt.new_card(e, "TEST-83")
        e.run("approve")
        task = os.path.join(e.work, "TEST-83")
        e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": CLIENT_NOTE, "FAKE_T2_FIELDS": fields,
                           "FAKE_PLAN": json.dumps({"needs": ["a test key for the shop provider"]})})
        rec = wait_auto(task, "T2")
        last = [x for x in transcript(task, "step_T2") if x.get("event") == "result"][-1]["step"]
        check(rec["state"] == "waiting" and rec["why"] == "it needs a test key for the shop provider from you"
              and not os.path.exists(os.path.join(e.count, "setup-turn-env")) and not fs.unblocked(task).get("T2")
              and last["phase"] == "planned" and last["auto"] and last["waiting"],
              "nothing is set up: the plan waits for the person's go ahead, as before")
        sc = next(s for s in e.json("status", "--json")["test"]["scenarios"] if s["id"] == "T2")
        check(sc["self_setup"]["state"] == "waiting" and sc.get("your_step"), "and the step is still theirs")
        out = e.run("thread", "step:T2", "--turn", "--message", "Go ahead.", env={"FAKE_T2": "pass"}).stdout
        check(notes(out)[-1][0] == "tested" and result(out).get("result") == "pass" and not result(out).get("auto"),
              "their go ahead sets it up, as before")

        e = rt.Env("unblock-auto-person")
        rt.new_card(e, "TEST-84")
        e.run("approve")
        task = os.path.join(e.work, "TEST-84")
        e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": "This needs a code from your phone.",
                           "FAKE_T2_FIELDS": json.dumps({"proves": ["A1"]})})
        threads = e.n("thread-turn")
        for _ in range(3):
            e.json("status", "--json")
        check(not os.path.exists(fu.folder(task, "T2") / fu.AUTO) and e.n("thread-turn") == threads
              and waiting(e) and waiting(e)[0]["scenarios"] == ["T2"],
              "a step only the person can do is theirs at once, and a status read starts nothing")

        print("== unblock by itself: the person can stop it, and the setting turns it off")
        e = rt.Env("unblock-auto-stop")
        rt.new_card(e, "TEST-85")
        e.run("approve")
        task = os.path.join(e.work, "TEST-85")
        fu.set_setting(rt.CONFIG, False)
        e.run("test", env={"FAKE_T2": "needs-you", "FAKE_T2_NOTE": CLIENT_NOTE, "FAKE_T2_FIELDS": fields})
        check(not os.path.exists(fu.folder(task, "T2") / fu.AUTO) and not os.path.exists(os.path.join(task, "threads")),
              "with the setting off, a blocked test is the person's step as before")
        fu.write_auto(task, "T2", state="queued", **{"pass": "first"})
        proc = subprocess.Popen([sys.executable, rt.FLOW, "thread", "step:T2", "--turn", "--auto"], cwd=e.repo,
                                env=dict(e.env, FAKE_TURN_SLEEP="30"), stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        started = os.path.join(e.count, "turn-started")
        import time
        for _ in range(200):
            if os.path.exists(started):
                break
            time.sleep(0.1)
        api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                          env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k in ("PATH", "HOME")})
        code, stopped = api.route("POST", "/api/tasks/TEST-85/threads/step%3AT2/stop", {}, {})
        proc.wait(timeout=30)
        rec = fu.read_auto(task, "T2")
        lines = transcript(task)
        check(stopped == {"stopped": True} and rec["state"] == "stopped"
              and [x.get("state") for x in lines if x.get("event") == "step_setup"][-1] == "stopped"
              and not os.path.exists(os.path.join(e.count, "setup-turn-env")) and waiting(e),
              "Stop ends it as any of the test's turns; nothing is set up and the step stays the person's")
    finally:
        fu.set_setting(rt.CONFIG, False)


def main():
    try:
        rt.setup_home()
        unit_test()
        cli_test()
        auto_unit_test()
        auto_cli_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
