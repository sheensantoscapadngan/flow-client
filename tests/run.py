#!/usr/bin/python3
"""Tests flow's stages, resume, and staleness rules with stand-in agents: python3 tests/run.py
Pass suite function names to run only those suites, e.g. python3 tests/run.py confirmation_test.

Uses throwaway git repos in a temp folder; never touches ~/work, real agents, or GitHub.
"""
import contextlib
import glob
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
FLOW = os.path.join(os.path.dirname(HERE), "bin", "flow")
# The longest one flow command may take in a test, under a full parallel run's load, before it counts as hung.
FLOW_TIMEOUT_S = 600
# The tests run against the real config.json, so expectations about the loop follow its round cap.
ROUNDS = json.load(open(os.path.join(HERE, "fixtures", "config.json")))["review_fix_rounds"]
TMP = tempfile.mkdtemp(prefix="flow-tests-")
BIN = os.path.join(TMP, "bin")
os.makedirs(BIN)
# flow and the stand-ins get a throwaway HOME, so a test can never read or write the real ~/.config, ~/.cache,
# ~/.claude or ~/work. Git still needs an identity and must not pick up the real global config.
HOME = os.path.join(TMP, "home")
os.makedirs(HOME)
open(os.path.join(HOME, ".gitconfig"), "w").write("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
os.environ.update(HOME=HOME, XDG_CONFIG_HOME=os.path.join(HOME, ".config"), XDG_CACHE_HOME=os.path.join(HOME, ".cache"),
                  GIT_CONFIG_NOSYSTEM="1")


def stop_leftovers():
    """Stops whatever this run started and left running (a `flow home serve`, a stand-in Chrome, a slot's app): every
    process whose environment has this run's throwaway HOME, which no other process on the Mac has. Runs at exit, and
    on SIGTERM and SIGHUP, so a run killed mid-suite (its `finally` blocks cut short) leaves nothing behind."""
    try:
        out = subprocess.run(["ps", "-ax", "-ww", "-E", "-o", "pid=,command="], capture_output=True, text=True,
                             timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        return
    mine = re.compile(r"(^|\s)HOME=%s(\s|$)" % re.escape(HOME))
    for row in out.splitlines():
        pid, _, rest = row.strip().partition(" ")
        if pid.isdigit() and int(pid) != os.getpid() and mine.search(rest):
            try:
                os.kill(int(pid), signal.SIGTERM)
            except OSError:
                pass


def on_signal(signum, _frame):
    sys.exit(128 + signum)  # unwinds through every `finally`, then atexit stops what is left


import atexit  # noqa: E402
atexit.register(stop_leftovers)
for _sig in (signal.SIGTERM, signal.SIGHUP):
    signal.signal(_sig, on_signal)
# Started in the background by a shell (`run.py &`, a tool's background run), SIGINT comes ignored, every flow this
# starts inherits that, and the Ctrl+C and Stop checks find nothing stopped. parallel.py does the same for its jobs.
signal.signal(signal.SIGINT, signal.default_int_handler)
# Build tasks install a git hook that starts `flow merge-check` after a merge; only merge_check_test lets it run.
os.environ["FLOW_NO_MERGE_HOOK"] = "1"
# No test ever reaches the real Linear: tickets_test points this at its stand-in server.
os.environ["FLOW_LINEAR_API"] = "http://127.0.0.1:9/graphql"
# The settings every test runs with, as a private folder's shared config.json would hold them.
os.makedirs(os.path.join(HOME, ".config", "flow"))
shutil.copy(os.path.join(HERE, "fixtures", "config.json"), os.path.join(HOME, ".config", "flow", "config.json"))
# Every test repository is a folder named "repo", so this profile is theirs: a worktree with docker-compose.dev.yml
# runs in a slot. `flow stack` itself is a stand-in (FLOW_STACK_BIN).
FIXTURE_REPO = os.path.join(HOME, ".config", "flow", "repos", "repo")
os.makedirs(os.path.join(FIXTURE_REPO, "stack"))
open(os.path.join(FIXTURE_REPO, "repo.json"), "w").write("{}\n")
json.dump({"web_port_base": 8100, "database": {}, "checkout_markers": ["docker-compose.dev.yml"],
           "login_file": "test-login", "restart_on_checkout": ["backend"],
           "agent_notes": ["This slot's feature flags file: {slot_cache}/overlay-0-flags.ts"]},
          open(os.path.join(FIXTURE_REPO, "stack", "stack.json"), "w"))
for name in ("claude", "codex", "gh", "flow-stack", "curl", "pbcopy", "chrome"):
    path = os.path.join(BIN, name)
    open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (os.path.join(HERE, "fake_agent.py"), name))
    os.chmod(path, 0o755)
# Never the real Chrome: any flow home serve this run starts runs its agent browser on the stand-in (a card's chat
# turn starts it while the app runs), so no Chrome opens under the throwaway HOME (and asks for a keychain).
os.environ["FLOW_AGENT_CHROME"] = os.path.join(BIN, "chrome")
# Gemini's stand-in lives outside PATH: doctor looks for gemini on PATH, and only agents_test puts it there.
GEMINI = os.path.join(TMP, "gemini-bin", "gemini")
os.makedirs(os.path.dirname(GEMINI))
open(GEMINI, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s gemini "$@"\n' % os.path.join(HERE, "fake_agent.py"))
os.chmod(GEMINI, 0o755)
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


@contextlib.contextmanager
def machine_settings(settings):
    """Runs the block with these settings in machine.json, on top of the shared config."""
    machine = os.path.join(HOME, ".config", "flow", "machine.json")
    json.dump(settings, open(machine, "w"))
    try:
        yield
    finally:
        os.remove(machine)


class Env:
    def __init__(self, name):
        self.repo, self.work, self.count = (os.path.join(TMP, name, d) for d in ("repo", "work", "count"))
        for d in (self.repo, self.count):
            os.makedirs(d)
        self.env = dict(os.environ, FLOW_CLAUDE_BIN=BIN + "/claude", FLOW_CODEX_BIN=BIN + "/codex",
                        FLOW_GEMINI_BIN=GEMINI, FLOW_WORK_DIR=self.work,
                        FLOW_STACK_BIN=BIN + "/flow-stack",
                        FAKE_COUNTER_DIR=self.count, FLOW_SETUP="0",
                        PATH=BIN + ":" + os.environ["PATH"])

    def git(self, *a):
        return subprocess.run(["git"] + list(a), cwd=self.repo, capture_output=True, text=True, check=True).stdout.strip()

    def commit(self, msg):
        self.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", msg)

    def flow(self, *a, env=None, expect=0, stdin=""):
        try:
            r = subprocess.run([FLOW] + list(a), cwd=self.repo, env=dict(self.env, **(env or {})), capture_output=True,
                               text=True, input=stdin, timeout=FLOW_TIMEOUT_S)
        except subprocess.TimeoutExpired as x:
            # A command that never ends is a hang the person would meet too: a failure that names it, never a suite
            # that runs until the whole run is stopped.
            check(False, "flow %s did not end within %d s" % (" ".join(a), FLOW_TIMEOUT_S))
            return "".join(s.decode(errors="replace") if isinstance(s, bytes) else s or "" for s in (x.stdout, x.stderr))
        if expect is not None and r.returncode != expect:
            print("  unexpected exit %d from flow %s:\n%s" % (r.returncode, " ".join(a), r.stdout + r.stderr))
        return r.stdout + r.stderr

    def n(self, name):
        p = os.path.join(self.count, name)
        return int(open(p).read()) if os.path.exists(p) else 0

    def state(self, task):
        return json.load(open(os.path.join(self.work, task, "state.json")))


def build_tests():
    print("== build: plan, run, walk, finish")
    e = Env("build")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/keep.txt", "w").write("user wip\n")
    e.git("add", "calc.js")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-1")
    open(e.repo + "/calc.js", "a").write("user edit before flow\n")
    out = e.flow("plan", "TEST-1")
    check("Open decisions: Q1" in out, "a plan with an open decision asks to continue planning")
    check("still has open decisions" in e.flow("approve", expect=1), "approve refuses while a decision is open")
    check(e.n("plan-review") == 0, "the plan is not reviewed while a decision is open")
    out = e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes"})
    check(e.n("plan-review") == 1 and "Next: `flow approve`" in out and "--model fable" in open(e.count + "/plan-review-args").read()
          and "--disallowedTools" in open(e.count + "/plan-review-args").read(),
          "a settled plan gets a read-only Fable review before it can be approved")
    check("--setting-sources" not in open(e.count + "/plan-review-args").read(),
          "work on the person's own change keeps the repository's Claude settings")
    e.flow("approve")
    check(e.n("plan-review") == 1, "approve reuses the review of an unchanged plan")
    out = e.flow("run", env={"FAKE_GATE_FAILS": "1"})
    check(e.n("implement") == 2 and e.n("simplicity-gate") == 2, "a gate failure goes back to implement once, then passes")
    check(all(e.n(r) == 1 for r in ("review-bugs", "review-bugs-codex", "review-security", "review-conventions", "review-impact", "review-usability",
                                     "review-robustness", "review-maintainability", "review-integration")) and e.n("review-writing") == 0,
          "every review ran, including integration, and the writing review was skipped for a code-only change")
    check("found by pattern; a hint, not a complete list" in open(e.count + "/integration-prompt").read(),
          "the integration review gets the pattern matches as a hint, not as its trigger")
    check("ready for you" in out and "walkthrough.html" in out, "run ends ready for you, naming the walkthrough page")
    logs = os.path.join(e.work, "TEST-1", "logs")
    heads = {f.split("-2")[0]: open(os.path.join(logs, f)).readline() for f in os.listdir(logs) if f.endswith(".log")}
    check("--dangerously-skip-permissions" in heads.get("review-bugs", "") and "dontAsk" not in heads["review-bugs"]
          and "--strict-mcp-config" not in heads["review-bugs"]
          and "--ignore-user-config" not in heads.get("review-security", "-"),
          "on the person's own card, the reviews run as they always did")
    d = json.loads(e.flow("status", "--json"))
    stops = [x for x in d.get("needs_you", []) if x["code"] == "no_stack"]
    scenarios = d.get("test", {}).get("scenarios") or []
    check(len(stops) == 1 and stops[0]["action"] == "stack_init" and stops[0]["action_label"] == "Set up how it runs"
          and stops[0]["blocks"] is False and d["phase"] != "needs_you"
          and d["test"]["skipped_code"] == "no_stack" and scenarios
          and all(x["result"] == "untestable" and not x.get("note") and not x.get("did") for x in scenarios),
          "a repo with no stack is one no_stack stop that does not hold the card, and its scenarios say nothing more")
    no_stack = [x for x in events(e, "TEST-1") if x["type"] == "needs_you" and x.get("code") == "no_stack"]
    check(len(no_stack) == 1 and no_stack[0]["action"] == "stack_init", "the skipped pass emits the no_stack stop once")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith("FLOW_")})
    refused = []
    for code in ("verify_failed", "nonsense"):
        try:
            api.route("POST", "/api/tasks/TEST-1/stops/%s/dismiss" % code, {}, {})
        except flowapi.ApiError as x:
            refused.append((x.code, x.reason))
    check(refused == [(400, "not_dismissible")] * 2 and "dismissed_stops" not in e.state("TEST-1"),
          "POST .../stops/<code>/dismiss refuses a stop that is not one to set aside, with a 400, and records nothing")
    code, out = api.route("POST", "/api/tasks/TEST-1/stops/no_stack/dismiss", {}, {})
    d = json.loads(e.flow("status", "--json"))
    check(code == 200 and out == {"task": "TEST-1", "code": "no_stack", "dismissed": True}
          and e.state("TEST-1").get("dismissed_stops") == ["no_stack"]
          and not [x for x in d["needs_you"] if x["code"] == "no_stack"] and d["dismissed_stops"] == ["no_stack"]
          and [x for x in events(e, "TEST-1") if x["type"] == "dismissed" and x.get("code") == "no_stack"],
          "POST .../stops/no_stack/dismiss keeps it in state.json: the stop leaves needs_you, the status says it was "
          "set aside, and it is logged")
    out = e.flow("dismiss", "TEST-1", "no_stack")
    check("Set aside: no_stack" in out and e.state("TEST-1")["dismissed_stops"] == ["no_stack"],
          "`flow dismiss <task> no_stack` does the same, and twice is once")
    out = e.flow("dismiss", "TEST-1", "verify_failed", expect=1)
    check("not a stop you can set aside" in out, "`flow dismiss` refuses any other stop")
    ready = [x for x in events(e, "TEST-1") if x["type"] == "ready" and x.get("code") == "ready_to_test"]
    check(ready and "; not tested end to end" in ready[-1]["message"].split(")")[0],
          "the ready message says the change was not tested end to end, beside its findings count")
    before = (e.n("implement"), e.n("simplicity-gate"), e.n("review-impact"))
    e.flow("run")
    check((e.n("implement"), e.n("simplicity-gate"), e.n("review-impact")) == before, "rerunning a finished run skips every stage")
    out = e.flow("run", "--only", "security")
    check(e.n("review-security") == 2 and (e.n("implement"), e.n("simplicity-gate"), e.n("review-impact")) == before,
          "flow run --only reruns just the named review, even though it was current")
    check("Skipping review-writing" in e.flow("run", "--only", "writing") and e.n("review-writing") == 0,
          "flow run --only writing on a code-only change records the writing review as skipped")
    open(e.repo + "/calc.js", "a").write("manual edit\n")
    e.flow("run")
    check(e.n("implement") == 2 and e.n("simplicity-gate") == 3 and e.n("review-impact") == 2, "a manual edit reruns only the gate and reviews")
    # The impact review runs until Ctrl+C (it waits on a file nobody writes), and Ctrl+C comes once its agent has
    # started, however long a loaded Mac takes to get there: no sleep decides whether the review is mid-way.
    impact = e.n("review-impact")
    p = subprocess.Popen([FLOW, "run", "--from", "reviews"], cwd=e.repo,
                         env=dict(e.env, FAKE_SLOW="review-impact", FAKE_SLOW_SECS="300",
                                  FAKE_SLOW_UNTIL=os.path.join(TMP, "never-released")),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=True)
    deadline = time.time() + 120
    while time.time() < deadline and p.poll() is None and not (
            e.n("review-impact") > impact
            and e.state("TEST-1")["stages"].get("review-impact", {}).get("status") == "running"):
        time.sleep(0.2)
    os.killpg(p.pid, signal.SIGINT)
    out = p.communicate()[0]
    check(p.returncode == 130 and e.state("TEST-1")["stages"]["review-impact"]["status"] == "running",
          "Ctrl+C mid-review stops cleanly and leaves the stage unfinished")
    e.flow("run")
    check(e.state("TEST-1")["stages"]["review-impact"]["status"] == "done", "rerunning completes the interrupted reviews")
    check("Walk in progress" in e.flow("walk", env={"FAKE_WALK_PARTIAL": "1"}), "a partial walk is reported as in progress")
    out = e.flow("walk")
    check("Walk complete" in out and "`flow discuss` makes them" in out, "the second walk completes and sends its fixes to discuss")
    check(open(e.count + "/walk-prompts").read().split() == ["NEW", "RESUME"], "the second walk resumes from the notes")
    task = os.path.join(e.work, "TEST-1")
    out = e.flow("finish", expect=1)
    check("never edits code" in out and "flow discuss" in e.flow("status") and e.n("finish") == 0,
          "flow finish refuses while the walk's fixes are not made, and the next step is discuss")
    walked = [d["id"] for d in json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/walkthrough-notes.md").read(),
                                                     re.S)[-1])["decisions"] if d["decision"] == "fix"]
    made = [{"id": "W%d" % n, "decision": "change", "status": "applied", "finding": "walk:" + i, "file": "calc.js",
             "line": 1, "note": "walk fix"} for n, i in enumerate(walked, 1)]
    open(task + "/discuss-notes.md", "w").write("# Discuss\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": made}))
    open(task + "/.lock-discuss", "w").write("%d discuss" % os.getpid())
    check("still open" in e.flow("finish", expect=1), "flow finish refuses while a discuss session is open")
    os.remove(task + "/.lock-discuss")
    code = open(e.repo + "/calc.js").read()
    out = e.flow("finish", env={"FAKE_FINISH_EDITS": "1"}, expect=1)
    check("finish agent changed the code" in out, "a finish agent that edits code fails the finish")
    open(e.repo + "/calc.js", "w").write(code)
    check("ready to commit" in e.flow("finish"), "finish completes once the walk's fixes are made")
    check("Next: flow pr" in e.flow("status"), "after finish, the next step is pr")
    out = e.flow("finish", "--again", env={"FAKE_FINISH_FAILING": "X3"}, expect=1)
    check("final verification failed" in out, "a failing scenario nobody decided on fails the finish")
    key = "TEST-3@" + hashlib.sha256(json.dumps(["test", "tests/Makefile", "X3 parallel run fails end to end"]).encode()).hexdigest()[:6]
    open(task + "/discuss-notes.md", "w").write("# Discuss\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": made + [
        {"id": "D4", "decision": "note", "finding": key, "file": "tests/Makefile", "line": 66, "note": "See whether CI fails."}]}))
    runs = e.n("finish")
    out = e.flow("finish")
    check("without running it again" in out and "ready to commit" in out and e.n("finish") == runs,
          "once discuss leaves that scenario as it is, rerunning finish on unchanged code marks it done with no agent")
    out = e.flow("finish", "--again", env={"FAKE_FINISH_FAILING": "X3"})
    check("ready to commit" in out and "counting it as passed" in out
          and "leave as they are: scenario X3, D4 (note)" in open(e.count + "/finish-last-prompt").read(),
          "the finish agent is told the scenario is accepted, and a report failing only on it counts as passed")
    out = e.flow("finish", "--again", env={"FAKE_FINISH_FAILING": "X3,X4"}, expect=1)
    check("final verification failed" in out, "another failing scenario still fails the finish")
    open(task + "/discuss-notes.md", "w").write("# Discuss\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": made}))
    e.flow("finish", "--again")
    code = open(e.repo + "/calc.js").read()
    open(e.repo + "/calc.js", "a").write("unreviewed edit\n")
    out = e.flow("pr", expect=1)
    check("no review has read the code" in out, "flow pr refuses code no review has read, and finish does not mark it reviewed")
    open(e.repo + "/calc.js", "w").write(code)
    plan = os.path.join(e.work, "TEST-1", "plan.md")
    text = open(plan).read()
    open(plan, "w").write(text.replace("The average of an empty list is 0.", "The average of an empty list is 0.0."))
    built = e.n("implement")
    e.flow("run")
    stop = [x for x in json.loads(e.flow("status", "--json"))["needs_you"] if x["code"] == "plan_changed"]
    check(e.n("implement") == built and stop and stop[0]["scope_changed"] is True and stop[0]["blocks"] is False
          and stop[0]["action"] == "change-match",
          "editing a built change's plan keeps what is built, and offers to make the code match it (it changes a "
          "criterion)")
    check("isn't approved again" in e.flow("approve", expect=1), "after the build the plan is not approved again")
    # Planning it again from scratch, the rare way (Re-plan from scratch): reopened, then approved, and the run
    # rebuilds what the new plan changed.
    e.flow("plan", "--reopen", "--open-only")
    e.flow("approve")
    e.flow("run")
    check(open(e.count + "/modes").read().split()[-1] == "replan", "a re-approved plan reruns implement as replan")
    e.flow("run", "--restart")
    check(open(e.repo + "/keep.txt").read() == "user wip\n" and open(e.repo + "/calc.js").read().count("implement attempt") == 1,
          "restart restores the pre-implementation tree and implements once")


def autofix_test():
    print("== build: the review-fix loop")
    e = Env("autofix")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-2")
    e.flow("plan", "TEST-2", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    task = e.work + "/TEST-2"
    out = e.flow("run", env={"FAKE_CONFIRM_VERDICTS": json.dumps({"SEC-1": "not valid"}), "FAKE_AUTOFIX": "oos"})
    check(e.n("implement") == 1 and e.n("autofix") == 1 and e.n("simplicity-gate") == 2 and e.n("review-impact") == 2
          and e.n("review-usability") == 1 and e.n("delta-review-impact") == 1 and e.n("delta-simplicity-gate") == 1,
          "after the reviews, one fix round runs, then only the gate and the correctness reviews run again, on its fixes")
    check(e.n("confirm-findings") == 1, "findings are confirmed before the fix round; the fixes' review raised none")
    check("not_worth_raising" not in open(e.count + "/confirm-findings-last-prompt").read(),
          "the first review of the user's whole change lists every real finding")
    findings = json.load(open(task + "/autofix/round-1/findings.json"))
    check("SEC-1" not in [f["id"] for f in findings] and "BUG-1" in [f["id"] for f in findings]
          and all(f.get("confirmation_verdict") for f in findings),
          "the fix round gets only confirmed findings, with their confirmation verdicts")
    prompt = open(e.count + "/autofix-last-prompt").read()
    check("shared/review-common.md" in prompt and "skills/review-robustness/SKILL.md" in prompt
          and "skills/review-security/SKILL.md" not in prompt,
          "the fix round reads the shared review rules and the skill of each review that raised a finding it decides")
    check(os.path.exists(task + "/autofix/round-1/report.md") and "review fix" in open(e.repo + "/calc.js").read(),
          "the round's report is kept and its fixes are in the worktree")
    check("review-fix loop ran 1 round" in out and "ready for you" in out, "the run ends ready for you, naming the loop")
    check("round 1 of %d: 5 applied, 1 left for the walk, 1 out of scope, 0 rejected" % ROUNDS in e.flow("status"),
          "flow status shows the round's outcome")
    check("## Out of scope (follow-ups)" in open(task + "/findings.md").read()
          and "predates the change" in open(task + "/findings.md").read(),
          "findings the loop left out of scope are listed as follow-ups, not questions")
    before = (e.n("autofix"), e.n("review-impact"), e.n("confirm-findings"))
    e.flow("run")
    check((e.n("autofix"), e.n("review-impact"), e.n("confirm-findings")) == before,
          "rerunning after the last round skips every stage")
    e.flow("walk")
    prompt = open(e.count + "/walk-last-prompt").read()
    check("review-fix loop already changed the code" in prompt and task + "/autofix" in prompt and "findings.md" in prompt,
          "the walk is told what the loop changed and walks confirmed findings")
    out = e.flow("run", "--from", "reviews", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    check("must decide each finding exactly once" in out and e.state("TEST-2")["stages"]["autofix"]["status"] == "failed",
          "a fix round that leaves a finding undecided fails the stage")
    check("review-fix loop" in e.flow("walk", expect=1), "the walk waits for the review-fix loop")
    e.flow("run")
    check("interrupted" in open(e.count + "/autofix-last-prompt").read()
          and e.state("TEST-2")["stages"]["autofix"]["status"] == "done",
          "rerunning resumes the failed round from the working tree")
    open(e.repo + "/calc.js", "a").write("manual edit\n")
    # The reviews are on older code now: until they run again, the card lists only what was checked against the code,
    # never the stale reports' raw candidates or what the loop already settled.
    calls = {n: open(os.path.join(e.count, n), "rb").read() for n in os.listdir(e.count)}
    st = json.loads(e.flow("status", "--json"))
    settled = {x["key"] for x in st["run"]["loop"]["ledger"] if x["decision"] != "deferred"}
    shown = st["findings"]["open"]
    check(shown and not [f for f in shown if f["key"] in settled]
          and all(f.get("confirmation_verdict") for f in shown),
          "with the reviews on older code, the card's open findings leave out what the loop settled or threw out, and "
          "each says whether it was checked against the code")
    check(not [k for k in st["findings"]["blocking"]
               if [f for f in shown if f["key"] == k and f.get("confirmation_verdict") == "unconfirmed"]],
          "nothing unchecked counts as a serious finding to decide")
    check(not [n for n in os.listdir(e.count) if calls.get(n) != open(os.path.join(e.count, n), "rb").read()
               and n != "bg-wait-ceilings"], "reading the status starts no confirmation")
    before = e.n("autofix")
    e.flow("run")
    check(e.n("autofix") == before and e.n("review-impact") == 5 and "autofix              done" in e.flow("status"),
          "a manual edit after the last round gets fresh reviews but no new fix round")


def converge_test():
    print("== build: the review-fix loop converges")
    e = Env("converge")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-9")
    e.flow("plan", "TEST-9", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    task = e.work + "/TEST-9"
    out = e.flow("run", env={"FAKE_DELTA": "new", "FAKE_DELTA_UNTIL": "2", "FAKE_AUTOFIX_DOC": "1"})
    check(e.n("autofix") == 2 and e.n("simplicity-gate") == 3 and e.n("review-usability") == 1
          and e.n("review-robustness") == 3, "a round that raises nothing new ends the loop before the cap")
    check("Scope: only the fixes of review-fix round 2" in open(e.count + "/delta-simplicity-gate-prompt").read(),
          "the gate reviews each round's fixes on their own")
    prompt = open(e.count + "/delta-review-robustness-prompt").read()
    st = e.state("TEST-9")["stages"]["autofix"]
    check("Scope: only the fixes of review-fix round 2" in prompt and st["before"][:12] in prompt
          and "calc.js" in prompt, "later reviews get only the last round's fixes as their scope")
    check("left stale" in open(e.count + "/delta-review-impact-prompt").read(),
          "the fixes' review is asked for docs a fix left stale, in any file")
    check(e.n("delta-review-writing") >= 1 and "docs/guide.md" in open(e.count + "/delta-review-writing-prompt").read(),
          "a fix that adds text users read gets the writing review on the fixes")
    check("off-by-one error" not in out and "off-by-one error" not in open(task + "/findings.md").read(),
          "a later reviewer rephrasing a deferred finding does not bring it back")
    # The summary counts what the card's open list says needs a decision (the high one; the medium one is to look at),
    # and lists both findings the loop left.
    check("1 needs your decision" in out and "Left to you by the review-fix loop (2)" in out and "Decide:" in out
          and "## Needs your decision" in open(task + "/findings.md").read(),
          "the findings the loop deferred lead the summary, with what to decide, counted as the open list counts them")
    check("round 2 (fixes of round 1): 1 raised" in out and "Not judged" not in out,
          "the run shows what each round raised and did")
    check("raised per round: " in e.flow("status"), "flow status shows the trend across rounds")
    out = e.flow("finish", expect=1)
    check("1 high-severity finding still needs a decision" in out and "off by one" in out
          and "fix stops halfway in round 1" not in out,
          "flow finish waits for the deferred high-severity finding, not the medium one")
    if "1 high-severity finding still needs" not in out:
        print(out)

    print("== build: the review-fix loop stops at its cap")
    e = Env("cap")
    e.env["FAKE_AUTOFIX"] = "applyall"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-10")
    e.flow("plan", "TEST-10", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    # Every round's finding lands in the last round's fix, so the rework alarm would stop the loop before its cap.
    with machine_settings({"rework_alarm_rounds": 0}):
        out = e.flow("run", env={"FAKE_DELTA": "new"})
    check(e.n("autofix") == ROUNDS and e.n("delta-review-robustness") == ROUNDS, "the loop runs at most its configured rounds")
    check("0 need your decision" in out and "Not judged (1)" in out and "fix stops halfway in round %d" % ROUNDS in out,
          "what the last pass raises after the cap is shown as not judged, not as a decision")

    print("== build: findings about fixes that are not worth another round end the loop")
    e = Env("settle")
    e.env["FAKE_AUTOFIX"] = "applyall"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-12")
    e.flow("plan", "TEST-12", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    out = e.flow("run", env={"FAKE_DELTA": "new", "FAKE_CONFIRM_NO_RAISE": "1"})
    findings = open(e.work + "/TEST-12/findings.md").read()
    # Without the bar, FAKE_DELTA=new raises a new ROB-1 on every round's fixes and runs the loop to its cap.
    check(e.n("autofix") < ROUNDS and "No confirmed findings for the review-fix loop" in out
          and '"Findings about fixes" section applies' in open(e.count + "/confirm-findings-last-prompt").read(),
          "a finding about fixes without a raise_on_fix starts no new round")
    check("## Folded" in findings and "fix stops halfway in round" in findings.split("## Folded")[-1]
          and "not worth raising: the fixes work, break nothing that worked" in findings,
          "what the bar set aside is still listed for the user, with its reason")

    print("== build: the rework alarm stops fixes that keep needing fixes")
    e = Env("rework")
    e.env["FAKE_AUTOFIX"] = "applyall"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-11")
    e.flow("plan", "TEST-11", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    out = e.flow("run", env={"FAKE_DELTA": "new"})
    st = e.state("TEST-11")
    check(e.n("autofix") == 2 < ROUNDS and "Rework alarm: 2 rounds running" in out and "fix stops halfway in round 2" in out
          and [e_["streak"] for e_ in st["rework"]] == [1, 2] and st["stages"]["autofix"]["alarm"]["findings"],
          "when two rounds running find problems in the last round's fixes, the loop stops patching before its cap")
    check("the rework alarm stopped it" in out and "review-simplicity.md" in out,
          "the run ends naming the alarm, with the gate's report for a simpler way")
    before = (e.n("autofix"), e.n("confirm-findings"))
    out = e.flow("run")
    check((e.n("autofix"), e.n("confirm-findings")) == before and "Rework alarm" not in out,
          "rerunning does not patch past the alarm")


def review_tests():
    print("== review: check out, review, walk")
    e = Env("review")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("fix average")
    e.git("checkout", "-q", "main")
    # A desktop notification tool that records being run: a review done posts none (the app says it on the card).
    notifiers = os.path.join(e.count, "notifiers")
    os.makedirs(notifiers, exist_ok=True)
    for tool in ("osascript", "notify-send", "terminal-notifier"):
        with open(os.path.join(notifiers, tool), "w") as f:
            f.write("#!/bin/sh\necho %s \"$@\" >> %s\n" % (tool, os.path.join(e.count, "notified")))
        os.chmod(os.path.join(notifiers, tool), 0o755)
    # The gate and the nine reviews below (review-bugs twice, Claude's and Codex's) each wait until all ten are running.
    out = e.flow("review", "https://github.com/acme/app/pull/7",
                 env={"FAKE_BARRIER": "10", "DISPLAY": ":0", "PATH": notifiers + ":" + e.env["PATH"]})
    check(e.git("rev-parse", "--abbrev-ref", "HEAD") == "feature", "a PR URL checks out the PR's branch")
    check(">> PR #7 review done" in out and not os.path.exists(os.path.join(e.count, "notified")),
          "a review done is said in its output and its event, never as a desktop notification")
    check("Can we keep the old export?" in open(e.work + "/review-feature/pr-context.md").read(), "pr-context.md has the discussion")
    check(all(e.n(n) == 1 for n in ("simplicity-gate", "review-bugs", "review-security", "review-conventions", "review-impact", "review-usability",
                                    "review-robustness", "review-maintainability")),
          "the gate and every review ran once each")
    check(e.n("review-cross-repo") == 0 and "once per repository" not in out,
          "a change in one repository has no per-repository runs and no cross-repository review")
    status = e.flow("status")
    check("review-integration   done  (skipped" not in status
          and "review-writing       done  (skipped: the change adds no text users read)" in status,
          "flow status shows the writing review as skipped, while integration always runs")
    check(e.n("barrier-met") == 10 and e.n("barrier-missed") == 0,
          "the gate and all the reviews started at the same time (each was running while all the others were)")
    logs = os.path.join(e.work, "review-feature", "logs")
    heads = [open(os.path.join(logs, f)).readline() for f in os.listdir(logs) if f.endswith(".log") and f.split("-2")[0] in
             ("gate", "review-security", "review-conventions", "review-impact", "review-usability", "review-robustness",
              "review-maintainability")]
    check(len(heads) == 7 and all("-m test-model -c model_reasoning_effort=\"xhigh\"" in h for h in heads),
          "every Codex review runs the configured model at the configured effort")
    check(not any("--ignore-user-config" in h for h in heads),
          "Codex reviewing a member's PR loads the person's config.toml as before")
    bugs = [open(os.path.join(logs, f)).readline() for f in os.listdir(logs)
            if f.endswith(".log") and f.split("-2")[0] == "review-bugs"]
    check(bugs and all("--dangerously-skip-permissions" in h and "dontAsk" not in h and "--allowedTools" not in h
                       and "--strict-mcp-config" in h and "--setting-sources user" in h
                       and "claude-guard-review-settings.json" in h for h in bugs),
          "Claude's review of a member's PR keeps every tool it uses (the repository's tests, git), with no MCP server "
          "and the review guard's credential rules (%r)" % bugs[:1])
    checks = [open(os.path.join(logs, f)).readline() for f in os.listdir(logs)
              if f.startswith("confirm-findings") and f.endswith(".log")]
    check(checks and all("--dangerously-skip-permissions" in h and "dontAsk" not in h for h in checks),
          "so does the check of the findings")
    others = {f.split("-2")[0]: open(os.path.join(logs, f)).readline() for f in os.listdir(logs)
              if f.endswith(".log") and (f.startswith("test-") or f.startswith("doc-"))}
    claude_docs = [h for h in others.values() if "/claude " in h]
    check(claude_docs and all("--strict-mcp-config" in h and "--dangerously-skip-permissions" in h
                              and "claude-guard-review-settings.json" in h for h in claude_docs),
          "the walkthrough's writers on someone else's PR keep their tools, with no MCP server but Flow's and the "
          "review guard (%r)" % sorted(others))
    check("Findings: 1 high, 1 medium, 6 low" in out and "calc.js" in out and "Problem:   problem for BUG-1." in out
          and "Fix:       fix for BUG-1." in out, "flow review ends by printing every finding with its problem and fix")
    check(e.n("writing-pass") >= 1 and "Reworded." in out,
          "the writing check's one pass rewords the findings it flags, and flow review prints the new wording")
    check("same line as" in out, "findings on the same line collapse to one line")
    check(os.path.exists(e.work + "/review-feature/findings.md") and "fix for SEC-1" in open(e.work + "/review-feature/findings.md").read(),
          "findings.md holds the full text")
    check("Findings: 1 high, 1 medium, 6 low" in e.flow("findings"), "flow findings reprints them")
    e.flow("review")
    check(e.n("review-impact") == 1, "rerunning with nothing changed skips everything")
    check("Next: flow triage" in e.flow("status"), "after the review, the next step is triage")
    out = e.flow("triage", env={"FAKE_TRIAGE_PARTIAL": "1"})
    check("Triage paused: 1 of 8 findings decided" in out, "triage that stops partway is paused, not done")
    out = e.flow("triage")
    check("already in progress" in open(e.count + "/triage-last-prompt").read(), "the next triage resumes from the progress file")
    check("Triage complete: 1 to raise, 7 dropped." in out and "[comment] calc.js:2  real problem" in out,
          "finishing triage prints the checklist")
    check("Next: flow comments" in e.flow("status"), "after triage, the next step is posting comments")
    out = e.flow("walk")
    check("1 point to raise" in out and "calc.js:2" in out, "the review walk prints the raise checklist")
    check("already decided in triage" in open(e.count + "/walk-last-prompt").read(), "the walk shows triage decisions instead of asking again")
    open(e.repo + "/calc.js", "a").write("e\n")
    e.commit("address review")
    check("Next: flow review" in e.flow("status"), "a new commit makes the reviews stale")
    check("Walk complete" in e.flow("walk") and "Not run on the current code" in open(e.count + "/walk-last-prompt").read(),
          "you can walk new code before its reviews have run")
    open(e.repo + "/calc.js", "a").write("f\n")
    e.commit("more")
    e.flow("review")
    check(e.n("review-impact") == 2, "a new commit reruns the reviews")
    e.flow("triage")
    check(os.path.exists(e.work + "/review-feature/triage-notes.round1.md")
          and "earlier round" in open(e.count + "/triage-last-prompt").read(), "new code starts a new triage round that reuses earlier decisions")
    check("walk                 stale" in e.flow("status"), "new code marks an earlier walk as stale")
    calls = open(e.count + "/gh-calls").read()
    check("POST" not in calls and "--method" not in calls, "flow never sends a write request to GitHub")


def review_hooks_test():
    print("== review: checking out someone else's PR runs none of its hooks")
    e = Env("review-hooks")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    # husky sets a relative core.hooksPath, so git runs hooks from the checkout: a PR can bring its own.
    e.git("config", "core.hooksPath", ".hooks")
    e.git("checkout", "-qb", "feature")
    os.makedirs(e.repo + "/.hooks")
    ran = e.count + "/pr-hook-ran"
    for name in ("post-checkout", "post-merge"):
        open(e.repo + "/.hooks/" + name, "w").write("#!/bin/sh\necho %s >> %s\n" % (name, ran))
        os.chmod(e.repo + "/.hooks/" + name, 0o755)
    open(e.repo + "/calc.js", "w").write("b\n")
    e.git("add", ".")
    e.commit("the PR, with a hook of its own")
    e.git("checkout", "-q", "main")
    e.git("checkout", "-q", "feature")
    check(os.path.exists(ran), "a plain git checkout of the PR runs the hook it brings (the test can see a hook run)")
    os.remove(ran)
    e.git("checkout", "-q", "main")
    e.flow("review", "https://github.com/acme/app/pull/7", "--light", "--no-test", "--no-doc", "--no-triage")
    check(e.git("rev-parse", "--abbrev-ref", "HEAD") == "feature" and not os.path.exists(ran),
          "flow review checks the PR out without running the hook it brings")


def repo_settings_test():
    print("== per-repository settings and project notes")
    e = Env("repo-settings")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    open(e.repo + "/local.env", "w").write("A=1\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    open(e.repo + "/local.env", "a").write("B=2\n")
    e.commit("change")
    e.git("remote", "add", "origin", "https://github.com/acme/settings-app.git")
    repos = os.path.join(HOME, ".config", "flow", "repos")
    try:
        # Matched by remote (the fixture's repos/repo matches by folder name); another remote's repo.json never applies.
        os.makedirs(repos + "/settings-app")
        json.dump({"remote": "acme/settings-app", "exclude": ["local.env"]}, open(repos + "/settings-app/repo.json", "w"))
        open(repos + "/settings-app/notes.md", "w").write("Never flag the calc rounding.\n")
        os.makedirs(repos + "/other")
        json.dump({"remote": "acme/other", "exclude": ["calc.js"]}, open(repos + "/other/repo.json", "w"))
        task = e.work + "/review-feature"
        e.flow("review", "--only", "security", "--no-triage")
        manifest = open(task + "/manifest.md").read()
        check("calc.js" in manifest and "local.env" not in manifest,
              "the matching repo.json's exclude applies, and another remote's repo.json does not")
        logs = [open(task + "/logs/" + n).read() for n in os.listdir(task + "/logs") if n.startswith("review-security-")]
        check(logs and all("Project notes" in p and repos + "/settings-app/notes.md" in p for p in logs),
              "review prompts point at the repository's notes")
        notes = lambda: e.state(task)["stages"]["review-security"]["inputs"]["notes"]
        first = notes()
        e.flow("review", "--only", "security", "--no-triage")
        check(first and notes() == first, "unchanged notes leave the review's inputs unchanged")
        open(repos + "/settings-app/notes.md", "a").write("Also never flag logging.\n")
        e.flow("review", "--only", "security", "--no-triage")
        check(notes() != first, "edited notes change the review's inputs (Flow's own skills never do)")
    finally:
        for d in ("settings-app", "other"):
            shutil.rmtree(os.path.join(repos, d), ignore_errors=True)


def staging_test():
    print("== staging new files leaves the reviews current")
    e = Env("staging")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.commit("change")
    open(e.repo + "/helper.js", "w").write("module.exports = 2;\n")
    counts = lambda: [e.n(n) for n in ("simplicity-gate", "review-bugs", "review-security", "confirm-findings")]
    e.flow("review", "--no-triage")
    before = counts()
    e.git("add", "helper.js")
    e.flow("review", "--no-triage")
    check(counts() == before and e.git("diff", "--cached", "--name-only").split() == ["helper.js"],
          "staging a new file reruns no review and no confirmation, and flow leaves the index as it was")
    open(e.repo + "/helper.js", "a").write("more\n")
    e.flow("review", "--no-triage")
    check(e.n("review-bugs") == before[1] + 1, "editing that file still makes the reviews stale")
    ceilings = set(open(os.path.join(e.count, "bg-wait-ceilings")).read().split())
    check(ceilings == {"0"}, "every agent flow starts waits for its own background sub-agents (no -p wait ceiling)")


def linked_repo_settings_test():
    print("== a linked repository uses its own settings and notes")
    e = Env("linked-settings")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.env["FAKE_PR_BODY_EXTRA"] = " Companion: https://github.com/acme/sdk/pull/8"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("1\n2\n")
    open(e.repo + "/scratch.tmp", "w").write("x\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("3\n")
    open(e.repo + "/scratch.tmp", "a").write("y\n")
    e.commit("change")
    roots = os.path.join(TMP, "linked-settings", "worktrees")
    os.makedirs(os.path.join(roots, "sdk"))
    sdk = os.path.realpath(os.path.join(roots, "sdk"))
    g = lambda *a: subprocess.run(["git"] + list(a), cwd=sdk, env=e.env, capture_output=True, text=True, check=True)
    g("init", "-q", "-b", "main")
    open(sdk + "/client.py", "w").write("line 1\n")
    open(sdk + "/scratch.tmp", "w").write("x\n")
    g("add", ".")
    g("commit", "-qm", "init")
    g("remote", "add", "origin", "https://github.com/acme/sdk.git")
    g("checkout", "-qb", "sdk-feature")
    open(sdk + "/client.py", "a").write("line 2\n")
    open(sdk + "/scratch.tmp", "a").write("y\n")
    g("commit", "-qam", "sdk change")
    e.env["FLOW_WORKTREE_ROOTS"] = roots + "/*"
    repos = os.path.join(HOME, ".config", "flow", "repos")
    try:
        os.makedirs(repos + "/sdk-settings")
        json.dump({"remote": "ACME/sdk", "exclude": ["scratch.tmp"]}, open(repos + "/sdk-settings/repo.json", "w"))
        open(repos + "/sdk-settings/notes.md", "w").write("SDK rule.\n")
        task = e.work + "/review-feature"
        e.flow("review", "--only", "security", "--no-triage", "--no-test")
        manifest = open(task + "/manifest.md").read()
        check("`sdk:client.py`" in manifest and "`sdk:scratch.tmp`" not in manifest and "`scratch.tmp`" in manifest,
              "the linked repository's exclude applies to its files only, matched by remote in any case")
        logs = "".join(open(os.path.join(task, "logs", f)).read() for f in os.listdir(task + "/logs")
                       if f.startswith("review-security"))
        check("Project notes for the linked repository sdk" in logs and repos + "/sdk-settings/notes.md" in logs,
              "prompts point at the linked repository's notes")
    finally:
        shutil.rmtree(os.path.join(repos, "sdk-settings"), ignore_errors=True)


def confirmation_test():
    print("== confirming candidates before presentation")
    e = Env("confirmation")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.env["FAKE_CONFIRM_VERDICTS"] = json.dumps({"BUG-1": "not valid", "SEC-1": "unsure"})
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.commit("change")
    task = e.work + "/review-feature"
    out = e.flow("review", "--only", "bugs,security", "--no-triage")
    check("BUG-1" not in out and "Findings: no findings; 1 uncertain candidate" in out and "unsure SEC-1" in out,
          "review hides disproven candidates and counts uncertainty separately from defects")
    findings = open(task + "/findings.md").read()
    check("BUG-1" not in findings and "SEC-1" in findings and "**Validation:** unsure" in findings,
          "findings.md contains only retained candidates with their confirmation status")
    reports = os.path.join(task, "finding-confirmations")
    rejected = open(os.path.join(reports, os.listdir(reports)[0])).read()
    check('"BUG-1"' in rejected and '"not valid"' in rejected and "calc.js:2" in rejected,
          "the internal confirmation report preserves rejected IDs and evidence")
    e.flow("findings")
    e.flow("triage")
    e.flow("walk")
    check(e.n("confirm-findings") == 1, "findings, triage, and walk reuse unchanged confirmation")
    notes = open(task + "/triage-notes.md").read() + open(task + "/walkthrough-notes.md").read()
    check("BUG-1" not in notes and "SEC-1" in notes,
          "rejected raw-report findings do not return through triage or walk")
    check("1 findings" not in e.flow("status"), "review status does not label raw candidate totals as findings")
    open(task + "/pr-context.md", "a").write("\nAuthor clarified the change.\n")
    e.flow("findings")
    check(e.n("confirm-findings") == 2, "changed PR context invalidates confirmation")
    open(task + "/review-security.md", "a").write("\n")
    e.flow("findings")
    check(e.n("confirm-findings") == 3, "changed review reports invalidate confirmation")
    open(e.repo + "/calc.js", "a").write("d\n")
    out = e.flow("findings")
    current, _, stale = out.partition("Not rechecked")
    check("SEC-1" not in current and "SEC-1" in stale and e.n("confirm-findings") == 3,
          "code changes move stale reports under Not rechecked instead of reusing their confirmation")
    e.flow("review", "--only", "bugs,security", "--no-triage")
    check(e.n("confirm-findings") == 4, "reviewing changed code requires fresh confirmation")
    shutil.rmtree(reports)
    out = e.flow("findings", env={"FAKE_CONFIRM_FAIL": "1"}, expect=1)
    check("finding confirmation failed" in out and "even after a retry" in out and "Findings:" not in out
          and "unsure SEC-1" not in out and e.n("confirm-findings") == 6,
          "a confirmation that fails twice never falls back to the raw candidates")
    out = e.flow("findings", env={"FAKE_CONFIRM_MISSING": "1"})
    report = open(os.path.join(reports, os.listdir(reports)[0])).read()
    check("left out 1 of" in out and "SEC-1" in out and e.n("confirm-findings") == 8
          and '"BUG-1"' in report and '"SEC-1"' in report,
          "a candidate the confirmation leaves out is checked once more on its own, and the saved report covers all")
    out = e.flow("findings")
    check("SEC-1" in out and e.n("confirm-findings") == 8,
          "the merged confirmation is reused without rerunning reviews or confirmation")
    open(task + "/pr-context.md", "a").write("\nMore context.\n")
    out = e.flow("findings", env={"FAKE_CONFIRM_VERDICTS": json.dumps({"BUG-1": "not valid", "SEC-1": "not valid"})})
    check("Findings: no findings" in out and "BUG-1" not in out and "SEC-1" not in out,
          "a fully disproven review presents an empty findings list")


def fold_test():
    print("== folding repeats and points already raised")
    e = Env("fold")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"SEC-1": {"same_as": "BUG-1"}})
    out = e.flow("review", "--only", "bugs,security", "--no-triage")
    findings = open(task + "/findings.md").read()
    check("1 duplicate merged" in out and "found by SEC-1 (review-security, calc.js:1)" in out,
          "a repeat is merged into the finding it repeats, which names it and where it was found")
    confirm = open(e.count + "/confirm-findings-last-prompt").read()
    check("under \"Folding repeats\"" in confirm and re.search(r"BUG-1, SEC-1|SEC-1, BUG-1", confirm),
          "the confirmation is told which candidates sit close together, to settle as repeats or not")
    check("## Folded" in findings and "same problem as BUG-1" in findings and "### SEC-1" not in findings,
          "findings.md lists the repeat under Folded, not as a finding to decide")
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"SEC-1": {"same_as": "BUG-1"}, "BUG-1": {"already_raised": "@bob asked"}})
    open(task + "/pr-context.md", "a").write("\n@bob: same point.\n")
    out = e.flow("findings")
    check("1 already raised in the PR" in out and "already raised in the PR: @bob asked" in open(task + "/findings.md").read(),
          "a point already made in the discussion is set aside")
    check("SEC-1" in out and "duplicate merged" not in out,
          "a repeat of a finding set aside is shown, never hidden behind it")
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"SEC-1": {"same_as": "BUG-1"}, "BUG-1": {"same_as": "SEC-1"}})
    open(task + "/pr-context.md", "a").write("\nmore\n")
    out = e.flow("findings")
    check("1 duplicate merged" in out and "found by SEC-1 (review-security" in out and "same problem as BUG-1"
          in open(task + "/findings.md").read(), "a loop of repeats merges under its most severe member")
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"BUG-1": {"not_worth_raising": "nobody realistically hits it"},
                                             "SEC-1": {"same_as": "BUG-1"}})
    open(task + "/pr-context.md", "a").write("\nagain\n")
    out = e.flow("findings")
    findings = open(task + "/findings.md").read()
    check("1 set aside as not worth raising" in out and "not worth raising: nobody realistically hits it" in findings
          and "### BUG-1" not in findings, "a finding not worth raising is listed under Folded with its reason")
    check("### SEC-1" in findings, "a repeat of a finding set aside as not worth raising is still shown")
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"BUG-1": {"not_worth_raising": "x", "verdict": "unsure"}})
    open(task + "/pr-context.md", "a").write("\nonce more\n")
    out = e.flow("findings")
    check("not worth raising" not in out and "BUG-1" in out, "an unsure finding is never set aside as not worth raising")
    # A decision made while two findings were apart carries over when a later confirmation merges them.
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({})
    open(task + "/pr-context.md", "a").write("\napart\n")
    e.flow("findings")
    keys = {f["id"]: f["key"] for f in json.loads(e.flow("status", "--json"))["findings"]["open"]}
    e.flow("decide", keys["SEC-1"], "drop", "--note", "rare")
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"SEC-1": {"same_as": "BUG-1"}, "BUG-1": {
        "title": "Totals skip the last row", "failure_scenario": "A shopper's cart total leaves out the last item."}})
    open(task + "/pr-context.md", "a").write("\nmerged later\n")
    e.flow("findings")
    d = json.loads(e.flow("status", "--json"))
    bug = [f for f in d["findings"]["open"] if f["id"] == "BUG-1"]
    carried = [x for x in d["triage"]["decisions"] if x["key"] == keys["BUG-1"]]
    check(len(d["findings"]["open"]) == 1 and bug and bug[0]["key"] == keys["BUG-1"]
          and bug[0]["merged"][0]["key"] == keys["SEC-1"] and carried and carried[0]["decision"] == "drop"
          and keys["BUG-1"] not in d["triage"]["undecided"],
          "a decision on a finding later merged as a repeat carries over to the finding it went under")
    check(bug and bug[0]["title"] == "Totals skip the last row" and "### BUG-1 (high): Totals skip the last row"
          in open(task + "/findings.md").read(), "the confirmation's title is shown, and the key stays the review's")
    e.flow("decide", keys["BUG-1"], "undecided")
    d = json.loads(e.flow("status", "--json"))
    check(keys["BUG-1"] in d["triage"]["undecided"], "Undo on the merged finding takes back its repeats' decisions too")


def earlier_rounds_test():
    print("== a later round knows the full review and earlier decisions")
    e = Env("earlier")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.commit("first round")
    since = e.git("rev-parse", "HEAD")
    e.flow("review", "--no-triage", "--no-doc")
    e.flow("triage")
    full = e.work + "/review-feature"
    decided = json.loads(open(full + "/triage-notes.md").read().split("```json")[-1].split("```")[0])["decisions"]
    open(e.repo + "/calc.js", "a").write("d\n")
    e.commit("second round")
    scoped = e.work + "/review-feature-since-" + since
    e.env["FAKE_CONFIRM_FOLD"] = json.dumps({"BUG-1": {"already_decided": "full review, BUG-1: drop, rare"}})
    out = e.flow("review", "--since", since, "--only", "bugs,security", "--no-triage", "--no-doc")
    prompts = [open(scoped + "/logs/" + n).read() for n in os.listdir(scoped + "/logs")
               if n.endswith(".log") and n.startswith(("review-security-", "review-bugs-"))]
    check(prompts and all("(made stale by this round)" in p and "(earlier in this PR)" not in p for p in prompts),
          "once the full review covered the PR, earlier lines count only when this round's changes cause the problem")
    earlier = open(scoped + "/earlier-decisions.md").read() if os.path.exists(scoped + "/earlier-decisions.md") else ""
    check(decided and "## full review" in earlier and all(d["id"] in earlier for d in decided),
          "the earlier round's triage decisions are written for the confirmation")
    confirm = open(e.count + "/confirm-findings-last-prompt").read()
    check(scoped + "/earlier-decisions.md" in confirm and "already_decided" in confirm
          and "Predates this round" in confirm, "the confirmation is told about earlier decisions and the full review")
    findings = open(scoped + "/findings.md").read()
    check("decided in an earlier round: full review, BUG-1: drop, rare" in findings and "### BUG-1" not in findings,
          "a point decided in an earlier round is folded with that decision")


def kind_test():
    print("== grouping findings by what they ask of the user")
    e = Env("kind")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.env["FAKE_CONFIRM_KIND"] = json.dumps({"BUG-1": "judgment", "SEC-1": "cleanup"})
    out = e.flow("review", "--only", "bugs,security", "--no-triage")
    findings = open(task + "/findings.md").read()
    check("need your judgment" in out and "cleanup" in out,
          "the summary line counts findings by what they ask of the user")
    check("- **Kind:** judgment" in findings and "- **Kind:** cleanup" in findings,
          "findings.md labels each finding with its kind")
    e.env["FAKE_CONFIRM_KIND"] = "none"
    open(task + "/pr-context.md", "a").write("\nmore\n")
    e.flow("findings")
    findings = open(task + "/findings.md").read()
    check("- **Kind:** defect" not in findings and "- **Kind:** cleanup" not in findings
          and "- **Kind:** judgment" in findings,
          "a finding the confirmation did not label counts as a judgment call")


def force_review_test():
    print("== forcing a fresh review without losing previous results")
    e = Env("force-review")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    since = e.git("rev-parse", "HEAD")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.commit("change")
    e.flow("review", "--only", "bugs,security", "--no-triage")
    e.flow("triage")
    e.flow("walk")
    full = e.work + "/review-feature"
    full_saved = {name: open(full + "/" + name, "rb").read() for name in
                  ("state.json", "review-bugs.md", "review-security.md", "triage-notes.md", "walkthrough-notes.md")}
    e.flow("review", "--since", since, "--light", "--no-triage")
    e.flow("triage", "--since", since)
    e.flow("walk", "--since", since)
    task = e.work + "/review-feature-since-" + since
    saved = {name: open(task + "/" + name, "rb").read() for name in
             ("review-bugs.md", "triage-notes.md", "walkthrough-notes.md")}
    open(task + "/ui-feedback.md", "w").write("Keep this feedback.\n")
    before = e.n("review-bugs"), e.n("review-security"), e.n("confirm-findings")
    original = open(e.repo + "/calc.js", "rb").read()
    out = e.flow("review", "--since", since[:7], "--force", "--light", "--no-triage")
    check((e.n("review-bugs"), e.n("review-security"), e.n("confirm-findings")) ==
          (before[0] + 1, before[1], before[2] + 1),
          "--force reruns unchanged selected reviews and confirmation")
    history = task + "/history"
    archive = history + "/" + os.listdir(history)[0]
    check("archived:" in out and all(open(archive + "/" + name, "rb").read() == content
                                    for name, content in saved.items()),
          "previous reports and user notes are archived intact")
    check(all(os.path.isdir(archive + "/" + name) for name in
              ("finding-confirmations", "triage-briefs", "walk-briefs", "walk-outline")),
          "confirmation, prepared steps, and the walk outline are archived to prevent reuse")
    check(not os.path.exists(task + "/triage-notes.md") and not os.path.exists(task + "/walkthrough-notes.md")
          and e.state("review-feature-since-" + since)["stages"]["triage"]["status"] == "pending",
          "new findings do not inherit old decisions for reused IDs")
    check(all(open(full + "/" + name, "rb").read() == content for name, content in full_saved.items())
          and open(task + "/ui-feedback.md").read() == "Keep this feedback.\n"
          and open(e.repo + "/calc.js", "rb").read() == original,
          "forcing one scope preserves other scopes, UI feedback, and source code")
    before = e.n("review-bugs"), e.n("confirm-findings")
    e.flow("review", "--since", since, "--light", "--no-triage")
    check((e.n("review-bugs"), e.n("confirm-findings")) == before,
          "a normal rerun after --force resumes caching")
    e.flow("triage", "--since", since)
    check("already in progress" not in open(e.count + "/triage-last-prompt").read(),
          "triage starts fresh after a forced review")
    bug_report = open(task + "/review-bugs.md", "rb").read()
    before = e.n("review-bugs"), e.n("review-security")
    e.flow("review", "--since", since, "--force", "--only", "security", "--no-triage")
    check((e.n("review-bugs"), e.n("review-security")) == (before[0], before[1] + 1)
          and open(task + "/review-bugs.md", "rb").read() == bug_report,
          "--force --only reruns the named review and preserves other reports")
    before = e.n("review-bugs"), e.n("review-security")
    e.flow("review", "--force", "--full", "--no-triage")
    check(e.n("review-bugs") == before[0] + 1 and e.n("review-security") == before[1] + 1
          and e.n("review-impact") == 1 and e.n("simplicity-gate") == 1,
          "--force --full reruns every applicable review")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.flow("review", "--since", since, "--light", "--test", "--no-triage")
    before = e.n("test")
    e.flow("review", "--since", since, "--light", "--test", "--no-triage")
    check(e.n("test") == before, "an end-to-end pass on unchanged code is reused")
    e.flow("review", "--since", since, "--force", "--light", "--test", "--no-triage")
    check(e.n("test") == before + 1, "--force --test reruns the end-to-end pass when explicitly requested")
    os.remove(e.repo + "/docker-compose.dev.yml")
    out = e.flow("review", "--since", since, "--force", "--light", "--no-triage",
                 env={"FAKE_CONFIRM_FAIL": "1"}, expect=1)
    before = e.n("review-bugs"), e.n("confirm-findings")
    e.flow("review", "--since", since, "--light", "--no-triage")
    check("finding confirmation failed" in out and e.n("review-bugs") == before[0]
          and e.n("confirm-findings") == before[1] + 1,
          "an interrupted forced review resumes completed stages without another --force")


def outside_tools_test():
    print("== docs that run outside tools, and review skill changes")
    e = Env("outside")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/docs")
    open(e.repo + "/calc.js", "w").write("a\n")
    open(e.repo + "/docs/setup.mdx", "w").write("Intro.\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/docs/setup.mdx", "w").write(
        "Intro.\n\n```bash\ncd project\nacme login\n```\n\n```bash\ncodex mcp add linear --url https://x\n```\n")
    e.commit("docs")
    task = e.work + "/review-feature"
    e.flow("review", "--only", "integration", "--no-triage")
    logs = [open(task + "/logs/" + n).read() for n in os.listdir(task + "/logs") if n.startswith("review-integration-")]
    check(e.n("review-integration") == 1 and any("docs/setup.mdx: codex mcp add" in p for p in logs)
          and not any("acme login" in p or "cd project" in p for p in logs),
          "a docs shell block that runs an outside tool triggers the integration review, skipping common commands")
    state = json.load(open(task + "/state.json"))
    state["stages"]["review-integration"]["inputs"]["skill"] = "older-skill"
    open(task + "/state.json", "w").write(json.dumps(state))
    e.flow("review", "--only", "integration", "--no-triage")
    check(e.n("review-integration") == 2, "a review whose skill changed since its report is run again")


def since_test():
    print("== reviewing, walking, and triaging changes since a commit")
    e = Env("since")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/docs")
    for name in ("calc.js", "earlier.js", "removed.js", "old-name.js", "docs/guide.md"):
        open(e.repo + "/" + name, "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    open(e.repo + "/earlier.js", "w").write('fetch("old-call");\n')
    open(e.repo + "/docs/guide.md", "w").write("Earlier documentation.\n")
    e.commit("previously reviewed")
    since = e.git("rev-parse", "HEAD")
    e.git("tag", "reviewed", since)
    e.flow("review", "--only", "security,integration,writing")
    e.flow("walk")
    e.flow("triage")
    full = e.work + "/review-feature"
    saved = {name: open(full + "/" + name, "rb").read() for name in (
        "state.json", "pr-context.md", "manifest.md", "review-security.md", "walkthrough-notes.md", "triage-notes.md")}
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nD\n")
    e.commit("new logic")
    later = e.git("rev-parse", "HEAD")
    e.git("mv", "old-name.js", "new-name.js")
    e.git("rm", "removed.js")
    e.commit("rename and remove")
    open(e.repo + "/recent.js", "w").write("new code\n")
    e.git("add", ".")
    e.commit("new file")
    task = "review-feature-since-" + since
    scoped = e.work + "/" + task
    calls = e.n("review-security")
    out = e.flow("walk", "--since", since[:7])
    manifest = json.loads(open(scoped + "/manifest.md").read().split("```json\n")[-1].split("\n```")[0])
    check("Walk complete" in out and e.n("review-security") == calls,
          "walk --since starts without running automated reviews")
    check(manifest["base"] == since and {f["path"]: f["status"] for f in manifest["files"]} == {
        "calc.js": "M", "new-name.js": "R", "removed.js": "D", "recent.js": "A"},
          "the scoped manifest includes modifications, renames, deletions, and additions after the exact commit")
    prompt = open(e.count + "/walk-last-prompt").read()
    check("git diff " + since in prompt and "only changes after commit " + since in prompt,
          "the walk receives the exact comparison base and excludes earlier changes within the same files")
    context = open(scoped + "/pr-context.md").read()
    check(all(msg in context for msg in ("new logic", "rename and remove", "new file"))
          and "previously reviewed" not in context and "Can we keep the old export?" in context,
          "scoped PR context lists only newer commits and retains the author's intent and discussion")
    check("flow review --since " + since[:12] in e.flow("triage", "--since", "reviewed", expect=1),
          "triage --since asks for reviews of that scope instead of using full-PR reports")
    e.git("checkout", "-q", "main")
    out = e.flow("review", "7", "--since", since, "--only", "security,bugs,integration,writing")
    check(e.git("rev-parse", "--abbrev-ref", "HEAD") == "feature" and e.n("review-security") == calls + 1
          and e.n("review-bugs") == 1, "review --since checks out the PR before resolving its comparison commit")
    scoped_hint = open(e.count + "/integration-prompt").read().split("\n=====\n")[-2]
    check(e.n("review-integration") == 2 and "none matched" in scoped_hint and e.n("review-writing") == 1,
          "a scoped review still runs integration, without hinting at outbound calls from before --since, "
          "and user text from before --since does not trigger the writing review")
    check(e.state(task)["review"]["since"] == since and "flow triage --since " + since[:12] in out,
          "the resolved commit is saved and follow-up commands retain the scope")
    check("note: the last full-PR review did not run" in out and "Run `flow review` (no --since)" in out,
          "a scoped review says when the full-PR review does not cover the branch")
    logs = scoped + "/logs"
    prompts = [open(logs + "/" + name).read() for name in os.listdir(logs)
               if name.endswith(".log") and name.startswith(("review-security-", "review-bugs-"))]
    check(len(prompts) == 2 and all("git diff " + since in p and "only changes after commit " + since in p for p in prompts),
          "the bug review and the skill reviews receive the same commit scope")
    check(all("(earlier in this PR)" in p and "The PR itself starts at " + e.git("rev-parse", "main") in p for p in prompts),
          "scoped reviews may still report problems they notice in the PR's earlier lines")
    out = e.flow("triage", "--since", since, env={"FAKE_TRIAGE_PARTIAL": "1"})
    resumed = e.flow("triage", "--since", since[:7])
    check("Triage paused" in out and "Triage complete" in resumed
          and "already in progress" in open(e.count + "/triage-last-prompt").read()
          and "- Task folder: " + scoped in open(e.count + "/triage-last-prompt").read(),
          "triage --since uses and resumes only that scope's findings and decisions")
    e.flow("walk", "--since", "reviewed")
    check("already in progress" in open(e.count + "/walk-last-prompt").read(),
          "walk --since resumes the scoped notes")
    check(scoped in e.flow("status", "--since", since) and "BUG-1" in e.flow("findings", "--since", since)
          and scoped in e.flow("logs", "--since", since), "status, findings, and logs can inspect the scoped task")
    out = e.flow("next", "--since", since, expect=None)
    check("triage comment" in out and scoped + "/review-comments.md" in out and "Nothing posted" in out,
          "flow next retains the selected scope")
    e.flow("review", "--since", "reviewed", "--light")
    e.flow("review", "--since", since[:7], "--light")
    check(e.n("review-bugs") == 1, "unchanged scoped reviews reuse successful results across equivalent refs")
    notes = open(scoped + "/walkthrough-notes.md", "rb").read()
    e.flow("walk", "--since", later)
    check(os.path.exists(e.work + "/review-feature-since-" + later + "/walkthrough-notes.md")
          and open(scoped + "/walkthrough-notes.md", "rb").read() == notes,
          "different comparison commits keep separate walkthrough progress")
    e.git("checkout", "-qb", "other", "main")
    open(e.repo + "/other.js", "w").write("unrelated\n")
    e.git("add", ".")
    e.commit("unrelated")
    unrelated = e.git("rev-parse", "HEAD")
    out = e.flow("walk", "--since", "main")
    branch_task = "review-other-since-" + e.git("rev-parse", "main")
    check("Walk complete" in out and e.state(branch_task)["review"]["pr"] is None,
          "walk --since also works on a branch without a PR")
    e.git("checkout", "-q", "feature")
    before = e.n("review-bugs"), e.n("walk")
    check("cannot resolve --since commit" in e.flow("review", "--since", "missing-commit", "--light", expect=1)
          and "cannot resolve --since commit" in e.flow("walk", "--since", "HEAD:calc.js", expect=1),
          "unknown revisions and objects that are not commits get clear errors")
    check("not an ancestor of HEAD" in e.flow("review", "--since", unrelated, "--light", expect=1)
          and "not an ancestor of HEAD" in e.flow("walk", "--since", unrelated, expect=1),
          "--since rejects commits outside the current branch's history")
    check("there are no changes" in e.flow("review", "--since", "HEAD", "--light", expect=1)
          and "there are no changes" in e.flow("walk", "--since", "HEAD", expect=1)
          and (e.n("review-bugs"), e.n("walk")) == before, "empty and invalid scopes never start agents")
    open(e.repo + "/calc.js", "a").write("local change\n")
    open(e.repo + "/recent.js", "a").write("staged change\n")
    e.git("add", "recent.js")
    open(e.repo + "/draft.js", "w").write("untracked\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("local only\n")
    e.flow("next", "--since", since)
    manifest = json.loads(open(scoped + "/manifest.md").read().split("```json\n")[-1].split("\n```")[0])
    check(e.n("review-bugs") == before[0] + 1 and "draft.js" in [f["path"] for f in manifest["files"]]
          and "docker-compose.dev.yml" not in [f["path"] for f in manifest["files"]],
          "scoped reviews include local edits and untracked files, exclude local-only files, and invalidate stale results")
    check(all(open(full + "/" + name, "rb").read() == data for name, data in saved.items())
          and "Folder:   " + full + "\n" in e.flow("status"),
          "scoped commands leave the full-PR review, walk, triage, and default task selection unchanged")


def concurrent_walk_test():
    print("== walking while reviews run")
    e = Env("concurrent")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    # review-impact runs until the test releases it, so the walk meets it still running however slow the Mac is.
    release = os.path.join(e.count, "release-slow-review")
    p = subprocess.Popen([FLOW, "review"], cwd=e.repo, env=dict(e.env, FAKE_SLOW="review-impact", FAKE_SLOW_SECS="300",
                                                               FAKE_SLOW_UNTIL=release, COLUMNS="100"),
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    deadline = time.time() + 120
    while time.time() < deadline:
        try:
            if e.state("review-feature")["stages"].get("review-security", {}).get("status") == "done":
                break
        except (OSError, ValueError):
            pass
        time.sleep(0.5)
    waited, said = waits_then_cancel(e, os.path.join(e.work, "review-feature"), "review")
    check(waited and said.count("Waiting for") == 1 and "Ctrl+C" in said,
          "a second flow review waits for the first, saying so once and how to cancel, never refused (%s)" % said[-300:])
    out = e.flow("walk")
    check("Walk complete" in out and "Still running: review-impact" in out, "a review walk completes without waiting for a slow review")
    check("Still running: review-impact" in open(e.count + "/walk-last-prompt").read(), "the walk is told which review is still running")
    open(release, "w").close()
    review_out = p.communicate()[0]
    check("IMP-1" in review_out and "SEC-1" in review_out and "UX-1" in review_out, "the review's final list includes the slow review's findings")
    stages = e.state("review-feature")["stages"]
    check(all(stages[n]["status"] == "done" for n in ("gate", "review-bugs", "review-security", "review-conventions", "review-impact", "review-usability",
                                                       "review-robustness", "review-maintainability", "review-integration", "review-writing"))
          and stages["walk"]["status"] == "done", "neither process erased the other's progress in state.json")


def coverage_test():
    print("== every skill review covers every file")
    e = Env("coverage")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\n")
    open(e.repo + "/zeta.js", "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("b\n")
    open(e.repo + "/zeta.js", "w").write("b\n")
    e.commit("change")
    out = e.flow("review", env={"FAKE_GAP": "review-security"})
    check(e.n("review-security") == 2 and e.n("review-impact") == 1 and e.n("review-bugs") == 1,
          "a skill review that skips a file runs once more, and only that review")
    gap = open(e.count + "/gap-prompt").read()
    check("- zeta.js" in gap and "review-security.partial.md" in gap, "the rerun names the skipped file and the earlier report")
    check("review-security did not review 1 file" in out and e.state("review-feature")["stages"]["review-security"]["status"] == "done",
          "flow says which file was skipped, and the rerun completes the stage")
    open(e.repo + "/calc.js", "w").write("c\n")
    e.commit("more")
    out = e.flow("review", env={"FAKE_GAP": "simplicity-gate", "FAKE_GAP_STICKY": "1"}, expect=1)
    check(e.n("simplicity-gate") == 3 and "gate still did not review 1 file: zeta.js" in out
          and e.state("review-feature")["stages"]["gate"]["status"] == "failed",
          "a review that still skips a file after the rerun fails with the file named")
    open(e.repo + "/calc.js", "w").write("d\n")
    e.commit("refused")
    before = e.n("review-security")
    out = e.flow("review", env={"FAKE_REFUSE": "review-security"})
    sec = e.state("review-feature")["stages"]["review-security"]
    check(e.n("review-security") == before + 2 and "running it on Claude instead" in out and sec["status"] == "done"
          and sec["fallback"], "a review Codex refuses reruns once on Claude and completes")
    open(e.repo + "/calc.js", "w").write("e\n")
    e.commit("not refused")
    e.flow("review")
    check(e.state("review-feature")["stages"]["review-security"]["fallback"] is None,
          "the next review runs on Codex again")
    open(e.repo + "/calc.js", "w").write("f\n")
    e.commit("malformed once")
    before = e.n("review-security")
    out = e.flow("review", env={"FAKE_MALFORMED": "review-security"})
    check(e.n("review-security") == before + 2 and "has no JSON block" in out and "running it once more" in out
          and e.state("review-feature")["stages"]["review-security"]["status"] == "done",
          "a review whose report has no JSON block runs once more and completes")
    open(e.repo + "/calc.js", "w").write("g\n")
    e.commit("malformed twice")
    before, impact = e.n("review-security"), e.n("review-impact")
    out = e.flow("review", env={"FAKE_MALFORMED": "review-security", "FAKE_MALFORMED_STICKY": "1"}, expect=1)
    stages = e.state("review-feature")["stages"]
    check(e.n("review-security") == before + 2 and e.n("review-impact") == impact + 1
          and stages["review-security"]["status"] == "failed" and stages["review-impact"]["status"] == "done",
          "a review whose rerun still has no JSON block fails after that one rerun, and only that review")


def writing_review_test():
    print("== writing review")
    e = Env("writing")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/docs")
    for f in ("calc.js", "alert.go", "docs/guide.md"):
        open(e.repo + "/" + f, "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("const total = 1;\n")
    open(e.repo + "/alert.go", "w").write('\t\t\tDescription: "The alert ID.",\n')
    open(e.repo + "/docs/guide.md", "w").write("Alerts seamlessly empower your team.\n")
    e.commit("docs")
    out = e.flow("review")
    prompt = open(e.count + "/writing-prompt").read()
    check(e.n("review-writing") == 1 and "WRT-1" in out, "a change with user-facing text runs the writing review")
    check("- docs/guide.md" in prompt and 'alert.go: Description: "The alert ID.",' in prompt and "calc.js" not in prompt.split("text users read")[1],
          "the writing review is told which files and lines have text users read, and not the plain code")
    logs = os.path.join(e.work, "review-feature", "logs")
    head = [open(os.path.join(logs, f)).readline() for f in os.listdir(logs) if f.startswith("review-writing-") and f.endswith(".log")]
    check(head and head[0].startswith("$ " + BIN + "/claude --setting-sources user --strict-mcp-config -p"),
          "the writing review runs on Claude, with only the person's own Claude settings: a PR's .claude/settings.json "
          "could run its author's hooks")


def only_test():
    print("== running specific stages with --only")
    e = Env("only")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/docs")
    for f in ("calc.js", "docs/guide.md"):
        open(e.repo + "/" + f, "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("b\n")
    open(e.repo + "/docs/guide.md", "w").write("It's important to note that alerts are robust.\n")
    e.commit("change")
    out = e.flow("review", "--only", "writing")
    check(e.n("review-writing") == 1 and e.n("simplicity-gate") == 0 and e.n("review-security") == 0 and e.n("review-bugs") == 0
          and "only: review-writing" in out and "WRT-1" in out, "flow review --only writing runs the writing review and nothing else")
    e.flow("review", "--only", "writing,security")
    check(e.n("review-writing") == 2 and e.n("review-security") == 1, "--only takes a list and reruns a stage that is already current")
    out = e.flow("findings")
    check("WRT-1" in out and "SEC-1" in out and "IMP-1" not in out, "the findings list every stage run so far and no others")
    check("unknown stage for --only: nope" in e.flow("review", "--only", "nope", expect=1), "an unknown name is refused with the choices")
    check("cannot be combined" in e.flow("review", "--only", "writing", "--light", expect=1), "--only and --light are refused together")
    e.flow("review")
    check(e.n("simplicity-gate") == 1 and e.n("review-impact") == 1 and e.n("review-security") == 1 and e.n("review-writing") == 2,
          "a plain flow review afterwards runs only the stages that are not current")
    e.flow("review", "--only", "bugs")
    e.flow("review")
    check(e.n("review-impact") == 1 and "Findings:" in e.flow("findings") and "IMP-1" in e.flow("findings"),
          "--only bugs does not turn later reviews into light reviews")


def integration_and_blind_test():
    print("== integration review and blind reviews")
    e = Env("integration")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("const r = await fetch(url);\n")
    e.commit("call out")
    out = e.flow("review", "--blind")
    ctx = open(e.work + "/review-feature/pr-context.md").read()
    check("blind" in out and "Can we keep the old export?" not in ctx and "blind review" in ctx,
          "flow review --blind hides the PR's discussion from the reviews")
    logs = os.path.join(e.work, "review-feature", "logs")
    head = [open(os.path.join(logs, f)).read() for f in os.listdir(logs) if f.startswith("review-integration-") and f.endswith(".log")]
    check(e.n("review-integration") == 1 and head and "--search" in head[0].splitlines()[0]
          and "calc.js: const r = await fetch(url);" in head[0], "an outbound call runs the integration review with web search and names the line")
    check(not any("--search" in open(os.path.join(logs, f)).readline() for f in os.listdir(logs)
                  if f.startswith("review-security-") and f.endswith(".log")),
          "other reviews run without web search")
    e.flow("review")
    check(e.n("review-security") == 2 and "Can we keep the old export?" in open(e.work + "/review-feature/pr-context.md").read(),
          "a normal review after a blind one shows the discussion again and reruns the reviews")


def walk_briefs_test():
    print("== the walk prepares upcoming steps in the background")
    e = Env("briefs")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    names = ["a.js", "b.js", "c.js", "d.js", "e.js", "f.js"]
    for n in names:
        open(e.repo + "/" + n, "w").write("1\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    for n in names:
        open(e.repo + "/" + n, "w").write("2\n")
    e.commit("change")
    e.flow("review", "--light", "--no-triage", "--no-doc")
    # The walk stays open until the four prepared chapters are kept, rather than a fixed time a loaded Mac may overrun.
    e.flow("walk", env={"FAKE_WALK_UNTIL_BRIEFS": "4", "FAKE_WALK_SLEEP": "120"})
    task = e.work + "/review-feature"
    briefs = [f for d in os.listdir(task + "/walk-briefs") for f in os.listdir(task + "/walk-briefs/" + d)]
    check(sorted(briefs) == ["G1.md", "G2.md", "G3.md", "G4.md"],
          "once the walk writes its outline, flow prepares the current chapter and the next three, and no more")
    prompts = open(e.count + "/brief-prompts").read()
    check("chapter 1/6 of the walk, G1" in prompts and "chapter 4/6 of the walk, G4" in prompts,
          "each prepared chapter knows its place in the outline")
    walk_prompt = open(e.count + "/walk-last-prompt").read()
    check("Prepared steps:" in walk_prompt and "walk-briefs" in walk_prompt and "Write it before the overview" in walk_prompt,
          "the walk is told to write the outline and where the prepared chapters are")
    e.flow("walk")
    check("It already exists: use it." in open(e.count + "/walk-last-prompt").read(),
          "a later walk on the same code reuses the outline")
    for _ in range(6):
        left = subprocess.run(["pgrep", "-f", "fake_agent.py claude.*%s.*walk-brief" % TMP], capture_output=True, text=True).stdout.strip()
        if not left:
            break
        time.sleep(0.5)
    check(not left, "no brief writer is left running after the walk ends")
    check(e.n("walk-on-claude") >= 2 and e.n("walk-brief-on-claude") >= 4,
          "the walk and its prepared chapters run on Claude, not Codex")
    fold = {"BUG-1": {"reach": "contrived", "reach_why": "two writes have to fail in a row", "impact": "serious",
                      "impact_why": "the order is sent twice"}, "SEC-1": {"reach": "often", "impact": "huge"}}
    e.flow("review", "--full", "--no-triage", "--no-doc", env={"FAKE_CONFIRM_KIND": json.dumps({"BUG-1": "judgment"}),
                                                               "FAKE_CONFIRM_FOLD": json.dumps(fold)})
    found = open(task + "/findings.md").read()
    sec = found[found.index("# SEC-1"):]
    sec = sec[:sec.index("\n\n")]
    check("- **Likelihood:** contrived: two writes have to fail in a row" in found
          and "- **Impact:** serious: the order is sent twice" in found and "Likelihood" not in sec,
          "findings.md shows how likely and how bad each finding is, and leaves out values it does not know")
    e.flow("triage", env={"FAKE_TRIAGE_SLEEP": "8", "FAKE_CONFIRM_KIND": json.dumps({"BUG-1": "judgment"})})
    tdir = task + "/triage-briefs/" + os.listdir(task + "/triage-briefs")[0]
    prepared = sorted(os.listdir(tdir))
    order = open(e.count + "/triage-brief-prompts").read()
    check(prepared == ["BUG-1.md"] and "finding BUG-1 (1/" in order,
          "triage prepares only judgment calls; defects, cleanup and uncertain findings come as lists")
    check("Prepared steps:" in open(e.count + "/triage-last-prompt").read() and "triage-briefs" in open(e.count + "/triage-last-prompt").read(),
          "triage is told where the prepared checks are")
    check(e.n("triage-on-claude") >= 1 and e.n("triage-brief-on-claude") >= 1,
          "triage and its prepared checks run on Claude, not Codex")


def run_in_terminal(cmd, e, answer_after, answer, env=None):
    """Runs cmd on a pseudo-terminal and types `answer` once `answer_after` appears, as a person would."""
    master, slave = os.openpty()
    p = subprocess.Popen(cmd, cwd=e.repo, env=dict(e.env, **(env or {})), stdin=slave, stdout=slave, stderr=slave, close_fds=True)
    os.close(slave)
    out, answered = b"", False
    while True:
        try:
            chunk = os.read(master, 4096)
        except OSError:
            break
        if not chunk:
            break
        out += chunk
        if not answered and answer_after in out:
            os.write(master, answer)
            answered = True
    p.wait()
    os.close(master)
    return out.decode(errors="replace")


def display_test():
    print("== live progress display")
    e = Env("display")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("b\n")
    e.commit("change")
    capture, release = os.path.join(TMP, "tty.out"), os.path.join(TMP, "display-release")
    # The security reviews run until the test has seen two redraws (script -F writes the terminal as it goes), so a
    # slow launch on a loaded Mac cannot leave the agents done before the display redraws twice.
    p = subprocess.Popen(["script", "-q", "-F", capture, FLOW, "review"], cwd=e.repo,
                         env=dict(e.env, FAKE_SLOW="review-security", FAKE_SLOW_UNTIL=release, FAKE_SLOW_SECS="300"),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + 240
    while time.time() < deadline and p.poll() is None:
        if os.path.exists(capture) and open(capture, errors="replace").read().count("\x1b[10F") >= 2:
            break
        time.sleep(0.2)
    open(release, "w").close()
    p.wait(timeout=300)
    raw = open(capture, errors="replace").read()
    check("Started 10 agents" in raw, "the display says how many agents started")
    check(raw.count("\x1b[10F") >= 2, "the ten status lines are redrawn in place while agents run")
    final = "\n".join(raw[raw.rindex("\x1b[10F"):].splitlines()[:10])
    check(final.count(" done ") == 10 and "Codex" in final and "Claude" in final,
          "the final frame shows every agent, Claude and Codex, as done")
    raw2 = run_in_terminal([FLOW, "review"], e, answer_after=b"[Y/n]", answer=b"y\n")
    check("Go through the findings one by one now?" in raw2 and "Triage complete" in raw2,
          "in a terminal, flow review offers triage and starts it on yes")
    plain = subprocess.run([FLOW, "review", "--full"], cwd=e.repo, env=dict(e.env, FAKE_SLEEP="1"),
                           capture_output=True, text=True).stdout
    check("\x1b[" not in plain, "without a terminal, output has no cursor codes")


def ui_test():
    print("== ui: screenshots, judging, rounds")
    e = Env("ui")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/frontend")
    open(e.repo + "/frontend/app.js", "w").write("a\nb\nc\nd\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/frontend/app.js", "w").write("a\nB\nc\nd\n")
    e.commit("fix average")
    out = e.flow("review", "--light", "--no-triage")
    check("then `flow ui` to judge the changed UI" in out, "flow review on a UI change lists flow ui as a step")
    e.flow("triage")
    check("Next: flow ui" in e.flow("status"), "after triage on a UI change, the next step is flow ui")
    task = e.work + "/review-feature"
    out = e.flow("ui", env={"FAKE_UI_PARTIAL": "1"})
    check("UI review paused: 1 of 2 shots judged" in out, "a UI review that stops partway is paused")
    args = open(e.count + "/ui-last-args").read()
    prompt = open(e.count + "/ui-last-prompt").read()
    check("--chrome" in args and "claude-guard-review-settings.json" in args and "--strict-mcp-config" in args,
          "flow ui on someone else's PR runs Claude with Chrome, the guard and the review card's credential rules")
    check("--setting-sources user" in args, "a session on someone else's PR loads only the person's own Claude settings")
    check("Running app: browser http://slot1.localhost:8201, API http://localhost:8201" in prompt
          and "test-login" in prompt and "slot1/overlay-0-flags.ts" in prompt and "pr-context.md" in prompt,
          "the UI prompt names the slot, the login file, the stack's agent notes, and the PR context")
    out = e.flow("ui")
    check("already in progress" in open(e.count + "/ui-last-prompt").read(), "the next flow ui resumes from screens.md")
    check("UI review complete: 2 shots, 1 with feedback" in out and task + "/ui-feedback.md" in out,
          "finishing prints the feedback file's absolute path")
    status = e.flow("status")
    check("ui" + " " * 19 + "done" in status and "Next: flow comments" in status, "flow status shows the UI review as done, then comments")
    open(e.repo + "/frontend/app.js", "a").write("e\n")
    e.commit("more")
    check("ui" + " " * 19 + "stale" in e.flow("status"), "new code marks the UI review as stale")
    e.flow("ui")
    prompt = open(e.count + "/ui-last-prompt").read()
    check(os.path.isdir(task + "/screens.round1") and os.path.exists(task + "/ui-feedback.round1.md")
          and "new round" in prompt and "already in progress" not in prompt,
          "new code moves the old screenshots aside and captures a new round with the earlier feedback")
    b = Env("ui-build")
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("a\n")
    b.git("add", ".")
    b.commit("init")
    b.git("checkout", "-qb", "task")
    b.flow("plan", env={"FAKE_PLAN_ANSWER": "yes"})
    check("flow run" in b.flow("ui", expect=1), "flow ui on a build waits for flow run")
    c = Env("ui-backend")
    c.env["FAKE_PR_BRANCH"] = "feature"
    c.git("init", "-q", "-b", "main")
    open(c.repo + "/calc.js", "w").write("a\n")
    open(c.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    c.git("add", ".")
    c.commit("init")
    c.git("checkout", "-qb", "feature")
    open(c.repo + "/calc.js", "w").write("b\n")
    c.commit("backend only")
    c.flow("review", "--light", "--no-triage")
    c.flow("triage")
    status = c.flow("status")
    check("Next: flow comments" in status and "\n  ui " not in status,
          "after triage on a change with no UI, the next step is posting comments")
    out = c.flow("ui")
    check("nothing to screenshot" in out and c.n("ui") == 0, "flow ui on a change with no UI stops without starting Claude")


def address_test():
    print("== address: review threads in batches, prepared threads, replies")
    e = Env("address")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("change")

    def thread(n, comments, resolved=False):
        return {"id": "PRRT_%d" % n, "isResolved": resolved, "isOutdated": False, "path": "calc.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100 + i, "author": {"login": who}, "body": body,
                     "url": "https://github.com/acme/app/pull/7#discussion_r%d" % (n * 100), "createdAt": "2026-10-01T00:00:00Z",
                     "diffHunk": "@@ -1 +1 @@\n-b\n+B"} for i, (who, body) in enumerate(comments)]}}

    nodes = [thread(1, [("lead", "use a select here ![shot](https://github.com/user-attachments/assets/abc)")]),
             thread(2, [("lead", "resolved already")], resolved=True),
             thread(3, [("lead", "rename this"), ("me", "Done.")]),
             thread(4, [("lead", "<img src=\"https://github.com/user-attachments/assets/missing\"> broken")]),
             thread(5, [("greptile-apps", '<img alt="P2" src="https://greptile-static-assets.s3.amazonaws.com/p2.svg"> nit')])]
    nodes += [thread(n, [("lead", "point %d" % n)]) for n in (6, 7, 8)]
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    task = e.work + "/address-feature"
    out = e.flow("address", env={"FAKE_ADDRESS_PARTIAL": "1", "FAKE_ADDRESS_SLEEP": "0"})
    comments = open(task + "/comments.md").read()
    check("calc.js:1" in comments and "calc.js:4" in comments and "calc.js:2" not in comments and "calc.js:3" not in comments,
          "only unresolved threads where someone else has the last word are listed")
    check(re.search(r"Base commit, where the branch leaves its base branch .*`git diff ([0-9a-f]{40})\.\.\.HEAD`\): `\1`",
                    comments),
          "comments.md names the PR's base commit, so a comment on what predates the PR can be told apart")
    images = os.listdir(task + "/images")
    check(images == [i for i in images if i.endswith(".png")] and len(images) == 1
          and "Screenshot: %s/images/%s" % (task, images[0]) in comments
          and "could not be downloaded: https://github.com/user-attachments/assets/missing" in comments,
          "comment screenshots are downloaded with absolute paths; a failed download is named, and bot badges are skipped")
    calls = [json.loads(l) for l in open(e.count + "/curl-calls")]
    check(all("fake-gh-token" in c["config"] and "fake-gh-token" not in " ".join(c["args"]) for c in calls) and len(calls) == 2,
          "the GitHub token goes to curl on stdin, never on its command line")
    check("1 of 6 threads decided" in out and "5 left" in out and "flow replies" in out,
          "a partial session reports what is left and points at flow replies")
    prompt = open(e.count + "/address-last-prompt").read()
    check("Batch size: 5" in prompt and "Type check and lint every: 10 fixes" in prompt and "6 threads to go through (6 new" in prompt and "Prepared steps:" in prompt,
          "the session gets the batch size, the lint interval, the counts, and where prepared threads are")
    out = e.flow("address", env={"FAKE_ADDRESS_SLEEP": "0", "FAKE_ADDRESS_EDIT": "first"})
    prompt = open(e.count + "/address-last-prompt").read()
    check("already in progress" in prompt and "5 threads to go through" in prompt and "6 of 6 threads decided" in out,
          "the next run continues with the undecided threads")
    check("Checking the fixes" in out and glob.glob(e.work + "/fixes-feature-*/review-bugs.md")
          and out.index("Checking the fixes") < out.index("flow replies"),
          "once every thread is decided, the fixes are checked before replies are offered")
    fix_logs = [f for f in glob.glob(e.work + "/fixes-feature-*/logs/*.log") if os.path.basename(f).split("-2")[0]
                in ("gate", "review-security", "review-impact", "review-robustness")]
    check(fix_logs and all("-m test-model -c model_reasoning_effort=\"high\"" in open(f).readline() for f in fix_logs),
          "Codex reviews of fixes run at codex_fix_effort, not codex_effort")
    out = e.flow("address")
    check("Nothing to address" in out and e.n("address") == 2, "with every thread decided, no session starts")
    nodes[0]["comments"]["nodes"].append({"databaseId": 199, "author": {"login": "lead"}, "body": "one more thing",
                                          "url": "x", "createdAt": "2026-10-02T00:00:00Z", "diffHunk": ""})
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    e.flow("address", env={"FAKE_ADDRESS_SLEEP": "6"})
    prompt = open(e.count + "/address-last-prompt").read()
    check("1 thread to go through (0 new, 1 with new comments" in prompt
          and "updated: new comments since your earlier decision (fix)" in open(task + "/comments.md").read(),
          "a new comment on a decided thread brings it back as updated")
    briefs = open(e.count + "/address-brief-prompts").read().splitlines()
    check(briefs and briefs[-1] == "1/1"
          and os.path.exists(task + "/address-briefs/" + os.listdir(task + "/address-briefs")[0] + "/PRRT_1-199.md"),
          "headless Claude prepares upcoming threads in the background")
    out = e.flow("replies", "--clipboard", stdin="\ns\nq\n")
    clip = open(e.count + "/clipboard").read()
    check("Done. Fixed PRRT_1-100." in clip and "Fixed PRRT_4-400." in clip and "not posted yet" in out
          and "won't see these fixes" in out and e.state("address-feature")["address"]["posted"] == ["PRRT_1-100"],
          "flow replies --clipboard copies each reply in turn, records what you posted, and keeps skipped ones")
    out = e.flow("replies", "--clipboard", stdin="q\n")
    check("1/6" in out and "Fixed PRRT_4-400." in out, "the next flow replies starts with the replies not posted yet")
    posts = e.count + "/posted-replies"
    out = e.flow("replies", stdin="y\n", expect=1)
    check("Not posting" in out and "no upstream" in out and "1/6" in out and "Fixed PRRT_4-400." in out
          and not os.path.exists(posts), "flow replies shows the drafts but posts nothing while the branch is not pushed")
    subprocess.run(["git", "init", "-q", "--bare", os.path.join(TMP, "address-remote.git")], check=True)
    e.git("remote", "add", "origin", os.path.join(TMP, "address-remote.git"))
    e.git("push", "-qu", "origin", "feature")
    open(e.repo + "/calc.js", "a").write("e\n")
    out = e.flow("replies", stdin="y\n", expect=1)
    check("not committed: calc.js" in out and not os.path.exists(posts),
          "flow replies names an uncommitted fix file and posts nothing")
    e.git("checkout", "--", "calc.js")
    out = e.flow("replies", stdin="", expect=0)
    check("Nothing posted" in out and not os.path.exists(posts), "flow replies posts nothing without a confirmation")
    out = e.flow("replies", stdin="y\n", env={"FAKE_POST_FAIL": "PRRT_5"}, expect=1)
    sent = [json.loads(l) for l in open(posts)]
    check("not posted: GraphQL: Could not resolve" in out and [p["thread"] for p in sent] == ["PRRT_4"]
          and sent[0]["body"] == "Done. Fixed PRRT_4-400."
          and e.state("address-feature")["address"]["posted"] == ["PRRT_1-100", "PRRT_4-400"],
          "a failed post stops there, and the replies before it are posted on their threads and recorded")
    out = e.flow("replies", stdin="2\n")
    sent = [json.loads(l)["thread"] for l in open(posts)]
    check("1/5" in out and sent == ["PRRT_4", "PRRT_5", "PRRT_7", "PRRT_8", "PRRT_1"] and "1 reply not posted yet" in out,
          "the next run continues without posting twice, and numbered replies are held back")
    nodes[5]["comments"]["nodes"].append({"databaseId": 699, "author": {"login": "me"}, "body": "Done by hand.",
                                          "url": "x", "createdAt": "2026-10-03T00:00:00Z", "diffHunk": ""})
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    out = e.flow("replies", stdin="y\n")
    sent = [json.loads(l)["thread"] for l in open(posts)]
    check("Not posting 1 draft" in out and len(sent) == 5 and "No drafted replies are waiting on an open thread." in out,
          "a draft whose thread you already answered by hand is not posted")
    nodes[5]["comments"]["nodes"].pop()
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    out = e.flow("replies", stdin="y\n")
    sent = [json.loads(l)["thread"] for l in open(posts)]
    check(sent[-1] == "PRRT_6" and len(sent) == 6 and "All drafted replies are posted." in out,
          "a held-back reply is posted on the next run")
    e.git("checkout", "-qb", "no-pr")
    check("has no PR" in e.flow("address", expect=1), "flow address on a branch without a PR says so")


def address_auto_test():
    print("== address --auto: Flow settles what needs no judgment, leaves the rest to you, and sends nothing")
    e = Env("address-auto")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "auto-threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("change")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})

    def thread(n, comments):
        return {"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "calc.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100 + i, "author": {"login": who}, "body": body,
                     "url": "https://github.com/acme/app/pull/7#discussion_r%d" % (n * 100),
                     "createdAt": "2026-10-01T00:00:00Z", "diffHunk": "@@ -1 +1 @@\n-b\n+B"}
                    for i, (who, body) in enumerate(comments)]}}

    nodes = [thread(1, [("lead", "an empty list breaks this")]), thread(4, [("lead", "why not keep the old export?")]),
             thread(6, [("lead", "same here")]), thread(8, [("lead", "rename the export")])]
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    posts = e.count + "/posted-replies"
    commits = e.git("rev-list", "--count", "HEAD")
    folder = e.work + "/address-feature"

    def js(*a, expect=0):
        return json.loads(e.flow(*a, expect=expect).strip().splitlines()[-1])
    out = js("address", "--auto", "--json")
    view = js("address", "--threads", "--json")
    by = {th["key"]: th for th in view["threads"]}
    check(sorted(out["handled"]) == ["PRRT_1-100", "PRRT_4-400", "PRRT_6-600"]
          and out["need"] == {"PRRT_8-800": "Goes against your decision to keep the old export"}
          and [(by[k]["decision"] or {}).get("by") for k in ("PRRT_1-100", "PRRT_4-400", "PRRT_6-600")] == ["flow"] * 3
          and by["PRRT_8-800"]["decision"] is None
          and by["PRRT_8-800"]["needs_you"] == "Goes against your decision to keep the old export",
          "Flow decides alone each thread that needs no judgment, and the rest wait on you with why")
    check(by["PRRT_1-100"]["decision"]["status"] == "applied" and by["PRRT_6-600"]["decision"]["status"] == "applied"
          and "discussed change" in open(e.repo + "/calc.js").read() and view["held"] is None
          and by["PRRT_4-400"]["reply"].startswith("Kept it as is") and by["PRRT_1-100"]["reply"].startswith("Done."),
          "the fixes are made through the card's discussion and checked, and every reply is drafted")
    check(not os.path.exists(posts) and e.git("rev-list", "--count", "HEAD") == commits
          and view["auto"]["status"] == "done" and not view["auto"]["running"],
          "nothing is committed, pushed or posted: that waits for the person's one confirmation")
    against = open(e.count + "/address-brief-against").read()
    check("plan.md" in against and "/feature/" in against,
          "each thread is read against the change's plan and recorded decisions")
    briefs = e.n("address-brief")
    out = js("address", "--auto", "--json")
    check(out["handled"] == [] and out["need"] == {} and e.n("address-brief") == briefs,
          "a second round with no new comment changes nothing and prepares nothing again")
    out = js("address", "--undo", "PRRT_4-400", "--json")
    four = next(th for th in out["threads"] if th["key"] == "PRRT_4-400")
    check(four["decision"] is None and four["reply"] is None and four["needs_you"] == "You took back what Flow decided",
          "taking back a reply Flow drafted drops the draft, and the thread waits on you")
    out = e.flow("address", "--undo", "PRRT_8-800", "--json", expect=1)
    check("nothing to take back" in out, "only what Flow decided alone can be taken back")
    out = js("address", "--auto", "--json")
    check(out["handled"] == [] and "PRRT_4-400" not in out["handled"],
          "a thread you took back is never decided by Flow again")
    out = js("address", "--undo", "PRRT_1-100", "--json")
    one = next(th for th in out["threads"] if th["key"] == "PRRT_1-100")
    check(one["decision"] is None and one["needs_you"] == "You took back what Flow decided"
          and any("Take back out the fix" in open(f).read()
                  for f in glob.glob(folder + "/logs/*") + glob.glob(e.work + "/feature/**/*", recursive=True)
                  if os.path.isfile(f) and f.endswith((".md", ".log", ".json", ".jsonl"))),
          "taking back a fix Flow made asks the card's discussion to take it back out")
    nodes.append(thread(10, [("lead", "one more")]))
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    open(e.repo + "/mine.txt", "w").write("my own edit\n")
    out = js("address", "--auto", "--json", expect=3)
    view = js("address", "--threads", "--json")
    ten = next(th for th in view["threads"] if th["key"] == "PRRT_10-1000")
    check(out["status"] == "waiting" and "mine.txt" in out["reason"] and ten["decision"] is None
          and view["auto"]["status"] == "waiting" and "commit or stash" in view["auto"]["reason"],
          "with the person's own uncommitted edits, Flow waits and says why")

    # The home service starts a round when the inbox sees new comments on a card's PR, and again after one that waited.
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    state = e.state("feature")
    state.setdefault("stages", {})["pr"] = {"url": "https://github.com/acme/app/pull/7"}
    json.dump(state, open(os.path.join(e.work, "feature", "state.json"), "w"))
    ran = os.path.join(TMP, "auto-started")
    fake = [sys.executable, "-c", "import sys; open(%r, 'a').write(' '.join(sys.argv[1:]) + '\\n'); sys.exit(3)" % ran]
    mine = {"https://github.com/acme/app/pull/7": {"threads": ["PRRT_12-1200"]}}
    off = flowapi.Api(fake, e.work, "t", "test", settings=lambda: {"address_auto": False})
    off.address_auto_start(mine)
    check(not off._auto_procs and not os.path.exists(ran), "with address_auto off, no round starts")
    api = flowapi.Api(fake, e.work, "t", "test")
    api.address_auto_start(mine)
    api._auto_procs["https://github.com/acme/app/pull/7"].wait()
    time.sleep(0.2)
    api.address_auto_start(mine)
    api._auto_procs["https://github.com/acme/app/pull/7"].wait()
    check(open(ran).read().splitlines() == ["address --auto", "address --auto"],
          "new comments on a card's PR start a round, and a round that waited for your edits starts again")
    api._auto_seen.clear()
    api._auto_seen["https://github.com/acme/app/pull/7"] = {"PRRT_12-1200"}
    api.address_auto_start(mine)
    check(len(open(ran).read().splitlines()) == 2, "comments a round already started on do not start another")


def address_progress_test():
    print("== address --auto: progress on the build card, every thread listed while it runs, and your word stands")
    e = Env("address-progress")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "progress-threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("change")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})

    def thread(n, comments):
        return {"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "calc.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100 + i, "author": {"login": who}, "body": body,
                     "url": "https://github.com/acme/app/pull/7#discussion_r%d" % (n * 100 + i),
                     "createdAt": "2026-10-01T00:00:00Z", "diffHunk": "@@ -1 +1 @@\n-b\n+B"}
                    for i, (who, body) in enumerate(comments)]}}

    # Odd threads are fixes, even ones replies (the stand-in's briefs).
    nodes = [thread(1, [("lead", "an empty list breaks this")]), thread(3, [("lead", "and a negative total")]),
             thread(4, [("lead", "why not keep the old export?")])]
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    build = os.path.join(e.work, "feature")
    until = os.path.join(TMP, "progress-drafts-go")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowres
    import flowowner

    def js(*a, expect=0):
        return json.loads(e.flow(*a, expect=expect).strip().splitlines()[-1])
    seen = len(events(e, "feature"))
    proc = subprocess.Popen([FLOW, "address", "--auto", "--json"], cwd=e.repo, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True,
                            env=dict(e.env, FAKE_SLOW="address-brief", FAKE_SLOW_UNTIL=until, FAKE_SLOW_SECS="120"))
    try:
        deadline = time.time() + 120
        while time.time() < deadline and not os.path.exists(until + ".started"):
            time.sleep(0.1)
        view = js("address", "--threads", "--saved", "--json")
        entries = [flowowner.with_progress(build, flowowner.public_entry(h)) for h in flowres.holders(build)]
        rounds = [x for x in entries if (x.get("working") or {}).get("command") == "address-auto"]
        w = rounds[0]["working"] if rounds else {}
        check([th["key"] for th in view["threads"]] == ["PRRT_1-100", "PRRT_3-300", "PRRT_4-400"]
              and view["auto"]["running"] and view["auto"]["started"],
              "while Flow's round drafts, every thread is listed, and the round says it runs and since when")
        check(w.get("phase") == "drafting" and w.get("step") == 2 and w.get("of") == 4
              and (w.get("count") or {}).get("unit") == "comments" and rounds[0]["folder"] == "address-feature",
              "the round is an entry on the build card with its own progress: drafting, so many comments (%r)"
              % {k: w.get(k) for k in ("phase", "step", "count")})
        reply = os.path.join(TMP, "progress-reply.txt")
        open(reply, "w").write("My own words: the old export stays.")
        e.flow("address", "--decide", "PRRT_3-300", "--action", "skip", "--saved", "--json")
        e.flow("address", "--decide", "PRRT_4-400", "--action", "reply", "--reply-file", reply, "--saved", "--json")
    finally:
        open(until, "w").write("go")
        out = proc.communicate(timeout=600)[0]
    result = json.loads(out.strip().splitlines()[-1]) if out.strip() else {}
    view = js("address", "--threads", "--json")
    by = {th["key"]: th for th in view["threads"]}
    check(proc.returncode == 0 and result.get("handled") == ["PRRT_1-100"]
          and by["PRRT_3-300"]["decision"] == {"decision": "skip", "note": "decided in the app"}
          and by["PRRT_4-400"]["decision"]["decision"] == "reply" and "by" not in by["PRRT_4-400"]["decision"]
          and by["PRRT_4-400"]["reply"] == "My own words: the old export stays."
          and by["PRRT_1-100"]["decision"]["by"] == "flow" and by["PRRT_1-100"]["decision"]["status"] == "applied",
          "what you decided while the round ran stands; Flow decides and fixes only the rest (%s)" % out[-300:])
    shown = [x for x in events(e, "feature")[seen:] if x["type"] == "progress"]
    mine = [x for x in shown if x.get("command") == "address-auto"]
    phases = []
    for x in mine:
        if not phases or phases[-1] != x["phase"]:
            phases.append(x["phase"])
    check(phases == ["reading", "drafting", "fixing", "checking"] and mine[-1]["state"] == "done"
          and len({x["pid"] for x in mine}) == 1,
          "on the build card the round goes reading, drafting, fixing, checking, then done; the app's reads and "
          "decisions keep no progress (%r)" % phases)
    checks = [x for x in shown if x.get("command") == "fix-check"]
    check(checks and checks[0]["phase"] == "reviews" and checks[-1]["state"] == "done"
          and any((x.get("detail") or {}).get("unit") == "reviews" for x in checks),
          "the check of the round's fixes reports its own progress on the build card, review by review")

    # A decided thread whose reply text is gone: it needs you, and the reply is not counted as ready to post.
    replies = os.path.join(e.work, "address-feature", "replies.md")
    data = json.loads(re.findall(r"```json\n(.*?)\n```", open(replies).read(), re.S)[-1])
    data["replies"] = [r for r in data["replies"] if r["key"] != "PRRT_4-400"]
    open(replies, "w").write("# Replies\n\n```json\n%s\n```\n" % json.dumps(data))
    view = js("address", "--threads", "--saved", "--json")
    four = next(th for th in view["threads"] if th["key"] == "PRRT_4-400")
    check(four["reply_missing"] and four["needs_you"] == "The reply is missing" and "PRRT_4-400" not in view["waiting"]
          and not next(th for th in view["threads"] if th["key"] == "PRRT_1-100")["reply_missing"],
          "a thread decided with no reply text says the reply is missing, and is not among the replies to post")
    # You answer it on GitHub yourself: the thread no longer waits on you, and shows as answered there.
    nodes[2]["comments"]["nodes"].append({"databaseId": 401, "author": {"login": "me"}, "body": "Answered by hand.",
                                          "url": "https://github.com/acme/app/pull/7#discussion_r401",
                                          "createdAt": "2026-10-02T00:00:00Z", "diffHunk": ""})
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    view = js("address", "--threads", "--json")
    check("PRRT_4-400" not in [th["key"] for th in view["threads"]]
          and {"key": "PRRT_4-400", "by": "github", "text": "Answered by hand."}.items()
          <= next((a for a in view["answered"] if a["key"] == "PRRT_4-400"), {}).items(),
          "a reply you posted on GitHub yourself shows as answered there (%r)" % view["answered"])


def fix_check_owed_test():
    print("== a turn that changes no code owes no check; the app's buttons are named as the chat shows them")
    e = Env("check-owed")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve", "--no-run")
    status = lambda: json.loads(e.flow("status", "--json"))
    r = subprocess.run([FLOW, "chat", "--new", "--turn", "--message", "what does the total do?"], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    result = flow_events(ndjson(r.stdout), "result")
    first = (turn_prompts(e, "chat") or [{"prompt": ""}])[0]["prompt"]
    check(r.returncode == 0 and result and result[-1]["can_edit"] and not result[-1]["edited"]
          and result[-1]["check_due"] is False and not e.state("feature").get("fix_check")
          and status()["fix_check"] == {"owed": False, "since": None, "files": [], "running": False},
          "a chat's turn that may edit but only talked owes no check (%s)" % r.stderr[-300:])
    check("click Done discussing, just above this chat's message box" in first and "Check the edits" not in first,
          "a side chat is told the Done discussing button above its own message box, as the app shows it")
    r = subprocess.run([FLOW, "chat", "--new", "--turn", "--message", "rename the total"], cwd=e.repo,
                       env=dict(e.env, FAKE_CHAT_EDIT="1"), capture_output=True, text=True)
    result = flow_events(ndjson(r.stdout), "result")
    owed = status()["fix_check"]
    check(r.returncode == 0 and result and result[-1]["edited"] and result[-1]["check_due"] is True
          and owed["owed"] and owed["files"] == ["calc.js"] and owed["since"] and not owed["running"],
          "an editing turn leaves the check owed, with the files it changed (%r)" % owed)
    r = subprocess.run([FLOW, "discuss", "--turn", "--message", "what is left?"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    main = (turn_prompts(e, "discuss") or [{"prompt": ""}])[0]["prompt"]
    check(r.returncode == 0 and status()["fix_check"]["owed"],
          "a turn that changes nothing leaves edits made before it owed (%s)" % r.stderr[-300:])
    check("click Done discussing, just above the message box" in main and "Check the edits" not in main,
          "Main is told its Done discussing button")
    e.git("checkout", "--", "calc.js")
    r = subprocess.run([FLOW, "chat", "--new", "--turn", "--message", "anything else?"], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    check(r.returncode == 0 and not status()["fix_check"]["owed"],
          "once the edits are gone, the next turn that changes nothing settles the check (%s)" % r.stderr[-300:])


def address_own_review_test():
    print("== address: your own review on a repository only you can push to")
    e = Env("address-own")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "own-threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("change")

    def thread(n, comments):
        return {"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "calc.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100 + i, "author": {"login": who}, "body": body,
                     "url": "https://github.com/acme/app/pull/7#discussion_r%d" % (n * 100),
                     "createdAt": "2026-10-01T00:00:00Z", "diffHunk": "@@ -1 +1 @@\n-b\n+B"}
                    for i, (who, body) in enumerate(comments)]}}

    json.dump([thread(1, [("me", "the empty state still says Create note")]), thread(2, [("lead", "nit: casing")]),
               thread(3, [("me", "is the tab title on purpose?"), ("me", "Yes, it stays.")])],
              open(e.env["FAKE_THREADS"], "w"))
    keys = lambda: [th["key"] for th in json.loads(e.flow("address", "--threads", "--json").splitlines()[0])["threads"]]
    check(keys() == ["PRRT_2-200"],
          "where GitHub does not say only you can push, a thread you started is not one to answer")
    answers = os.path.join(TMP, "own-gh-api.json")
    json.dump({"repos/acme/app/collaborators": [{"login": "me"}]}, open(answers, "w"))
    e.env["FAKE_GH_API"] = answers
    check(keys() == ["PRRT_1-100", "PRRT_2-200"],
          "where only you can push, a thread you started and nobody answered waits on you; one you answered does not")
    comments = open(e.work + "/address-feature/comments.md").read()
    check(comments.count("treat the comment as a reviewer's") == 1,
          "Claude is told that comment is your own review, read as a reviewer's")


def address_app_test():
    print("== address in the app: Claude's proposal per thread, a decision in a click, a correction, posting on confirm")
    e = Env("address-app")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "app-threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("change")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})

    def thread(n, comments, resolved=False):
        return {"id": "PRRT_%d" % n, "isResolved": resolved, "isOutdated": False, "path": "calc.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100 + i, "author": {"login": who}, "body": body,
                     "url": "https://github.com/acme/app/pull/7#discussion_r%d" % (n * 100),
                     "createdAt": "2026-10-01T00:00:00Z", "diffHunk": "@@ -1 +1 @@\n-b\n+B"}
                    for i, (who, body) in enumerate(comments)]}}

    nodes = [thread(1, [("lead", "an empty list breaks this")]), thread(2, [("lead", "resolved")], resolved=True),
             thread(4, [("lead", "why not keep the old export?")]), thread(6, [("lead", "same here")])]
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    posts = e.count + "/posted-replies"

    def js(*a):
        return json.loads(e.flow(*a).splitlines()[0])
    view = js("address", "--threads", "--json")
    check([th["key"] for th in view["threads"]] == ["PRRT_1-100", "PRRT_4-400", "PRRT_6-600"]
          and view["threads"][0]["comments"][0]["body"] == "an empty list breaks this"
          and view["threads"][0]["proposal"] is None and not view["preparing"] and e.n("address-brief") == 0,
          "the threads waiting on you come as flow address fetches them, with no proposal before they are prepared")
    e.flow("address", "--prepare")
    view = js("address", "--threads", "--json")
    one, four, six = view["threads"]
    check(e.n("address-brief") == 3 and one["proposal"]["action"] == "fix"
          and one["proposal"]["change"] == "The average of an empty list is 0."
          and one["proposal"]["reply"].startswith("Done.") and one["proposal"]["about"]
          and one["proposal"]["brief"] == "prepared thread" and four["proposal"]["action"] == "reply",
          "each thread is prepared as flow address prepares it, ending with the proposal the app shows")
    check(six["proposal"]["same_as"] == "PRRT_1-100" and one["proposal"]["same_as"] is None
          and six["proposal"]["reply"] == "Done, lead. Same fix as on line 1.",
          "a thread asking what an earlier one asks names it, and a draft never @-mentions anyone")
    # The app's saved read (--saved): the threads the last read of GitHub kept in threads.json, with GitHub out of
    # reach (a gh that fails and says it was called), and nothing of that read written again.
    down = os.path.join(TMP, "gh-down")
    os.makedirs(down)
    gh_calls = os.path.join(TMP, "gh-down.log")
    open(os.path.join(down, "gh"), "w").write('#!/bin/sh\necho "$@" >> %s\nexit 1\n' % gh_calls)
    os.chmod(os.path.join(down, "gh"), 0o755)
    offline = {"PATH": down + ":" + e.env["PATH"]}
    task_dir = os.path.join(e.work, "address-feature")
    saved = json.load(open(os.path.join(task_dir, "threads.json")))
    kept = {f: os.stat(os.path.join(task_dir, f)).st_mtime_ns for f in ("comments.md", "state.json")}
    cached = json.loads(e.flow("address", "--threads", "--saved", "--json", env=offline).splitlines()[0])
    check([th["key"] for th in cached["threads"]] == [th["key"] for th in view["threads"]]
          and cached["threads"][0]["proposal"] == one["proposal"] and cached["fetched_at"] == saved["fetched_at"]
          and saved["pr"]["url"] and cached["folder"] == "address-feature" and not os.path.exists(gh_calls)
          and kept == {f: os.stat(os.path.join(task_dir, f)).st_mtime_ns for f in kept},
          "--saved lists the saved threads with their proposals, never asks GitHub, and writes nothing of a read")
    out = e.flow("address", "--decide", "PRRT_99-9900", "--action", "skip", "--saved", "--json", env=offline, expect=1)
    check("no unresolved thread PRRT_99-9900" in out and not os.path.exists(gh_calls),
          "a decision with --saved is checked against the saved threads, with no GitHub call")
    e.flow("address", "--prepare")
    check(e.n("address-brief") == 3, "a prepared thread is not prepared again")
    out = js("address", "--redraft", "PRRT_1-100", "--hint", "make it a reply, it is intentional", "--json")
    asked = open(e.count + "/address-redraft-prompts").read()
    check(out["result"]["action"] == "reply" and out["result"]["reply"] == "Kept it as is: make it a reply, it is intentional."
          and ".earlier" in asked and "make it a reply, it is intentional" in asked
          and out["threads"][0]["proposal"]["action"] == "reply",
          "a one-line correction drafts the thread again from the earlier proposal")
    out = e.flow("address", "--decide", "PRRT_1-100", "--action", "fix", "--json", expect=1)
    check("a fix needs its reply" in out, "a fix or a reply is recorded with the reply it will post")
    reply = os.path.join(TMP, "app-reply.txt")
    open(reply, "w").write("Done. The average of an empty list is 0.")
    out = js("address", "--decide", "PRRT_1-100", "--action", "fix", "--reply-file", reply, "--json")
    notes = json.loads(re.findall(r"```json\n(.*?)\n```", open(e.work + "/address-feature/address-notes.md").read(), re.S)[-1])
    check(out["result"]["status"] == "decided" and notes["decisions"][0]["decision"] == "fix"
          and out["threads"][0]["reply"] == "Done. The average of an empty list is 0."
          and out["waiting"] == ["PRRT_1-100"] and any("no upstream" in p for p in out["problems"]),
          "a decision is kept as the session keeps it, its reply waits, and what keeps it from GitHub is said")
    confirmed = os.path.join(TMP, "app-confirmed.json")
    json.dump([{"key": "PRRT_1-100", "text": "Done. The average of an empty list is 0."}], open(confirmed, "w"))
    out = e.flow("replies", "--only-file", confirmed, "--json", expect=1)
    check("Waiting for 1 fix to be made" in out and not os.path.exists(posts),
          "a reply describing a fix waits until the fix is made")
    e.flow("address", "--decide", "PRRT_1-100", "--action", "fix", "--reply-file", reply, "--applied", "--json")
    open(reply, "w").write("Kept it as is: the old export stays for the API's clients.")
    e.flow("address", "--decide", "PRRT_4-400", "--action", "reply", "--reply-file", reply, "--json")
    notes = json.loads(re.findall(r"```json\n(.*?)\n```", open(e.work + "/address-feature/address-notes.md").read(), re.S)[-1])
    check([(d["key"], d["decision"], d.get("status")) for d in notes["decisions"]]
          == [("PRRT_1-100", "fix", "applied"), ("PRRT_4-400", "reply", None)],
          "a later decision on a thread replaces the earlier one, and a made fix is applied")
    shown = [{"key": "PRRT_1-100", "text": "Done. The average of an empty list is 0."},
             {"key": "PRRT_4-400", "text": "Kept it as is: the old export stays for the API's clients."}]
    json.dump([shown[0], dict(shown[1], text="something else")], open(confirmed, "w"))
    out = e.flow("replies", "--only-file", confirmed, "--json", expect=1)
    check("changed since you read it" in out and not os.path.exists(posts), "a reply other than the one shown is never posted")
    json.dump(shown, open(confirmed, "w"))
    out = e.flow("replies", "--only-file", confirmed, "--json", expect=1)
    check("Not posting" in out and "no upstream" in out and not os.path.exists(posts),
          "nothing is posted while the fixes the replies describe are not on GitHub")
    subprocess.run(["git", "init", "-q", "--bare", os.path.join(TMP, "address-app-remote.git")], check=True)
    e.git("remote", "add", "origin", os.path.join(TMP, "address-app-remote.git"))
    e.git("push", "-qu", "origin", "feature")
    open(e.repo + "/calc.js", "a").write("e\n")
    view = js("address", "--threads", "--json")
    check(view["push"]["files"] == ["calc.js"] and view["push"]["needs"] == [] and view["held"] is None,
          "what a push would take is listed: the fixed files not committed yet")
    json.dump(shown[:1], open(confirmed, "w"))
    out = e.flow("replies", "--only-file", confirmed, "--push", "--json", env={"FAKE_GH_SIGNED_OUT": "1"}, expect=1)
    check("gh is not signed in" in out and "gh auth login" in out and not os.path.exists(posts),
          "with gh signed out, nothing is pushed or posted, and the command to sign in is given")
    empty = os.path.join(TMP, "no-identity.gitconfig")
    open(empty, "w").write("")
    out = e.flow("replies", "--only-file", confirmed, "--push", "--json", env={"GIT_CONFIG_GLOBAL": empty}, expect=1)
    check("Git has no name" in out and 'git config --global user.name' in out and not os.path.exists(posts)
          and "calc.js" in e.git("status", "--porcelain"),
          "without the person's own git identity, nothing is committed, pushed or posted")
    seen = len(events(e, "feature"))
    out = e.flow("replies", "--only-file", confirmed, "--push", "--json")
    posting = [x for x in events(e, "feature")[seen:] if x["type"] == "progress"]
    check([(x["command"], x["step"], x["state"]) for x in posting] == [
        ("replies-push", 1, "running"), ("replies-push", 2, "running"), ("replies-push", 3, "running"),
        ("replies-push", 3, "done")] and posting[0]["steps"] == ["Push your fixes", "Check each reply still waits",
                                                                 "Post the replies"]
          and json.load(open(e.work + "/feature/progress.json"))["command"] == "replies-push"
          and not os.path.exists(e.work + "/address-feature/progress.json"),
          "Post and push shows its steps on the build card whose PR the replies answer (%r)"
          % [(x["command"], x["step"], x["state"]) for x in posting])
    sent = [json.loads(l) for l in open(posts)]
    remote = subprocess.run(["git", "--git-dir", os.path.join(TMP, "address-app-remote.git"), "log", "-1", "--format=%s",
                             "feature"], capture_output=True, text=True).stdout.strip()
    check(remote == "Address review comments" and not e.git("status", "--porcelain") and len(sent) == 1
          and sent[0]["thread"] == "PRRT_1",
          "Post and push commits the fixes as the person, pushes them to the PR's branch, then posts")
    nodes[0]["comments"]["nodes"].append({"databaseId": 199, "author": {"login": "me"}, "body": sent[0]["body"],
                                          "url": "x", "createdAt": "2026-10-03T00:00:00Z", "diffHunk": ""})
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started["token"]
            # Posted since the last read: the app asks GitHub now (?fresh=1), as it does after its own Post.
            code, out = api_call(base, token, "/api/tasks/feature/address?fresh=1")
            check(code == 200 and [th["key"] for th in out["threads"]] == ["PRRT_4-400", "PRRT_6-600"]
                  and out["threads"][0]["decision"]["decision"] == "reply" and out["threads"][1]["decision"] is None
                  and out["waiting"] == ["PRRT_4-400"] and out["problems"] == []
                  and [a["key"] for a in out["answered"]] == ["PRRT_1-100"],
                  "GET /api/tasks/<task>/address lists the threads with their decisions and the replies waiting")
            check(not out["preparing"] and out["threads"][1]["proposal"] is not None,
                  "after a push that leaves their code as it was, the threads not decided keep their proposals")
            code, out = api_call(base, token, "/api/tasks/feature/address/threads/PRRT_4-400/redraft", "POST", {})
            check(code == 400, "a redraft needs the correction")
            code, out = api_call(base, token, "/api/tasks/feature/address/threads/PRRT_9-900", "POST",
                                 {"action": "skip"})
            check(code == 400 and "no unresolved thread" in out["error"], "a thread that is not waiting is refused")
            code, out = api_call(base, token, "/api/tasks/feature/address/post", "POST",
                                 {"replies": [dict(shown[1], text="edited")]})
            check(code == 409 and len(open(posts).read().splitlines()) == 1,
                  "posting a reply other than the saved one is a 409, and posts nothing")
            code, out = api_call(base, token, "/api/tasks/feature/address/post", "POST",
                                 {"replies": shown[1:], "push": True})
            sent = [json.loads(l) for l in open(posts)]
            check(code == 200 and [p["key"] for p in out["posted"]] == ["PRRT_4-400"] and len(sent) == 2
                  and sent[1] == {"thread": "PRRT_4", "body": "Kept it as is: the old export stays for the API's clients."},
                  "POST /api/tasks/<task>/address/post posts exactly the confirmed replies on their threads")
            nodes[2]["comments"]["nodes"].append({"databaseId": 499, "author": {"login": "me"}, "body": sent[1]["body"],
                                                  "url": "x", "createdAt": "2026-10-03T00:00:00Z", "diffHunk": ""})
            json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
            code, out = api_call(base, token, "/api/tasks/feature/address?fresh=1")
            check(code == 200 and [th["key"] for th in out["threads"]] == ["PRRT_6-600"]
                  and [a["key"] for a in out["answered"]] == ["PRRT_1-100", "PRRT_4-400"],
                  "a posted reply's thread shows as answered")
        finally:
            e.flow("home", "stop")
    r = subprocess.run([FLOW, "thread", "pr:PRRT_6", "--turn", "--message", "does this hold?"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    if r.returncode != 0:
        print(r.stdout[-2000:], r.stderr[-2000:])
    prompt = [json.loads(l) for l in open(e.count + "/thread-turn-prompts")][-1]["prompt"]
    check(r.returncode == 0 and "Review thread" in prompt and "address-feature/comments.md" in prompt
          and "Do not edit any file and do not post anything" in prompt,
          "a review thread can be talked through in its own thread, which reads it and edits nothing")
    check(len([json.loads(l) for l in open(posts)]) == 2, "nothing else was posted")


def thread_match_test():
    print("== review threads on your PR: a proposal stands while its code does, and a thread restating a finding you "
          "decided says so instead of a fresh draft")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    then = [{"key": "BUG-1@a1b2c3", "mark": {"file": "shop/total.js", "line": 4, "title": "Totals skip archived orders",
                                             "problem": "Archived orders are left out of the shop total."}}]
    said = lambda **kw: dict({"key": "PRRT_9-900", "file": "shop/total.js", "line": 5,
                              "said": "This skips archived orders in the total.\n```suggestion\nsum += o.amount\n```"}, **kw)
    m = fc.match_threads([said()], then, lambda name: None)
    check(m.get("PRRT_9-900", {}).get("tier") == "earlier" and m["PRRT_9-900"]["unchanged"] is None,
          "thread: the same spot and words, with no code kept by the decision: offered, never carried (%s)" % m)
    check(fc.match_threads([said(file="shop/count.js")], then, lambda name: None) == {}
          and fc.match_threads([said(line=4 + fc.NEAR + 1)], then, lambda name: None) == {}
          and fc.match_threads([said(line=None)], then, lambda name: None) == {}
          and fc.match_threads([said(said="Please add a test for refunds.")], then, lambda name: None) == {},
          "thread: another file, another spot, no line, or other words is not the decided finding")
    check(fc.thread_said("Rename it.\n```suggestion\nlet subtotal = 0\n```") == "Rename it.",
          "thread: a suggestion's code is not the reviewer's words")
    e = Env("thread-match")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "match-threads.json"))
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/shop")
    code = ["function total(orders) {", "  let sum = 0", "  for (const o of orders) {", "    if (o.archived) continue",
            "    sum += o.amount", "  }", "  return sum", "}"] + ["// filler %d" % n for n in range(1, 30)]
    open(e.repo + "/shop/total.js", "w").write("\n".join(code) + "\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/shop/total.js", "a").write("// feature\n")
    e.commit("change")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})
    # The person dropped a finding on the change, keeping what it was and the code it saw.
    seen = fc.mark({"review": "review-bugs", "id": "BUG-1", "file": "shop/total.js", "line": 4,
                    "title": "Totals skip archived orders", "problem": "Archived orders are left out of the shop total."},
                   code)
    open(e.work + "/feature/discuss-notes.md", "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"points": [
        {"id": "D1", "finding": "BUG-1@a1b2c3", "decision": "drop", "note": "Only admins see archived orders",
         "decided": "2026-12-10T10:00:00", "seen": seen}]}))

    def thread(n, line, body):
        return {"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "shop/total.js", "line": line,
                "originalLine": line, "comments": {"nodes": [
                    {"databaseId": n * 100, "author": {"login": "lead"}, "body": body,
                     "url": "https://github.com/acme/shop/pull/42#discussion_r%d" % (n * 100),
                     "createdAt": "2026-12-11T00:00:00Z", "diffHunk": "@@ -1 +1 @@"}]}}
    nodes = [thread(1, 5, "This skips archived orders when computing the total. Is that intended?"),
             thread(2, 5, "Could we rename sum to subtotal so it reads better?"),
             thread(3, 20, "Nit: this comment is out of date.")]
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))

    def js(*a):
        return json.loads(e.flow(*a).splitlines()[0])
    view = js("address", "--threads", "--json")
    one, two, three = view["threads"]
    check((one.get("decided") or {}).get("tier") == "carried" and one["decided"]["choice"] == "drop"
          and one["decided"]["key"] == "BUG-1@a1b2c3" and one["decided"]["read"] == "Totals skip archived orders"
          and two.get("decided") is None and three.get("decided") is None,
          "a thread at a dropped finding's spot saying what it said is known as that finding (%s)" % one.get("decided"))
    check(one["proposal"] and one["proposal"]["action"] == "reply"
          and one["proposal"]["reply"] == "We decided to leave this as it is: only admins see archived orders."
          and one["needs_you"] is None and e.n("address-brief") == 0,
          "its proposal is the person's decision, written by Flow with no draft, and it needs nobody (%s)" % one["proposal"])
    e.flow("address", "--prepare")
    view = js("address", "--threads", "--json")
    check(e.n("address-brief") == 2 and view["threads"][0]["proposal"]["reply"].startswith("We decided")
          and all(th["proposal"] for th in view["threads"]),
          "only the other threads are drafted (%d drafts)" % e.n("address-brief"))
    folder = e.work + "/address-feature/address-briefs"
    check(os.listdir(folder) == ["threads"] and os.path.exists(folder + "/threads/PRRT_2-200.md.seen.json"),
          "proposals are kept per thread, with the code they were drafted on, never per commit")
    # A push that leaves their lines as they were keeps every proposal.
    open(e.repo + "/shop/total.js", "a").write("// more\n")
    e.commit("elsewhere")
    e.flow("address", "--prepare")
    check(e.n("address-brief") == 2, "a commit elsewhere in the file drafts nothing again")
    # The code at thread 3's line changes: only that one is drafted again.
    lines = open(e.repo + "/shop/total.js").read().splitlines(True)
    lines[19] = "// filler rewritten\n"
    open(e.repo + "/shop/total.js", "w").write("".join(lines))
    view = js("address", "--threads", "--json")
    check(view["threads"][2]["proposal"] is None and view["threads"][1]["proposal"]
          and os.path.exists(folder + "/threads/PRRT_3-300.md.stale"),
          "the code at a thread's line changed: its proposal is set aside to be drafted again, the others stand")
    e.flow("address", "--prepare")
    check(e.n("address-brief") == 3, "and only it is drafted again (%d drafts)" % e.n("address-brief"))
    # A new comment on a thread is a new thread key: drafted again.
    nodes[1]["comments"]["nodes"].append({"databaseId": 201, "author": {"login": "lead"}, "body": "Any thoughts?",
                                          "url": "x", "createdAt": "2026-12-12T00:00:00Z", "diffHunk": ""})
    json.dump(nodes, open(e.env["FAKE_THREADS"], "w"))
    e.flow("address", "--prepare")
    check(e.n("address-brief") == 4, "a new comment on a thread drafts it again")
    # The code the decision saw changes: the thread is only close to it now, and waits on the person, drafted.
    lines = open(e.repo + "/shop/total.js").read().splitlines(True)
    lines[3] = "    if (o.archived && !o.refunded) continue\n"
    open(e.repo + "/shop/total.js", "w").write("".join(lines))
    view = js("address", "--threads", "--json")
    one = view["threads"][0]
    check((one.get("decided") or {}).get("tier") == "earlier" and one["proposal"] is None
          and one["needs_you"] == "Close to a finding you decided before",
          "once the code the decision saw changed, the thread is offered the decision and waits on you (%s)"
          % one.get("decided"))
    e.flow("address", "--prepare")
    check(e.n("address-brief") == 6, "and it is drafted like any other, as is thread 2, whose code that edit also "
          "touched (%d drafts)" % e.n("address-brief"))
    # An earlier Flow kept proposals per commit: the folder of the commit checked out now is kept.
    old = e.work + "/address-feature/address-briefs"
    shutil.rmtree(old)
    head = e.git("rev-parse", "HEAD").strip()[:12]
    os.makedirs("%s/%s" % (old, head))
    open("%s/%s/PRRT_3-300.md" % (old, head), "w").write("prepared thread\n\n```json\n%s\n```\n" % json.dumps(
        {"action": "reply", "about": "x", "change": "", "reply": "Kept as is."}))
    view = js("address", "--threads", "--json")
    check(view["threads"][2]["proposal"] and view["threads"][2]["proposal"]["reply"] == "Kept as is."
          and os.listdir(old) == ["threads"] and os.path.exists(old + "/threads/PRRT_3-300.md.seen.json"),
          "a proposal an earlier Flow kept for the commit checked out now is kept, and stamped once")


def address_findings_test():
    print("== address --findings: fix your own review's findings")
    e = Env("findings")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    out = e.flow("address", "--findings", expect=1)
    check("no `flow review` of branch feature yet" in out, "without a review, --findings says to run one first")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    out = e.flow("review", "--no-triage")
    check("flow address --findings" in out, "flow review points at flow address --findings for your own branch")
    task = e.work + "/address-feature"
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_PARTIAL": "1"})
    prompt = open(e.count + "/address-findings-last-prompt").read()
    listing = open(task + "/review-findings.md").read()
    check("Findings mode" in prompt and "Batch size: 5" in prompt and "Type check and lint every: 10 fixes" in prompt
          and "BUG-1" in listing and e.n("address") == 0,
          "the session gets the review's confirmed findings in findings mode, with no PR involved")
    total = int(re.search(r"(\d+) findings? to go through", prompt).group(1))
    check("1 of %d findings decided: 1 fixed, 0 skipped" % total in out and "--findings` continues" in out,
          "a partial session reports what is left")
    open(e.repo + "/calc.js", "a").write("fixed\n")
    out = e.flow("address", "--findings")
    prompt = open(e.count + "/address-findings-last-prompt").read()
    check("already in progress" in prompt and "%d findings to go through" % (total - 1) in prompt
          and "%d of %d findings decided" % (total, total) in out and "Checking the fixes" in out,
          "after fixes make the review stale, the next run continues from flow's own copy of the findings")
    sessions = e.n("address-findings")
    out = e.flow("address", "--findings")
    check("every finding already has a decision" in out and e.n("address-findings") == sessions
          and "Checking the fixes" not in out,
          "with every finding decided and the fixes checked, no session starts")
    e.commit("fixes")
    e.flow("review", "--no-triage")
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_PARTIAL": "1"})
    check("A newer review replaced the findings list" in out and os.path.exists(task + "/findings-notes.round1.md")
          and "1 of %d findings decided" % total in out,
          "a newer review starts a new list and archives the earlier progress")
    check("goes with --findings" in e.flow("address", "--since", "HEAD", expect=1),
          "--since without --findings is refused")


def fix_check_test():
    print("== the fixes check: every command that edits code reviews its own edits")
    e = Env("fixcheck")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/scratch.txt", "w").write("untracked work from before the session\n")
    e.flow("review", "--no-triage")
    bugs = e.n("review-bugs")
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_PARTIAL": "1"})
    st = e.state("address-feature")
    check("Checking the fixes" not in out and e.n("review-bugs") == bugs and st.get("fix_check"),
          "a session that stops partway leaves its fixes unchecked until every decision is made")
    bugs = e.n("review-bugs")
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_EDIT": "first"})
    folders = glob.glob(e.work + "/fixes-feature-*")
    manifest = open(folders[0] + "/manifest.md").read() if folders else ""
    prompt = open(e.count + "/review-bugs-last-prompt").read()
    check("Checking the fixes" in out and len(folders) == 1 and "calc.js" in manifest and "scratch.txt" not in manifest,
          "after the last decision, the fixes are reviewed on their own, without work that was already in the worktree")
    confirm = open(e.count + "/confirm-findings-last-prompt").read()
    base = subprocess.run(["git", "merge-base", "HEAD", "main"], cwd=e.repo, capture_output=True, text=True).stdout.strip()
    check("Search the whole branch" in prompt and "judged against the branch's base commit %s" % base in confirm,
          "the fix reviews look for unchanged sibling paths, and origin is judged against the branch's base, not the snapshot")
    check("Scope: only the fixes" in prompt and "fix-context.md" in prompt
          and "findings-notes.md" in open(folders[0] + "/fix-context.md").read(),
          "the reviews read only the fixes, with what they were for in place of a plan")
    autofix = open(e.count + "/autofix-last-prompt").read() if os.path.exists(e.count + "/autofix-last-prompt") else ""
    check("checking fixes" in autofix and "The branch's base commit, for what predates the change: %s" % base in autofix
          and "// review fix" in open(e.repo + "/calc.js").read(),
          "the review-fix loop applies what holds in the fixes")
    session = open(e.count + "/check-session-last-prompt").read() if e.n("check-session") else ""
    listing = open(folders[0] + "/check-findings.md").read()
    shown = re.findall(r"^- \*\*Key:\*\* (\S+)$", listing, re.M)
    listed = [f["key"] for f in json.loads(re.findall(r"```json\n(.*?)\n```", listing, re.S)[-1])["findings"]]
    check(listed and sorted(listed) == sorted(shown) and all("@" in k for k in listed),
          "the check's list keys each finding as the readable list shows it, with the hash that keeps reused IDs apart")
    check("could not settle" in session and "round-1/" in listing and "No code changed in that session" in out,
          "what the loop left for you opens a short session, and a session that changes nothing ends the check")
    check(e.n("review-bugs") == bugs + 2 and "reviewing them once more, and leaving what that finds to you" in out,
          "the review-fix loop fixes once, and its own fixes are reviewed again")
    check("checks the changes from this session itself" in session,
          "the check's session is told flow reviews its changes too")
    check(not e.state("address-feature").get("fix_check"), "a finished check clears its snapshot")
    shown = [x for x in events(e, "address-feature") if x["type"] == "progress" and x.get("command") == "fix-check"]
    phases = [x["phase"] for x in shown]
    entries = glob.glob(e.work + "/address-feature/progress/p*.json")
    kept = [json.load(open(f)) for f in entries]
    check(phases and phases[0] == "reviews" and "autofix" in phases and shown[-1]["state"] == "done"
          and any((x.get("detail") or {}).get("unit") == "reviews" for x in shown)
          and any(x.get("round") and x["round"]["doing"] == "reviewing" for x in shown)
          and [w["command"] for w in kept if w.get("command") == "fix-check"] == ["fix-check"],
          "the check keeps its own progress in its entry's file: its reviews one by one, its fixes, the round "
          "re-reviewing them, then done (%s)" % sorted(set(phases)))
    bugs = e.n("review-bugs")
    out = e.flow("address", "--findings")
    check("Checking the fixes" not in out and e.n("review-bugs") == bugs, "a checked session is not checked again")
    first_check = folders[0]

    open(e.repo + "/calc.js", "a").write("more\n")
    e.commit("more")
    e.flow("review", "--no-triage")
    sessions = e.n("check-session")
    bugs = e.n("review-bugs")
    # The fake reviews always find something in the code just fixed, so the rework alarm would stop the loop early.
    with machine_settings({"rework_alarm_rounds": 0}):
        out = e.flow("address", "--findings", env={"FAKE_ADDRESS_EDIT": "1"})
    confirm = open(e.count + "/confirm-findings-last-prompt").read()
    named = [f + "/earlier-decisions.md" for f in glob.glob(e.work + "/fixes-feature-*")
             if f != first_check and f + "/earlier-decisions.md" in confirm]
    earlier = open(named[0]).read() if named and os.path.exists(named[0]) else ""
    check("## check of fixes (%s)" % first_check in earlier
          and "## review findings handled with `flow address --findings`" in earlier,
          "a later check of fixes is told what the user decided in earlier checks and address sessions")
    check("picks it up" not in out, "a check that starts fresh doesn't say it carries an earlier one")
    check(e.n("check-session") == sessions + 1 and e.n("review-bugs") > bugs + 1
          and "The final review of the session's edits found" in out and "The check ends here" in out
          and not e.state("address-feature").get("fix_check"),
          "the session's edits are reviewed, and after the session cap that review only reports and ends the check")
    check("Listed, not fixed" not in out, "nothing set aside, nothing listed")

    open(e.repo + "/calc.js", "a").write("set aside\n")
    e.commit("set aside")
    e.flow("review", "--no-triage")
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_EDIT": "1", "FAKE_CONFIRM_NO_RAISE": "1"})
    check("Listed, not fixed" in out and "pass-1/" in out and "came back clean" not in out.split("Listed, not fixed")[-1]
          and not e.state("address-feature").get("fix_check"),
          "findings about the fixes without a raise_on_fix are listed at the end of the check and fix nothing")

    open(e.repo + "/calc.js", "a").write("pending\n")
    e.commit("pending")
    e.flow("review", "--no-triage")
    with machine_settings({"rework_alarm_rounds": 0}):
        out = e.flow("address", "--findings", env={"FAKE_ADDRESS_EDIT": "1", "FAKE_ADDRESS_PARTIAL": "check"}, expect=1)
    check("still need a decision" in out and e.state("address-feature").get("fix_check"),
          "a check stays pending only when its session stops before deciding everything")
    sessions = e.n("check-session")
    pending = glob.glob(e.work + "/fixes-feature-%s" % e.state("address-feature")["fix_check"]["commit"][:12])[0]
    notes = pending + "/check-notes.md"
    data = (json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1]) if os.path.exists(notes)
            else {"address": "findings", "decisions": []})
    current = [d["key"] for d in data["decisions"]]
    data["decisions"].append({"key": "OLD-1@abcdef", "decision": "skip", "note": "from an earlier pass"})
    open(notes, "w").write("# Check notes\n\n```json\n%s\n```\n" % json.dumps(data))
    out = e.flow("address", "--findings")
    check("not only this session's" in out and "picks it up" in out,
          "a check that carries an unfinished earlier one says why it covers more than this session")
    kept = [d["key"] for d in json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])["decisions"]]
    check("OLD-1@abcdef" in open(pending + "/check-notes.round1.md").read() and "OLD-1@abcdef" not in kept
          and set(current) <= set(kept),
          "a decision from an earlier pass of the check moves to an archive, and the current ones stay")

    check(e.n("check-session") == sessions + 1 and not e.state("address-feature").get("fix_check"),
          "the next run picks the pending check up from where it stopped and finishes it")

    open(e.repo + "/calc.js", "a").write("again\n")
    e.commit("again")
    e.flow("review", "--no-triage")
    for f in glob.glob(e.count + "/delta-*-prompt"):
        os.remove(f)
    sessions = e.n("check-session")
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_EDIT": "1", "FAKE_DELTA": "new",
                                                "FAKE_CONFIRM_FOLD": json.dumps({"ROB-1": {"origin": "pre_existing"}})},
                 expect=None)
    delta = open(e.count + "/delta-review-robustness-prompt").read() if os.path.exists(
        e.count + "/delta-review-robustness-prompt") else ""
    check("Scope: only the fixes of review-fix round 1" in delta,
          "after the check's fix round, its reviews look at only that round's edits")
    listings = [open(f).read() for f in glob.glob(e.work + "/fixes-feature-*/check-findings.md")]
    check("already on the base branch: ROB-1" in out
          and not any("fix stops halfway in round" in l for l in listings if "ROB-1" in l.split("```json")[-1]),
          "a finding confirmed as already on the base branch is a printed follow-up, not a decision for the user")

    print("== the fixes check: the rework alarm")
    open(e.repo + "/calc.js", "a").write("once more\n")
    e.commit("once more")
    e.flow("review", "--no-triage")
    sessions = e.n("check-session")
    out = e.flow("address", "--findings", env={"FAKE_ADDRESS_EDIT": "1"}, expect=None)
    newest = max(glob.glob(e.work + "/fixes-feature-*/state.json"), key=os.path.getmtime)
    chain = json.load(open(newest)).get("rework") or []
    session = open(e.count + "/check-session-last-prompt").read() if e.n("check-session") > sessions else ""
    check("Rework alarm:" in out and "Before going through the findings one by one" in session
          and "keep patching" in session and "review-simplicity.md" in session,
          "when the check keeps finding problems in the code the fixes just wrote, its session opens with that question")
    check(len(chain) >= 2 and [c["streak"] for c in chain] == list(range(1, len(chain) + 1))
          and len({c["key"] for c in chain}) == len(chain),
          "the chain counts each round once, across the check's loop and its session")
    check(all("gate" in json.load(open(f))["selected"] for f in glob.glob(e.work + "/fixes-feature-*/state.json")),
          "the gate reviews the fixes in a check too")


def suite_pass_test():
    print("== no stack: the test pass runs the project's own tests, in a copy outside the worktree")
    e = Env("suite")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/tests")
    open(e.repo + "/pyproject.toml", "w").write("[project]\nname = 'calc'\n\n[tool.pytest.ini_options]\n")
    open(e.repo + "/calc.py", "w").write("def average(xs):\n    return sum(xs) / len(xs)\n")
    open(e.repo + "/tests/test_calc.py", "w").write("from calc import average\n")
    open(e.repo + "/.gitignore", "w").write("build/\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.py", "a").write("# empty lists\n")
    e.commit("change")
    os.makedirs(e.repo + "/build")
    open(e.repo + "/build/junk.txt", "w").write("ignored\n")
    open(e.repo + "/helpers.py", "w").write("# new, not committed yet\n")
    out = e.flow("test")
    prompt = open(e.count + "/test-last-prompt").read() if e.n("test") else ""
    args = open(e.count + "/test-last-args").read() if e.n("test") else ""
    check(e.n("test") == 1 and "project's own tests (pytest)" in out and "NOT TESTED" not in out
          and "- No stack:" in prompt and "`pytest` (pyproject.toml)" in prompt and "Screenshots folder" not in prompt,
          "a repository with no stack but its own tests gets a test pass that runs them, not a skip")
    check("rule against suites on a PR does not apply" in prompt and "--no-chrome" in args
          and "test-browser-mcp.json" not in args,
          "on a PR under review the pass runs the suites CI also runs, with no browser")
    copied = open(e.count + "/test-suite-copy").read().split() if os.path.exists(e.count + "/test-suite-copy") else []
    task = e.work + "/review-feature"
    check({"calc.py", "tests/test_calc.py", "pyproject.toml", "helpers.py"} <= set(copied)
          and not [f for f in copied if f.startswith((".git/", "build/"))] and copied
          and os.path.isdir(task + "/suite-env/tools") and not os.path.exists(e.repo + "/suite-env"),
          "flow copies the worktree as it is, new files included and .git and ignored files left out, into the task folder")
    check(e.git("status", "--porcelain") == "?? helpers.py", "the worktree is left as it was")
    d = json.loads(e.flow("status", "--json"))
    results = {x["id"]: (x["result"], x.get("via")) for x in d["test"]["scenarios"]}
    check(results == {"T1": ("pass", "suite"), "T2": ("untestable", None), "X1": ("pass", "suite")}
          and not d["test"]["skipped"] and not [x for x in d.get("needs_you", []) if x["code"] == "no_stack"],
          "the results are test evidence per scenario plus the run itself, and a library gets no set-up-an-app stop")
    open(e.repo + "/calc.py", "a").write("# more\n")
    out = e.flow("test", env={"FAKE_HAS_APP": "1"})
    d = json.loads(e.flow("status", "--json"))
    stops = [x for x in d.get("needs_you", []) if x["code"] == "no_stack"]
    check(len(stops) == 1 and stops[0]["title"].startswith("Tested with the project's own tests")
          and stops[0]["action"] == "stack_init" and stops[0]["blocks"] is False,
          "a repository the pass says has an app keeps the stop to set it up, saying its tests ran")
    check(len([x for x in events(e, "review-feature") if x["type"] == "needs_you" and x.get("code") == "no_stack"]) == 1,
          "that stop is emitted once")


def rec_test():
    print("== a command-line test is recorded, not retyped: its recording is the evidence, with a before on the base")
    e = Env("rec")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/cli")
    open(e.repo + "/cli/shop.py", "w").write('print("Exported 3 orders")\n')
    open(e.repo + "/calc.js", "w").write("a\n")
    e.git("add", ".")
    e.commit("init")
    base = e.git("rev-parse", "HEAD")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/cli/shop.py", "w").write('import sys\nprint("Exported 3 orders, total 42.00")\n'
                                             'print("token=flow-test-not-a-real-token")\nsys.exit(4)\n')
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.flow("test", env={"FAKE_REC": "python3 cli/shop.py", "FAKE_REC_BASE": "1"})
    task = e.work + "/review-feature"
    runs = [json.loads(l) for l in open(e.count + "/rec-runs")] if os.path.exists(e.count + "/rec-runs") else []
    casts = sorted(os.listdir(task + "/test-casts")) if os.path.isdir(task + "/test-casts") else []
    check(casts == ["T2-run.base.cast", "T2-run.cast"] and [r["code"] for r in runs] == [4, 0]
          and "total 42.00" in runs[0]["out"] and "kept test-casts/T2-run.cast" in runs[0]["err"],
          "flow rec passes the output through, ends with the command's exit code and keeps both recordings (%r)"
          % [(r["code"], r["err"][-200:]) for r in runs])
    after = open(task + "/test-casts/T2-run.cast").read() if casts else ""
    before = open(task + "/test-casts/T2-run.base.cast").read() if casts else ""
    check("flow-test-not-a-real-token" not in after and "token=<hidden>" in after,
          "a credential the command printed is hidden in its recording")
    check('"base": "%s"' % base in before and "Exported 3 orders\\r\\n" in before and "total" not in before,
          "the before ran on the base commit, in the same folder of the repository")
    d = json.loads(e.flow("status", "--json"))
    t2 = next((s for s in d["test"]["scenarios"] if s["id"] == "T2"), {})
    ex = t2.get("exchanges") or []
    check(len(ex) == 1 and ex[0]["request"] == "python3 cli/shop.py" and "total 42.00" in ex[0]["response"]
          and ex[0]["status"] == 4 and ex[0]["cast"]["src"] == "test-casts/T2-run.cast"
          and ex[0]["cast"]["base"]["src"] == "test-casts/T2-run.base.cast"
          and "typed by hand" not in json.dumps(ex) and "REENACTMENT" not in json.dumps(ex),
          "the exchange is what the recording says, never the typed text, and one outside the card is left out (%r)" % ex)
    page = json.loads(e.flow("record", "--page", "--json"))
    obs = (page or {}).get("observations") or {}
    c1, c2 = obs.get("T2/c1") or {}, obs.get("T2/c2") or {}
    f = (c1.get("frames") or [{}])[0]
    check(f.get("kind") == "cast" and f.get("src") == "test-casts/T2-run.cast" and f.get("exit") == 4
          and (f.get("base") or {}).get("src") == "test-casts/T2-run.base.cast"
          and c1.get("base_cast") == "test-casts/T2-run.base.cast",
          "the page plays the recording with its before beside it, and the case says it has a base recording (%r)" % f)
    check(c2 and "elsewhere" not in json.dumps(page) and "typed by hand" not in json.dumps(page),
          "a case pointing at a recording outside the card never shows it, nor the typed text beside it")
    # Run again on the same base, the checkout is reused; then the card's cleanup removes it, from git's list too.
    checkouts = os.listdir(task + "/base-checkout") if os.path.isdir(task + "/base-checkout") else []
    out = subprocess.run([FLOW, "rec", "--base", "--as", "T2-again", "--", "python3", "shop.py"], cwd=e.repo + "/cli",
                         env=dict(e.env, FLOW_TASK_DIR=task), capture_output=True, text=True, stdin=subprocess.DEVNULL)
    check(out.returncode == 0 and "checked out" not in out.stderr and "Exported 3 orders" in out.stdout
          and sorted(os.listdir(task + "/base-checkout")) == checkouts and len([c for c in checkouts if c[0] != "."]) == 1,
          "a second recording on the base reuses its checkout, from a folder inside the repository (%s)" % out.stderr)
    out = subprocess.run([FLOW, "rec", "--as", "../escape", "--", "true"], cwd=e.repo, env=dict(e.env, FLOW_TASK_DIR=task),
                         capture_output=True, text=True, stdin=subprocess.DEVNULL)
    check(out.returncode != 0 and not os.path.exists(e.work + "/escape.cast"), "a recording's name never leaves the card")
    e.flow("delete", "review-feature", "--yes", "--force")
    check("base-checkout" not in e.git("worktree", "list") and not os.path.exists(task),
          "deleting the card removes its base checkout, from the repository's worktree list too")


def untestable_step_test():
    print("== a blocked test is never a dead end: a scenario a pass gave up on is your step, and you can mark it")
    e = Env("untestable-step")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")  # runs in a slot, so the test pass runs
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-90")
    e.flow("plan", "TEST-90", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    open(e.repo + "/calc.js", "a").write("v2 sign-up\n")
    gave_up = {"FAKE_T2": "untestable", "FAKE_T2_NOTE": "The v2 sign-up page redirects to v1 when signed out.",
               "FAKE_T2_FIELDS": json.dumps({"proves": ["A1"]})}
    out = e.flow("test", env=gave_up)
    prompt = open(e.count + "/test-last-prompt").read()
    check("mark it untestable" not in prompt and "the scenario is `needs-you`" in prompt,
          "the test pass is told a missing tool makes a scenario the person's step, never untestable")
    d = json.loads(e.flow("status", "--json"))
    stops = [x for x in d["needs_you"] if x["code"] == "test_needs_you"]
    t2 = {x["id"]: x for x in d["test"]["scenarios"]}.get("T2", {})
    check([x.get("scenarios") for x in stops] == [["T2"]] and t2.get("result") == "untestable" and t2.get("your_step")
          and "Waiting on you: T2" in out and "still waiting on you: T2" in out,
          "an untestable scenario that proves a behaviour is waiting on you, like a needs-you one")
    marked = json.loads(e.flow("test", "--mark", "T2", "pass", "--saw", "the v2 page signed me up", "--json")
                        .strip().splitlines()[-1]).get("marked") or {}
    d = json.loads(e.flow("status", "--json"))
    t2 = {x["id"]: x for x in d["test"]["scenarios"]}.get("T2", {})
    check(marked.get("result") == "pass" and marked.get("by") == "you" and marked.get("actual") == "the v2 page signed me up"
          and t2.get("result") == "pass" and t2.get("by") == "you" and not t2.get("your_step")
          and not [x for x in d["needs_you"] if x["code"] == "test_needs_you"],
          "flow test --mark takes it: the person's result is the evidence, and the stop clears")
    for name, env in (("by: you", dict(gave_up, FAKE_T2_FIELDS=json.dumps({"proves": ["A1"], "by": "you"}),
                                       FAKE_T2_NOTE="You said to skip it: it needs a real account.")),
                      ("a note saying so", dict(gave_up, FAKE_T2_NOTE="Skipped at your request: no phone here.")),
                      ("no behaviour", dict(gave_up, FAKE_T2_FIELDS="{}"))):
        open(e.repo + "/calc.js", "a").write("%s\n" % name)
        before = e.n("test")
        e.flow("test", env=env)
        d = json.loads(e.flow("status", "--json"))
        refused = e.flow("test", "--mark", "T2", "pass", expect=1)
        check(e.n("test") == before + 1 and d["test"]["status"] == "done"
              and {x["id"]: x["result"] for x in d["test"]["scenarios"]}.get("T2") == "untestable"
              and not [x for x in d["needs_you"] if x["code"] == "test_needs_you"]
              and "isn't waiting on a step from you: it couldn't be tested" in refused
              and (name == "no behaviour") != ("you said to skip it" in refused),
              "an untestable scenario %s raises nothing and can't be marked" % (
                  "proving no behaviour" if name == "no behaviour" else "you skipped (%s)" % name))
    # Flow tried every way round and so did the person: they say it can't be proven right now, and it is not asked again.
    open(e.repo + "/calc.js", "a").write("cannot prove\n")
    e.flow("test", env=gave_up)
    check(any(x["code"] == "test_needs_you" for x in json.loads(e.flow("status", "--json"))["needs_you"]),
          "a new pass gives up on T2 again, and it waits on you")
    marked = json.loads(e.flow("test", "--mark", "T2", "skip", "--saw", "the page is not reachable until launch", "--json")
                        .strip().splitlines()[-1]).get("marked") or {}
    d = json.loads(e.flow("status", "--json"))
    t2 = {x["id"]: x for x in d["test"]["scenarios"]}.get("T2", {})
    check(marked.get("result") == "untestable" and marked.get("by") == "you"
          and marked.get("note") == "You said this can't be proven right now: the page is not reachable until launch"
          and t2.get("result") == "untestable" and not t2.get("your_step")
          and not [x for x in d["needs_you"] if x["code"] == "test_needs_you"]
          and "isn't waiting on a step from you" in e.flow("test", "--mark", "T2", "pass", expect=1),
          "--mark skip leaves it untested as yours, with your reason; the stop clears and it is not asked again")


def show_test():
    print("== show it working: a review's behaviours shown in its app, with a test Flow writes for each one")
    e = Env("show")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.flow("review", "--no-triage")
    task = e.work + "/review-feature"
    ev = {x["id"]: x for x in json.loads(e.flow("status", "--json"))["record"]["evidence"]}
    check(ev["codex:flows"]["proves"] == ["J1"] and not [x for x in ev.values() if "J1" in x["proves"] and x["kind"] == "test"],
          "J1 is only checked in the code: no test shows it")
    drafts, plans, tests = e.n("draft-scenario"), e.n("show-plan"), e.n("test")
    out = e.flow("test", "--show", "J1,S1")
    given = json.load(open(e.count + "/show-plan-given.json"))
    prompt = open(e.count + "/test-last-prompt").read()
    check(e.n("show-plan") == plans + 1 and e.n("draft-scenario") == drafts and given["asks_for"] == "show"
          and [r["id"] for r in given["rows"]] == ["J1"]
          and given["rows"][0]["statement"].startswith("An empty list averages to 0")
          and [x["id"] for x in given["tests"]] == ["T1", "T2"] and "H1" in out,
          "flow test --show has one pass write a test for the behaviour that has none in the app, from what it says, "
          "seeing every test the card has")
    check(e.n("test") == tests + 1 and "- Only these scenarios: H1, T1." in prompt and '"id": "H1"' in prompt
          and "Running app: browser http://slot1.localhost" in prompt and "Videos folder" in prompt,
          "then one pass in the review's app runs it with the test S1 already has, recording them")
    d = json.loads(e.flow("status", "--json"))
    added = d["test"]["added"]["scenarios"]
    ev = {x["id"]: x for x in d["record"]["evidence"]}
    check([(x["id"], x["status"], x["proves"][:1], x["via"]) for x in added] == [("H1", "kept", ["J1"], "ui")]
          and ev.get("test:H1", {}).get("proves", [])[:1] == ["J1"] and ev["test:H1"]["result"] == "holds"
          and d["test"]["running"] is None and "show" not in json.load(open(task + "/state.json"))["stages"]["test"],
          "the test is kept on the card, its result is J1's evidence, and nothing says it is still showing")
    e.flow("test", "--show", "J1")
    check(e.n("show-plan") == plans + 1 and "- Only these scenarios: H1." in open(e.count + "/test-last-prompt").read(),
          "showing it again reruns the test it now has, without writing another")
    r = e.flow("test", "--show", "Z9", expect=1)
    check("--show takes the ids of the card's behaviours; not Z9" in r and e.n("test") == tests + 2,
          "an id that is not one of the card's behaviours is refused before anything runs")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test")
    check(api.action_args("test", {"show": ["J1", "FS10"]}) == ["--show", "J1,FS10"], "the app asks for it with `show`")
    codes = []
    for bad in ([], ["J1;rm"], "J1", [3]):
        try:
            api.action_args("test", {"show": bad})
        except flowapi.ApiError as err:
            codes.append(err.code)
    check(codes == [400] * 4, "anything but a list of behaviour ids is a 400")
    os.remove(e.repo + "/docker-compose.dev.yml")
    r = e.flow("test", "--show", "C1", expect=1)
    check("cannot show C1 working: neither this worktree nor a linked one has a stack" in r
          and e.n("show-plan") == plans + 1 and e.n("draft-scenario") == drafts,
          "with no app to run, it says so before writing anything")


def show_plan_test():
    print("== show it working: one pass plans a run's tests, reusing what ran, reading what is text, never repeating")
    def read_only(d):
        # The behaviours whose only proof is a reading of the code (the app's shared/showit.ts proofKind 'code'): only
        # built, as nothing seen running shows them (lib/flowrecord.py evidence_state).
        ev = {x["id"]: x for x in d["record"]["evidence"]}
        return [b["id"] for b in d["record"]["behaviours"] if b.get("status") in ("proven", "built")
                and not b.get("shows")
                and not b.get("context") and b.get("origin") != "threatened" and b.get("evidence")
                and not any(ev[i]["kind"] in ("test", "observation", "read") and ev[i].get("fresh") is not False
                            and ev[i].get("result") == "holds" for i in b["evidence"] if i in ev)]

    def reviewed(name):
        # A review card whose app runs: J1, C1 and FC1 ("Average: 0") are only read in the code; T1 ran in the app.
        e = Env(name)
        e.env["FAKE_PR_BRANCH"] = "feature"
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("a\nb\n")
        e.git("add", ".")
        e.commit("init")
        e.git("checkout", "-qb", "feature")
        open(e.repo + "/calc.js", "w").write("a\nB\n")
        os.makedirs(e.repo + "/docs")
        open(e.repo + "/docs/average.md", "w").write("# Averages\n\nWith no numbers the page shows\nAverage:   0.\n")
        e.git("add", ".")
        e.commit("change")
        open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
        e.flow("review", "--no-triage")
        return e

    def plan(*entries):
        return {"FAKE_SHOW_PLAN": json.dumps({"plan": list(entries)})}

    def new(rows, name):
        return {"how": "new", "rows": rows, "scenario": {"name": name, "via": "ui", "steps": ["Open the average page"],
                                                         "checks": [{"what": name}], "proves": rows}}

    e = reviewed("showplan")
    task = e.work + "/review-feature"
    d = json.loads(e.flow("status", "--json"))
    check(read_only(d) == ["J1", "C1", "FC1"], "J1, C1 and the words on the page are only read in the code")
    tests = e.n("test")
    out = e.flow("test", "--show", "J1,FC1,C1", env=plan(
        {"how": "use", "rows": ["J1"], "scenario": "T1"},
        {"how": "read", "rows": ["FC1"], "file": "docs/average.md:4", "quote": "Average: 0."},
        {"how": "skip", "rows": ["C1"], "why": "the command's output format"},
        new(["J1"], "An empty list shows 0"), new(["J1", "Z9"], "The average again")))
    given = json.load(open(e.count + "/show-plan-given.json"))
    d = json.loads(e.flow("status", "--json"))
    ev = {x["id"]: x for x in d["record"]["evidence"]}
    check(e.n("show-plan") == 1 and e.n("draft-scenario") == 0 and [r["id"] for r in given["rows"]] == ["J1", "FC1", "C1"]
          and {x["id"] for x in given["tests"]} == {"T1", "T2"},
          "one pass plans every row of the run at once, against every test the card has")
    check("J1" in ev["test:T1"]["proves"] and not d["test"]["added"]["scenarios"] and e.n("test") == tests
          and "already shown by T1" in out and "Nothing to run" in out,
          "a test that already showed J1 on this code is linked to it and counts as its proof: nothing new, nothing rerun, "
          "and the drafts that repeat it are dropped")
    read = [x for x in ev.values() if x["kind"] == "read"]
    check(len(read) == 1 and read[0]["proves"] == ["FC1"] and read[0]["fresh"] and read[0]["result"] == "holds"
          and read[0]["file"] == "docs/average.md" and "docs/average.md says" in read[0]["observed"]
          and "read in docs/average.md" in out,
          "the words of a docs page are proven by Flow reading them there, not by an app test")
    check(read_only(d) == ["C1"] and "C1: not about the running app" in out,
          "neither is shown again by itself; a row not about the running app gets no app test")
    plans = e.n("show-plan")
    e.flow("test", "--show", "J1,FC1,C1")
    check(e.n("show-plan") == plans and e.n("test") == tests + 1
          and "- Only these scenarios: T1." in open(e.count + "/test-last-prompt").read()
          and len([x for x in json.loads(e.flow("status", "--json"))["record"]["evidence"] if x["kind"] == "read"]) == 1,
          "asked again: J1 reruns its test, and the reading and the skip are remembered, with no new pass")

    e = reviewed("showplan2")
    out = e.flow("test", "--show", "J1", env={"FAKE_SHOW_PLAN": "fail"})
    check(e.n("show-plan") == 1 and e.n("draft-scenario") == 1 and "H1" in out
          and "could not plan the tests in one pass" in out,
          "when the planning pass gives no answer, Flow writes the test as it did before")
    tests = e.n("test")
    out = e.flow("test", "--show", "FC1,C1", env=plan(
        {"how": "check", "rows": ["FC1"], "scenario": "T1", "what": "The page says Average: 0"},
        new(["C1"], "The command prints 0 for no numbers"), new(["C1"], "The command again"),
        {"how": "use", "rows": ["FC1"], "scenario": "T2"}))
    d = json.loads(e.flow("status", "--json"))
    ev = {x["id"]: x for x in d["record"]["evidence"]}
    added = d["test"]["added"]
    check([(c["of"], c["what"], c["status"]) for c in added["checks"]] == [("T1", "The page says Average: 0", "kept")]
          and [(s["id"], s["proves"][:1]) for s in added["scenarios"]] == [("H1", ["J1"]), ("H2", ["C1"])]
          and e.n("test") == tests + 1 and "- Only these scenarios: T1, H2." in open(e.count + "/test-last-prompt").read(),
          "a row an existing test reaches takes one more check on it; the rest get one new test, never two for one row")
    check("FC1" in ev["test:T1"]["proves"] and "C1" in ev["test:H2"]["proves"],
          "once the test ran with that check, it proves the row")
    e = reviewed("showplan3")
    out = e.flow("test", "--show", "J1,FC1", env=plan(
        {"how": "read", "rows": ["FC1"], "file": "docs/average.md", "quote": "Average: 7"},
        {"how": "use", "rows": ["J1"], "scenario": "T2"}, {"how": "read", "rows": ["J1"], "file": "../x", "quote": "abcd"}))
    d = json.loads(e.flow("status", "--json"))
    check(e.n("draft-scenario") == 2 and not [x for x in d["record"]["evidence"] if x["kind"] == "read"]
          and "the words are not in docs/average.md" in out,
          "words that are not in the file, and a test that never ran in the app, get a test written instead")


def show_stop_test():
    print("== Show it working, started for a follow-up card, runs as the PR's; Stop ends it, the agent too, with its exit"
          " event; its containers go; its tests are Flow's")
    e = Env("autoshow")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.flow("review", "--no-triage")
    main = "review-feature"
    # The author pushed after the review: a follow-up card for the new commits shares the PR's worktree and slot.
    since = "review-feature-since-" + e.git("rev-parse", "HEAD")
    os.makedirs(os.path.join(e.work, since))
    st = e.state(main)
    json.dump(dict(st, review=dict(st.get("review") or {}, since=e.git("rev-parse", "HEAD"))),
              open(os.path.join(e.work, since, "state.json"), "w"))
    # Docker stands in: it lists one container the pass started itself and one that is not its own.
    docker_dir = os.path.join(TMP, "autoshow-docker")
    os.makedirs(docker_dir)
    open(os.path.join(docker_dir, "docker"), "w").write(
        "#!/bin/sh\necho \"$@\" >> %s/calls\nif [ \"$1\" = ps ]; then printf 'flow-test-review-feature-mail\\n"
        "agent-x\\n'; fi\n" % docker_dir)
    os.chmod(os.path.join(docker_dir, "docker"), 0o755)
    held = os.path.join(TMP, "autoshow-never")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env=dict(e.env, PATH=docker_dir + ":" + e.env["PATH"], FAKE_SLOW="test", FAKE_SLOW_UNTIL=held,
                               FAKE_SLOW_SECS="120"))
    tests = e.n("test")
    started = api.start(since, "test", ["--show", "J1"])
    deadline = time.time() + 120
    while time.time() < deadline and e.n("test") == tests:
        time.sleep(0.2)
    holders = api.lock_holders(flowapi.Path(e.work) / main)
    check(e.n("test") == tests + 1 and [h["pid"] for h in holders] == [started["pid"]]
          and not api.lock_holders(flowapi.Path(e.work) / since)
          and os.path.realpath(started["log"]).startswith(os.path.realpath(os.path.join(e.work, main)) + "/"),
          "started for the follow-up card, `flow test --show` runs as the PR's review: its lock and log are there")
    seen = len(events(e, main))
    r = api.stop(since)
    time.sleep(1)
    left = [row for row in subprocess.run(["ps", "-ax", "-ww", "-E", "-o", "pid=,command="], capture_output=True,
                                          text=True).stdout.splitlines() if "FAKE_COUNTER_DIR=%s " % e.count in row
            or row.endswith("FAKE_COUNTER_DIR=%s" % e.count)]
    after = events(e, main)[seen:]
    exits = [x for x in after if x["type"] == "command" and x["status"] == "exit"]
    check(r["result"] == "stopped" and exits and exits[-1]["command"] == "test" and exits[-1]["code"] == 130
          and not [x for x in events(e, since) if x["type"] == "command"],
          "Stop on the follow-up card stops it, and its exit event is in the PR's review's events (%r)" % exits)
    check(not left, "its agent stopped with it, not left running with nobody waiting (%d left)" % len(left))
    calls = open(os.path.join(docker_dir, "calls")).read() if os.path.exists(os.path.join(docker_dir, "calls")) else ""
    check("rm -f flow-test-review-feature-mail" in calls and "agent-x" not in calls.replace("ps", ""),
          "the containers the pass started itself are removed as it stops, and only those")
    # Flow's own test of a row is Flow's, not the person's; theirs stay theirs.
    open(held, "w").write("")
    e.flow("test", "--show", "J1")
    prompt = open(e.count + "/test-last-prompt").read()
    check("named flow-test-review-feature-<what it is>" in prompt and "Flow started this run by itself" not in prompt,
          "the pass names what it starts; only the person starts it, so it may use their slot")
    e.flow("test", "--add", "a name with an emoji should be accepted")
    d = json.loads(e.flow("status", "--json"))
    by = {x["id"]: x.get("added_by") for x in d["test"]["added"]["scenarios"]}
    rows = {x["id"]: x.get("added_by") for x in d["test"]["scenarios"]}
    flows = [i for i, who in by.items() if who == "flow"]
    check(flows and all(rows.get(i) in (None, "flow") for i in flows) and "you" in by.values(),
          "a test Flow wrote to show a row is marked Flow's; one the person asked for, theirs (%r)" % by)


def retest_scope_test():
    print("== a pass after new commits reruns only the scenarios they could affect, unless the change is broad")
    e = Env("scope")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/docs")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    open(e.repo + "/docs/guide.md", "w").write("How to average.\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("test")
    st = e.state("review-feature")["stages"]["test"]
    first = e.git("rev-parse", "HEAD")
    check(set(st.get("scenario_code") or {}) == {"T1", "T2"} and st["code"]["head"] == first and st["code"]["tree"],
          "a pass records the commit and the tree each scenario ran on, for the next pass to diff against")

    # The author pushes one small commit: the next pass Flow starts reruns what it could affect and keeps the rest.
    open(e.repo + "/calc.js", "a").write("c\n")
    open(e.repo + "/docs/guide.md", "a").write("Now with c.\n")
    e.commit("author's fix")
    out = e.flow("review", "--no-triage", "--no-doc", env={"FAKE_RERUN": "T2"})
    prompt = open(e.count + "/test-last-prompt").read()
    check(e.n("test") == 2 and "- Only what the changes could affect" in prompt and "`calc.js`, `docs/guide.md`" in prompt
          and "Every scenario: T1, T2." in prompt and "commit %s" % first[:12] in prompt
          and "- Rerunning: <ids>" in prompt and "only the scenarios the 2 changed files could affect" in out,
          "after new commits, the review's pass is told the files changed since the last pass and to rerun only what "
          "they could affect, writing its choice in the progress file")
    check("Rerun these whatever you judge" not in prompt, "with nothing failed or new, no scenario must rerun")
    d = json.loads(e.flow("status", "--json"))
    rows = {x["id"]: x for x in d["test"]["scenarios"]}
    check(d["test"]["status"] == "done" and rows["T2"]["fresh"] is True and rows["T1"]["fresh"] is True
          and rows["T1"].get("older") is True and "older" not in rows["T2"]
          and rows["T1"].get("kept") == {"why": "the changed file is not on its path", "commit": first[:12]}
          and "kept" not in rows["T2"] and rows["T1"]["result"] == "pass",
          "the kept result stands and counts as current (the changes do not reach it), from older code, with why and "
          "the commit it ran on; the rerun one is fresh (%r)" % rows.get("T1"))
    report = open(task + "/test-report.md").read()
    data = json.loads(report.rsplit("```json\n", 1)[1].split("\n```")[0])
    check("Retest of what the changes since %s could affect: T2" % first[:12] in report and "### Not rerun" in report
          and "- T1: the changed file is not on its path" in report and [s["id"] for s in data["scenarios"]] == ["T1", "T2"]
          and data.get("kept") == [{"id": "T1", "why": "the changed file is not on its path"}],
          "the report keeps every scenario, says which were not rerun and why, and its JSON block lists them")
    ended = [x for x in events(e, "review-feature") if x["type"] == "stage" and x.get("stage") == "test"
             and x.get("status") == "done"]
    check(ended and ended[-1].get("tested", {}).get("cases") == 1 and ended[-1]["tested"].get("again") is True
          and ended[-1]["tested"].get("kept") == 1, "Activity's line counts what ran and how many were kept")
    shown = [x for x in events(e, "review-feature") if x["type"] == "progress" and x.get("phase") == "test"
             and (x.get("detail") or {}).get("retest")]
    check(shown and shown[-1]["detail"]["retest"] == {"of": 2, "rerun": 1}
          and [i["id"] for i in shown[-1]["detail"]["items"]] == ["T2"] and shown[-1]["count"] == {
              "done": 1, "of": 1, "unit": "scenarios"},
          "the card's progress says how many of all the scenarios it reruns, which, and how far it is (%r)"
          % (shown[-1] if shown else None))
    e.flow("review", "--no-triage", "--no-doc")
    check(e.n("test") == 2, "a pass that chose what to rerun is current: the next review does not test again")

    # A reason given only in the progress file still reaches the report.
    open(e.repo + "/calc.js", "a").write("d\n")
    e.commit("another fix")
    e.flow("review", "--no-triage", "--no-doc", env={"FAKE_RERUN": "T1", "FAKE_KEPT_UNSAID": "T2"})
    d = json.loads(e.flow("status", "--json"))
    rows = {x["id"]: x for x in d["test"]["scenarios"]}
    check(rows["T2"].get("kept", {}).get("why") == "the changed file is not on its path" and rows["T1"]["fresh"] is True
          and "kept" not in rows["T1"], "a kept scenario's reason is read from the progress file when the report leaves it out")

    # A failing scenario reruns whatever the pass judges.
    open(e.repo + "/calc.js", "a").write("e\n")
    e.commit("fail")
    e.flow("review", "--no-triage", "--no-doc", env={"FAKE_T2": "fail"})
    open(e.repo + "/calc.js", "a").write("f\n")
    e.commit("fix the failure")
    e.flow("review", "--no-triage", "--no-doc", env={"FAKE_RERUN": "T2"})
    check("Rerun these whatever you judge, as they failed, have no result yet, or have a check the person added "
          "since: T2." in open(e.count + "/test-last-prompt").read(), "a scenario that failed must rerun")

    # Broad changes run every scenario again, saying why.
    open(e.repo + "/package.json", "w").write("{\"name\": \"shop\"}\n")
    e.git("add", ".")
    e.commit("add a dependency")
    out = e.flow("review", "--no-triage", "--no-doc")
    prompt = open(e.count + "/test-last-prompt").read()
    d = json.loads(e.flow("status", "--json"))
    check("- Every scenario again" in prompt and "dependencies changed (package.json)" in prompt
          and "- Only what the changes could affect" not in prompt and "every scenario, as dependencies changed" in out
          and all(x["fresh"] and "kept" not in x for x in d["test"]["scenarios"]),
          "a dependency change reruns every scenario, says why, and keeps nothing from earlier")
    e.git("checkout", "-q", "main")
    open(e.repo + "/docs/main.md", "w").write("From main.\n")
    e.git("add", "docs/main.md")
    e.commit("main moves")
    e.git("checkout", "-q", "feature")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main")
    open(e.repo + "/calc.js", "a").write("after the merge\n")
    e.commit("fix after the merge")
    e.flow("review", "--no-triage", "--no-doc")
    check("a merge came into the branch since the last pass" in open(e.count + "/test-last-prompt").read(),
          "a merge from the base branch reruns every scenario")

    # The person's own `flow test` runs every scenario.
    open(e.repo + "/calc.js", "a").write("g\n")
    e.commit("one more")
    e.flow("test")
    prompt = open(e.count + "/test-last-prompt").read()
    check("- Only what the changes could affect" not in prompt and "- Every scenario again" not in prompt
          and "run every scenario again" in prompt, "the person's own flow test reruns every scenario, as before")


def e2e_test():
    print("== end-to-end test pass: once, at the end, and on demand")
    e = Env("e2e")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    out = e.flow("test", env={"FAKE_T2": "fail"})
    prompt = open(e.count + "/test-last-prompt").read()
    check(e.n("test") == 1 and "- Mode: test" in prompt and "pr-context.md" in prompt
          and "Running app: browser http://slot1.localhost:8201" in prompt and "TEST-2" in out and "empty fails" in out,
          "flow test runs Claude's end-to-end pass on a branch with no flow task, and lists what failed")
    check("No impact review" in prompt, "without a review, the pass works out what the change can reach itself")
    args = open(e.count + "/test-last-args").read()
    check("test-browser-mcp.json" in args and "--no-chrome" in args and "--chrome " not in args
          and "the Playwright MCP" in prompt and "test-login" in prompt and "slot1/overlay-0-flags.ts" in prompt,
          "the pass drives the Playwright MCP, with the slot's test login and the stack's agent notes")
    page = e.work + "/review-feature/test-report.html"
    html = open(page).read() if os.path.exists(page) else ""
    data = json.loads(re.search(r'id="report-data">(.*?)</script>', html, re.S).group(1)) if html else {}
    shots = {s["id"]: s["screenshots"] for s in data.get("scenarios", [])}
    check("Report: %s" % page in out and shots.get("T1") == ["test-shots/T1-1-end.png"] and "Screenshots folder:" in prompt,
          "the pass ends with test-report.html, listing each scenario's screenshots and dropping ones never taken")
    videos = {s["id"]: s.get("video") for s in data.get("scenarios", [])}
    check("Videos folder:" in prompt and videos.get("T1") == "test-videos/T1.webm" and videos.get("T2") is None,
          "a scenario's recording is attached to it, kept as recorded when it cannot be cut")
    out = e.flow("review", "--no-triage")
    findings = open(e.work + "/review-feature/findings.md").read()
    check(e.n("test") == 1 and "TEST-2 (high): T2 empty fails end to end" in findings and "returned NaN" in findings,
          "flow review reuses a current pass, and its failing scenarios are findings")
    page = open(e.work + "/review-feature/walkthrough.html").read()
    data = json.loads(re.search(r'id="doc-data">(.*?)</script>', page, re.S).group(1))
    check(e.n("doc-illustrate") == 1
          and "Chapter G1 explains `calc.js:1`.\n\n![What to notice.](test-shots/T1-1-end.png)" in data["chapters"][0]["md"]
          and "escape" not in data["chapters"][0]["md"] and data["tests"][0]["screenshots"] == ["test-shots/T1-1-end.png"],
          "once the parts are written, one agent places the test pass's screenshots in them, and the test table keeps only shots taken")
    check(data["tests"][0].get("video") == "test-videos/T1.webm", "the walkthrough gets the test pass's videos")
    e.flow("doc")
    check(e.n("doc-illustrate") == 1, "flow doc keeps the placements while the parts and screenshots are unchanged")
    open(e.repo + "/calc.js", "a").write("c\n")
    e.flow("review", "--no-triage")
    check(e.n("test") == 2 and os.path.getmtime(e.count + "/test") >= os.path.getmtime(e.count + "/review-bugs")
          and "TEST-2" not in open(e.work + "/review-feature/findings.md").read(),
          "after a code change, flow review tests again once the reviews are done")
    check("Impact review of the current code" in open(e.count + "/test-last-prompt").read(),
          "the pass after a review covers the impact review's regression list")
    open(e.repo + "/calc.js", "a").write("e\n")
    e.flow("test")
    check("Impact review from an earlier version" in open(e.count + "/test-last-prompt").read(),
          "flow test after a code change uses the earlier impact review as a starting point")
    open(e.repo + "/calc.js", "a").write("d\n")
    e.flow("review", "--no-triage", "--no-test")
    e.flow("review", "--no-triage", "--light")
    check(e.n("test") == 3, "--no-test and --light skip the pass")
    open(e.repo + "/calc.js", "a").write("f0\n")
    with machine_settings({"test_interactive": False}):
        out = run_in_terminal([FLOW, "review", "--no-triage", "--no-doc"], e, answer_after=b"\0never", answer=b"",
                              env={"FAKE_T2": "needs-you"})
    check(e.n("test-handoff") == 0 and "Run `flow test` when you're ready" in out,
          "flow review in a terminal runs the pass unattended and leaves a step only you can do for `flow test`")
    open(e.repo + "/calc.js", "a").write("f\n")
    out = e.flow("test", env={"FAKE_T2": "needs-you"})
    check("Waiting on you: T2" in out and e.n("test-handoff") == 0,
          "without a terminal, a step only you can do is left waiting instead of skipped")
    steps = (status_json(e).get("test") or {}).get("steps")
    check(isinstance(steps, list) and [g["scenarios"] for g in steps] == [["T2"]],
          "status folds the steps waiting on you by what blocks them, one ask per blocker (%r)" % steps)
    before = e.n("test")
    out = run_in_terminal([FLOW, "test"], e, answer_after=b"\0never", answer=b"")
    args = open(e.count + "/test-handoff-args").read() if os.path.exists(e.count + "/test-handoff-args") else ""
    check(e.n("test") == before and e.n("test-handoff") == 1 and "test-browser-mcp.json" in args and "--resume" in args
          and "nothing failing" in out and "still waiting" not in out,
          "flow test in a terminal resumes the test session so Claude asks you for the step, then finishes it")
    open(e.repo + "/calc.js", "a").write("g\n")
    out = e.flow("test", env={"FAKE_TEST_STOP": "1"}, expect=1)
    check("stopped before writing test-report.md" in out and "continue where it stopped" in out,
          "a pass that stops before its report says how to continue")
    e.flow("test")
    prompt = open(e.count + "/test-last-prompt").read()
    task = e.work + "/review-feature"
    check("stopped partway" in prompt and os.path.exists(task + "/test-shots/T1-0-setup.png")
          and "flow-test-fixture" in open(task + "/test-progress.md").read(),
          "the next flow test continues the stopped pass on the same code, keeping its setup and screenshots")
    e.flow("test")
    prompt = open(e.count + "/test-last-prompt").read()
    check("earlier finished pass" in prompt and not os.path.exists(task + "/test-shots/T1-0-setup.png"),
          "after a finished pass, flow test runs every scenario again but still reuses the recorded setup")
    out = e.flow("test", env={"FAKE_SLOT_NO_IMAGE": "1"})
    check("images are missing; building them" in out and os.path.exists(e.count + "/slot-built")
          and "NOT TESTED end to end" not in out,
          "when the slot's images are missing, flow builds them and runs the pass instead of skipping it")
    check("never copy an earlier pass's into this pass's folders" in open(e.count + "/test-last-prompt").read(),
          "a pass on the same code takes its screenshots and videos anew rather than copying an earlier pass's")
    out = e.flow("test", env={"FAKE_SLOT_DEAD": "1"})
    check("does not answer; restarting it" in out and open(e.count + "/slot-revived").read() == "up --keep-data"
          and "NOT TESTED end to end" not in out and e.n("test") == 10,
          "a running slot whose app does not answer is restarted, keeping its data, before the pass runs")
    out = e.flow("test", env={"FAKE_SLOT_BUSY": "1"})
    report = open(task + "/test-report.md").read()
    check(e.n("test") == 10 and "NOT TESTED end to end" in out and '"result": "untestable"' in report
          and '"result": "pass"' not in report and os.path.exists(task + "/test-report.html"),
          "without a free slot, the pass is skipped, and its report marks every scenario untestable instead of "
          "keeping an older pass's results")

    b = Env("e2e-build")
    b.env["FAKE_AUTOFIX"] = "none"
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", "calc.js")
    b.commit("init")
    b.git("checkout", "-qb", "TEST-1")
    open(b.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    b.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes"})
    b.flow("approve")
    out = b.flow("run", env={"FAKE_GATE_FAILS": "1", "FAKE_T2": "fail"})
    implement = open(b.count + "/implement-last-prompt").read()
    prompt = open(b.count + "/test-last-prompt").read()
    check(b.n("implement") == 2 and b.n("test") == 1 and "test-report" not in implement and "plan.md" in prompt
          and "TEST-2" in open(b.work + "/TEST-1/findings.md").read(),
          "flow run implements with quick checks only and tests end to end once, after the gate and the reviews")
    check("Never change the worktree to get tooling: no `npm install`" in prompt and re.search(r"-slot\d+ exec <service>", prompt),
          "the test pass gets its tools from the slot's own environment, never by installing into the worktree")
    check("walk" in b.flow("status"), "a failing scenario goes to the walk instead of stopping the run")

    # The app does not start (a broken profile, every slot taken): the card stops on it instead of ending ready.
    ready_events = lambda: [x for x in events(b, "TEST-1") if x["type"] == "ready" and x.get("code") == "ready_to_test"]
    out = b.flow("test", env={"FAKE_SLOT_BUSY": "1"})
    d = json.loads(b.flow("status", "--json"))
    stop = [x for x in d["needs_you"] if x["code"] == "app_not_started"]
    check("NOT TESTED end to end" in out and stop and stop[0]["title"] == "It didn't start"
          and stop[0]["action"] == "test" and stop[0]["action_label"] == "Retry" and stop[0]["blocks"] is True
          and stop[0]["detail"] and d["phase"] == "needs_you"
          and [x for x in events(b, "TEST-1") if x["type"] == "needs_you" and x.get("code") == "app_not_started"],
          "a test pass whose app does not start leaves a Retry stop that holds the card in needs_you")
    before = len(ready_events())
    out = b.flow("run", expect=1)
    check(len(ready_events()) == before and "the app didn't start" in out,
          "flow run does not end ready when the app did not start")
    b.flow("test")
    d = json.loads(b.flow("status", "--json"))
    check(not [x for x in d["needs_you"] if x["code"] == "app_not_started"],
          "Retry (flow test) with the app starting clears the stop")

    # The backend stops on a package the branch adds, even after flow stack built its image again: the stop names
    # it, and the step's progress says it stopped the moment the stop is emitted.
    since = len(events(b, "TEST-1"))
    b.flow("test", env={"FAKE_SLOT_MISSING": "1"})
    d = json.loads(b.flow("status", "--json"))
    stop = [x for x in d["needs_you"] if x["code"] == "app_not_started"]
    check(stop and stop[0].get("cause") == "backend can't find @acme/widgets, even after a rebuild"
          and stop[0]["detail"].endswith("Its log says: Error: Cannot find module '@acme/widgets'"),
          "a slot that never got ready because of a missing module names it in the stop, from the log, not only "
          "where to read the logs (%s)" % (stop[0] if stop else None))
    new = events(b, "TEST-1")[since:]
    at = lambda pred: next((i for i, x in enumerate(new) if pred(x)), None)
    said = at(lambda x: x["type"] == "needs_you" and x.get("code") == "app_not_started")
    ended = at(lambda x: x["type"] == "progress" and x.get("state") == "failed")
    exited = at(lambda x: x["type"] == "command" and x.get("status") == "exit")
    progress = json.load(open(os.path.join(b.work, "TEST-1", "progress.json")))
    check(None not in (said, ended, exited) and said < ended < exited and progress["state"] == "failed"
          and d["working"]["state"] == "failed",
          "the test step's progress ends failed as its stop is emitted, before the command exits, and stays so")
    # A command that goes on after its step stopped (a run writing the walkthrough): the card shows the stop, not
    # "running", while the command still holds the card.
    holder = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        lock = os.path.join(b.work, "TEST-1", ".lock")
        open(lock, "w").write("%d run" % holder.pid)
        progress.update(command="run", pid=holder.pid)
        open(os.path.join(b.work, "TEST-1", "progress.json"), "w").write(json.dumps(progress))
        d = json.loads(b.flow("status", "--json"))
        check(d["next"]["state"] == "needs_you",
              "while the command still runs after its step stopped on the person, the card waits on them (%s)"
              % d["next"].get("state"))
        progress["state"] = "running"
        open(os.path.join(b.work, "TEST-1", "progress.json"), "w").write(json.dumps(progress))
        d = json.loads(b.flow("status", "--json"))
        check(d["next"]["state"] == "running", "a step still running is running, whatever stop is left from before")
    finally:
        holder.kill()
        holder.wait()
        if os.path.exists(lock):
            os.unlink(lock)
    # In a run, the walkthrough still being written goes on under its own lock, so Retry can take the card meanwhile.
    for kept in ("walk-outline", "doc-chapters"):
        shutil.rmtree(os.path.join(b.work, "TEST-1", kept), ignore_errors=True)
    run = subprocess.Popen([FLOW, "run", "--from", "reviews"], cwd=b.repo, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, text=True,
                           env=dict(b.env, FAKE_SLOT_MISSING="1", FLOW_RUN_DOC="1", FAKE_SLEEP="2"))
    seen, deadline = None, time.time() + 120
    try:
        while run.poll() is None and time.time() < deadline and not seen:
            held = locks_held(os.path.join(b.work, "TEST-1"))
            if ".lock-doc" in held and ".lock" not in held:
                d = json.loads(b.flow("status", "--json"))
                seen = ([held[".lock-doc"]], d["next"].get("state"), d["phase"],
                        [x["code"] for x in d["needs_you"] if x.get("blocks") is not False])
            time.sleep(0.1)
        out = run.communicate(timeout=180)[0]
    finally:
        if run.poll() is None:
            run.kill()
            run.wait()
    check(seen and seen[0] == ["doc"] and seen[1] == "needs_you" and seen[2] == "needs_you"
          and "app_not_started" in seen[3] and run.returncode == 1 and "the app didn't start" in out,
          "a run whose app didn't start writes the rest of the walkthrough under the walkthrough's own lock, the card "
          "waiting on the person meanwhile (%s)" % (seen if seen else out[-2000:],))
    b.flow("test")

    # A test pass that starts while the card's stack setup is still running (it writes the repository's stack
    # profile, which the pass reads) waits for it, says so once, and then runs. No wait has a time limit (design.md
    # section 43): Ctrl+C or Stop cancels it.
    lock = os.path.join(b.work, "TEST-1", ".lock-stack-init")
    # The stand-in setup ends a second after the pass says it is waiting, however long a loaded Mac takes to get there.
    setup = subprocess.Popen([sys.executable, "-c", "import os, sys, time\nend = time.time() + 120\nwhile time.time() < end "
                              "and not (os.path.exists(sys.argv[1]) and sys.argv[2] in open(sys.argv[1]).read()):\n"
                              "    time.sleep(0.2)\ntime.sleep(1)",
                              os.path.join(b.work, "TEST-1", "events.jsonl"), '"what": "running.stack_init"'])
    threading.Thread(target=setup.wait, daemon=True).start()  # reaped on exit, as a real flow stack-init is
    open(lock, "w").write("%d stack-init" % setup.pid)
    tests, seen = b.n("test"), len(events(b, "TEST-1"))
    try:
        out = b.flow("test")
    finally:
        os.remove(lock)
    waits = [x for x in events(b, "TEST-1")[seen:] if x["type"] == "waiting"]
    check(b.n("test") == tests + 1 and "Press Ctrl+C to cancel." in out and waits and waits[-1].get("waited", 0) >= 1
          and [x["state"] for x in waits] == ["started", "done"] and waits[0]["what"] == "running.stack_init",
          "a test pass waits for a running stack setup, with waiting events, and then runs (%r)" % waits)


def screen_comment_test():
    print("== screen comments: a review comment made on a screen of the app keeps its screenshot up to posting")
    e = Env("screen-comment")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\ntwo\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("one\nTWO\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowattach
    shot = flowattach.store(task, "screen.png", b"\x89PNG\r\n\x1a\n" + b"\0" * 64)
    shot["path"] = os.path.realpath(shot["path"])
    about = os.path.join(TMP, "screen-about.json")
    json.dump({"screenshot": shot["id"], "page": "/settings", "text": "The list jumps on load."}, open(about, "w"))
    out = json.loads(e.flow("comment-draft", "--json", "--about-file", about).strip().splitlines()[-1])
    check(out["draft"]["screenshot"]["file"] == shot["path"] and out["point"]["source"] == "app_screen",
          "flow comment-draft takes a screenshot and a page with the text")
    out = e.flow("comments", stdin="q\n")
    data = json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/review-comments.md").read(), re.S)[-1])
    check(e.n("comment-drafts") == 1 and data["comments"][0]["screenshot"]["id"] == shot["id"]
          and data["comments"][0]["page"] == "/settings" and "Screenshot of /settings: %s" % shot["path"] in out,
          "drafting the comments again keeps the screenshot with its comment, and shows it")
    draft = json.loads(e.flow("status", "--json"))["comments"]["drafts"][0]
    check(draft["page"] == "/settings" and draft["screenshot"] == {"id": shot["id"], "name": "screen.png"},
          "the status gives each draft's page and screenshot, for the app's Comments tab")
    out = e.flow("comments", stdin="y\n")
    review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1])
    check("Posted 1 comment" in out and "add this screenshot by hand" in out and shot["path"] in out
          and shot["path"] not in json.dumps(review),
          "posting says which screenshot to add on GitHub by hand, and never puts a local path in the comment")
    # A finding of the reviewer's own: their words are the point; flow drafts the comment with the others.
    json.dump({"own": True, "text": "The second line should stay lower case. It reads as shouting.", "file": "calc.js",
               "line": 2}, open(about, "w"))
    out = json.loads(e.flow("comment-draft", "--json", "--about-file", about).strip().splitlines()[-1])
    check(out["point"]["source"] == "own" and out["point"]["note"].startswith("The second line")
          and out["point"]["summary"] == "The second line should stay lower case." and out["draft"] is None
          and out["anchor"] == {"file": "calc.js", "line": 2, "exact": True, "how": "reference"},
          "a finding of your own is kept as a point at the line it names, with no draft until flow drafts it")
    json.dump({"own": True, "text": "Search should say how many notes matched"}, open(about, "w"))
    out = json.loads(e.flow("comment-draft", "--json", "--about-file", about).strip().splitlines()[-1])
    check(out["anchor"]["how"] == "none" and out["point"]["id"] == "D3",
          "one with nothing to place it by is on the PR as a whole, without asking an agent")
    st = json.loads(e.flow("status", "--json"))
    check([p["id"] for p in st["discuss"]["points"] if p.get("source") == "own"] == ["D2", "D3"]
          and set(st["comments"]["to_draft"]) >= {"D2", "D3"}, "both wait to be drafted with the review's comments")
    json.dump({"own": True, "text": "  "}, open(about, "w"))
    e.flow("comment-draft", "--json", "--about-file", about, expect=1)


def comments_test():
    print("== comments: draft, confirm, and post triage's comments as one review")
    e = Env("comments")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    check("nothing to post yet" in e.flow("comments", expect=1), "flow comments waits for triage or a discussion")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    check("Next: flow comments" in e.flow("status"), "after triage, the next step is flow comments")
    out = e.flow("comments", env={"FAKE_PR_HEAD": "f" * 40}, expect=1)
    check("not the PR's latest commit" in out and e.n("comment-drafts") == 0,
          "flow comments refuses, before drafting, when the PR has commits you did not triage")
    out = e.flow("comments")
    prompt = open(e.count + "/comment-drafts-prompt").read()
    check("triage-findings/SKILL.md" in prompt and "Mode: comment drafts" in prompt,
          "Claude drafts the comments with the triage skill's drafting rules")
    check("1/3  calc.js:2" in out and "2/3  calc.js:12 (outside the diff, so posted on calc.js:5 with a note)" in out and "3/3  general" in out
          and "Nothing posted." in out and not os.path.exists(e.count + "/posted-reviews"),
          "flow comments shows each draft where it will go and posts nothing without a confirmation")
    drafts = task + "/review-comments.md"
    old = open(drafts).read().replace("Draft for", "Old draft for")
    open(drafts, "w").write(old)
    out = e.flow("comments", "--redraft")
    check(e.n("comment-drafts") == 2 and "Old draft" not in open(drafts).read()
          and "Old draft" in open(task + "/review-comments.previous.md").read() and "Nothing posted." in out,
          "flow comments --redraft replaces the drafts and keeps the old ones beside them")
    text = open(drafts).read().replace("Draft for", "Edited")
    open(drafts, "w").write(text)
    out = e.flow("comments", stdin="1: make it shorter\nq\n")
    first = json.loads(re.findall(r"```json\n(.*?)\n```", open(drafts).read(), re.S)[-1])["comments"][0]["body"]
    check(e.n("comment-revise") == 1 and first.startswith("Shorter: ") and "1/3" in out.split("Revising the drafts")[1]
          and "2/3" not in out.split("Revising the drafts")[1] and "Nothing posted." in out,
          "flow comments takes a change in plain words, has Claude revise just that draft, shows it again, and saves it")
    restored = open(drafts).read().replace("Shorter: ", "")
    open(drafts, "w").write(restored)
    out = e.flow("comments", stdin="y\n", env={"FAKE_REVIEW_FAIL": "1"}, expect=1)
    check("did not accept the review" in out and "posted_comments" not in e.state("review-feature")["review"],
          "a rejected review records nothing as posted")
    seen = len(events(e, "review-feature"))
    out = e.flow("comments", stdin="2\n")
    posting = [x for x in events(e, "review-feature")[seen:] if x["type"] == "progress"]
    check([(x["command"], x["step"], x["state"]) for x in posting] == [("comments", 1, "running"), ("comments", 2, "running"),
                                                                       ("comments", 2, "done")]
          and posting[0]["steps"] == ["Write a comment for each finding raised", "Post the comments"]
          and json.load(open(task + "/progress-drafting.json"))["command"] == "comments",
          "Post shows its steps, in the file beside the card's own (it runs beside a test pass) (%r)"
          % [(x["command"], x["step"], x["state"]) for x in posting])
    review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1])
    head = e.git("rev-parse", "HEAD")
    check(review["commit_id"] == head and review["event"] == "COMMENT" and review["comments"][0]["path"] == "calc.js"
          and [c["line"] for c in review["comments"]] == [2] and review["comments"][0]["body"].startswith("Edited")
          and review["body"].startswith("Edited") and "calc.js:12" not in review["body"],
          "the confirmed comments go up as one review, inline on diff lines, with your edits, and held ones are left out")
    check(e.n("comment-drafts") == 2 and "Posted 2 comments" in out and "Held back 1" in out,
          "a rerun reuses the drafts and reports what it held back")
    e.flow("comments", stdin="y\n")
    review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1])
    off = review["comments"]
    check(len(off) == 1 and off[0]["path"] == "calc.js" and off[0]["line"] == 5
          and off[0]["body"].startswith("**Ignore where this comment sits:** it's about "
                                        "[`calc.js:12`](https://github.com/acme/app/blob/%s/calc.js#L12)" % head)
          and "calc.js:12" not in review["body"],
          "a line outside the diff is posted inline on the nearest diff line, under a note linking to its own line, "
          "and posted ones are not repeated")
    check("Nothing to post" in e.flow("comments"), "once everything is posted, flow comments posts nothing more")


def comments_dedup_test():
    print("== comments: nothing already on the PR is posted again, whoever or whatever posted it")
    e = Env("comments-dedup")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 11)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1] = "two"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,0,3"})
    raised = [d["id"] for d in json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/triage-notes.md").read(), re.S)[-1])["decisions"]
              if d["decision"] in ("comment", "ask")]
    on_pr = os.path.join(TMP, "dedup-comments.json")
    json.dump([{"url": "https://github.com/acme/app/pull/7#discussion_r1", "body": "Raised by hand: %s" % raised[0],
                "user": "me", "file": "calc.js", "line": 2, "reply": True},
               {"url": "https://github.com/acme/app/pull/7#pullrequestreview-2", "body": "A bot on %s" % raised[1],
                "user": "greptile-apps[bot]", "kind": "reviews"},
               {"url": "https://github.com/acme/app/pull/7#issuecomment-3", "body": "The author on %s" % raised[2],
                "user": "teammate", "where": "issues"}], open(on_pr, "w"))
    e.env["FAKE_PR_COMMENTS"] = on_pr
    out = e.flow("comments", env={"FAKE_PR_COMMENTS_FAIL": "1"}, expect=1)
    check("could not read the comments already on" in out and e.n("comment-drafts") == 0,
          "flow comments refuses to draft or post when it cannot read what is already on the PR")
    out = e.flow("comments", stdin="y\n")
    prompt = open(e.count + "/comment-drafts-prompt").read()
    review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1])
    posted = json.dumps(review)
    check("already have on the PR, the user's and others' (2)" in prompt and "Already on the PR" in out
          and "%s: https://github.com/acme/app/pull/7#discussion_r1" % raised[0] in out
          and "%s: https://github.com/acme/app/pull/7#pullrequestreview-2" % raised[1] in out
          and "Draft for %s" % raised[0] not in posted and "Draft for %s" % raised[1] not in posted
          and "Draft for %s" % raised[2] in posted,
          "points the user raised by hand or another reviewer raised are not drafted again; the PR author's own "
          "mention of a problem does not count as raising it")
    out = e.flow("comments")
    check(e.n("comment-drafts") == 1 and "Nothing new to post" in out and "Posted" not in out,
          "after posting, a rerun reuses the drafts and posts nothing, even though the hand-posted point has no key")


def comments_redraft_test():
    print("== comments: a change to triage after drafting writes only the drafts it touched again")
    e = Env("comments-redraft")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    e.flow("comments", "--draft-only")
    drafts = task + "/review-comments.md"
    edited = open(drafts).read().replace("Draft for", "Edited")
    open(drafts, "w").write(edited)
    st = json.loads(e.flow("status", "--json"))
    progress = [json.loads(l) for l in open(task + "/events.jsonl") if '"progress"' in l]
    check(len(st["comments"]["drafts"]) == 3 and not any(d["stale"] for d in st["comments"]["drafts"])
          and any(p.get("command") == "draft-comments" for p in progress),
          "flow comments --draft-only reports its progress as drafting, and fresh drafts are not stale")
    second = st["comments"]["drafts"][1]["ids"][0]
    key = next(f["key"] for f in st["findings"]["open"] if f["id"] == second)
    e.flow("decide", key, "comment", "--note", "Say it more plainly.")
    st = json.loads(e.flow("status", "--json"))
    check([d["stale"] for d in st["comments"]["drafts"]] == [False, True, False],
          "the status marks the draft whose decision changed, for the app to draft again")
    out = e.flow("comments", "--draft-only")
    data = json.loads(re.findall(r"```json\n(.*?)\n```", open(drafts).read(), re.S)[-1])
    bodies = [c["body"] for c in data["comments"]]
    asked = json.loads(open(e.count + "/comment-drafts-decisions").read())
    check(e.n("comment-drafts") == 2 and [d["id"] for d in asked] == [second] and len(bodies) == 3
          and bodies[0].startswith("Edited") and bodies[1] == "Draft for %s." % second and bodies[2].startswith("Edited")
          and "keeping the other 2" in out,
          "only the changed decision is drafted again, in its place; the other drafts keep the user's edits")
    st = json.loads(e.flow("status", "--json"))
    check(not any(d["stale"] for d in st["comments"]["drafts"]), "once drafted again, nothing is stale")
    e.flow("comments", "--draft-only", "--redraft")
    data = json.loads(re.findall(r"```json\n(.*?)\n```", open(drafts).read(), re.S)[-1])
    check(e.n("comment-drafts") == 3 and not any(c["body"].startswith("Edited") for c in data["comments"]),
          "--redraft still writes every draft again")


def comments_conversation_test():
    print("== comments: drafts read what the person said in their conversations, and follow a thread's new turns")
    e = Env("comments-talk")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    task = e.work + "/review-feature"
    drafts = task + "/review-comments.md"
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    st = json.loads(e.flow("status", "--json"))
    raised = [d["id"] for d in st["triage"]["decisions"] if d["decision"] in ("comment", "ask")]
    key = {f["id"]: f["key"] for f in st["findings"]["open"]}
    dropped = [f["key"] for f in st["findings"]["open"] if f["id"] not in raised]

    def talk(k, words):
        r = subprocess.run([FLOW, "thread", k, "--turn", "--message", words], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        if r.returncode != 0:
            check(False, "a thread turn runs: %s" % r.stderr[-300:])

    def saved():
        return json.loads(re.findall(r"```json\n(.*?)\n```", open(drafts).read(), re.S)[-1])

    talk(key[raised[1]], "This is really about the order total rounding twice, not the label.")
    talk(key[raised[1]], "Ask the author whether the shop rounds per line on purpose, don't assert it.")
    if dropped:
        talk(dropped[0], "Not worth raising, the shop never shows this value.")
    e.flow("comments", "--draft-only")
    prompt = open(e.count + "/comment-drafts-prompt").read()
    given = json.loads(open(e.count + "/comment-drafts-conversations").read())
    thread = given["threads"][0]
    check("What the user said about these findings in their conversations" in prompt and len(given["threads"]) == 1
          and thread["ids"] == [raised[1]] and thread["earlier_turns_left_out"] == 0
          and [t["person"] for t in thread["turns"]] == [
              "This is really about the order total rounding twice, not the label.",
              "Ask the author whether the shop rounds per line on purpose, don't assert it."]
          and all(t["claude"] for t in thread["turns"]),
          "the drafting gets the thread of each finding it drafts, both sides in order, and no other finding's thread")
    check(not os.path.exists(task + "/review-comments.conversations.json"),
          "the conversations file is the drafting's input only, removed once the drafts are saved")
    st = json.loads(e.flow("status", "--json"))
    check(not any(d["stale"] for d in st["comments"]["drafts"]), "fresh drafts are not stale")
    talk(key[raised[1]], "Actually call it a question about the refund total too.")
    st = json.loads(e.flow("status", "--json"))
    stale = [d for d in st["comments"]["drafts"] if d["stale"]]
    check(len(stale) == 1 and stale[0]["ids"] == [raised[1]] and stale[0]["stale_reason"] == "conversation"
          and stale[0]["stale_key"], "a new turn in a finding's thread makes its draft stale, and only its draft")
    first_key = stale[0]["stale_key"]
    out = e.flow("comments", "--draft-only")
    asked = json.loads(open(e.count + "/comment-drafts-decisions").read())
    given = json.loads(open(e.count + "/comment-drafts-conversations").read())
    check(e.n("comment-drafts") == 2 and [d["id"] for d in asked] == [raised[1]] and "keeping the other 2" in out
          and "conversations about the findings changed" in out
          and given["threads"][0]["turns"][-1]["person"] == "Actually call it a question about the refund total too.",
          "only that draft is written again, with the thread's newest turn")
    st = json.loads(e.flow("status", "--json"))
    check(not any(d["stale"] for d in st["comments"]["drafts"]), "once drafted again, nothing is stale")
    out = e.flow("comments", "--draft-only")
    check(e.n("comment-drafts") == 2, "with nothing new said, drafting again reuses the drafts")
    # The person's own words win: an edited draft is never written again because its thread went on.
    n = next(d["n"] for d in st["comments"]["drafts"] if d["ids"] == [raised[1]])
    body = os.path.join(TMP, "talk-edit.md")
    open(body, "w").write("Is rounding per line on purpose here?")
    e.flow("comments", "--set", str(n), "--body-file", body)
    talk(key[raised[1]], "One more thought on the rounding.")
    st = json.loads(e.flow("status", "--json"))
    e.flow("comments", "--draft-only")
    check(not any(d["stale"] for d in st["comments"]["drafts"]) and e.n("comment-drafts") == 2
          and saved()["comments"][n - 1]["body"] == "Is rounding per line on purpose here?",
          "a draft edited in the app stays as the person wrote it when its thread gets new turns")
    other = next(d for d in st["comments"]["drafts"] if d["ids"] != [raised[1]])
    text = open(drafts).read().replace("Draft for %s." % other["ids"][0], "Edited by hand in the file.")
    open(drafts, "w").write(text)
    talk(key[other["ids"][0]], "This one should mention the empty cart.")
    st = json.loads(e.flow("status", "--json"))
    e.flow("comments", "--draft-only")
    check(not any(d["stale"] for d in st["comments"]["drafts"]) and e.n("comment-drafts") == 2
          and "Edited by hand in the file." in [c["body"] for c in saved()["comments"]],
          "so does one edited in the drafts file")
    e.flow("decide", key[raised[1]], "comment", "--note", "Ask about rounding per line.")
    st = json.loads(e.flow("status", "--json"))
    check([d.get("stale_reason") for d in st["comments"]["drafts"] if d["stale"]] == ["decision"]
          and next(d for d in st["comments"]["drafts"] if d["stale"])["stale_key"] != first_key,
          "a changed decision still redrafts its draft, and says so")


def comments_note_test():
    print("== comments: the person's note on Comment on it or Drop it is kept, and the drafts follow it")
    e = Env("comments-note")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    task = e.work + "/review-feature"
    drafts = task + "/review-comments.md"
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    st = json.loads(e.flow("status", "--json"))
    raised = [d["id"] for d in st["triage"]["decisions"] if d["decision"] in ("comment", "ask")]
    dropped = [d["id"] for d in st["triage"]["decisions"] if d["decision"] == "drop"]
    key = {f["id"]: f["key"] for f in st["findings"]["open"]}
    check(st["triage"].get("notes") is True and len(raised) >= 2,
          "the status says this engine keeps a note on a decision, for the app to offer Add a note")

    def triage_notes():
        return {d["id"]: d for d in json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/triage-notes.md").read(),
                                                         re.S)[-1])["decisions"]}

    def saved():
        return json.loads(re.findall(r"```json\n(.*?)\n```", open(drafts).read(), re.S)[-1])

    before = triage_notes()[raised[0]]
    e.flow("decide", key[raised[0]], "comment", "--said", "Keep it as a question.")
    after = triage_notes()[raised[0]]
    check(after.get("said") == "Keep it as a question." and after["note"] == before["note"]
          and after.get("decided") == before.get("decided") and after["decision"] == "comment",
          "a note on a decision already made is kept with it; the decision, its words and when it was made stay")
    st = json.loads(e.flow("status", "--json"))
    check(next(d for d in st["triage"]["decisions"] if d["id"] == raised[0]).get("said") == "Keep it as a question.",
          "the status gives the note with the decision")
    e.flow("comments", "--draft-only")
    asked = {d["id"]: d for d in json.loads(open(e.count + "/comment-drafts-decisions").read())}
    check(asked[raised[0]].get("said") == "Keep it as a question." and not asked[raised[1]].get("said"),
          "the drafting gets the person's note with the decision it is on")
    st = json.loads(e.flow("status", "--json"))
    check(not any(d["stale"] for d in st["comments"]["drafts"]), "fresh drafts are not stale")

    ask = triage_notes()[raised[1]]["decision"]
    e.flow("decide", key[raised[1]], ask, "--said", "Only a nit, say so.")
    st = json.loads(e.flow("status", "--json"))
    stale = [d for d in st["comments"]["drafts"] if d["stale"]]
    check(len(stale) == 1 and stale[0]["ids"] == [raised[1]] and stale[0]["stale_reason"] == "conversation",
          "a new note makes its own draft stale, and only that one")
    out = e.flow("comments", "--draft-only")
    asked = json.loads(open(e.count + "/comment-drafts-decisions").read())
    check(e.n("comment-drafts") == 2 and [d["id"] for d in asked] == [raised[1]]
          and asked[0].get("said") == "Only a nit, say so." and "keeping the other" in out,
          "only that draft is written again, with the note")
    st = json.loads(e.flow("status", "--json"))
    check(not any(d["stale"] for d in st["comments"]["drafts"]), "once drafted again, nothing is stale")

    # The person's own words win: a draft they edited stays when its note changes.
    n = next(d["n"] for d in st["comments"]["drafts"] if d["ids"] == [raised[0]])
    body = os.path.join(TMP, "note-edit.md")
    open(body, "w").write("Is rounding per line on purpose here?")
    e.flow("comments", "--set", str(n), "--body-file", body)
    e.flow("decide", key[raised[0]], "comment", "--said", "Mention the retry setting too.")
    st = json.loads(e.flow("status", "--json"))
    e.flow("comments", "--draft-only")
    check(not any(d["stale"] for d in st["comments"]["drafts"]) and e.n("comment-drafts") == 2
          and saved()["comments"][n - 1]["body"] == "Is rounding per line on purpose here?",
          "a draft the person edited stays as they wrote it when its note changes")
    e.flow("decide", key[raised[1]], ask, "--said", "")
    st = json.loads(e.flow("status", "--json"))
    check("said" not in triage_notes()[raised[1]]
          and [d["ids"] for d in st["comments"]["drafts"] if d["stale"]] == [[raised[1]]],
          "clearing a note takes it off, and a draft Flow wrote with it is due again")
    e.flow("comments", "--draft-only")
    e.flow("decide", key[raised[0]], "comment", "--note", "Ask about rounding per line.")
    kept = triage_notes()[raised[0]]
    check(kept.get("said") == "Mention the retry setting too." and kept["note"] == "Ask about rounding per line.",
          "new words for the comment keep the note on it")

    # A drop's own reason, through the app's route.
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if os.environ.get(k) != v})
    if dropped:
        # As Drop it does: the decision at once, then the note on it.
        api.route("POST", "/api/tasks/review-feature/decisions", {},
                  {"key": key[dropped[0]], "decision": "drop", "note": "dropped in the app"})
        reason = triage_notes()[dropped[0]].get("reason")
        code, _ = api.route("POST", "/api/tasks/review-feature/decisions", {},
                            {"batch": [{"key": key[dropped[0]], "decision": "drop",
                                        "said": "The author already said it's intended."}]})
        d = triage_notes()[dropped[0]]
        check(code == 200 and d.get("said") == "The author already said it's intended." and d.get("reason") == reason
              and d["decision"] == "drop", "Drop it takes a note through the app's route, and keeps its reason")
        settled = json.load(open(task + "/settled-findings.json"))["findings"]
        check(any(x.get("id") == dropped[0] and x.get("said") == "The author already said it's intended."
                  and "reason" not in x for x in settled),
              "the drop is kept with its note for a later round that restates it (the app's default reason is not)")
    code, _ = api.route("POST", "/api/tasks/review-feature/decisions", {},
                        {"key": key[raised[1]], "decision": ask, "said": "Keep it short."})
    check(code == 200 and triage_notes()[raised[1]].get("said") == "Keep it short.",
          "one decision's note goes through the same route")
    try:
        api.route("POST", "/api/tasks/review-feature/decisions", {}, {"key": key[raised[1]], "decision": "comment",
                                                                      "said": 3})
        check(False, "a note that is not text is refused")
    except flowapi.ApiError as x:
        check(x.code == 400, "a note that is not text is refused")


def comments_while_testing_test():
    print("== comments: drafted, edited and posted while the review's test pass runs, which then finishes as usual")
    e = Env("comments-testing")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if os.environ.get(k) != v})

    def call(method, path, body=None):
        try:
            return api.route(method, "/api/tasks/review-feature/" + path, {}, body or {})
        except flowapi.ApiError as x:
            return x.code, {"error": str(x)}

    def finished(out):
        for _ in range(600):
            try:
                os.kill(out["pid"], 0)
            except (OSError, KeyError):
                return
            time.sleep(0.2)

    release = os.path.join(TMP, "comments-testing-release")
    tp = subprocess.Popen([FLOW, "test"], cwd=e.repo, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                          env=dict(e.env, FAKE_SLOW="test", FAKE_SLOW_UNTIL=release, FAKE_SLOW_SECS="300"))
    try:
        deadline = time.time() + 120
        while time.time() < deadline and not e.n("test"):
            time.sleep(0.2)
        check(e.n("test") == 1 and tp.poll() is None, "the review's test pass is running")
        code, out = call("POST", "actions/draft-comments")
        finished(out)
        st = json.loads(e.flow("status", "--json"))
        check(code == 202 and len(st["comments"]["drafts"]) == 3 and st["phase"] == "comments"
              and [r["command"] for r in st["running"]] == ["test"],
              "the app's Draft starts while the test pass runs, and the drafts are written before it ends (%r)"
              % (out.get("error"),))
        check((st.get("working") or {}).get("command") == "test" and (st.get("drafting") or {}).get("command")
              == "draft-comments" and st["drafting"]["state"] == "done",
              "the card still shows the test pass as what runs; the drafting's own progress says it is done")
        code, c = call("PUT", "comments/1", {"body": "Edited while the tests run."})
        check(code == 200 and c.get("body") == "Edited while the tests run.", "a draft is edited while the tests run")
        code, out = call("POST", "actions/post-comments")
        finished(out)
        posted = open(e.count + "/posted-reviews").read().splitlines() if os.path.exists(e.count + "/posted-reviews") else []
        st = json.loads(e.flow("status", "--json"))
        check(code == 202 and len(posted) == 1 and "Edited while the tests run." in posted[0]
              and st["phase"] == "waiting_on_author" and tp.poll() is None,
              "Post review posts the drafts, the edit included, while the test pass is still running (%r)"
              % (out.get("error"),))
    finally:
        open(release, "w").close()
        tp.wait(timeout=300)
    state = e.state("review-feature")
    st = json.loads(e.flow("status", "--json"))
    check(tp.returncode == 0 and state["stages"]["test"]["status"] == "done"
          and len(state["review"].get("posted_comments") or []) == 3 and len(state["review"].get("posted") or []) == 3,
          "the test pass then finishes as usual, and its save keeps what was posted while it ran")
    check(st["phase"] == "waiting_on_author" and st["working"]["command"] == "test" and st["working"]["state"] == "done",
          "afterwards the card waits on the author, and its last command is the test pass")


def comments_later_batch_test():
    print("== comments: a finding after your review is up (a case you added fails) reopens it, and posts as a new review")
    e = Env("comments-later")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    e.flow("comments", "--yes")
    st = json.loads(e.flow("status", "--json"))
    first = st["comments"]["posted"]
    check(st["phase"] == "waiting_on_author" and first and all(p["round"] == 1 for p in first)
          and all(f["round"] == 1 for f in st["findings"]["open"]) and st["triage"]["round"] == 2,
          "your first review goes up as round 1, and what is decided from now on is round 2")
    # After posting, the person's own test pass finds a problem none of the reviews had: a finding of its own.
    e.flow("test", env={"FAKE_T2": "fail", "FAKE_T2_NOTE": "the total shows NaN",
                        "FAKE_T2_FIELDS": json.dumps({"file": "totals.js", "line": 40})})
    st = json.loads(e.flow("status", "--json"))
    new = [f for f in st["findings"]["open"] if f.get("scenario") == "T2"]
    check(new and new[0]["round"] == 2 and st["triage"]["undecided"] == [new[0]["key"]] and not st["triage"]["complete"]
          and st["followup"]["undecided"] == [new[0]["key"]],
          "the failing test is a new finding of round 2, undecided, so triage is not complete")
    check(st["phase"] == "triage" and st["next"]["state"] == "needs_you",
          "with something new to decide the card is the person's turn again, not waiting on the author")
    e.flow("decide", new[0]["key"], "comment", "--note", "The total shows NaN for an empty month.")
    st = json.loads(e.flow("status", "--json"))
    check(st["triage"]["complete"] and st["phase"] == "comments" and st["comments"]["to_draft"] == [new[0]["id"]],
          "decided as a comment, it waits for its draft: the review's next batch")
    out = e.flow("comments", "--yes")
    reviews = [json.loads(x) for x in open(e.count + "/posted-reviews").read().splitlines()]
    st = json.loads(e.flow("status", "--json"))
    later = [p for p in st["comments"]["posted"] if new[0]["id"] in p["ids"]]
    check(len(reviews) == 2 and len(reviews[1]["comments"]) + bool(reviews[1].get("body")) == 1
          and later and later[0]["round"] == 2 and len(st["comments"]["posted"]) == len(first) + 1
          and "Posted 1 comment" in out,
          "the later comment goes up as a second review on the PR, recorded as round 2, the first ones not again")
    check(st["phase"] == "waiting_on_author" and st["next"]["state"] == "ready"
          and [f["round"] for f in st["findings"]["open"] if f.get("scenario") == "T2"] == [2],
          "then it waits on the author again, and the finding stays in round 2")


def comments_one_test():
    print("== comments: the app posts one drafted comment at once, as it is, beside a drafting run, and says why not")
    e = Env("comments-one")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    e.flow("comments", "--draft-only")
    task = e.work + "/review-feature"
    head = e.git("rev-parse", "HEAD")
    prompt = open(e.count + "/comment-drafts-prompt").read()
    pr = e.state("review-feature")["review"]["pr"]
    check("https://github.com/%s/%s/blob/%s/<path>#L<line>" % (pr["owner"], pr["repo"], head) in prompt,
          "the drafting is told the permalink form with the reviewed commit, so a code link never lacks it")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if os.environ.get(k) != v})

    def post(drafts, env=None):
        if env:
            api.env.update(env)
        try:
            return api.route("POST", "/api/tasks/review-feature/comments/post", {}, {"drafts": drafts})
        except flowapi.ApiError as x:
            return x.code, {"error": str(x)}
        finally:
            for k in env or {}:
                api.env.pop(k, None)

    def reviews():
        p = e.count + "/posted-reviews"
        return [json.loads(x) for x in open(p).read().splitlines()] if os.path.exists(p) else []
    drafts = json.loads(e.flow("status", "--json"))["comments"]["drafts"]
    check(len(drafts) == 3 and not any(d["posted"] for d in drafts), "three comments are drafted, none posted")
    # A code link the draft wrote without its commit is posted pointing at the reviewed commit.
    e.flow("comments", "--set", "2", stdin="See [calc.js](https://github.com/%s/%s/blob//calc.js#L2-L3) for the rest."
           % (pr["owner"], pr["repo"]))
    # A drafting run holds the comments' lock; a post of one draft does not wait for it.
    open(task + "/.lock-comments", "w").write("%d comments" % os.getpid())
    code, out = post([drafts[1]["ids"]])
    os.unlink(task + "/.lock-comments")
    st = json.loads(e.flow("status", "--json"))
    sent = reviews()
    check(code == 200 and [p["ids"] for p in out["posted"]] == [drafts[1]["ids"]] and out["posted"][0]["url"]
          and len(sent) == 1 and len(sent[0]["comments"]) + bool(sent[0].get("body")) == 1,
          "Post on one comment posts that comment alone, as its own review, at once (%r)" % (out,))
    body = json.dumps(sent[0]) if sent else ""
    check("/blob/%s/calc.js#L2-L3" % head in body and "blob//" not in body,
          "a code link without its commit goes up pointing at the reviewed commit")
    now = {d["n"]: d for d in st["comments"]["drafts"]}
    posted = (e.state("review-feature")["review"].get("posted") or [])
    check(now[2]["posted"] and now[2]["url"] == out["posted"][0]["url"] and not now[1]["posted"] and not now[3]["posted"]
          and len(posted) == 1 and posted[0]["ids"] == drafts[1]["ids"] and posted[0]["round"] == 1
          and st["phase"] == "comments",
          "it is recorded as posted as a batch post records it (round 1, its link); the others still wait (%s)" % st["phase"])
    code, out = post([drafts[1]["ids"]])
    check(code == 409 and "already on the pull request" in out["error"] and len(reviews()) == 1,
          "posting it again is refused in words, and nothing goes up twice")
    code, out = post([["NOPE-1"]])
    check(code == 409 and "not among the drafts" in out["error"] and len(reviews()) == 1,
          "a draft that is not there is refused in words")
    # A draft whose decision changed since it was written waits for its new draft.
    key = {f["id"]: f["key"] for f in json.loads(e.flow("status", "--json"))["findings"]["open"]}
    e.flow("decide", key[drafts[2]["ids"][0]], "comment", "--note", "Say it differently.")
    code, out = post([drafts[2]["ids"]])
    check(code == 409 and "drafting that comment again" in out["error"] and len(reviews()) == 1,
          "a draft Flow is to write again is not posted as it was (%r)" % (out,))
    code, out = post([drafts[0]["ids"]], env={"FAKE_REVIEW_FAIL": "1"})
    st = json.loads(e.flow("status", "--json"))
    check(code == 409 and "GitHub did not accept" in out["error"] and not st["comments"]["drafts"][0]["posted"]
          and len(reviews()) == 1, "when GitHub refuses it, the app hears why, and it stays to post")
    code, out = post([drafts[0]["ids"]])
    st = json.loads(e.flow("status", "--json"))
    check(code == 200 and len(reviews()) == 2 and st["comments"]["drafts"][0]["posted"]
          and len(e.state("review-feature")["review"]["posted"]) == 2,
          "then Post again posts it, as a review of its own")
    # Two posts never go up at once (design.md section 43): one that starts while another goes up waits for it, says
    # so once, and then goes up. The stand-in post ends once the wait has been said.
    e.flow("comments", "--draft-only")
    until, seen, answer = os.path.join(e.count, "post-runs"), len(events(e, "review-feature")), []
    open(task + "/.lock-post", "w").write("%d comments" % outside_holder(until))
    poster = threading.Thread(target=lambda: answer.append(post([drafts[2]["ids"]])))
    poster.start()
    waited = said_waiting(e, "review-feature", seen, alive=poster.is_alive)
    meanwhile = len(reviews())
    os.remove(until)
    poster.join(FLOW_TIMEOUT_S)
    os.unlink(task + "/.lock-post")
    waits = [x for x in events(e, "review-feature")[seen:] if x["type"] == "waiting"]
    code, out = answer[0] if answer else (None, {})
    check([x["state"] for x in waited] == ["started"] and meanwhile == 2 and [x["state"] for x in waits] == ["started", "done"]
          and code == 200 and len(reviews()) == 3,
          "a post while another goes up waits for it, says so once, then goes up (%r, %r)" % (waits, out))
    try:
        api.route("POST", "/api/tasks/review-feature/comments/post", {}, {"drafts": [["--yes"]]})
        check(False, "a draft named by anything but decision IDs is refused")
    except flowapi.ApiError as x:
        check(x.code == 400, "a draft named by anything but decision IDs is refused")


def rounds_checks(e, task):
    """A review's rounds as one conversation per thread (design.md section 29): what the author said and which commits
    touched each comment, Claude's reply to confirm, posting it, keeping a new finding as a comment, and the diff since
    the commit you last reviewed."""
    ledger = json.load(open(task + "/followup/ledger.json"))
    d1 = ledger["points"][0]
    h = d1["history"][-1]
    check(d1.get("thread_id") == "T1" and d1.get("seen_comments") == 2
          and [r["body"] for r in h["replies"]] == ["Fixed in the next push."] and h["replies"][0]["author"] == "teammate"
          and [c["subject"] for c in h["commits"]] == ["address review"] and h["reply"] == "Thanks, this looks good now.",
          "a round keeps, per comment, the author's reply, the commits that touched its file, and a reply to confirm")
    fu = e.state("review-feature")["review"]["followup"]
    check([c["subject"] for c in fu["rounds"][0]["commits"]] == ["address review"]
          and fu["rounds"][0]["findings"] == len(json.load(open(task + "/followup/round-1/findings.json"))),
          "the round records its own commits and how many new findings its review raised")
    head = e.git("rev-parse", "HEAD")
    reviewed = fu["rounds"][0]["from"]
    json.dump({"at": time.time(), "rounds": {"commits": [{"sha": reviewed, "subject": "change"},
                                                         {"sha": head, "subject": "address review"}],
                                             "threads": [{"id": "T1", "url": "https://github.com/acme/app/pull/7#discussion_r1",
                                                          "path": "calc.js", "line": 20, "resolved": False, "outdated": True,
                                                          "comments": [{"author": "reviewer", "body": "Draft for D1."},
                                                                       {"author": "teammate", "body": "Fixed in the next push."},
                                                                       {"author": "teammate", "body": "And the tests."}]}]}},
              open(task + "/.pr.json", "w"))
    snap = json.loads(e.flow("status", "--json"))["followup"]
    th = snap["points"][0]["thread"]
    check(th and th["outdated"] and th["new"] == 1 and [c["body"] for c in th["comments"]][-1] == "And the tests."
          and snap["points"][1]["thread"] is None and snap["since"]["round"] == 1 and snap["since"]["commits"] == []
          and snap["rounds"][0]["commits"][0]["subject"] == "address review",
          "flow status --json gives each comment its thread as GitHub has it now, and counts only the author's new words")
    check(snap["findings"] and all(not f["raised"] and f["round"] == 1 for f in snap["findings"]),
          "the latest round's new findings are listed, none kept yet")
    fid = snap["findings"][0]["id"]
    out = e.flow("followup", "--raise", fid, "--json")
    point = json.loads(out.strip().splitlines()[-1])["point"]
    again = json.loads(e.flow("followup", "--raise", fid, "--json").strip().splitlines()[-1])["point"]
    snap = json.loads(e.flow("status", "--json"))
    check(point["decision"] == "comment" and point["finding"] == fid and again["id"] == point["id"]
          and snap["followup"]["findings"][0]["raised"] and snap["comments"]["to_draft"] == [point["id"]],
          "Raise it keeps a new finding as one comment to draft and post with the others, however often it is asked")
    e.flow("followup", "--raise", "NOPE-9", expect=1)
    # The Findings tab decides a round's finding as it decides any other: flow decide with its round key.
    found = snap["followup"]["findings"]
    full = json.load(open(task + "/followup/round-1/findings.json"))[0]
    check(all(f["key"].startswith("round1:") for f in found) and found[0]["decision"] == "comment"
          and all(found[0].get(k) == full.get(k) for k in ("title", "fix", "file", "line") if full.get(k))
          and (found[0].get("failure_scenario") or found[0].get("problem")) == (full.get("failure_scenario") or full.get("problem")),
          "a round's finding comes whole, with its round key and the decision on it")
    key = found[0]["key"]
    e.flow("decide", key, "drop", "--note", "not worth it")
    snap = json.loads(e.flow("status", "--json"))
    f0 = snap["followup"]["findings"][0]
    check(f0["decision"] == "drop" and not f0["raised"] and snap["comments"]["to_draft"] == []
          and [d for d in snap["decisions"] if d["subject"] == key and d["source"] == "triage" and d["answer"] == "drop"],
          "Drop it on a round's finding keeps it from the comments, and is a finding's decision in the record")
    e.flow("decide", key, "undecided")
    snap = json.loads(e.flow("status", "--json"))
    check(snap["followup"]["findings"][0]["decision"] is None and key in snap["followup"]["undecided"]
          and snap["phase"] == "round",
          "Undo leaves it to decide again, and the round is the person's turn")
    out = e.flow("decide", "--json", key, "comment", "--note", "Please guard this.")
    snap = json.loads(e.flow("status", "--json"))
    check(json.loads(out.strip().splitlines()[-1])["decision"] == "comment" and snap["followup"]["findings"][0]["raised"]
          and len(snap["comments"]["to_draft"]) == 1 and key not in snap["followup"]["undecided"],
          "Comment on it keeps it as one comment to draft and post, as Raise it does")
    e.flow("decide", "round1:NOPE-1@000000", "comment", expect=1)
    # Ask about a round's finding: its thread finds it by its round key, as a decision does.
    prompts = e.count + "/thread-turn-prompts"
    seen = len(open(prompts).read().splitlines()) if os.path.exists(prompts) else 0
    r = subprocess.run([FLOW, "thread", key, "--turn", "--message", "Can you explain it simply?"], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    asked = open(prompts).read().splitlines()[seen:] if os.path.exists(prompts) else []
    check(r.returncode == 0 and asked and full["title"] in json.loads(asked[0])["prompt"]
          and "no finding with key" not in r.stdout + r.stderr,
          "Ask on a round's finding opens its thread about that finding (%s)" % (r.stdout + r.stderr)[-300:])
    replies = e.count + "/replies.json"
    json.dump([{"id": d1["id"], "text": "Thanks, this looks good now.", "resolve": True}], open(replies, "w"))
    before = open(e.count + "/posted-replies").read().count("\n") if os.path.exists(e.count + "/posted-replies") else 0
    # Another post going up (design.md section 43): this reply waits for it, says so once, and nothing goes up
    # meanwhile; then it goes up, also while Flow drafts the round's new comments (their conversation is not a post).
    gone_up = lambda: open(e.count + "/posted-replies").read().count("\n") \
        if os.path.exists(e.count + "/posted-replies") else 0  # noqa: E731
    until, seen = os.path.join(e.count, "post-runs"), len(events(e, "review-feature"))
    open(task + "/.lock-post", "w").write("%d comments" % outside_holder(until))
    open(task + "/.lock-comments", "w").write("%d comments" % os.getpid())
    p = subprocess.Popen([FLOW, "followup", "--post-replies", replies, "--json"], cwd=e.repo, env=e.env,
                         stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    waited = said_waiting(e, "review-feature", seen, alive=lambda: p.poll() is None)
    went = gone_up()
    os.remove(until)
    out, err = p.communicate(timeout=FLOW_TIMEOUT_S)
    os.unlink(task + "/.lock-post")
    os.unlink(task + "/.lock-comments")
    check([x["state"] for x in waited] == ["started"] and went == before and "Press Ctrl+C to cancel." in err,
          "a reply while another post goes up waits for it, says so once, and posts nothing meanwhile (%r)" % err[-300:])
    res = json.loads(out.strip().splitlines()[-1])
    posted = open(e.count + "/posted-replies").read().splitlines()[before:]
    d1 = json.load(open(task + "/followup/ledger.json"))["points"][0]
    check(res["failed"] is None and res["posted"][0]["id"] == d1["id"] and res["posted"][0]["resolved"]
          and [json.loads(x) for x in posted] == [{"thread": "T1", "body": "Thanks, this looks good now."}]
          and "resolveReviewThread" in open(e.count + "/gh-calls").read() and d1["replied"][0]["round"] == 2
          and d1["seen_comments"] == 3,
          "Post replies posts each confirmed reply under its thread, resolves the ones you said are done, and remembers it")
    json.dump([{"id": "NOPE-1", "text": "Still open."}], open(replies, "w"))
    out = e.flow("followup", "--post-replies", replies, "--json", expect=1)
    check("no comment of yours with id NOPE-1" in out and open(e.count + "/posted-replies").read().splitlines()[before:] == posted,
          "a reply to a comment that is not yours is refused, and nothing is posted")
    diff = json.loads(e.flow("diff", "--json", "--since", reviewed))
    whole = json.loads(e.flow("diff", "--json"))
    check([f["path"] for f in diff["files"]] == ["calc.js"] and [c["subject"] for c in diff["commits"]] == ["address review"]
          and "+author fix" in diff["files"][0]["patch"] and "+two" not in diff["files"][0]["patch"]
          and diff["since"] == reviewed and "+two" in [f for f in whole["files"] if f["path"] == "calc.js"][0]["patch"],
          "flow diff --since shows only what changed after the commit you reviewed; without it, the whole change")
    e.flow("diff", "--json", "--since", "0" * 40, expect=1)


def doc_answered_test():
    print("== doc: How it works is given what the person already decided, by id, so its Decisions rows link them")
    e = Env("docanswered")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 11)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("search orders\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    check("already decided" not in open(e.count + "/doc-flows-prompt").read(),
          "before anything is decided, How it works' writer is given no decisions")
    body = lambda q, chosen, **kw: json.dumps(dict({"question": q, "options": [], "chosen": chosen}, **kw))
    last = lambda out: json.loads(([x for x in out.splitlines() if x.startswith("{")] or ["{}"])[-1])
    where = last(e.flow("record", "--add-decision", "-", "--json", "--no-check", stdin=body(
        "Where the order search runs", "On the server", kind="behaviour")))
    e.flow("record", "--add-decision", "-", "--json", "--no-check", stdin=body(
        "How Flow lists a test's recordings", "Newest first", kind="process"))
    e.flow("record", "--add-decision", "-", "--json", "--no-check", stdin=body(
        "Risk: an empty search lists every order", "Accept it", kind="process", subject="risk:RK1"))
    e.flow("doc", "--force", env={"FAKE_DOC_SETTLES": "settles"})
    prompt = open(e.count + "/doc-flows-prompt").read()
    check(where.get("id") and '%s "Where the order search runs": On the server' % where["id"] in prompt
          and "`settles`" in prompt and "`against`" in prompt and "recordings" not in prompt
          and "empty search" not in prompt,
          "the writer is given the person's decision by its id and told to link it; a note about the work and a "
          "risk's answer are left out")
    walk = json.load(open(task + "/walkthrough.json"))
    rows = (next(s for s in walk["sections"] if s["id"] == "flows").get("data") or {}).get("decisions") or []
    check(rows and rows[0].get("settles") == where["id"],
          "the row that restates it carries the link into the walkthrough's data, for the record to fold (%r)" % rows)


def risk_keys_test():
    print("== doc: each risk to decide keeps its key across rewrites, and its answer is recorded under that key")
    e = Env("riskkeys")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 11)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "a").write("import orders\n")
    e.commit("change")
    task = e.work + "/review-feature"
    risks = os.path.join(e.count, "risks.json")
    table = lambda rows: "### Needs a decision\n\n| Risk | Level | What happens |\n|---|---|---|\n" + "".join(
        "| %s | Needs attention | The import stops. |\n" % r for r, _ in rows)
    block = lambda rows: {"part": "risk", "decide": [{"id": i, "risk": r, "level": "Needs attention",
                                                     "what": "The import stops."} for r, i in rows]}
    first = [("Stricter order-id check stops the import at start", "RK1"), ("Slow imports on large shops", "RK2")]
    json.dump({"md": table(first), "block": block(first)}, open(risks, "w"))
    e.flow("review", "--no-triage", "--no-test", env={"FAKE_RISKS": risks})
    walk = json.load(open(task + "/walkthrough.json")) if os.path.exists(task + "/walkthrough.json") else {}
    sec = next((s for s in walk.get("sections") or [] if s.get("id") == "risk"), {})
    rows = (sec.get("data") or {}).get("decide") or []
    since = {r["id"]: r.get("since") for r in rows}
    check([r["id"] for r in rows] == ["RK1", "RK2"] and all(since.values()) and "```json" not in sec.get("md", "x")
          and {"risk:RK1", "risk:RK2"} <= {i["key"] for i in walk.get("items") or []},
          "the Risks part's block gives each risk to decide its key, stamped with when it was first asked, and lists "
          "each as an item (%r)" % rows)
    check("Its Risks part asked" not in open(e.count + "/doc-risk-prompt").read(),
          "the first walkthrough's Risks writer is given no earlier risks")
    # A later pass rewords and moves the first risk, drops the second, and adds a new one.
    time.sleep(1.1)
    later = [("New risk: refunds over the limit email the wrong team", "RK3"),
             ("An order id the importer won't accept stops it at start", "RK1")]
    json.dump({"md": table(later), "block": block(later)}, open(risks, "w"))
    e.flow("doc", "--force", env={"FAKE_RISKS": risks})
    prompt = open(e.count + "/doc-risk-prompt").read()
    check('RK1 "Stricter order-id check stops the import at start"; RK2 "Slow imports on large shops"' in prompt
          and "Keep the key of each risk" in prompt,
          "a rewrite's Risks writer is given the risks the page asked before, each with its key, to keep")
    walk = json.load(open(task + "/walkthrough.json"))
    rows = next(s for s in walk["sections"] if s["id"] == "risk")["data"]["decide"]
    now = {r["id"]: r.get("since") for r in rows}
    check(now.get("RK1") == since["RK1"] and now.get("RK3") and now["RK3"] > since["RK1"],
          "a risk that keeps its key keeps when it was first asked; a new one is stamped now (%r)" % now)
    # The answer is recorded under the risk's key; a later answer under it replaces it, however it is worded.
    body = lambda q, chosen, **kw: json.dumps(dict({"question": q, "options": ["Fix it first", "Accept it"],
                                                    "chosen": chosen, "kind": "process"}, **kw))
    # What --json prints, past any note on stderr.
    last = lambda out: json.loads(([x for x in out.splitlines() if x.startswith("{")] or ["{}"])[-1])
    one = last(e.flow("record", "--add-decision", "-", "--json", "--no-check", stdin=body(
        "Risk: Stricter order-id check stops the import at start", "Accept it", subject="risk:RK1")))
    two = last(e.flow("record", "--add-decision", "-", "--json", "--no-check", stdin=body(
        "Risk: An order id the importer won't accept stops it at start", "Fix it first", subject="risk:RK1")))
    dec = {d["id"]: d for d in json.loads(e.flow("status", "--json"))["record"]["decisions"]}
    check(one.get("subject") == "risk:RK1" and dec[one["id"]]["subject"] == "risk:RK1"
          and dec[one["id"]]["superseded_by"] == two.get("id") and dec[two["id"]]["status"] == "current"
          and dec[two["id"]]["kind"] == "process",
          "a risk's answer keeps the risk's key as its subject, and a later answer under it replaces it")
    # The status's record says how each card stands against the answers (design.md "Answered once"): the app reads it.
    choices = json.loads(e.flow("status", "--json"))["record"].get("choices") or {}
    rk1 = (choices.get("cards") or {}).get("risk:RK1") or {}
    check(rk1.get("by") == "key" and (rk1.get("carried") or {}).get("id") == two.get("id")
          and choices["cards"].get("risk:RK3") == {} and choices.get("orphans") == [],
          "the record carries each risk card's standing: the reworded one answered by its key, the new one open (%r)"
          % choices)
    out = e.flow("record", "--add-decision", "-", "--json", "--no-check", expect=1,
                 stdin=body("Risk: anything", "Accept it", subject="plan:Q1"))
    check("subject is a walkthrough risk's, point's or fault's key" in out,
          "a subject that is not a risk's, a point's or a fault's key is refused")


def doc_test():
    print("== doc and discuss: the walkthrough page, and talking through your own points")
    e = Env("doc")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 11)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1] = "two"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    task = e.work + "/review-feature"
    out = e.flow("review", "--no-triage", "--no-test")
    page = task + "/walkthrough.html"
    html = open(page).read() if os.path.exists(page) else ""
    check("Walkthrough: %s" % page in out and (e.n("doc-outline"), e.n("doc-overview"), e.n("doc-chapter")) == (1, 1, 1),
          "flow review writes the walkthrough beside the reviews: outline, overview, then each chapter")
    data = json.loads(re.search(r'id="doc-data">(.*?)</script>', html, re.S).group(1)) if html else {}
    check(data.get("overview", "").startswith("### What this change does")
          and data["chapters"][0]["md"].startswith("Chapter G1") and "findings" not in data["chapters"][0] and "SEC-1" not in html
          and data["story"] == "The story of the change." and "Writing" not in data["story"]
          and data["linkBase"].startswith("https://github.com/acme/app/blob/"),
          "the page holds the overview and chapters without the review findings, and links lines to the PR")
    record = json.load(open(task + "/walkthrough.json")) if os.path.exists(task + "/walkthrough.json") else {}
    walk = json.loads(e.flow("status", "--json")).get("walkthrough") or {}
    check(record.get("story") == data.get("story") and record.get("chapters") == data.get("chapters")
          and record["kind"] == "review" and walk.get("fresh") and walk["diff"] == record["diff"]
          and walk["html"] == "walkthrough.html",
          "the same data is written as walkthrough.json, and status says it describes the current code")
    sections = {c["id"]: c for c in data.get("sections", [])}
    check(list(sections) == ["surface", "flows", "rules", "underneath", "feel", "risk", "raise"] and not sections["feel"]["md"]
          and all(e.n("doc-" + k) == 1 and sections[k]["md"] == "### About %s\n\nThe %s section.\n" % (k, k)
                  and sections[k]["check"] == {"claims": 3, "flagged": 0, "unconfirmed": 0, "disputed": 0}
                  for k in sections if k != "feel")
          and data["sections"][0]["title"] == "Contract: what users and clients touch"
          and data.get("reviews", {}).get("href") == "findings.md" and data["reviews"]["summary"],
          "the page reads overview, what the user sees, how it works, its rules, what changed underneath, platform risk, then "
          "worth raising, each checked, and links what the agent reviews found; Feel waits for a test pass")
    check(e.n("doc-check") == 9 and e.n("doc-revise") == 1 and "--search" in open(e.count + "/doc-check-args").read()
          and "(not confirmed in the code)" in data["chapters"][0]["md"]
          and data["chapters"][0]["check"] == {"claims": 3, "flagged": 1, "unconfirmed": 1, "disputed": 0}
          and data["overviewCheck"] == {"claims": 3, "flagged": 0, "unconfirmed": 0, "disputed": 0}
          and data["testing"] == "1. Open the average page and check the number.\n" and "Codex" not in data["chapters"][0]["md"],
          "Codex checks every part against the code with web search, Claude revises only the part it flags, and only the part between the markers reaches the page")
    # Another flow writing the same walkthrough (design.md section 43): a second one waits for it, saying so once, and
    # then builds the page, never refusing and never racing it. The stand-in writer ends once the wait has been said.
    def writer_meanwhile(command, *a):
        seen = len(events(e, "review-feature"))
        until = os.path.join(e.count, "holder-runs")
        open(task + "/.lock-doc", "w").write("%d %s" % (outside_holder(until), command))
        p = subprocess.Popen([FLOW] + list(a), cwd=e.repo, env=e.env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             text=True)
        said = any(x.get("state") == "started" for x in said_waiting(e, "review-feature", seen,
                                                                     alive=lambda: p.poll() is None))
        os.remove(until)
        try:
            out = p.communicate(timeout=FLOW_TIMEOUT_S)[0]
        except subprocess.TimeoutExpired:
            p.kill()
            out = p.communicate()[0] + "\n(still running after %d s)" % FLOW_TIMEOUT_S
        done = [x for x in events(e, "review-feature")[seen:] if x["type"] == "waiting" and x.get("state") == "done"]
        if os.path.exists(task + "/.lock-doc"):
            os.remove(task + "/.lock-doc")
        return p.returncode, out, bool(said and done)

    code, out, waited = writer_meanwhile("review", "doc")
    check(code == 0 and waited and "The walkthrough is already being written; this builds the page once that ends." in out
          and "Press Ctrl+C to cancel." in out and e.n("doc-outline") == 1 and os.path.exists(page),
          "flow doc while another flow writes the same walkthrough waits for it, saying so once, then builds the page "
          "(%d, %r)" % (code, out[-400:]))
    os.remove(task + "/walkthrough.html")
    code, out, waited = writer_meanwhile("doc", "review", "--no-triage", "--no-test")
    check(code == 0 and waited and "The walkthrough is already being written; this builds the page once that ends." in out
          and os.path.exists(task + "/walkthrough.html"),
          "a review that finds another flow writing its walkthrough waits for it, then builds the page itself "
          "(%d, %r)" % (code, out[-400:]))
    check((e.n("doc-outline"), e.n("doc-overview"), e.n("doc-chapter")) == (1, 1, 1) and e.n("doc-check") == 9,
          "a rerun on the same code reuses every part and its check, and only rebuilds the page")
    seen = len(events(e, "review-feature"))
    e.flow("doc", "--force")
    check((e.n("doc-outline"), e.n("doc-overview"), e.n("doc-chapter")) == (1, 2, 2),
          "flow doc --force rewrites the overview and chapters but keeps the outline the walk shares")
    prog = [x for x in events(e, "review-feature")[seen:] if x["type"] == "progress"]
    check(prog and all(x["command"] == "doc" and x["label"] == "Write the walkthrough" for x in prog)
          and any((x.get("count") or {}).get("unit") == "parts" for x in prog) and prog[-1]["state"] == "done"
          and json.loads(e.flow("status", "--json"))["working"]["command"] == "doc",
          "flow doc's progress counts the walkthrough's parts as they are written, and ends done (%r)"
          % [(x["step"], x.get("count"), x["state"]) for x in prog])
    open(e.repo + "/calc.js", "a").write("more\n")
    out = e.flow("doc", env={"FAKE_DOC_FAIL": "1"}, expect=1)
    check("could not be written" in out and "Walkthrough:" in out and "could not be written" in open(page).read(),
          "a chapter that fails still leaves a page, marking the gap and saying to rerun")
    check([x for x in events(e, "review-feature") if x["type"] == "progress"][-1]["state"] == "failed",
          "a walkthrough that could not be written ends its progress failed")
    e.flow("doc")
    check(e.n("doc-outline") == 1 and "Chapter G1" in open(page).read(),
          "the next flow doc writes only what is missing (the outline is the last version's, carried)")
    check(e.n("doc-on-claude") >= 7, "the walkthrough page's parts are written by Claude, not Codex")
    e.commit("more")
    chapters = e.n("doc-chapter")
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    check(e.n("doc-outline") == 1 and e.n("doc-chapter") == chapters, "--no-doc skips the page")

    out = e.flow("discuss", "the", "name", "is", "unclear")
    prompt = open(e.count + "/discuss-prompt").read()
    check("someone else's PR" in prompt and "The user's thoughts to start with: the name is unclear" in prompt
          and page in prompt and "1 point" in out and "flow comments" in out,
          "flow discuss on a review records your point as a comment and points to flow comments")
    check("Next: flow triage" in e.flow("status"), "triage is still the next step on a review")
    out = e.flow("comments", stdin="y\n")
    review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1])
    check([c["body"] for c in review["comments"]] == ["Draft for D1."] and "Discussion notes" in open(e.count + "/comment-drafts-prompt").read(),
          "flow comments drafts and posts the discussion's points, even without a triage")

    out = e.flow("followup")
    check("No new commits since your review" in out and e.n("followup-assess") == 0,
          "flow followup waits for the author to push")
    state_path = task + "/state.json"
    st = json.load(open(state_path))
    st["review"]["posted_comments"].append("SEC-9|calc.js|3")
    json.dump(st, open(state_path, "w"))
    threads = e.count + "/threads.json"
    json.dump([{"id": "T9", "isResolved": False, "isOutdated": False, "path": "calc.js", "line": 4, "originalLine": 3,
                "comments": {"nodes": [{"databaseId": 1, "author": {"login": "reviewer"}, "body": "Posted on GitHub, draft long gone.",
                                        "url": "https://github.com/acme/app/pull/7#discussion_r9", "createdAt": "t",
                                        "diffHunk": ""}]}},
               {"id": "T1", "isResolved": False, "isOutdated": False, "path": "calc.js", "line": 20, "originalLine": 20,
                "comments": {"nodes": [{"databaseId": 2, "author": {"login": "reviewer"}, "body": "Draft for D1.",
                                        "url": "https://github.com/acme/app/pull/7#discussion_r1", "createdAt": "t",
                                        "diffHunk": ""},
                                       {"databaseId": 3, "author": {"login": "teammate"}, "body": "Fixed in the next push.",
                                        "url": "https://github.com/acme/app/pull/7#discussion_r3", "createdAt": "t2",
                                        "diffHunk": ""}]}}], open(threads, "w"))
    e.env["FAKE_THREADS"] = threads
    open(e.repo + "/calc.js", "a").write("author fix\n")
    e.commit("address review")
    out = e.flow("followup")
    ledger = json.load(open(task + "/followup/ledger.json"))
    data = json.loads(re.search(r'id="doc-data">(.*?)</script>', open(page).read(), re.S).group(1))
    fu_page = task + "/followup/round-1.html"
    fu_html = open(fu_page).read() if os.path.exists(fu_page) else ""
    check("Round 1: 1 new commit" in out and "Follow-up: %s" % fu_page in out and "../walkthrough.html" in fu_html
          and [p["status"] for p in ledger["points"]] == ["addressed", "open"] and ledger["points"][0]["body"] == "Draft for D1."
          and ledger["points"][1]["id"] == "SEC-9" and ledger["points"][1]["body"] == "Posted on GitHub, draft long gone."
          and e.n("followup-assess") == 1 and e.n("followup-check") == 1 and "Renamed a helper." in fu_html,
          "flow followup checks every posted comment against the author's new commits, with Codex checking the verdicts")
    check([p.get("thread_url") for p in ledger["points"]] == ["https://github.com/acme/app/pull/7#discussion_r1",
                                                              "https://github.com/acme/app/pull/7#discussion_r9"],
          "each followed-up point keeps the GitHub thread it lives in, by its text or else by its place")
    snap = json.loads(e.flow("status", "--json"))
    check([p["thread_url"] for p in snap["followup"]["points"]] == [p["thread_url"] for p in ledger["points"]],
          "flow status --json gives each follow-up point its thread link")
    fu_state = e.state("review-feature")["review"]["followup"]["rounds"][0]
    scoped = fu_state.get("review_dir") or ""
    check("Reviewing this round's changes" in out and "New findings" in out and os.path.isdir(scoped)
          and json.load(open(scoped + "/state.json"))["review"]["pr"]["number"] == 7
          and "New findings in this round" in fu_html and json.load(open(task + "/followup/round-1/findings.json")),
          "flow followup also reviews the round's changes, and its findings appear on the round's page")
    vs = data.get("versions") or []
    applied = json.load(open(task + "/followup/round-1/edits/G1.applied.json"))
    g1 = applied["changes"]
    check([x["v"] for x in vs] == [1, 2] and vs[1]["round"] == 1 and vs[1]["summaries"]["G1"] == ["Now covers the fix."]
          and "Chapter G1 explains" in vs[0]["parts"]["G1"] and "now with the fix" not in vs[0]["parts"]["G1"]
          and [c["op"] for c in g1][:1] == ["replace"] and g1[0]["points"] == ["D1"]
          and "now with the fix" in data["chapters"][0]["raw"] and "Updating G1" not in data["chapters"][0]["raw"]
          and not vs[1]["summaries"].get("overview"),
          "each round adds a version: v1 as first written, v2 changed only by the agent's edits, with its summary per part")
    applied = json.load(open(task + "/followup/round-1/edits/G1.applied.json"))
    check(len(applied["failed"]) == 1 and "did not match its text" in out,
          "an edit that matches no text is left out and reported, never guessed")
    check(data["followupPages"] == [{"round": 1, "href": "followup/round-1.html", "needs": 1}]
          and "followup/round-${ver.round}.html" in open(page).read(),
          "the walkthrough links each round's follow-up page, and each change links to the point it answers there")
    rounds_checks(e, task)
    out = e.flow("followup")
    check("No new commits since round 1" in out and e.n("followup-assess") == 1,
          "a rerun with nothing new from the author does nothing, and the rounds are tracked without any commit to pass")
    open(e.repo + "/calc.js", "a").write("second fix\n")
    open(e.repo + "/extra.js", "w").write("module.exports = 1;\n")
    e.git("add", "extra.js")
    e.commit("second round")
    # The slot's marker file, ignored like a worktree's local stack file, so it is no change of the round's.
    open(e.repo + "/.git/info/exclude", "a").write("docker-compose.dev.yml\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    tests_before = e.n("test")
    out = e.flow("followup")
    check(e.n("test") == tests_before + 1 and "Testing the change end to end" in out and "Failing end to end 0" in out,
          "flow followup tests the author's new code end to end after the round's review, and reports what fails")
    check("Round 2: 1 new commit" in out and "since round 1" in out and e.n("followup-assess") == 2
          and os.path.exists(task + "/followup/round-1.html") and os.path.exists(task + "/followup/round-2.html")
          and e.state("review-feature")["review"]["followup"]["round"] == 2,
          "the next push starts round 2 from where round 1 ended")
    data = json.loads(re.search(r'id="doc-data">(.*?)</script>', open(page).read(), re.S).group(1))
    new = [c for c in data["chapters"] if c["title"] == "New in follow-up round 2"]
    vs = data["versions"]
    check(new and new[0]["files"] == ["extra.js"] and vs[-1]["added"] == [new[0]["id"]] and new[0]["id"] not in vs[1]["parts"]
          and "Chapter %s" % new[0]["id"] in new[0]["raw"] and [x["v"] for x in vs] == [1, 2, 3],
          "a file the round added that no chapter covers gets a new chapter in the next version, and every version stays on the page")
    keys_file, checks_file = e.count + "/doc-update-keys", e.count + "/doc-check-keys"
    open(keys_file, "w").close(); open(checks_file, "w").close()
    out = e.flow("followup", "--force", env={"FAKE_FU_ISSUES": "1"})
    updated = open(keys_file).read().split()
    checked = open(checks_file).read().splitlines()
    seen = open(e.count + "/doc-update-seen").read().splitlines()
    check(e.n("followup-revise") == 1 and updated.count("G1") == 1 and seen[-len(updated):].count("G1 partly") == 1
          and "G1 scoped" in checked and json.load(open(task + "/followup/ledger.json"))["points"][0]["status"] == "partly",
          "when Codex corrects a verdict, each part is updated once, after the correction, and Codex checks what the round changed")
    check(e.n("test") == tests_before + 1, "rerunning a round on the same code reuses its end-to-end pass")
    check("Running round 2 again" in out and "Round 2: 1 new commit" in out and e.n("followup-assess") == 3
          and e.state("review-feature")["review"]["followup"]["round"] == 2 and os.path.isdir(task + "/followup/round-2.previous")
          and len([c for c in data["chapters"] if c["title"] == "New in follow-up round 2"]) == 1,
          "flow followup --force runs the latest round again from where it started, keeping the earlier attempt aside")
    open(keys_file, "w").close(); open(checks_file, "w").close()
    current = e.state("review-feature")["review"]["followup"]["doc_dir"]
    os.remove(current + "/surface.md")
    surface_writes = e.n("doc-surface")
    open(e.repo + "/extra.js", "a").write("module.exports = 2;\n")
    e.commit("third round")
    out = e.flow("followup", "--no-test")
    check(e.n("test") == tests_before + 1 and "Failing end to end 0" in out, "flow followup --no-test skips the pass")
    updated, checked = open(keys_file).read().split(), open(checks_file).read().splitlines()
    new_id = [c for c in data["chapters"] if c["title"] == "New in follow-up round 2"][0]["id"]
    check(e.n("doc-surface") == surface_writes + 1 and "surface" not in updated and "flows" in updated and "risk" in updated,
          "a round writes a reading section the last version lacks in full, and updates the others as edits")
    check("Round 3" in out and "G1" not in updated and new_id in updated and "overview" in updated
          and not any(c.startswith("G1") for c in checked) and "%s scoped" % new_id in checked,
          "a round updates and checks only the parts whose files it changed, plus the overview and manual tests")
    e.git("checkout", "-q", "main")
    open(e.repo + "/mainonly.js", "w").write("someone else's work\n")
    e.git("add", "mainonly.js")
    e.commit("unrelated work on main")
    e.git("checkout", "-q", "feature")
    e.git("merge", "-q", "--no-edit", "main")
    open(e.repo + "/calc.js", "a").write("fourth fix\n")
    e.commit("fourth round")
    out = e.flow("followup")
    rec = e.state("review-feature")["review"]["followup"]["rounds"][-1]
    manifest = open(rec["review_dir"] + "/manifest.md").read()
    check("Round 4" in out and "calc.js" in manifest and "mainonly.js" not in manifest and rec["review_since"] != rec["from"],
          "a round's review sees only the author's own changes, never what a merge from main brought in")
    open(e.repo + "/calc.js", "a").write("fifth fix\n")
    e.commit("fifth round")
    out = e.flow("followup", "--no-test", env={"FAKE_MALFORMED": "review-security", "FAKE_MALFORMED_STICKY": "1"})
    rec = e.state("review-feature")["review"]["followup"]["rounds"][-1]
    found = json.load(open(task + "/followup/round-5/findings.json"))
    check("Round 5" in out and "some of this round's reviews did not finish" in out
          and "review-security.md has no JSON block" in (rec["review_error"] or "")
          and found and not any(f["id"].startswith("SEC-") for f in found),
          "when one of a round's reviews fails, the findings of the reviews that finished are still confirmed and kept")
    check("review-security.md has no JSON block" in open(task + "/followup/round-5.html").read(),
          "the round's page names the review that did not finish")

    b = Env("doc-build")
    b.env["FAKE_AUTOFIX"] = "none"
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", "calc.js")
    b.commit("init")
    b.git("checkout", "-qb", "TEST-1")
    b.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes"})
    b.flow("approve")
    out = b.flow("run")
    check("ready for you" in out and os.path.exists(b.work + "/TEST-1/walkthrough.html"),
          "flow run writes the walkthrough page by default")
    status = b.flow("status")
    check("test the change in the app" in status and "flow discuss" in status and "flow finish" in status,
          "after the run, the next step is testing it and discussing, then finish")
    out = b.flow("discuss")
    check("1 point" in out and "Checking the fixes" in out and "flow test" in out
          and "discussed change\n" in open(b.repo + "/calc.js").read(),
          "flow discuss on your own branch makes the agreed change, checks it, and says to run flow test")
    b.flow("run")
    out = b.flow("finish")
    check("ready to commit" in out and "walk notes" not in out, "flow finish runs without a walk after a discussion")


def review_edit_test():
    print("== discuss on someone else's PR: an edit the user asks for is checked and kept out of the review")
    e = Env("review-edit")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_AUTOFIX="none")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 11)))
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write(open(e.repo + "/calc.js").read().replace("2\n", "two\n", 1))
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    bugs = e.n("review-bugs")
    out = e.flow("discuss", "the", "name", "is", "unclear")
    prompt = open(e.count + "/discuss-prompt").read()
    check("only when the user explicitly asks you to edit the code" in prompt and "@teammate" in prompt
          and "https://github.com/acme/app.git pull/7/head" in prompt and "Never edit code" not in prompt,
          "the review mode line allows an edit only on request and gives the commands that check the PR's head")
    check("Checking the fixes" not in out and not glob.glob(e.work + "/fixes-feature-*") and e.n("review-bugs") == bugs
          and not e.state("review-feature").get("fix_check") and "Uncommitted edits" not in out,
          "a discussion of someone else's PR that edits nothing runs no check and leaves no check pending")

    out = e.flow("discuss", "--new", "fix", "it", "yourself", env={"FAKE_DISCUSS_EDIT": "1"})
    folders = glob.glob(e.work + "/fixes-feature-*")
    fixes = json.load(open(folders[0] + "/state.json")) if folders else {}
    check("Checking the fixes" in out and len(folders) == 1 and "reviewer edit" in open(e.repo + "/calc.js").read()
          and fixes.get("fixes", {}).get("on_pr") and e.n("review-bugs") > bugs and "No code changed" not in out,
          "an edit the user asked for on someone else's PR gets the fixes check when the session ends")
    confirm = open(e.count + "/confirm-findings-last-prompt").read()
    reviewed = open(e.count + "/review-bugs-last-prompt").read()
    check("judged against the snapshot taken before the edits" in confirm and "the PR already had is the author's" in confirm
          and "edits the user made, uncommitted, to someone else's PR" in reviewed,
          "the check reads the user's edits as theirs, and leaves what the PR already had to its author")
    edits_at, comments_at = out.find("Uncommitted edits to @teammate's branch (1):"), out.find("Comment and ask points (1):")
    check(0 <= edits_at < comments_at and "D2 calc.js:11  fixed the name in calc.js" in out[edits_at:comments_at]
          and "D1 [comment] calc.js:2" in out[comments_at:] and "commit and push them yourself" in out
          and "flow reviewed them" in out,
          "the summary lists the uncommitted edits apart from the comment and ask points, and says the user pushes them")

    status = e.flow("status")
    check("stale" not in status and "Next: flow triage" in status and "Your edits: uncommitted" in status,
          "the PR's reviews stay current while the worktree holds exactly those edits, and status names them")
    checked = e.n("review-bugs")
    out = e.flow("review", "--no-triage", "--no-test", "--no-doc", expect=1)
    check("a review would read them as the author's" in out and "point D2" in out and e.n("review-bugs") == checked,
          "flow review refuses while the edits are in the worktree")
    out = e.flow("test")
    check("the app runs them with the PR's code" in out
          and "uncommitted edits from `flow discuss` (point D2)" in open(e.count + "/test-last-prompt").read(),
          "flow test says the app runs the user's edits, and tells the test agent")
    out = e.flow("comments", stdin="y\n")
    posted = open(e.count + "/posted-reviews").read().splitlines() if os.path.exists(e.count + "/posted-reviews") else []
    review = json.loads(posted[-1]) if posted else {"body": "", "comments": []}
    text = "\n".join([review["body"]] + [c["body"] for c in review["comments"]])
    decisions = open(e.count + "/comment-drafts-prompt").read()
    check("Draft for D1." in text and "D2" not in text and "Posted 1 comment" in out and "uncommitted changes" not in out and "leave them out" in out
          and "uncommitted edits from `flow discuss`" in decisions,
          "flow comments posts with the edits in place, and never drafts the change point")

    out = e.flow("followup", env={"FAKE_PR_HEAD": e.git("rev-parse", "main")}, expect=None)
    check("so it stays at" in out and "reviewer edit" in open(e.repo + "/calc.js").read(),
          "flow followup leaves the worktree and the edits alone, and says why it did not pick up the author's commits")

    open(e.repo + "/calc.js", "a").write("by hand\n")
    check("Your edits" not in e.flow("status") and "a review would read them" not in e.flow("review", "--no-triage", "--no-test", "--no-doc", expect=None),
          "once the worktree differs from what the session left, the edits are no longer treated as the session's")


def cross_repo_test():
    print("== one change across two repositories: review, then comments on each PR")
    e = Env("cross")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.env["FAKE_PR_BODY_EXTRA"] = " Companion: https://github.com/acme/sdk/pull/8"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 11)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("1\ntwo\n" + "".join("%d\n" % i for i in range(3, 11)))
    e.commit("change")
    roots = os.path.join(TMP, "cross", "worktrees")
    sdk = os.path.join(roots, "sdk")
    os.makedirs(sdk)
    sdk = os.path.realpath(sdk)
    g = lambda *a: subprocess.run(["git"] + list(a), cwd=sdk, env=e.env, capture_output=True, text=True, check=True)
    g("init", "-q", "-b", "main")
    open(sdk + "/client.py", "w").write("".join("line %d\n" % i for i in range(1, 11)))
    g("add", ".")
    g("commit", "-qm", "init")
    g("remote", "add", "origin", "https://github.com/acme/sdk.git")
    g("checkout", "-qb", "sdk-feature")
    open(sdk + "/client.py", "w").write("line 1\nline two\n" + "".join("line %d\n" % i for i in range(3, 11)))
    g("commit", "-qam", "sdk change")
    e.env["FLOW_WORKTREE_ROOTS"] = roots + "/*"
    task = e.work + "/review-feature"
    out = e.flow("review", "--no-triage", "--no-test")
    manifest = open(task + "/manifest.md").read()
    prompt = open(e.count + "/writing-prompt").read() if os.path.exists(e.count + "/writing-prompt") else ""
    logs = "".join(open(os.path.join(task, "logs", f)).read() for f in os.listdir(task + "/logs") if f.startswith("review-security"))
    check("Linked sdk (%s), the worktree of the companion PR https://github.com/acme/sdk/pull/8" % sdk in out
          and "`calc.js`" in manifest and "`sdk:client.py`" in manifest
          and "Linked repository sdk, part of this change" in logs and "git -C %s diff" % sdk in logs,
          "flow review links the companion PR's worktree on its own, and both repositories are reviewed together")
    bugs = open(task + "/review-bugs.md").read()
    bug_ids = {f["id"]: f["file"] for f in json.loads(re.findall(r"```json\n(.*?)\n```", bugs, re.S)[-1])["findings"]}
    check("Each review runs once per repository" in out and e.n("review-bugs") == 2 and bug_ids == {"BUG-1": "calc.js", "BUG-2": "sdk:client.py"}
          and "### BUG-2: off by one" in bugs and "## Run on linked repository sdk" in bugs
          and os.path.realpath(open(e.count + "/review-bugs-sdk-cwd").read()) == sdk,
          "with a linked worktree the bug review runs once per repository, the linked run inside its worktree, "
          "and the runs merge into one report with unique IDs")
    scoped = {k: open(e.count + "/scoped-" + k).read().split() for k in ("main", "sdk")}
    sec = json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/review-security.md").read(), re.S)[-1])
    check(all("review-security" in v and "simplicity-gate" in v for v in scoped.values())
          and [f["path"] for f in sec["files_reviewed"]] == ["calc.js", "sdk:client.py"]
          and [f["id"] for f in sec["findings"]] == ["SEC-1", "SEC-2"],
          "every skill review and the gate run once per repository, each covering only its own files")
    check(e.n("review-cross-repo") == 1 and "Your scope" not in open(e.count + "/cross-repo-prompt").read()
          and "XR-1" in open(task + "/findings.md").read(),
          "one cross-repository review checks the whole change, and its findings are listed with the rest")
    json.dump({"discuss": "notes", "points": [
        {"id": "D1", "decision": "comment", "file": "calc.js", "line": 2, "note": "on the main repo"},
        {"id": "D2", "decision": "comment", "file": "sdk:client.py", "line": 2, "note": "on the sdk"}]},
        open(task + "/discuss.json", "w"))
    open(task + "/discuss-notes.md", "w").write("# Discussion\n\n```json\n%s\n```\n" % open(task + "/discuss.json").read())
    out = e.flow("comments", stdin="y\n")
    main_review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1])
    sdk_review = json.loads(open(e.count + "/posted-reviews-sdk").read().splitlines()[-1])
    check([c["path"] for c in main_review["comments"]] == ["calc.js"] and [c["path"] for c in sdk_review["comments"]] == ["client.py"]
          and "acme/app/pull/7" in out and "acme/sdk/pull/8" in out,
          "flow comments posts one review per PR, each comment on the PR of the repository its file is in")
    other = Env("cross-with")
    other.env["FAKE_PR_BRANCH"] = "feature"
    other.git("init", "-q", "-b", "main")
    open(other.repo + "/calc.js", "w").write("a\n")
    other.git("add", ".")
    other.commit("init")
    other.git("checkout", "-qb", "feature")
    open(other.repo + "/calc.js", "w").write("b\n")
    other.commit("change")
    out = other.flow("review", "--no-triage", "--no-test", "--with", sdk)
    check("Linked sdk (%s), https://github.com/acme/sdk/pull/8 to this review." % sdk in out
          and "`sdk:client.py`" in open(other.work + "/review-feature/manifest.md").read(),
          "flow review --with links a worktree you name")

    # Following up: only the SDK's PR moved, and the round covers its own new commit.
    open(sdk + "/client.py", "a").write("sdk fix\n")
    g("commit", "-qam", "sdk fix")
    out = e.flow("followup")
    rd = task + "/followup/round-1"
    rec = e.state("review-feature")["review"]["followup"]["rounds"][-1]
    check("Round 1" in out and "[sdk] " in open(rd + "/commits.md").read()
          and "+++ b/sdk:client.py" in open(rd + "/changes.diff").read()
          and "`sdk:client.py`" in open(rec["review_dir"] + "/manifest.md").read()
          and "`calc.js`" not in open(rec["review_dir"] + "/manifest.md").read(),
          "a follow-up round tracks the linked PR on its own: its new commit is reviewed even when the main PR did not move")
    check("No new commits since round 1" in e.flow("followup"), "the linked PR's checkpoint moves with the round")

    # Running flow inside the linked worktree uses the task it belongs to.
    r = subprocess.run([FLOW, "link"], cwd=sdk, env=e.env, capture_output=True, text=True)
    check("linked into the task for" in r.stdout and "sdk" in r.stdout and sdk in r.stdout,
          "flow run inside a linked worktree finds the task it is linked into")

    # A linked worktree moved to another branch stops the next command until you decide.
    g("checkout", "-qb", "other-work")
    out = e.flow("findings", expect=1)
    check("is now on branch other-work, not sdk-feature" in out and "flow unlink sdk" in out,
          "a linked worktree switched to another branch is caught before any command uses it")
    out = e.flow("unlink", "sdk")
    check("Unlinked sdk" in out and "No worktrees are linked" in e.flow("link"),
          "flow unlink drops the link, and flow link lists what is linked")
    g("checkout", "-q", "sdk-feature")
    out = e.flow("link", sdk)
    check("Linked sdk (%s, branch sdk-feature)" % sdk in out, "flow link adds a worktree back")

    # The setup question before a review links what you describe.
    term = Env("cross-setup")
    term.env.update({"FAKE_PR_BRANCH": "feature", "FLOW_SETUP": "1", "FLOW_WORKTREE_ROOTS": roots + "/*"})
    term.git("init", "-q", "-b", "main")
    open(term.repo + "/calc.js", "w").write("a\n")
    term.git("add", ".")
    term.commit("init")
    term.git("checkout", "-qb", "feature")
    open(term.repo + "/calc.js", "w").write("b\n")
    term.commit("change")
    out = run_in_terminal([FLOW, "review", "--no-triage", "--no-test"], term, answer_after=b"Press Enter to start.",
                          answer=b"also the sdk worktree\n\n")
    check("Anything to add?" in out and "Linked sdk (%s)" % sdk in out
          and "`sdk:client.py`" in open(term.work + "/review-feature/manifest.md").read(),
          "in a terminal, flow review asks one open question first and links the worktree you describe")


def cross_build_test():
    print("== planning and building one change across two repositories")
    b = Env("cross-build")
    b.env["FAKE_AUTOFIX"] = "none"
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", "calc.js")
    b.commit("init")
    b.git("checkout", "-qb", "TEST-1")
    sdk = os.path.join(TMP, "cross-build", "sdk")
    os.makedirs(sdk)
    sdk = os.path.realpath(sdk)
    g = lambda *a: subprocess.run(["git"] + list(a), cwd=sdk, env=b.env, capture_output=True, text=True, check=True)
    g("init", "-q", "-b", "main")
    open(sdk + "/client.py", "w").write("line 1\n")
    g("add", ".")
    g("commit", "-qm", "init")
    g("remote", "add", "origin", "https://github.com/acme/sdk.git")
    g("checkout", "-qb", "TEST-1")
    out = b.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_LINK": sdk})
    check("Linked sdk (%s): the plan changes it too." % sdk in out, "a plan that names another repository's worktree links it")
    b.flow("approve")
    out = b.flow("run")
    task = b.work + "/TEST-1"
    prompt = open(b.count + "/implement-last-prompt").read()
    st = b.state("TEST-1")
    check("the other side" in open(sdk + "/client.py").read() and "plan and implement its side" in prompt
          and "`sdk:client.py`" in open(task + "/manifest.md").read() and "sdk" in st["stages"]["implement"]["snapshot"]["links"],
          "flow run implements both sides, snapshots both worktrees first, and reviews both")
    b.flow("discuss")
    b.flow("run")
    out = b.flow("finish")
    check(os.path.exists(task + "/pr-sdk.md") and os.path.exists(task + "/pr.md"),
          "flow finish drafts a PR for each repository the change edits")
    b.git("add", "-A")
    b.commit("main side")
    g("add", "-A")
    g("commit", "-qm", "sdk side with sk_test_4eC39HqLyjW")
    os.makedirs(task + "/given")
    open(task + "/given/T1", "w").write("key: sk_test_4eC39HqLyjW\n")
    out = b.flow("pr", stdin="n\n", expect=1)
    check("carries the key or login you gave for T1" in out and "Nothing was pushed" in out and "Push and open" not in out,
          "flow pr refuses a change whose commits carry a key the person gave a test pass, before anything is pushed")
    g("commit", "-q", "--amend", "-m", "sdk side")
    shutil.rmtree(task + "/given")
    seen = len(events(b, "TEST-1"))
    out = b.flow("pr", stdin="n\n", expect=1)
    check("Also sdk: feat(sdk): the client side" in out and "Push and open all 2 PRs?" in out and "Not opened." in out,
          "flow pr offers to open the PR in each repository together")
    opening = [x for x in events(b, "TEST-1")[seen:] if x["type"] == "progress"]
    check([(x["command"], x["step"], x["state"]) for x in opening] == [("pr", 1, "running"), ("pr", 1, "failed")]
          and opening[0]["steps"] == ["Check it is ready to open", "Push and open the PR"],
          "flow pr shows its steps, and a PR not opened never reaches pushing (%r)"
          % [(x["command"], x["step"], x["state"]) for x in opening])


def cross_delta_test():
    print("== the review-fix loop's later rounds review each repository's own fixes")
    b = Env("cross-delta")
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", "calc.js")
    b.commit("init")
    b.git("checkout", "-qb", "TEST-1")
    sdk = os.path.join(TMP, "cross-delta", "sdk")
    os.makedirs(sdk)
    sdk = os.path.realpath(sdk)
    g = lambda *a: subprocess.run(["git"] + list(a), cwd=sdk, env=b.env, capture_output=True, text=True, check=True)
    g("init", "-q", "-b", "main")
    open(sdk + "/client.py", "w").write("line 1\n")
    g("add", ".")
    g("commit", "-qm", "init")
    g("remote", "add", "origin", "https://github.com/acme/sdk.git")
    g("checkout", "-qb", "TEST-1")
    b.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_LINK": sdk})
    b.flow("approve")
    out = b.flow("run", env={"FAKE_AUTOFIX_LINKED": sdk})
    st = b.state("TEST-1")["stages"]["autofix"]
    check("sdk" in (st.get("before_links") or {}) and "sdk" in (st.get("after_links") or {}),
          "each review-fix round snapshots every linked worktree")
    check("these reviews look at only those fixes" in out and e2e_delta_scoped(b, st),
          "a later round reviews only the last round's fixes, in each repository against its own snapshots")
    check(b.n("review-bugs-codex") >= 2 and b.n("delta-review-bugs-codex") >= 1,
          "the open Codex review runs on the whole change and again on the fixes")


def e2e_delta_scoped(b, st):
    prompt = open(b.count + "/delta-review-robustness-prompt").read() if os.path.exists(
        b.count + "/delta-review-robustness-prompt") else ""
    return ("Scope: only the fixes of review-fix round" in prompt
            and (st["before"][:12] in prompt or st["before_links"]["sdk"][:12] in prompt))


def shared_branch_test():
    print("== two repos on the same branch name keep separate tasks")
    a, b = Env("shared-a"), Env("shared-b")
    b.work = a.work
    b.env["FLOW_WORK_DIR"] = a.work
    for e in (a, b):
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("orig\n")
        e.git("add", "calc.js")
        e.commit("init")
        e.git("checkout", "-qb", "TEST-1")
        e.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes"})
    real = os.path.realpath
    check(real(a.state("TEST-1")["worktree"]) == real(a.repo) and real(a.state("TEST-1@repo")["worktree"]) == real(b.repo),
          "the second repo's task goes to a folder named after its repo")
    b.flow("approve")
    check("approve" in a.state("TEST-1@repo")["stages"] and "approve" not in a.state("TEST-1")["stages"],
          "later stages in the second repo use its own folder")


def plan_review_test():
    print("== Fable's plan review: revise until it approves")
    e = Env("plan-review")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", "calc.js")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-1")
    task = os.path.join(e.work, "TEST-1")
    out = e.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_REVIEW": "revise_once"})
    prompt = open(e.count + "/plan-prompt").read()
    check(e.n("plan-review") == 2 and e.n("plan") == 2 and prompt.startswith("RESUME") and "plan-review.md" in prompt
          and "Next: `flow approve`" in out,
          "a revise verdict reopens the planning session with the findings, and the revised plan is reviewed again")
    check("This is round 2. The earlier review is" in open(e.count + "/plan-review-prompt").read()
          and os.path.exists(task + "/plan-review/round-1.md") and os.path.exists(task + "/plan-review/round-2.md"),
          "the second round is given the earlier review, and each round is kept")
    e.flow("approve")
    check(e.state("TEST-1")["stages"]["approve"]["plan_review"] == "approve", "approval records Fable's approval")

    open(task + "/plan.md", "a").write("\nhand edit\n")
    out = e.flow("approve", env={"FAKE_PLAN_REVIEW": "revise"}, expect=1)
    check(e.n("plan-review") == 3 and "Fable has not approved" in out and "--skip-plan-review" in out,
          "approving a hand-edited plan reviews it first, and refuses while Fable asks for changes")
    check("go through them in `flow plan`" in e.flow("status"), "status points back to planning while changes are asked")
    out = e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_NOEDIT": "1"})
    check("plan-review.md" in open(e.count + "/plan-prompt").read() and "Fable's review stands" in out
          and e.n("plan-review") == 4,
          "a plain `flow plan` resumes with the findings, and exiting without changing the plan ends the loop")
    out = e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_NOEDIT": "1"})
    check(e.n("plan-review") == 4, "an unchanged plan is not reviewed again")
    e.flow("approve", "--skip-plan-review")
    check(e.state("TEST-1")["stages"]["approve"]["plan_review"] == "skipped",
          "--skip-plan-review approves without Fable and says so")


def plan_answer_test():
    print("== plan review findings: each answered on its row, the plan revised once all are, kept ones count")
    e = Env("plan-answer")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-70")
    task = os.path.join(e.work, "TEST-70")
    plan_md = os.path.join(task, "plan.md")
    for words in ("export orders as CSV for shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=e.env, capture_output=True, text=True)
    e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise"})
    d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    stop = next((x for x in d["needs_you"] if x["code"] == "plan_revise"), {})
    check(review["verdict"] == "revise" and review["needed"] == ["PLAN-1"] and review["answers"] == {}
          and not review["due"] and not review["answered"] and stop.get("needed") == ["PLAN-1"] and stop.get("due") is False,
          "a review that asks for changes lists the serious finding still to answer, and its stop says so")

    out = e.flow("plan-answer", "PLAN-1", "keep", expect=1)
    check("needs a short reason" in out, "Keep the plan needs a reason, which the next round reads")
    out = e.flow("plan-answer", "PLAN-9", "change", expect=1)
    check("no open finding PLAN-9" in out, "a finding the review did not leave open is refused")
    out = e.flow("revise-plan", expect=1)
    check("1 of the plan review's findings still need an answer" in out, "the plan is not revised before every serious "
          "finding has an answer")
    before = open(plan_md).read()
    ans = json.loads(e.flow("plan-answer", "PLAN-1", "change", "--text", "Reject an empty list", "--json"))
    d = json.loads(e.flow("status", "--json"))
    check(ans["due"] and ans["needed"] == [] and ans["answer"] == "change" and open(plan_md).read() == before
          and d["plan"]["review"]["verdict"] == "revise" and d["plan"]["review"]["answers"]["PLAN-1"]["text"] == "Reject an empty list"
          and d["plan"]["review"]["due"],
          "an answer is recorded at once, beside the plan: the review still stands for the plan as it is, and the "
          "revise is due")
    ans = json.loads(e.flow("plan-answer", "PLAN-1", "undo", "--json"))
    check(not ans["due"] and ans["needed"] == ["PLAN-1"] and json.loads(e.flow("status", "--json"))["plan"]["review"]["answers"] == {},
          "undo takes the answer back")
    e.flow("plan-answer", "PLAN-1", "change")
    reviews = e.n("plan-review")
    out = e.flow("revise-plan")
    told = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]
    check(told["resume"] and "Change the plan for these" in told["prompt"] and '"round": 1' in told["prompt"]
          and "in one pass" in told["prompt"] and "PLAN-1" in told["prompt"],
          "revise-plan has the plan's conversation revise the plan in one pass, for the findings answered Change")
    data = json.loads(re.findall(r"```json\n(.*?)\n```", open(plan_md).read(), re.S)[-1])
    check([(r["id"], r["round"], r["outcome"]) for r in data.get("plan_review_responses") or []] == [("PLAN-1", 1, "changed")],
          "every answer is in the plan's Plan review responses, with its round (%r)" % data.get("plan_review_responses"))
    d = json.loads(e.flow("status", "--json"))
    check(e.n("plan-review") == reviews + 1 and d["plan"]["review"]["verdict"] == "approve" and d["plan"]["ready"]
          and d["next"]["action"] == "approve" and not [x for x in d["needs_you"] if x["code"] == "plan_revise"],
          "then the plan review checks the revised plan again, and it is ready to approve")
    ev = events(e, "TEST-70")
    check([x for x in ev if x["type"] == "command" and x.get("command") == "revise-plan" and x.get("status") == "exit"
           and x.get("code") == 0] and [x for x in ev if x["type"] == "ready" and x.get("code") == "plan_ready"],
          "revise-plan reports its start and end, and the plan ready")

    print("== plan review findings: a finding kept with a reason counts as answered, for the next round and approving")
    open(plan_md, "a").write("\nhand edit\n")
    out = e.flow("approve", "--no-run", env={"FAKE_PLAN_REVIEW": "revise"}, expect=1)
    d = json.loads(e.flow("status", "--json"))
    check("Fable has not approved" in out and "flow plan-answer" in out and d["plan"]["review"]["needed"] == ["PLAN-1"],
          "a finding answered Change that the next round keeps open needs an answer again")
    r = subprocess.run([FLOW, "thread", "plan-review:PLAN-1", "--turn", "--message", "Is this real?"], cwd=e.repo,
                       env=dict(e.env, FAKE_THREAD_REPLY="It holds.\n\nSay how: reject an empty list before the export"),
                       capture_output=True, text=True)
    opening = [json.loads(l) for l in open(e.count + "/thread-turn-prompts")][-1]["prompt"]
    d = json.loads(e.flow("status", "--json"))
    check(r.returncode == 0 and "Plan review thread" in opening and "Keep the plan" in opening
          and "misses the empty list" in opening and "flow approve" not in opening
          and d["plan"]["review"]["agreed"] == {"PLAN-1": "reject an empty list before the export"}
          and d["threads"].get("plan-review:PLAN-1") == 1,
          "Ask opens a thread about that one finding, and the way it settles is kept for Say how")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", browser_dir=os.path.join(TMP, "plan-answer-browser"),
                      env=dict({k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_"))}, PATH=e.env["PATH"],
                               FAKE_PLAN_REVIEW="revise", FAKE_PLAN_ANSWER="yes"))
    try:
        api.route("POST", "/api/tasks/TEST-70/plan-review/answers", {}, {"id": "nope", "answer": "keep"})
        refused = None
    except flowapi.ApiError as x:
        refused = x.code
    check(refused == 400, "the API refuses an answer that is not one")
    reviews = e.n("plan-review")
    code, out = api.route("POST", "/api/tasks/TEST-70/plan-review/answers", {},
                          {"id": "PLAN-1", "answer": "keep", "text": "An empty export is a valid file"})
    check(code == 200 and out["due"] and out["revise"] == {"started": True},
          "the last answer through the API starts the revise by itself (%r)" % out)
    deadline = time.time() + 90
    while time.time() < deadline and (".lock" in locks_held(task) or (json.load(open(os.path.join(
            task, "plan-review-answers.json"))).get("revise") or {}).get("round") != 3
            or json.load(open(os.path.join(task, "plan-review-answers.json")))["revise"].get("status") == "running"):
        time.sleep(0.2)
    text = open(plan_md).read()
    data = json.loads(re.findall(r"```json\n(.*?)\n```", text, re.S)[-1])
    d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    check("- **PLAN-1:** kept: An empty export is a valid file" in text
          and data["plan_review_responses"][-1] == {"id": "PLAN-1", "round": 3, "outcome": "kept",
                                                   "text": "An empty export is a valid file"},
          "the reason is in the plan's Plan review responses, which the next round reads")
    check(e.n("plan-review") == reviews + 1 and review["verdict"] == "revise" and review["answered"]
          and review["kept"] == ["PLAN-1"] and review["needed"] == [] and d["plan"]["ready"]
          and d["next"]["action"] == "approve" and not [x for x in d["needs_you"] if x["code"] == "plan_revise"],
          "the review still raising only what the person kept is answered: no stop, and the plan is ready to approve")
    reviews = e.n("plan-review")
    e.flow("approve", "--no-run", env={"FAKE_PLAN_REVIEW": "revise"})
    check(e.state("TEST-70")["stages"]["approve"]["plan_review"] == "answered" and e.n("plan-review") == reviews,
          "approving needs no --skip-plan-review: it records the review as answered")
    out = e.flow("plan-answer", "PLAN-1", "change", expect=1)
    check("the plan is approved" in out, "once approved, the plan review takes no more answers")
    check(glob.glob(os.path.join(task, "logs", "app-revise-plan-*.log")), "the revise the API started logged its run")

    print("== plan review findings: every one answered, the revise is on the open list and approving starts it")
    e = Env("plan-answer-approve")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-71")
    for words in ("export orders as CSV for shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=e.env, capture_output=True, text=True)
    e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise"})
    e.flow("plan-answer", "PLAN-1", "change", "--text", "Reject an empty list")
    d = json.loads(e.flow("status", "--json"))
    held = [i for i in d["open"]["items"] if "approve" in i["blocks"]]
    check([(i["kind"], i["needs"], i["title"]) for i in held] == [
        ("revise", False, "Flow revises the plan with your answers")] and d["open"]["counts"]["needs"] == 0,
          "the revise due is on the open list: Flow's to do, holding approving, needing nobody (%r)" % held)
    out = e.flow("approve", "--no-run", expect=1)
    check("Every finding has your answer: Flow revises the plan with your answers" in out
          and e.n("plan-revision") == 0, "approving with --no-run starts nothing and says in one line what waits (%s)"
          % out.strip()[-200:])
    reviews = e.n("plan-review")
    out = e.flow("approve")
    d = json.loads(e.flow("status", "--json"))
    check("Flow revises the plan with them first" in out and "Plan approved" in out and e.n("plan-review") == reviews + 1
          and d["plan"]["approved"] and not d["open"]["counts"]["blocks"]["approve"],
          "approving starts the revise itself, the plan review checks it again, and the plan is approved (%s)"
          % out.strip()[-200:])


def plan_match_test():
    print("== plan review findings: a repeat is one row, one an open question asks goes under it, an earlier round's "
          "answer carries to the same finding reworded, and is offered once the plan text it rested on changed")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    f = lambda i, title, problem="", criteria=None, **kw: dict({"id": i, "severity": "medium", "status": "open",
                                                                 "title": title, "problem": problem,
                                                                 "consequence": "...", "suggestion": "...",
                                                                 "criteria": criteria or []}, **kw)
    # The registry alone: anchors by criteria, the plan text an answer rested on.
    kept = {"id": "PLAN-1", "round": 1, "title": "The average of an empty list is unspecified",
            "problem": "An empty order list has no average defined.", "criteria": ["A1"], "outcome": "kept",
            "answer": "keep", "text": "A dash is shown"}
    again = f("PLAN-4", "No average is defined for an empty list", "An empty order list has no defined average.",
              ["A1"])
    plan = {"A1": "The average of an empty list is 0."}
    got = fc.plan_findings_standing([again], [kept], plan_at=lambda n: plan, plan_now=plan)["earlier"]
    check(got.get("PLAN-4", {}).get("tier") == fc.CARRIED and got["PLAN-4"]["id"] == "PLAN-1",
          "reworded under a new id at the same criterion, the plan text unchanged: carried (%s)" % got)
    got = fc.plan_findings_standing([again], [kept], plan_at=lambda n: plan,
                                    plan_now={"A1": "An empty list shows a dash."})["earlier"]
    check(got.get("PLAN-4", {}).get("tier") == fc.EARLIER and got["PLAN-4"]["unchanged"] is False,
          "the plan text it rested on changed: offered, not carried (%s)" % got)
    check(fc.plan_findings_standing([dict(again, criteria=["A2"])], [kept], plan_at=lambda n: plan,
                                    plan_now=plan)["earlier"] == {},
          "a finding about another criterion is never the same one")
    got = fc.plan_findings_standing([again], [kept], plan_at=lambda n: None, plan_now=plan)["earlier"]
    check(got.get("PLAN-4", {}).get("unchanged") is None and got["PLAN-4"]["tier"] == fc.EARLIER,
          "a round whose plan was not kept: not known to stand, so offered")

    e = Env("plan-match")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-140")
    task = os.path.join(e.work, "ABC-140")
    plan_md = os.path.join(task, "plan.md")
    for words in ("average the orders of shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=e.env, capture_output=True, text=True)
    first = [f("PLAN-1", "The average of an empty list is unspecified", "An empty order list has no average defined.",
               ["A1"], severity="high"),
             f("PLAN-2", "The average of an empty list is unspecified.", "Nothing says what an empty list averages to.",
               ["A1"]),
             f("PLAN-3", "Rounding of half values is unspecified", "A value of 2.5 may round either way.")]
    e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(first)})
    check(os.path.exists(os.path.join(task, "plan-review", "round-1.plan.md")),
          "the plan each round read is kept beside its review")
    d = json.loads(e.flow("status", "--json"))
    stop = next((x for x in d["needs_you"] if x["code"] == "plan_revise"), {})
    check(d["plan"]["review"]["folded"] == {"PLAN-2": "PLAN-1"} and stop.get("findings") == ["PLAN-1", "PLAN-3"]
          and d["plan"]["review"]["needed"] == ["PLAN-1", "PLAN-3"],
          "a repeat goes under the finding it repeats: neither a row, nor on the stop (%r)" % stop.get("findings"))

    def edit_plan(change):
        text = open(plan_md).read()
        blocks = list(re.finditer(r"```json\n(.*?)\n```", text, re.S))
        data = json.loads(blocks[-1].group(1))
        change(data)
        open(plan_md, "w").write(text[:blocks[-1].start()] + "```json\n%s\n```" % json.dumps(data)
                                 + text[blocks[-1].end():])
    # The plan gains an open question that asks what PLAN-3 asks.
    edit_plan(lambda d: d["open_decisions"].append({"id": "Q2", "question": "How are half values rounded?",
                                                    "kind": "behaviour", "answer": None, "options": ["Up", "Down"],
                                                    "when": "The first average that ends in .5.",
                                                    "outcomes": [{"option": "Down", "then": "2.5 shows as 2."}]}))
    d = json.loads(e.flow("status", "--json"))
    q2 = next(q for q in d["plan"]["open_decisions"] if q["id"] == "Q2")
    check(q2.get("when") == "The first average that ends in .5." and q2.get("outcomes") == [
        {"option": "Down", "then": "2.5 shows as 2."}] and "when" not in d["plan"]["open_decisions"][0],
          "an open question carries when it matters and what an answer means, as the plan says them (%r)" % q2)
    review = d["plan"]["review"]
    check(review["folded"] == {"PLAN-2": "PLAN-1"} and review["asks"] == {"PLAN-3": "Q2"}
          and review["needed"] == ["PLAN-1"],
          "one an open question asks goes under the question: one asked (%r)"
          % {k: review.get(k) for k in ("folded", "asks", "needed")})
    out = e.flow("plan-answer", "PLAN-2", "keep", "--text", "x", expect=1)
    check("no open finding PLAN-2" in out, "a repeat takes no answer of its own")
    edit_plan(lambda d: [q.update(answer="half up") for q in d["open_decisions"] if q["id"] == "Q2"])
    d = json.loads(e.flow("status", "--json"))
    check(d["plan"]["review"]["asks"] == {} and d["plan"]["review"]["needed"] == ["PLAN-1", "PLAN-3"],
          "once the question is answered, the finding is asked again on its own")
    e.flow("plan-answer", "PLAN-1", "keep", "--text", "An empty list shows a dash")
    e.flow("plan-answer", "PLAN-3", "change", "--text", "Round half up")
    second = [f("PLAN-4", "No average is defined for an empty list", "An empty order list has no defined average.",
                ["A1"], severity="high"),
              f("PLAN-5", "Half values may round down", "2.5 may round down where it should round up.")]
    e.flow("revise-plan", env={"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(second),
                               "FAKE_PLAN_ANSWER": "yes"})
    responses = json.loads(re.findall(r"```json\n(.*?)\n```", open(plan_md).read(), re.S)[-1])["plan_review_responses"]
    check(sorted((r["id"], r["outcome"]) for r in responses if r.get("round") == 1)
          == [("PLAN-1", "kept"), ("PLAN-2", "kept"), ("PLAN-3", "changed")],
          "the repeat is recorded with its lead's answer (%r)" % responses)
    d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    check(review["round"] == 2 and review["kept"] == ["PLAN-4"]
          and review["kept_text"] == {"PLAN-4": "An empty list shows a dash"} and "PLAN-4" not in review["earlier"],
          "reworded under a new id, the plan text it rested on unchanged: kept before, not asked (%r)"
          % {k: review.get(k) for k in ("kept", "kept_text", "earlier", "needed")})
    offered = review["earlier"].get("PLAN-5") or {}
    # Alike but further apart (tier c): the plan review's confirm pass was given it with the earlier finding and said
    # it is the same one, so the earlier answer carries as tier b does. That answer was a Change the review still
    # raises, so it is asked again with that answer beside it (a Keep would have been "Kept before": day_journey_test).
    check(review["needed"] == ["PLAN-5"] and offered.get("id") == "PLAN-3" and offered.get("answer") == "change"
          and offered.get("text") == "Round half up" and offered.get("tier") == "carried"
          and offered.get("by") == "confirmed" and review["changed"] == [],
          "alike but further apart, the same finding by the confirm pass: the earlier Change carries, still asked with "
          "it beside it (%r)" % review["earlier"])
    # The plan text the Keep rested on changes: asked again, the earlier answer offered, said once for the section.
    edit_plan(lambda d: d["acceptance_criteria"][0].update(text="An empty list averages to nothing at all."))
    d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    back = review["earlier"].get("PLAN-4") or {}
    check(review["kept"] == [] and review["needed"] == ["PLAN-4", "PLAN-5"] and back.get("why") == "changed"
          and back.get("unchanged") is False and back.get("text") == "An empty list shows a dash"
          and review["changed"] == [1],
          "the plan text it rested on changed: asked again, the earlier Keep offered (%r)" % review)
    e.flow("plan-answer", "PLAN-4", "keep", "--text", back.get("text") or "x")
    d = json.loads(e.flow("status", "--json"))
    check(d["plan"]["review"]["answers"]["PLAN-4"]["text"] == "An empty list shows a dash"
          and d["plan"]["review"]["needed"] == ["PLAN-5"] and "PLAN-4" not in d["plan"]["review"]["earlier"],
          "keeping it in one click records that answer for this round")
    # What the confirm pass said of an offered earlier answer, by itself: the same carries, another is new, nothing
    # said leaves it offered; the same with the plan text it rested on changed stays offered.
    flow = flow_module("flow_plan_match_test")
    t = stand_in_task("plan-match-same")
    os.makedirs(str(t.p("plan-review")))
    later = [f("PLAN-7", "Ties at half are not rounded up", "A value of 3.5 may round down."),
             f("PLAN-8", "Half values are rounded the wrong way", "2.5 rounds to 2."),
             f("PLAN-9", "The rounding of halves is left open", "Halves may go either way."),
             f("PLAN-10", "Rounding of halves may differ", "A half may round either way.", ["A2"])]
    kept_once = lambda i, n: {"id": "PLAN-%d" % n, "round": 1, "title": "Rounding of half values is unspecified",  # noqa: E731
                              "problem": "A value of 2.5 may round either way.", "criteria": [], "outcome": "kept",
                              "answer": "keep", "text": "Banker's rounding is fine", "tier": "earlier", "why": "reworded",
                              "by": "match", "unchanged": True if i != "PLAN-10" else False}
    before = {x["id"]: kept_once(x["id"], n) for n, x in enumerate(later, 1)}
    json.dump({flow.plan_same_key(later[0], before["PLAN-7"]): {"same": True},
               flow.plan_same_key(later[1], before["PLAN-8"]): {"same": False},
               flow.plan_same_key(later[3], before["PLAN-10"]): {"same": True}},
              open(str(flow.plan_same_path(t)), "w"))
    judged = flow.plan_offers_judged(t, later, before)
    check(judged["PLAN-7"]["tier"] == "carried" and "PLAN-8" not in judged and judged["PLAN-9"]["tier"] == "earlier"
          and judged["PLAN-10"]["tier"] == "earlier",
          "the confirm pass's word on an offered answer: the same carries, another is new, nothing said stays offered, "
          "and the plan text it rested on changed stays offered (%r)" % {k: v["tier"] for k, v in judged.items()})


def plan_sync_test():
    print("== a plan review after the build: what the change already settled is brought into the plan, not asked")
    e = Env("plan-sync")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-130")
    task = os.path.join(e.work, "ABC-130")
    plan_md = os.path.join(task, "plan.md")
    for words in ("export orders as CSV for shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=e.env, capture_output=True, text=True)
    e.flow("plan", "--done")
    e.flow("approve", "--no-run")
    # Built and discussed, as the run and the discussion leave it: the build's stage, where it left the plan, the
    # points decided in discussion, and a decision on the record about the plan's first criterion.
    state = e.state("ABC-130")
    state["stages"]["implement"] = {"status": "done", "inputs": {"plan": state["stages"]["approve"]["plan"]},
                                    "updated": state["stages"]["approve"]["at"]}
    json.dump(state, open(os.path.join(task, "state.json"), "w"))
    open(os.path.join(task, "deviations.md"), "w").write("# Deviations\n\n- Dates in UTC.\n\n```json\n%s\n```\n" % json.dumps(
        {"report": "deviations", "deviations": [{"summary": "Dates are written in UTC with their offset",
                                                 "reason": "the import reads them that way"}], "blocked": False}))
    open(os.path.join(task, "discuss-notes.md"), "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps(
        {"discuss": "notes", "points": [{"id": "D1", "decision": "drop", "note": "the header row stays as it is"},
                                        {"id": "D2", "decision": "change", "status": "applied", "file": "orders.js",
                                         "line": 1, "note": "an export stops at 50,000 rows and says so"}]}))
    last = lambda out: json.loads(([x for x in out.splitlines() if x.startswith("{")] or ["{}"])[-1])
    rec = last(e.flow("record", "--add-decision", "-", "--json", "--no-check", stdin=json.dumps(
        {"question": "Is an empty list exported?", "chosen": "Yes, as a header row only", "about": ["A1"],
         "kind": "behaviour"})))
    check(rec.get("id"), "a decision on the record about the first criterion (%r)" % rec)

    e.flow("plan", "--reopen", "--open-only")
    changing = dict(e.env, FAKE_PLAN_CHANGE="Each row starts with the shop's name.")
    subprocess.run([FLOW, "plan", "--turn", "--message", "add the shop's name to each row"], cwd=e.repo, env=changing,
                   capture_output=True, text=True)
    told = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]["prompt"]
    check("Where this change is: approved, built, discussed" in told and "DEV-1: Dates are written in UTC" in told
          and "D2 (change, applied): an export stops at 50,000 rows" in told and rec.get("id", "?") in told,
          "the plan's conversation hears the change's stage, deviations, discussion and record before it plans")
    subprocess.run([FLOW, "plan", "--turn", "--message", "and keep the date column"], cwd=e.repo, env=changing,
                   capture_output=True, text=True)
    again = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]["prompt"]
    check("Where this change is" not in again, "and hears it once, until it changes")

    finding = lambda i, sev, title, **kw: dict({"id": i, "severity": sev, "status": "open", "title": title,
                                                "problem": "...", "consequence": "...", "suggestion": "..."}, **kw)
    findings = [
        finding("PLAN-1", "high", "Removed members are exported"),
        finding("PLAN-2", "medium", "No limit on rows", answered_by={"source": "discussion", "ref": "D2"}),
        finding("PLAN-3", "medium", "Dates have no zone", answered_by={"source": "deviation", "ref": "DEV-1",
                                                                       "quote": "dates in UTC"}),
        finding("PLAN-4", "medium", "Cites a point nobody made", answered_by={"source": "discussion", "ref": "D9"}),
        finding("PLAN-5", "medium", "The empty export is unspecified", criteria=["A1"]),
        finding("PLAN-6", "medium", "A new question nobody decided", criteria=["A1"], needs_you=True),
        finding("PLAN-7", "medium", "Already in the code", answered_by={"source": "built", "ref": "orders.js:1"}),
        finding("PLAN-8", "medium", "Cites a file that is not there", answered_by={"source": "built", "ref": "../etc/x"}),
        # After the build a change in behaviour is a decision: what one settled is never asked, even while the code
        # lags behind it, whether the finding cites it in its words or the reviewer both cites it and asks.
        finding("PLAN-9", "medium", "The plan still exports nothing for an empty list",
                problem="The plan was not updated after %s; the code still lags." % rec.get("id", "?")),
        finding("PLAN-10", "high", "The code does not follow the decision yet", needs_you=True,
                answered_by={"source": "record", "ref": rec.get("id", "?")}),
    ]
    turns = e.n("plan-revision")
    e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(findings)})
    prompt = open(e.count + "/plan-review-prompt").read()
    check("on a plan changed after the change was approved and built" in prompt and "DEV-1: Dates are written" in prompt
          and "D2 (change, applied)" in prompt and rec.get("id", "?") in prompt,
          "the plan review is given the change's stage, deviations, discussion and record")
    reviews = e.n("plan-review")
    d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    synced = {s["id"]: s for s in review.get("synced") or []}
    settled_ids = ["PLAN-10", "PLAN-2", "PLAN-3", "PLAN-5", "PLAN-7", "PLAN-9"]
    check(sorted(synced) == settled_ids
          and [synced[i]["source"] for i in ("PLAN-2", "PLAN-3", "PLAN-5", "PLAN-7")] == ["discussion", "deviation", "record", "built"]
          and synced["PLAN-5"]["ref"] == rec.get("id") and synced["PLAN-5"]["by"] == "criteria"
          and [synced["PLAN-9"][k] for k in ("source", "ref", "by")] == ["record", rec.get("id"), "cited"]
          and [synced["PLAN-10"][k] for k in ("source", "ref", "by")] == ["record", rec.get("id"), "review"]
          and all(s["applied"] for s in synced.values()),
          "findings the change settled are listed with their source, a cited source checked to be there (%r)" % synced)
    check(review["needed"] == ["PLAN-1", "PLAN-4", "PLAN-6", "PLAN-8"] and review["verdict"] == "revise"
          and review["current"] and review["live"],
          "only what needs a new decision is asked; the review stands on the plan brought in line (%r)" % review["needed"])
    stop = next((x for x in d["needs_you"] if x["code"] == "plan_revise"), {})
    check(stop.get("findings") == ["PLAN-1", "PLAN-4", "PLAN-6", "PLAN-8"], "the stop lists only the findings asked")
    text = open(plan_md).read()
    data = json.loads(re.findall(r"```json\n(.*?)\n```", text, re.S)[-1])
    said = {r["id"]: r for r in data.get("plan_review_responses") or [] if r.get("outcome") == "synced"}
    sync_turn = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]["prompt"]
    check(sorted(said) == settled_ids
          and said["PLAN-9"]["text"].startswith("As decided on the change's record (%s)" % rec.get("id"))
          and said["PLAN-2"]["text"].startswith("As you decided in discussion (D2)")
          and said["PLAN-3"]["text"].startswith("As built, recorded when it was built (DEV-1): dates in UTC")
          and "Bring plan.md in line" in sync_turn and e.n("plan-revision") > turns,
          "Flow brings the plan in line with them in one pass, each response citing its source in plain words")
    check(e.n("plan-review") == reviews, "a status read starts nothing")
    check("PLAN-2" not in [x for x in d["plan"]["review"]["answers"]], "nothing was answered for the person")
    out = e.flow("plan-answer", "PLAN-2", "keep", "--text", "x", expect=1)
    check("no open finding PLAN-2" in out, "a finding already settled takes no answer")

    print("== a plan review after the build: with only what the change settled left, the plan is approved")
    open(plan_md, "a").write("\nThe shop's name is the first column.\n")
    only = [dict(f, status="resolved") if f["id"] in ("PLAN-1", "PLAN-4", "PLAN-6", "PLAN-8") else f for f in findings]
    out = e.flow("approve", "--no-run", env={"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(only)})
    st = e.state("ABC-130")
    check(st["stages"]["plan-review"]["verdict"] == "approve" and st["stages"]["approve"].get("plan_review") == "approve"
          and not (st.get("replan") or {}).get("open") and "Fable has not approved" not in out,
          "a review that asks only for syncs does not ask for changes: the new plan is approved (%s)" % out[-300:])
    d = json.loads(e.flow("status", "--json"))
    check(d["plan"]["approved"] and not [x for x in d["needs_you"] if x["code"] == "plan_revise"],
          "and nothing about the plan review waits on the person")


def approve_once_test():
    print("== approve: shows its steps, runs once per card, and a SIGTERM stops it cleanly")
    e = Env("approve-once")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", "calc.js")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-40")
    task = os.path.join(e.work, "TEST-40")
    e.flow("plan", "TEST-40", env={"FAKE_PLAN_ANSWER": "yes"})
    plan = os.path.join(task, "plan.md")
    release = os.path.join(TMP, "approve-once-release")

    def edit_plan(words):
        # A behaviour that reads as a label, in the Markdown and the JSON alike: the writing pass has one to reword
        # (the plan's prose alone is only noted, never reworded).
        text = open(plan).read()
        old = json.loads(re.findall(r"```json\n(.*?)\n```", text, re.S)[-1])["acceptance_criteria"][0]["text"]
        open(plan, "w").write(text.replace(old, "%s dialog, member: No invites yet" % words))

    def start():
        return subprocess.Popen([FLOW, "approve", "--no-run"], cwd=e.repo, start_new_session=True,
                                env=dict(e.env, FAKE_SLOW="writing-pass", FAKE_SLOW_SECS="120", FAKE_SLOW_UNTIL=release),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)

    def wait_for(cond, secs=60):
        deadline = time.time() + secs
        while time.time() < deadline and not cond():
            time.sleep(0.1)
        return cond()

    def progress():
        try:
            return json.load(open(os.path.join(task, "progress.json")))
        except (OSError, ValueError):
            return {}

    def pending():
        return glob.glob(os.path.join(task, ".pending", "writing-plan-*.md"))

    edit_plan("The first check")
    passes = e.n("writing-pass")
    p = start()
    try:
        check(wait_for(lambda: e.n("writing-pass") > passes and pending() and progress().get("command") == "approve"),
              "approve starts the writing pass on plan.md")
        w = progress()
        check(w.get("state") == "running" and w.get("step") == 1 and w.get("of") == 2 and w.get("pid") == p.pid
              and w.get("steps") == ["Tidy the plan's wording", "Review the plan"] and w.get("estimate_s"),
              "while it runs, progress.json says approve is on its first step, with its steps and an estimate (%r)" % w)
        d = status_json(e)
        check([r["command"] for r in d["running"]] == ["approve"] and d["next"]["state"] == "running"
              and (d.get("working") or {}).get("command") == "approve",
              "status says approve is running, so the card shows the work instead of the button")
        count = len(events(e, "TEST-40"))
        waited, out = waits_then_cancel(e, task, "approve", "--no-run")
        check(waited and out.count("Waiting for") == 1,
              "a second approve waits its turn, saying so once, and Ctrl+C cancels it (%r)" % out[-300:])
        check(e.n("writing-pass") == passes + 1 and progress().get("pid") == p.pid and progress().get("state") == "running",
              "the second approve started no writing pass and left the running one's progress as it was")
        check(not [x for x in events(e, "TEST-40")[count:] if x["type"] == "progress"],
              "and wrote no progress of its own")
    finally:
        open(release, "w").write("go\n")
        out = p.communicate(timeout=120)[0]
    check(p.returncode == 0 and e.state("TEST-40")["stages"]["approve"]["status"] == "done",
          "the first approve finishes and approves the plan (%s)" % out[-300:])
    mine = [x for x in events(e, "TEST-40") if x["type"] == "progress" and x["command"] == "approve"]
    check([x["label"] for x in mine if x["state"] == "running"][:2] == ["Tidy the plan's wording", "Review the plan"]
          and mine[-1]["state"] == "done" and progress().get("state") == "done",
          "approve's progress went through tidying the wording and reviewing the plan, and ended done (%r)"
          % [(x["label"], x["state"]) for x in mine])
    check(not locks_held(task), "approve lets go of the card when it ends")

    print("== approve: a SIGTERM to its process group ends it as Ctrl+C would")
    os.remove(release)
    edit_plan("The second check")
    p = start()
    try:
        check(wait_for(lambda: pending() and progress().get("pid") == p.pid), "a second approve is tidying the plan")
        os.killpg(p.pid, signal.SIGTERM)
        p.communicate(timeout=60)
    finally:
        if p.poll() is None:
            os.killpg(p.pid, signal.SIGKILL)
    ev = events(e, "TEST-40")
    check(p.returncode == 130 and ev[-1]["type"] == "command" and ev[-1]["command"] == "approve"
          and ev[-1]["status"] == "exit" and ev[-1]["code"] == 130,
          "it exits as stopped, and its exit event is written (%r, %r)" % (p.returncode, ev[-1]))
    check(progress().get("state") == "stopped" and not pending() and not locks_held(task),
          "its progress ends as stopped, its writing pass leaves no file in pending, and the card is free")
    d = status_json(e)
    check((d["next"].get("stopped") or {}).get("action") == "approve" and d["next"]["state"] == "stopped",
          "status says approve stopped, so Try again sends the plan for review again")


def merge_check_test():
    print("== merge check: a merge from the base branch is checked for what it broke, not reviewed again")
    e = Env("mergecheck")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\n")
    open(e.repo + "/docs.md", "w").write("rule one\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-9")
    e.flow("plan", "TEST-9", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run")
    open(e.repo + "/calc.js", "w").write(open(e.repo + "/calc.js").read().replace("b\n", "b from the branch\n"))
    e.flow("run")
    e.git("add", "-A")
    e.commit("the change")
    hooks = os.path.join(e.repo, ".git", "hooks")
    check(all("flow merge-check hook" in open(os.path.join(hooks, h)).read() for h in ("post-merge", "post-commit")),
          "a build task installs the hooks that start the merge check")
    open(os.path.join(hooks, "post-checkout"), "w").write("#!/bin/sh\nexit 0\n")
    check("merge-check" not in e.flow("status").split("Next:")[0], "no merge from the base branch, no merge-check row")
    e.git("checkout", "-q", "main")
    main_calc = open(e.repo + "/calc.js").read().replace("b\n", "b from main\n")
    open(e.repo + "/calc.js", "w").write(main_calc)
    open(e.repo + "/docs.md", "w").write("rule two\n")
    e.commit("main moves on")
    e.git("checkout", "-q", "TEST-9")
    r = subprocess.run(["git", "merge", "-q", "main"], cwd=e.repo, capture_output=True, text=True)
    lines = open(e.repo + "/calc.js").read()
    open(e.repo + "/calc.js", "w").write(re.sub(r"<<<<<<<.*?>>>>>>> main\n", "b resolved by hand\n", lines, flags=re.S))
    e.git("add", "calc.js")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "merge main")
    merge = e.git("rev-parse", "HEAD")
    out = e.flow("status")
    check(r.returncode != 0 and "1 of 1 merges from the base branch not checked: %s" % merge[:12] in out
          and "Next: flow merge-check" in out, "status names the unchecked merge and makes the merge check the next step")
    check("not been checked for what it broke" in e.flow("pr", expect=1), "flow pr refuses an unchecked merge")
    snap = json.loads(e.flow("status", "--json"))
    stop = [x for x in snap["needs_you"] if x["code"] == "merges_unchecked"]
    check(len(stop) == 1 and stop[0]["action"] == "merge-check" and stop[0]["action_label"] == "Check the merge"
          and stop[0]["blocks"] is False and stop[0]["merges"] == [merge] and stop[0]["label"]
          and snap["phase"] != "needs_you",
          "an unchecked merge is a stop the app answers with Check the merge, and it does not hold the card")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith(("FLOW_", "FAKE_"))})
    check(api.action_args("merge-check", {"args": ["--again", "--force", "--from-hook"], "merge": merge[:12]})
          == ["--again", merge[:12]] and api.action_args("run", {"args": ["--force"]}) == ["--force"],
          "the app may pass merge-check only --again and one merge by its hash; other actions keep their flags")
    refused = []
    for bad in ("main", "--again", merge + "0", ["x"]):
        try:
            api.action_args("merge-check", {"merge": bad})
        except flowapi.ApiError as x:
            refused.append(x.code)
    check(refused == [400] * 4, "a merge that is not a commit hash (a ref, an option, too long, not text) is a 400")
    task = os.path.join(e.work, "TEST-9")
    confirms = e.n("confirm-findings")
    code, started = api.route("POST", "/api/tasks/TEST-9/actions/merge-check", {}, {"args": ["--force"]})
    for _ in range(300):
        if not api.lock_holders(flowapi.Path(task)) and "Reports:" in open(started["log"]).read():
            break
        time.sleep(0.2)
    out = open(started["log"]).read()
    snap = json.loads(e.flow("status", "--json"))
    check(code == 202 and started["started"] == "merge-check"
          and not [x for x in snap["needs_you"] if x["code"] == "merges_unchecked"]
          and any(re.match(r"^merge:MRG@[0-9a-f]{6}$", f["key"]) and f["review"] == "review-merge"
                  and f["verified"] == "confirmed" and f["confirmation_verdict"] == "valid"
                  for f in snap["findings"]["open"]),
          "POST .../actions/merge-check checks the merge: the stop goes, and its findings are open with merge: keys "
          "that name no merge, confirmed against the code (%r)" % snap["findings"]["open"])
    prompt = open(e.count + "/review-merge-last-prompt").read()
    folder = os.path.join(e.work, "TEST-9", "merge-check", merge[:12])
    scope = open(folder + "/scope.md").read() if os.path.exists(folder + "/scope.md") else ""
    check(e.n("review-merge") == 1 and "skills/review-merge/SKILL.md" in prompt and folder + "/scope.md" in prompt,
          "one agent checks the merge with the merge skill and its scope file")
    check("b resolved by hand" in scope.split("## Branch changes")[0] and "### `calc.js`" in scope
          and "- `calc.js`" in scope.split("## Files both sides changed")[1].split("##")[0]
          and "main moves on" in scope and "docs.md" in scope.split("## What came in")[1],
          "the scope has the hand-resolved hunk, the branch change the merge altered, and what came in")
    check("MRG-1" in out and "flow discuss" in out and os.path.exists(folder + "/report.md"),
          "the findings are printed and sent to discuss")
    check(e.n("confirm-findings") == confirms + 1 and "\"Merge check findings\"" in open(e.count + "/confirm-findings-last-prompt").read()
          and len(glob.glob(folder + "/confirmation-*.md")) == 1 and os.path.exists(folder + "/marks.json"),
          "the merge-check command checks what it found against the code, in one pass, kept beside the report")
    key = [l for l in e.flow("finish", expect=1).splitlines() if "merge:MRG@" in l]
    check(bool(key), "flow finish waits for a decision on a high-severity merge finding confirmed against the code")
    for _ in range(3):
        e.flow("status", "--json")
    check("Every merge from the base branch is checked" in e.flow("merge-check") and e.n("review-merge") == 1
          and e.n("confirm-findings") == confirms + 1, "a checked merge is not checked again, nor its findings confirmed again, "
          "and a status read starts no confirmation")
    k = re.search(r"merge:MRG@\w+", key[0]).group(0)
    task = os.path.join(e.work, "TEST-9")
    open(task + "/discuss-notes.md", "w").write("# Discuss\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": [
        {"id": "D1", "decision": "drop", "finding": k, "file": "docs.md", "line": 1, "note": "fine"}]}))
    check("MRG-1" not in e.flow("finish", "--skip-merge-check", expect=None), "a discuss decision settles the merge finding")
    e.git("checkout", "-qb", "side", "main")
    open(e.repo + "/side.txt", "w").write("side\n")
    e.git("add", "side.txt")
    e.commit("side work")
    e.git("checkout", "-q", "TEST-9")
    e.git("merge", "-q", "--no-edit", "side")
    check("Every merge from the base branch is checked" in e.flow("merge-check"),
          "a merge of a branch that is not the base branch is not a base merge")
    e.git("checkout", "-q", "main")
    open(e.repo + "/main2.txt", "w").write("more\n")
    e.git("add", "main2.txt")
    e.commit("main again")
    e.git("checkout", "-q", "TEST-9")
    env = dict(os.environ, FAKE_COUNTER_DIR=e.count, FLOW_WORK_DIR=e.work, FLOW_CLAUDE_BIN=BIN + "/claude",
               FLOW_CODEX_BIN=BIN + "/codex", FAKE_MERGE_FINDINGS="0",
               PATH=BIN + ":" + os.environ["PATH"])
    env.pop("FLOW_NO_MERGE_HOOK")
    subprocess.run(["git", "merge", "-q", "--no-edit", "main"], cwd=e.repo, env=env, check=True, capture_output=True)
    head = e.git("rev-parse", "HEAD")
    for _ in range(100):
        rec = e.state("TEST-9").get("merge_checks", {}).get(head, {})
        if rec.get("status") == "done":
            break
        time.sleep(0.2)
    check(rec.get("status") == "done" and rec.get("findings") == 0 and e.n("review-merge") == 2,
          "a clean merge from the base branch starts the check by itself through the post-merge hook")
    check("done  (2 merges from the base branch, 1 finding; hook on)" in e.flow("status"),
          "status sums up every checked merge and says the hook is on")


def merge_verified_test():
    print("== merge check findings: checked against the code by the command, keyed without the merge, held only once confirmed")
    e = Env("mergeverified")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\n")
    open(e.repo + "/docs.md", "w").write("rule one\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-12")
    e.flow("plan", "ABC-12", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run")
    e.git("add", "-A")
    e.commit("the change")
    task = os.path.join(e.work, "ABC-12")

    def merge_main(path, text):
        e.git("checkout", "-q", "main")
        open(os.path.join(e.repo, path), "w").write(text)
        e.git("add", path)
        e.commit("main moves on")
        e.git("checkout", "-q", "ABC-12")
        e.git("merge", "-q", "--no-edit", "main")
        return e.git("rev-parse", "HEAD")

    def merged_open():
        snap = json.loads(e.flow("status", "--json"))
        return [f for f in snap["findings"]["open"] if f["key"].startswith("merge:")], snap

    first = merge_main("docs.md", "rule two\n")
    confirms = e.n("confirm-findings")
    e.flow("merge-check", env={"FAKE_CONFIRM_FAIL": "1"})
    found, snap = merged_open()
    check(len(found) == 1 and found[0]["verified"] == "unchecked" and "confirmation_verdict" not in found[0]
          and found[0]["key"] not in snap["findings"]["blocking"]
          and not any(found[0]["key"] in (x.get("keys") or []) for x in snap["needs_you"]),
          "a merge finding the confirmation could not check is shown as not checked, and holds nothing up (%r)" % found)
    check(e.n("confirm-findings") == confirms + 1, "the merge-check command ran the confirmation")
    left = [l for l in e.flow("finish", "--skip-merge-check", expect=None).splitlines() if "merge:MRG@" in l]
    check(not left, "flow finish does not wait for a high merge finding nothing checked against the code")
    for _ in range(2):
        e.flow("status", "--json")
    check(e.n("confirm-findings") == confirms + 1, "a status read starts no confirmation")
    e.flow("merge-check")
    found, snap = merged_open()
    key = found[0]["key"] if found else None
    check(len(found) == 1 and found[0]["verified"] == "confirmed" and key in snap["findings"]["blocking"]
          and e.n("confirm-findings") == confirms + 2,
          "the next merge-check confirms what was left unchecked, and a confirmed high one holds the PR (%r)" % found)
    e.flow("merge-check")
    check(e.n("confirm-findings") == confirms + 2, "a confirmed merge check is never confirmed again")

    second = merge_main("main2.txt", "more\n")
    e.flow("merge-check")
    found, _ = merged_open()
    checks = e.state("ABC-12")["merge_checks"]
    check(len(found) == 1 and found[0]["key"] == key and found[0]["review"] == "review-merge"
          and checks[first]["findings"] == checks[second]["findings"] == 1,
          "the same finding raised by two merges is one, under one key that names no merge (%r)" % found)

    third = merge_main("main3.txt", "more\n")
    e.flow("merge-check", env={"FAKE_CONFIRM_VERDICTS": json.dumps({"MRG-1-%s" % third[:7]: "not valid"})})
    found, _ = merged_open()
    check(not found, "the newest merge's check disproving it takes it off the list (%r)" % found)

    merge_main("main4.txt", "more\n")
    e.flow("merge-check")
    found, _ = merged_open()
    check(len(found) == 1 and found[0]["key"] == key, "raised and confirmed again, it is back under its key")
    open(e.repo + "/docs.md", "w").write("rule three\n")
    found, _ = merged_open()
    check(not found, "a merge finding whose code is gone is dropped")
    open(e.repo + "/docs.md", "w").write("rule two\n")
    found, _ = merged_open()
    check(len(found) == 1, "and back while its code stands")

    open(task + "/discuss-notes.md", "w").write("# Discuss\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": [
        {"id": "D1", "decision": "drop", "finding": key, "file": "docs.md", "line": 1, "note": "the docs are fine"}]}))
    merge_main("main5.txt", "more\n")
    e.flow("merge-check")
    found, _ = merged_open()
    check(not found and len(e.state("ABC-12")["merge_checks"]) == 5,
          "a decision on a merge finding stands for the next merge's same finding")

    print("== merge check findings: a decision on one made before the keys lost the merge still carries")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry
    check(flowcarry.plain_key("merge:MRG@1a2b3c") and flowcarry.plain_key("merge:MRG-1@1a2b3c")
          and flowcarry.plain_key("BUG-1@1a2b3c") and not flowcarry.plain_key("review:BUG-1@1a2b3c")
          and flowcarry.prefix("merge:MRG@1a2b3c") == "MRG" and flowcarry.prefix("merge:MRG") == "MRG"
          and flowcarry.prefix("MRG-2") == "MRG",
          "flowcarry knows a merge check's key, old and new, as a finding's")
    lines = ["# Rules", "rule two", "", "more"]
    earlier = {"key": "merge:MRG-1@aaaaaa", "mark": flowcarry.mark(
        {"review": "review-merge@0123456789ab", "id": "MRG-1", "file": "docs.md", "line": 2,
         "title": "the docs still describe the old rule the base branch replaced"}, lines)}
    now = {"key": "merge:MRG@bbbbbb", "review": "review-merge", "id": "MRG-3", "file": "docs.md", "line": 2,
           "title": "the docs still describe the old rule the base branch replaced"}
    m = flowcarry.match_findings([now], [earlier], lambda name: lines)
    check(m.get("merge:MRG@bbbbbb", {}).get("tier") == "carried",
          "a decision kept under an earlier merge's key carries to the same finding from a later merge (%r)" % m)


def verified_items_test():
    print("== verified: a failing test is observed, its explanation marked, and only what is known holds the PR")
    import importlib.machinery
    import importlib.util
    from pathlib import Path
    loader = importlib.machinery.SourceFileLoader("flow_verified_test", FLOW)
    spec = importlib.util.spec_from_loader("flow_verified_test", loader)
    flow = importlib.util.module_from_spec(spec)
    loader.exec_module(flow)
    folder = os.path.join(TMP, "verified-items")
    os.makedirs(folder)

    class T:
        dir = Path(folder)
        kind = "build"
        state = {"stages": {"test": {"scenario_diffs": {"T2": "d1"}}}}

        def p(self, name):
            return self.dir / name
    t = T()
    sc = {"id": "T2", "name": "cancel an order", "via": "ui", "did": "Cancel on order 42", "result": "fail",
          "expected": "the order shows as cancelled", "actual": "it still said active", "file": "src/orders.js", "line": 4}
    open(os.path.join(folder, "test-report.md"), "w").write("# Tests\n\n```json\n%s\n```\n" % json.dumps(
        {"report": "test-report", "scenarios": [dict(sc, id="T1", result="pass"), sc]}))
    raw = flow.scenario_findings(t)[0]
    shown = flow.compact_finding(raw)
    check(raw["confirmation_verdict"] == "observed" and shown["verified"] == "observed" and "explained" not in shown
          and flow.holds_pr(raw), "a failing test is observed, not `valid`, and it still holds the PR (%r)" % shown)
    fe = flow.explain_lib()
    fe.keep_explanations(folder, {fe.scenario_key(sc, "d1"): {
        "title": "Cancelled orders still show as active", "failure_scenario": "A customer cancels and still sees it.",
        "cause": "The list is never refreshed.", "fix": "Refetch the list.", "file": "src/list.js", "line": 9}},
        {fe.scenario_key(sc, "d1")})
    raw = flow.scenario_findings(t)[0]
    shown = flow.compact_finding(raw)
    check(shown["title"] == "Cancelled orders still show as active" and shown["verified"] == "observed"
          and shown["explained"] is True and shown["confirmation_verdict"] == "observed" and flow.holds_pr(raw),
          "explained, the failure stays observed and the explanation is marked as the model's, not checked (%r)" % shown)
    cases = [({"confirmation_verdict": "valid"}, "confirmed", True),
             ({"confirmation_verdict": "unsure"}, "unchecked", False),
             ({"confirmation_verdict": "unconfirmed"}, "unchecked", False),
             ({}, "unchecked", False),
             ({"review": "test", "scenario": "T4"}, "observed", True),
             ({"confirmation_verdict": "valid", "verified": "unchecked"}, "unchecked", False)]
    check(all(flow.verified_of(f) == v and flow.holds_pr(f) == held for f, v, held in cases),
          "verified is set by the engine from the verdict, and only confirmed or observed holds the PR")
    check(flow.compact_finding({"key": "merge:MRG@1a2b3c", "id": "MRG-1", "severity": "high", "title": "x"})["verified"]
          == "unchecked", "a merge finding no confirmation covers says so on the status")

    print("== verified: seams go through their cross-repository finding's verdict and decision")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowmulti
    seams = [{"sides": ["api/a.js:1", "web:b.js:2"], "what": "the order id", "ok": True, "finding": None, "title": None},
             {"sides": ["api/a.js:3", "web:b.js:4"], "what": "the status names", "ok": False, "finding": "XR-1", "title": "t"},
             {"sides": ["api/a.js:5", "web:b.js:6"], "what": "the page size", "ok": False, "finding": "XR-2", "title": "t"},
             {"sides": ["api/a.js:7", "web:b.js:8"], "what": "the error codes", "ok": False, "finding": "XR-3", "title": "t"},
             {"sides": ["api/a.js:9", "web:b.js:9"], "what": "the dates", "ok": False, "finding": "XR-4", "title": "t"}]
    standing = {"checked": True, "findings": {"XR-1": {"verified": "confirmed"},
                                              "XR-2": {"verified": "confirmed", "decided": "drop"},
                                              "XR-4": {"verified": "unchecked"}}}
    got = {s["what"]: s for s in flowmulti.checked_seams(seams, standing)}
    check(set(got) == {"the order id", "the status names", "the page size", "the dates"}
          and got["the status names"]["verified"] == "confirmed" and got["the page size"].get("decided") == "drop"
          and got["the dates"]["verified"] == "unchecked" and got["the order id"]["verified"] == "unchecked",
          "a disagreement the check disproved goes, a decided one says so, and the rest say how they are known (%r)" % got)
    got = flowmulti.checked_seams(seams, dict(standing, checked=False))
    check(len(got) == 5 and [s for s in got if s["what"] == "the error codes"][0]["verified"] == "unchecked",
          "before the check covers the review, a disagreement with no finding yet stays, as not checked")
    check(all(s["verified"] == "unchecked" for s in flowmulti.checked_seams(seams, None)),
          "with nothing known, every seam is the review's own word")


def plan_confirm_test():
    print("== plan review findings: their claims about the code are checked in the review's run, and only real ones ask")
    e = Env("plan-confirm")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("export function list() {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-123")
    task = os.path.join(e.work, "ABC-123")
    plan_md = os.path.join(task, "plan.md")
    finding = lambda i, sev, **kw: dict({"id": i, "severity": sev, "status": "open", "title": "finding %s" % i,  # noqa: E731
                                         "problem": "orders.js:1 is read by the export", "consequence": "...",
                                         "suggestion": "..."}, **kw)
    findings = [finding("PLAN-1", "high"), finding("PLAN-2", "medium", about="plan"), finding("PLAN-3", "high"),
                finding("PLAN-4", "medium"), finding("PLAN-5", "low")]
    env = {"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(findings),
           "FAKE_CONFIRM_VERDICTS": json.dumps({"PLAN-3": "not valid", "PLAN-4": "unsure"})}
    for words in ("export orders as CSV for shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=e.env, capture_output=True, text=True)
    confirms = e.n("confirm-findings")
    out = e.flow("plan", "--done", env=env)
    prompt = open(e.count + "/confirm-findings-last-prompt").read()
    # The candidates file is gone once the pass ends: the checks it kept say what was asked.
    kept = glob.glob(os.path.join(task, "plan-review", "confirmation-*.md"))
    asked = [c["id"] for c in json.loads(re.findall(r"```json\n(.*?)\n```", open(kept[0]).read(), re.S)[-1])["checks"]] \
        if kept else []
    check(e.n("confirm-findings") == confirms + 1 and "\"Plan review findings\" applies" in prompt
          and sorted(asked) == ["PLAN-1", "PLAN-3", "PLAN-4"],
          "the plan review's run checks its serious claims about the code in one pass, not the ones about the plan's "
          "own text or the low ones (%r)" % asked)
    check("PLAN-3: dropped" in out and "[not confirmed in the code]" in out, "the review's output says what was dropped")
    for _ in range(2):
        d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    shown = {f["id"]: f for f in review["findings"]}
    check(e.n("confirm-findings") == confirms + 1, "a status read starts no check")
    check(review["verdict"] == "revise" and "PLAN-3" not in shown and review["needed"] == ["PLAN-1", "PLAN-2"]
          and shown["PLAN-1"]["verified"] == "confirmed" and shown["PLAN-2"]["verified"] == "plan"
          and shown["PLAN-4"]["verified"] == "unchecked" and shown["PLAN-4"]["confirmation_verdict"] == "unsure"
          and shown["PLAN-4"]["counts"] is False and shown["PLAN-5"]["verified"] == "unchecked",
          "one the code rules out is gone, one left unsure asks nothing, and only confirmed ones and ones about the "
          "plan's text are asked (%r)" % review)

    print("== plan review findings: a check that fails leaves them not checked: to look at, asking nothing")
    open(plan_md, "a").write("\nhand edit\n")
    out = e.flow("approve", "--no-run", env=dict(env, FAKE_CONFIRM_FAIL="1"), expect=1)
    d = json.loads(e.flow("status", "--json"))
    review = d["plan"]["review"]
    shown = {f["id"]: f for f in review["findings"]}
    revise = [x for x in d["needs_you"] if x["code"] == "plan_revise"]
    check("Fable has not approved" in out and review["needed"] == ["PLAN-2"]
          and all(shown[i]["verified"] == "unchecked" and "counts" not in shown[i] for i in ("PLAN-1", "PLAN-3", "PLAN-4"))
          and revise and [i.get("key") for i in revise[0].get("items") or []] == ["PLAN-2"],
          "with no check, the serious code claims are shown marked not checked and ask nothing; only the one about "
          "the plan's own text is asked, by the stop too (%r)" % [review["needed"], revise])

    print("== plan review findings: a plan whose serious claims the code rules out is approved")
    open(plan_md, "a").write("\nanother edit\n")
    e.flow("approve", "--no-run", env=dict(env, FAKE_PLAN_FINDINGS=json.dumps([finding("PLAN-3", "high")])))
    check(e.state("ABC-123")["stages"]["approve"]["plan_review"] == "approve",
          "a review whose only serious finding the code rules out approves the plan")

    print("== plan review findings: a plan whose only serious claim nothing checked is approved")
    e2 = Env("plan-confirm-unchecked")
    e2.git("init", "-q", "-b", "main")
    open(e2.repo + "/orders.js", "w").write("export function list() {}\n")
    e2.git("add", ".")
    e2.commit("init")
    e2.git("checkout", "-qb", "ABC-124")
    for words in ("export orders as CSV for shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e2.repo, env=e2.env, capture_output=True, text=True)
    unchecked = dict(env, FAKE_CONFIRM_FAIL="1", FAKE_PLAN_FINDINGS=json.dumps([finding("PLAN-1", "high")]))
    e2.flow("plan", "--done", env=unchecked)
    d = json.loads(e2.flow("status", "--json"))
    check(d["plan"]["review"]["needed"] == [] and not [x for x in d["needs_you"] if x["code"] == "plan_revise"],
          "a serious finding nothing checked is not needed, and no stop asks for it (%r)" % d["plan"]["review"])
    e2.flow("approve", "--no-run", env=unchecked)
    check(e2.state("ABC-124")["stages"]["approve"]["plan_review"] == "approve",
          "and it does not hold up approving the plan")


def events(e, task):
    path = os.path.join(e.work, task, "events.jsonl")
    return [json.loads(line) for line in open(path)] if os.path.exists(path) else []


def outside_holder(until):
    """A stand-in for another flow holding something: a process no test process waits on, so it is gone (not a
    zombie) once it ends, and it ends when the test removes the file `until`. Returns its pid."""
    open(until, "w").close()
    return int(subprocess.run(["sh", "-c", 'while [ -e "$0" ]; do sleep 0.1; done >/dev/null 2>&1 & echo $!', until],
                              capture_output=True, text=True).stdout)


def said_waiting(e, task, seen, alive=lambda: True, limit=120):
    """Waits until the card's events after the first `seen` say a wait started (or `alive()` turns false); the
    waiting events since then."""
    deadline = time.time() + limit
    while time.time() < deadline and alive():
        new = [x for x in events(e, task)[seen:] if x["type"] == "waiting"]
        if any(x.get("state") == "started" for x in new):
            return new
        time.sleep(0.1)
    return [x for x in events(e, task)[seen:] if x["type"] == "waiting"]


def events_test():
    print("== events: the task folder's events.jsonl records stages, stops, and commands as data")
    e = Env("events")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-30")
    e.flow("plan", "TEST-30")
    ev = events(e, "TEST-30")
    stop = [x for x in ev if x["type"] == "needs_you"]
    check(stop and stop[-1]["code"] == "open_decisions" and stop[-1]["decisions"] == ["Q1"],
          "a plan with an open decision is a needs_you event naming the decision")
    check(ev[-1]["type"] == "command" and ev[-1]["command"] == "plan" and ev[-1]["status"] == "exit"
          and ev[-1]["code"] == 0, "the command's exit is the last event")
    seen = len(events(e, "TEST-30"))
    e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes"})
    check(any(x["type"] == "ready" and x["code"] == "plan_ready" for x in events(e, "TEST-30")),
          "a plan Fable approved is a ready event")
    prog = [x for x in events(e, "TEST-30")[seen:] if x["type"] == "progress"]
    check(prog and all(x["command"] == "plan" and x["steps"] == ["Write the plan", "Review the plan"] for x in prog)
          and [x["phase"] for x in prog if x["state"] == "running"] == ["plan", "plan-review"]
          and prog[-1]["state"] == "done" and len(prog[-1]["took"]) == 2,
          "flow plan's progress: writing the plan, then its review, ending done with how long each took (%r)"
          % [(x["phase"], x["state"]) for x in prog])
    e.flow("approve")
    e.flow("run")
    ev = events(e, "TEST-30")
    check([x["seq"] for x in ev] == list(range(1, len(ev) + 1)), "events are numbered 1, 2, 3, ... in the folder")
    stages = [(x["stage"], x["status"]) for x in ev if x["type"] == "stage"]
    order = lambda item: stages.index(item) if item in stages else -1
    check(0 <= order(("implement", "running")) < order(("implement", "done")) < order(("gate", "running"))
          < order(("gate", "done")) < order(("review-security", "running")) < order(("review-security", "done"))
          < order(("test", "done")), "stage events follow the run: implement, gate, reviews, test")
    check(all(set(x) >= {"seq", "at", "type", "stage", "status", "was"} for x in ev if x["type"] == "stage")
          and ("review-writing", "done") in stages, "every stage event says what it was, including skipped reviews")
    check(not any(x["type"] == "stage" and x["status"] == "pending" and x["was"] is None for x in ev),
          "a stage that only appears as pending is not an event")
    run = [x for x in ev if x["type"] == "command" and x["command"] == "run"]
    check([x["status"] for x in run] == ["start", "exit"] and run[0]["pid"] and run[1]["code"] == 0,
          "flow run's start and exit are events")
    ready = [x for x in ev if x["type"] == "ready" and x.get("code") == "ready_to_test"]
    check(ready and "ready for you" in ready[-1]["message"] and ev.index(ready[-1]) > ev.index(run[0]),
          "the end of the run is a ready_to_test event with the notification's text")
    prog = [x for x in ev if x["type"] == "progress" and x["command"] == "run"]
    check(prog and prog[0]["step"] == 1 and prog[0]["label"] == "Build it" and prog[0]["of"] == 5
          and [x["step"] for x in prog] == sorted(x["step"] for x in prog) and prog[-1]["state"] == "done"
          and {"simplicity", "reviews", "autofix", "test"} <= {x["phase"] for x in prog},
          "flow run's progress: its fixed steps in order, reviews and the test pass among them, ending done (%r)"
          % [(x["phase"], x.get("count"), x["state"]) for x in prog])
    check(any((x.get("count") or {}).get("unit") == "reviews" and x["count"]["of"] >= 2 for x in prog),
          "the review step counts its reviews")
    check(all(set(x) >= {"command", "phase", "step", "of", "label", "started", "eta_s", "last_output", "pid", "state"}
              for x in prog), "every progress event has the one shape")
    working = status_json(e).get("working") or {}
    check(working.get("command") == "run" and working.get("state") == "done" and "idle_s" in working,
          "status carries the last command's progress (%r)" % working)
    count = len(events(e, "TEST-30"))
    e.flow("status")
    e.flow("findings")
    check(len(events(e, "TEST-30")) == count, "read-only commands add no events")
    e.flow("finish", expect=1)
    ev = events(e, "TEST-30")[count:]
    stop = [x for x in ev if x["type"] == "needs_you"]
    check(stop and stop[0]["code"] == "high_findings" and stop[0]["keys"] and stop[0]["keys"][0].startswith("BUG-1@"),
          "finish refusing on an undecided high finding is a needs_you event with its key")
    check(ev[-1]["type"] == "command" and ev[-1]["code"] == 1 and "flow discuss" in ev[-1]["error"],
          "a command that fails ends with an exit event carrying the error")

    print("== events: the unattended run stopping for a high finding is a needs_you event")
    e = Env("events-autopilot")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-31")
    e.flow("plan", "TEST-31", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": True, "run_doc": False}):
        e.flow("approve", expect=1)
    ev = events(e, "TEST-31")
    stop = [x for x in ev if x["type"] == "needs_you"]
    check(stop and stop[-1]["code"] == "high_findings" and not any(x["type"] == "ready" and x.get("code") == "ready_to_test"
                                                                     for x in ev),
          "the run ends with needs_you high_findings, not ready_to_test")
    check(ev[-1]["type"] == "command" and ev[-1]["command"] == "approve" and ev[-1]["code"] == 1,
          "approve, which ran the run, exits with 1 in the log")
    steps = [(x["command"], x["step"], x["state"]) for x in ev if x["type"] == "progress"]
    handed = [i for i, s in enumerate(steps) if s[0] == "approve" and s[2] == "done"]
    check(handed and steps[0][0] == "approve" and all(s[0] == "approve" for s in steps[:handed[0]])
          and steps[handed[0] + 1:handed[0] + 2] == [("run", 1, "running")]
          and all(s[0] == "run" for s in steps[handed[0] + 1:]) and steps[-1][2] == "failed",
          "approve's own steps end done as it hands over, and the run's start from its first step (%r)" % steps)


def status_json(e):
    return json.loads(e.flow("status", "--json"))


def activity_lines(log):
    """The activity file beside a run's log, as its JSON lines ([] when there is none)."""
    path = re.sub(r"\.log$", ".activity.jsonl", str(log))
    return [json.loads(l) for l in open(path)] if os.path.exists(path) else []


def activity_sound(lines):
    """Whether an activity file keeps its contract: times that never go back, kinds Flow knows, plain words (no path,
    no JSON, no command), and every tool call it opened closed by the end."""
    kinds = {"read", "edit", "run", "search", "web", "browser", "say", "helper", "plan", "done", "error"}
    opened, closed, last = set(), set(), 0
    for x in lines:
        if not isinstance(x.get("t"), float) or x["t"] < last:
            return False
        last = x["t"]
        if "close" in x:
            closed.add(x["close"])
            continue
        if x.get("kind") not in kinds or not x.get("text") or re.search(r"[{}`]|/\w+/|\.\w+/|\$ |--", x["text"]):
            return False
        if x.get("open"):
            opened.add(x["open"])
    return opened <= closed


def activity_stream_test():
    print("== activity: every agent run streams, its actions go to an activity file, and its log and final message "
          "are what text mode wrote")
    import importlib.machinery
    import importlib.util
    import uuid
    from pathlib import Path
    e = Env("activity")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    saved = dict(os.environ)
    os.environ.update(e.env)
    try:
        loader = importlib.machinery.SourceFileLoader("flow_activity_test", FLOW)
        spec = importlib.util.spec_from_loader("flow_activity_test", loader)
        flow = importlib.util.module_from_spec(spec)
        loader.exec_module(flow)
        sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
        import flowfailure
        import flowsignin

        class Card:
            kind, test_pass = "build", False

            def __init__(self):
                self.dir = Path(TMP) / "activity" / "card"
                self.worktree = Path(e.repo)
                self.logs = self.dir / "logs"
                self.logs.mkdir(parents=True, exist_ok=True)

            def env(self):
                return dict(os.environ, FLOW_WORKTREE=str(self.worktree), FLOW_TASK_DIR=str(self.dir),
                            CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS="0")

        t = Card()
        prompt = "- Mode: echo\nSay what changed in orders.ts."

        def body(log):
            return open(str(log)).read().split("--- output ---\n", 1)[1]

        seen = {}
        real_spawn = flow.spawn

        def spy(t, cmd, label, **kw):
            seen.update(argv=list(cmd), stdin=kw.get("stdin_prompt"))
            return real_spawn(t, cmd, label, **kw)
        flow.spawn = spy

        def old_run(out_file=None, env=None, swap=None):
            """The run just made, as Flow started it before: Claude in text mode, stdout to out_file or into one file
            with stderr. `swap`: (an argument, what it is instead)."""
            argv = list(seen["argv"])
            if "stream-json" in argv and argv[0] == e.env["FLOW_CLAUDE_BIN"]:
                argv.remove("--verbose")
                argv[argv.index("stream-json")] = "text"
            if swap:
                argv[argv.index(swap[0])] = swap[1]
            log = os.path.join(TMP, "activity", "old-%s.log" % uuid.uuid4().hex[:8])
            stdin = subprocess.DEVNULL
            if seen["stdin"] is not None:
                open(log + ".in", "w").write(seen["stdin"])
                stdin = open(log + ".in")
            with open(log, "w") as fh:
                out = open(out_file, "w") if out_file else fh
                code = subprocess.call(argv, cwd=e.repo, env=dict(t.env(), **(env or {})), stdout=out,
                                       stderr=fh if out_file else subprocess.STDOUT, stdin=stdin)
                if out_file:
                    out.close()
            return code, open(log).read(), open(out_file).read() if out_file else None

        def new_run(mode, out_file=None, env=None, force=None, builtin="claude"):
            os.environ.update(env or {})
            try:
                seen["n"] = seen.get("n", 0) + 1  # a label of its own: logs are named to the second
                proc, log = flow.start_agent(t, "echo%d-%s" % (seen["n"], mode), prompt, mode=mode, out_file=out_file,
                                             session_id=str(uuid.uuid4()) if not force and builtin == "claude" else None,
                                             force=force, builtin=builtin)
                if mode == "live":
                    flow.wait_live((proc, log))
                else:
                    proc.wait()
                return proc, log
            finally:
                for k in env or {}:
                    os.environ.pop(k, None)

        # Claude, log mode (implement, review fixes, the final check, a PR draft): the log after its prompt is what
        # text mode wrote, stderr and the final message, byte for byte.
        warn = "Note: a warning on stderr \u2713"
        proc, log = new_run("log", env={"FAKE_ECHO_ERR": warn})
        argv = seen["argv"]
        check("stream-json" in argv and "--verbose" in argv and "text" not in argv,
              "a Claude run in log mode streams (stream-json), not text (%s)" % " ".join(argv[-6:-1]))
        code, old, _ = old_run(env={"FAKE_ECHO_ERR": warn})
        check(proc.returncode == 0 == code and body(log) == old,
              "its log holds exactly what text mode wrote (%r vs %r)" % (body(log)[-120:], old[-120:]))
        acts = activity_lines(log)
        texts = [x["text"] for x in acts if "text" in x]
        check(texts == ["I'll look at the code first.", "Checking the change", "Reading calc.js", "Editing calc.js",
                        "Checking what changed", "Done: the total now adds the tax.", "Finished"]
              and activity_sound(acts),
              "its activity file says each action in plain words, as it happened: %s" % texts)
        check([x["kind"] for x in acts if "text" in x] == ["say", "plan", "read", "edit", "run", "say", "done"]
              and [x.get("open") for x in acts if "text" in x][1:5] == ["toolu_plan", "toolu_read", "toolu_edit",
                                                                        "toolu_bash"]
              and [x["close"] for x in acts if "close" in x] == ["toolu_plan", "toolu_read", "toolu_edit", "toolu_bash"],
              "each action has its kind, and each tool call is open until its result comes")

        # Claude, result mode (reviews, skill passes): out_file is exactly what text mode printed; the log has stderr.
        out = os.path.join(TMP, "activity", "result.md")
        proc, log = new_run("result", out_file=out, env={"FAKE_ECHO_ERR": warn})
        code, old, old_out = old_run(out_file=out + ".old", env={"FAKE_ECHO_ERR": warn})
        check(proc.returncode == 0 == code and open(out).read() == old_out and body(log) == old,
              "a result run's final message is exactly what text mode printed, and its log its stderr (%r)"
              % open(out).read()[:80])
        check([x["text"] for x in activity_lines(log) if "text" in x][-2:] == ["Done: the total now adds the tax.",
                                                                              "Finished"],
              "and its activity file ends on the agent's own words and Finished")

        # A run that fails: the same exit, out_file and log; a failed result's words also reach the log.
        proc, log = new_run("result", out_file=out, env={"FAKE_ECHO_EXIT": "3"})
        code, old, old_out = old_run(out_file=out + ".old", env={"FAKE_ECHO_EXIT": "3"})
        check(proc.returncode == 3 == code and open(out).read() == old_out and body(log) == old + old_out,
              "a failed result run exits the same, with the same final message, which its log now holds too")
        check(activity_lines(log)[-1]["kind"] == "error" and activity_lines(log)[-1]["text"] == "Stopped on an error",
              "its activity ends on an error, in plain words")
        proc, log = new_run("log", env={"FAKE_ECHO_EXIT": "3"})
        code, old, _ = old_run(env={"FAKE_ECHO_EXIT": "3"})
        check(proc.returncode == 3 == code and body(log) == old, "a failed log run exits the same with the same log")

        # A usage limit and an ended sign-in: what Flow reads in the log to say why still finds them.
        for mode in ("log", "result"):
            proc, log = new_run(mode, out_file=out if mode == "result" else None, env={"FAKE_AUTH": "claude-limit"})
            why = flowfailure.explain_log("the step exited with code 1; see %s" % log, str(log), "claude")
            check(proc.returncode == 1 and why["cause"] == "limit" and "hit your limit" in why["line"]
                  and activity_lines(log)[-1]["text"] == "Stopped: the usage limit is reached",
                  "%s mode: a usage limit is still found in the log (%s), and the activity says so" % (mode, why))
            proc, log = new_run(mode, out_file=out if mode == "result" else None, env={"FAKE_AUTH": "claude-ended"})
            run = flowsignin.read_run("claude", str(log), proc.returncode)
            check(proc.returncode == 1 and run["failure"] and "reached its time limit" in run["failure"]
                  and activity_lines(log)[-1]["text"] == "Stopped: the sign-in has ended",
                  "%s mode: an ended sign-in is still found in the log, and the activity says so" % mode)
            if mode == "result":
                check(open(out).read().startswith("Failed to authenticate"),
                      "result mode: the sign-in's words are its final message, as text mode printed them")
        proc, log = new_run("log", env={"FAKE_AUTH": "claude-warn"})
        check(flowsignin.read_run("claude", str(log), 0)["warning"], "Claude's warning that a sign-in ends soon is still read")

        # Live (the test pass): the log is rendered as before, and the actions go to the activity file too.
        proc, log = new_run("live")
        acts = activity_lines(log)
        check("Claude finished (success)" in body(log) and "* Read: " in body(log)
              and [x["text"] for x in acts if "text" in x][:3] == ["I'll look at the code first.", "Checking the change",
                                                                   "Reading calc.js"]
              and acts[-1]["kind"] == "done" and activity_sound(acts),
              "a live run's log is rendered as before, and its actions reach its activity file")

        # Codex with --json (a step a person put on Codex): its log is its events as they came; its actions are the
        # same plain words, through its adapter.
        uuidish = lambda s: re.sub(r'"(?:m\d+|[0-9a-f]{8}-[0-9a-f-]{27})"', '"x"', s)  # noqa: E731
        proc, log = new_run("log", force="codex")
        rc, old, _ = old_run()
        acts = activity_lines(log)
        check("--json" in seen["argv"] and proc.returncode == 0 == rc and uuidish(body(log)) == uuidish(old)
              and '"thread.started"' in body(log),
              "a Codex --json run's log is its own events, as before")
        check([x["text"] for x in acts if "text" in x] == ["Done: the total now adds the tax.", "Finished"]
              and activity_sound(acts), "and its actions are Flow's plain words: %s" % acts)

        # A Codex review (no --json): its final message saved with -o and its words in the log as before; its actions
        # read from what it says on stderr.
        out = os.path.join(TMP, "activity", "codex-review.md")
        proc, log = new_run("result", out_file=out, builtin="codex", env={"FAKE_CODEX_SAYS": "1"})
        check("--json" not in seen["argv"], "a Codex review is the command it always was (no --json)")
        rc, old, _ = old_run(env={"FAKE_CODEX_SAYS": "1"}, swap=(out, out + ".old"))
        acts = activity_lines(log)
        check(proc.returncode == 0 == rc and open(out).read() == open(out + ".old").read()
              and sorted(body(log).splitlines()) == sorted(old.splitlines()) and "tokens used" in body(log),
              "a Codex review's final message and log are what they were (its stderr and stdout, in the log)")
        check([x["text"] for x in acts if "text" in x] == ["Reading calc.js", "Running the tests",
                                                           "The review is written.", "Finished"]
              and activity_sound(acts), "and its actions come from its own words, those naming a file left out (the "
              "plain-words gate): %s" % [x.get("text") for x in acts])

        # Gemini (its stand-in; the CLI itself is not on this Mac): its stream is kept and read the same way.
        proc, log = new_run("log", force="gemini")
        acts = activity_lines(log)
        check(proc.returncode == 0 and '"type": "init"' in body(log)
              and [x["text"] for x in acts if "text" in x] == ["Done: the total now adds the tax.", "Finished"],
              "a Gemini run's log is its own events, and its actions are the same plain words")
    finally:
        os.environ.clear()
        os.environ.update(saved)

    # The whole build, end to end: every agent run of `flow run` leaves an activity file that ends on Finished, and
    # the run ends as it always did.
    e.git("checkout", "-qb", "TEST-80")
    e.flow("plan", "TEST-80", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    out = e.flow("run", env={"FAKE_CODEX_SAYS": "1", "FAKE_AUTOFIX": "none"})
    logs = os.path.join(e.work, "TEST-80", "logs")
    runs = sorted(f for f in os.listdir(logs) if f.endswith(".log")
                  and open(os.path.join(logs, f)).readline().startswith(("$ %s/claude" % BIN, "$ %s/codex" % BIN)))
    files = {f: activity_lines(os.path.join(logs, f)) for f in runs}
    labels = {f.rsplit("-", 2)[0] for f in runs}
    check({"implement", "gate", "review-bugs", "review-security", "doc-overview"} <= labels
          and all(files[f] and files[f][-1]["kind"] == "done" and activity_sound(files[f]) for f in runs),
          "every agent run of a build has its activity file, ending on Finished (%s)"
          % [(f, [x.get("text") for x in files[f]]) for f in runs if not (files[f] and activity_sound(files[f]))])
    check(any(x.get("text") == "Reading calc.js" for x in files[next(f for f in runs if f.startswith("review-security"))]),
          "a Codex review's actions are read from its own words")
    check("ready for you" in out and not [x for x in status_json(e)["needs_you"] if x["code"] == "review_failed"],
          "the build runs through as before (%s)" % out.strip()[-200:])


def signin_test():
    print("== sign-ins: Claude's warning and a refused sign-in reach doctor, and a refused one stops the card until it runs again")
    e = Env("signin")
    state = os.path.join(HOME, ".local", "state", "flow", "signins.json")
    if os.path.exists(state):
        os.remove(state)
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-70")
    e.flow("plan", "TEST-70", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_AUTH": "claude-warn"})

    def doctor_item(tool, env=None):
        items = json.loads(e.flow("doctor", "--json", "--offline", env=env, expect=None))
        return next(i for i in items if i["id"] == "signin.%s" % tool)

    c = doctor_item("claude")
    day = lambda n: time.strftime("%Y-%m-%d", time.gmtime(time.time() + n * 86400))  # fake_agent's claude-warn days
    check(c["level"] == "ok" and c["signin"] == {"state": "ends_soon", "from": day(1), "ends": day(4),
                                                    "source": "run"}
          and "ends between %s and %s" % (day(1), day(4)) in c["message"] and "claude setup-token" in c["message"],
          "Claude's warning in a run's output reaches doctor: still signed in, with the days its sign-in ends between")
    soon = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() + 2 * 86400))
    c = doctor_item("claude", env={"FAKE_LOGIN_EXPIRES": soon})
    check(c["signin"]["source"] == "status" and c["signin"]["ends"] == soon[:10] and c["signin"]["state"] == "ends_soon",
          "`claude auth status`'s loginExpiresAt is what doctor goes by when the CLI says it")
    far = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() + 200 * 86400))
    c = doctor_item("claude", env={"FAKE_LOGIN_EXPIRES": far})
    check(c["level"] == "ok" and "signin" not in c and c["message"] == "claude is signed in",
          "a sign-in that holds for months says nothing more than signed in")
    past = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - 3600))
    c = doctor_item("claude", env={"FAKE_LOGIN_EXPIRES": past})
    check(c["level"] == "fail" and c["signin"]["state"] == "expired" and c["fix"] == "claude auth login"
          and c["action"]["kind"] == "signin", "a sign-in past its end fails doctor, though the CLI still says signed in")

    e.flow("approve")
    out = e.flow("run", env={"FAKE_AUTH": "claude-ended", "FAKE_LOGIN_EXPIRES": far}, expect=1)
    d = status_json(e)
    check("Claude's sign-in on this machine has ended" in out and d["next"]["state"] == "stopped"
          and d["next"]["stopped"]["why"] == "signin_expired" and d["next"]["stopped"]["tool"] == "claude"
          and d["next"]["stopped"]["action"] == "run"
          and "reached its time limit" in d["next"]["stopped"]["error"],
          "a run refused because Claude's sign-in ended stops the card as signin_expired, with Claude, and offers the run again")
    exits = [json.loads(l) for l in open(os.path.join(e.work, "TEST-70", "events.jsonl"))]
    exits = [x for x in exits if x["type"] == "command" and x.get("status") == "exit" and x.get("command") == "run"]
    check(exits[-1].get("signin_expired") == "claude", "the run's exit event says the Claude sign-in was refused")
    # The same ended sign-in stopped another card: the stop shows once, on the card it stopped first.
    peer = os.path.join(e.work, "SHOP-71")
    os.makedirs(peer)
    peer_state = {"title": "Export orders", "signin_stop": {"command": "run", "tool": "claude", "at": "2000-01-01T00:00:00",
                                                             "line": "Login expired"}}
    json.dump(peer_state, open(os.path.join(peer, "state.json"), "w"))
    st = status_json(e)["next"]["stopped"]
    check(st["why"] == "signin_expired" and st.get("first") == {"name": "SHOP-71", "title": "Export orders"}
          and not st.get("others"), "a card the sign-in stopped after another names that one, which carries the stop")
    peer_state["signin_stop"]["at"] = "2999-01-01T00:00:00"
    json.dump(peer_state, open(os.path.join(peer, "state.json"), "w"))
    st = status_json(e)["next"]["stopped"]
    check(not st.get("first") and st.get("others") == 1, "the card it stopped first carries the stop, saying 1 more stopped on it")
    peer_state["signin_stop"]["tool"] = "codex"
    json.dump(peer_state, open(os.path.join(peer, "state.json"), "w"))
    st = status_json(e)["next"]["stopped"]
    check(not st.get("first") and not st.get("others"), "another tool's sign-in is another stop")
    shutil.rmtree(peer)
    c = doctor_item("claude", env={"FAKE_LOGIN_EXPIRES": far})
    check(c["level"] == "fail" and c["signin"]["state"] == "expired" and c["signin"]["source"] == "run",
          "doctor says the sign-in has ended, from the refused run, while the CLI still says signed in")
    new = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() + 300 * 86400))
    c = doctor_item("claude", env={"FAKE_LOGIN_EXPIRES": new})
    check(c["level"] == "ok" and "signin" not in c, "signing in again (a new end) clears it in doctor")
    e.flow("run", env={"FAKE_LOGIN_EXPIRES": new})
    d = status_json(e)
    check(d["next"]["stopped"] is None or d["next"]["stopped"]["why"] != "signin_expired",
          "carrying on: the run starting again ends the stop")
    saved = json.load(open(state))
    check("claude" not in saved, "a run that finishes fine clears what was kept about Claude's sign-in")

    e.flow("run", "--from", "gate", env={"FAKE_AUTH": "codex-ended"}, expect=None)
    saved = json.load(open(state))
    check("refresh token has expired" in (saved.get("codex", {}).get("failed") or {}).get("line", ""),
          "a Codex run refused for an expired refresh token is kept as a Codex sign-in that ended")
    x = doctor_item("codex")
    check(x["level"] == "fail" and x["signin"]["state"] == "expired" and x["fix"] == "codex login --device-auth",
          "and doctor says Codex's sign-in has ended")
    os.remove(state)


def status_json_test():
    print("== status --json: the whole task as data, at every phase of a build")
    e = Env("status-json")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    origin = os.path.join(TMP, "status-json", "origin.git")
    subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
    e.git("remote", "add", "origin", origin)
    e.git("checkout", "-qb", "TEST-40")
    d = status_json(e)
    check(d["task"] is None and d["branch"] == "TEST-40", "with no task yet, status --json says so")

    e.flow("plan", "TEST-40")
    d = status_json(e)
    q = d["plan"]["open_decisions"][0]
    check(d["needs_you"][0]["items"] == [{"key": "Q1", "label": "Round?"}] and d["needs_you"][0]["label"] == "Round?",
          "an open decisions stop lists each question as an item")
    check(d["phase"] == "planning" and [x["code"] for x in d["needs_you"]] == ["open_decisions"]
          and q == {"id": "Q1", "question": "Round?", "recommended": "round half up",
                    "options": ["round half up", "truncate"], "answer": None, "about": []}
          and not d["plan"]["ready"], "an open decision is a stop, with the question, the recommended answer and the "
                                      "answers to choose between")
    check(d["next"]["action"] == "plan", "while a decision is open, the next step is the plan, not approve")
    check(d["next"]["state"] == "needs_you" and d["next"]["stopped"] is None,
          "an open decision in the plan is the person's: the Next panel's state is needs_you")
    check(d["plan"]["acceptance_criteria"] == ["The average of an empty list is 0.", "Other averages are unchanged."]
          and d["plan"]["scenarios"][0] == {"id": "T1", "name": "average", "how": "open the average page with 2 and 4.",
                                            "expected": "it shows 3.", "proves": ["A2"]} and d["walkthrough"] is None,
          "the plan's acceptance criteria and each scenario's steps and expected result are in status, before the build")
    count = len(events(e, "TEST-40"))
    status_json(e)
    check(len(events(e, "TEST-40")) == count, "status --json adds no events")
    check([x["name"] for x in d["stages"]][:3] == ["plan", "plan-review", "approve"] and d["stages"][0]["status"] == "done",
          "stages start with the plan, which shows as done once plan.md exists")

    e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_REVIEW": "revise_once"})
    d = status_json(e)
    responses = d["plan"]["responses"]
    check(d["plan"]["ready"] and d["plan"]["review"]["verdict"] == "approve" and d["plan"]["review"]["round"] == 2
          and not d["needs_you"], "after Fable's second round approves, the plan is ready and nothing waits on you")
    check(responses == [{"id": "PLAN-1", "outcome": "changed", "text": "round 1"}],
          "plan review responses written only as Markdown are still read")
    subjects = {x["subject"]: x for x in d["decisions"]}
    check(subjects["plan:Q1"]["answer"] == "yes" and subjects["plan-review:PLAN-1"]["question"] == "misses the empty list"
          and subjects["plan-review:PLAN-1"]["answer"] == "changed", "plan answers and review responses are decisions")

    e.flow("approve")
    d = status_json(e)
    check(d["phase"] == "approved" and d["next"]["action"] == "run", "an approved plan not yet run is in phase approved")
    check(d["next"]["state"] == "ready", "an approved plan waits for the person to start the build: ready")
    task = os.path.join(e.work, "TEST-40")
    open(os.path.join(task, ".lock"), "w").write("%d run" % os.getpid())
    d = status_json(e)
    check(d["phase"] == "building" and d["running"] == [{"lock": "run", "command": "run", "pid": os.getpid()}],
          "a live flow run holding the task puts it in phase building")
    check(d["next"]["state"] == "running", "while a run holds the task, the Next panel's state is running")
    os.remove(os.path.join(task, ".lock"))
    open(os.path.join(task, ".lock-discuss"), "w").write("%d discuss" % os.getpid())
    check(status_json(e)["next"]["state"] == "ready", "a conversation holding the task is not the card running")
    os.remove(os.path.join(task, ".lock-discuss"))
    gone = subprocess.Popen(["true"])
    gone.wait()
    json.dump({"command": "run", "phase": "implement", "step": 1, "of": 4, "label": "Writing the code", "state": "running",
               "pid": gone.pid, "started": "2026-01-01T00:00:00"}, open(os.path.join(task, "progress.json"), "w"))
    d = status_json(e)
    check(d["next"]["state"] == "stopped" and d["next"]["stopped"] == {"command": "run", "why": "interrupted", "error": None,
                                                                       "action": "run"},
          "a command whose process ended part-way is stopped, interrupted, and the panel offers it again")
    os.remove(os.path.join(task, "progress.json"))

    e.flow("run")
    d = status_json(e)
    stop = [x for x in d["needs_you"] if x["code"] == "high_findings"]
    key = d["findings"]["blocking"][0] if d["findings"]["blocking"] else ""
    check(d["phase"] == "needs_you" and stop and key.startswith("BUG-1@") and stop[0]["keys"] == [key],
          "a high finding the loop deferred is a stop naming its key, and the card needs you")
    check(d["next"]["state"] == "needs_you", "a stop that holds the card is the Next panel's needs_you")
    f = next(x for x in d["findings"]["open"] if x["key"] == key)
    check(stop and stop[0]["items"] == [{"key": key, "label": f["title"]}] and stop[0]["label"] == f["title"]
          and "@" not in json.dumps([x.get("label") for x in d["needs_you"]]),
          "each stop has a label for people: the finding's title, never its key with the hash")
    check(f["severity"] == "high" and f["kind"] in ("judgment", "defect", "cleanup") and f["file"] == "calc.js"
          and f["problem"] and f["deferred_reason"] == "scope", "open findings carry what the app needs to show them")
    check(d["run"]["loop"]["rounds"] == 1 and any(x["decision"] == "deferred" for x in d["run"]["loop"]["ledger"])
          and any(x["subject"] == key and x["answer"] == "deferred" for x in d["decisions"]),
          "the review-fix loop's history and its deferral are in the snapshot")
    t1 = next(x for x in d["test"]["scenarios"] if x["id"] == "T1")
    check(d["test"]["status"] == "done" and t1["video"] == "test-videos/T1.webm"
          and t1["screenshots"] == ["test-shots/T1-1-end.png"] and d["test"]["report"] == "test-report.html",
          "test scenarios come with their video and only the screenshots that exist")
    check(all(x["status"] != "stale" for x in d["stages"]), "nothing is stale right after a run")
    check(d["slot"] == {"number": "1", "url": "http://slot1.localhost:8201", "running": True},
          "the slot's number, URL and state are in the snapshot, for Preview")
    shot = open(os.path.join(e.work, d["task"]["name"], "test-shots", "T1-1-end.png"), "rb").read()
    check(shot.startswith(b"\x89PNG\r\n\x1a\n"), "the stand-in's screenshots are real PNGs")
    ready = [x for x in (json.loads(l) for l in open(os.path.join(e.work, d["task"]["name"], "events.jsonl")))
             if x["type"] == "ready" and x.get("code") == "ready_to_test"]
    check(ready and isinstance(ready[-1]["open_findings"], list) and ready[-1]["autofix"]["rounds"] >= 1
          and ready[-1]["test"]["report"] == "test-report.html" and "failed" in ready[-1]["test"]
          and "deviations" in ready[-1], "the ready event carries its counts and keys, not only the message")
    check(ready[-1]["open_findings"] and "still needed a decision when the run ended" in ready[-1]["message"]
          and "your decision" not in ready[-1]["message"],
          "the logged ready event says what was open then, as history, not that it needs your decision now")
    code = open(e.repo + "/calc.js").read()
    open(e.repo + "/calc.js", "a").write("manual edit\n")
    check({x["name"]: x["status"] for x in status_json(e)["stages"]}["review-security"] == "stale",
          "a code change after the reviews shows them stale")
    open(e.repo + "/calc.js", "w").write(code)

    notes = os.path.join(task, "discuss-notes.md")
    open(notes, "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": [
        {"id": "D1", "decision": "drop", "finding": key, "note": "the input is never empty here"}]}))
    d = status_json(e)
    mine = [x for x in d["decisions"] if x["subject"] == key]
    check(d["phase"] == "ready_to_test" and not d["needs_you"] and not d["findings"]["blocking"],
          "deciding the finding in discuss-notes.md clears the stop: ready to test")
    check(d["next"]["action"] == "finish" and d["next"]["state"] == "ready",
          "built, tested and every finding decided: the change is ready for its pull request")
    state_file = os.path.join(task, "state.json")
    saved = open(state_file).read()
    st = json.loads(saved)
    st["stages"]["finish"] = {"status": "failed", "error": "the finish agent did not write pr.md; see logs/finish.log\nmore"}
    json.dump(st, open(state_file, "w"))
    d = status_json(e)
    check(d["next"]["state"] == "stopped" and d["next"]["stopped"] == {
        "command": "finish", "why": "failed", "error": "the finish agent did not write pr.md; see logs/finish.log",
        "action": "finish"}, "final checks that ended on an error say why, and offer them again")
    st["stages"]["finish"] = {"status": "failed", "error": "verification failed; see finish-report.md",
                              "failed_diff": "code since changed"}
    json.dump(st, open(state_file, "w"))
    d = status_json(e)
    check(d["next"]["stopped"] is None and d["next"]["state"] == "ready",
          "final checks that found problems did not stop; once the code changed, Finish is ready again")
    open(state_file, "w").write(saved)
    check([(x["answer"], x["status"]) for x in mine] == [("deferred", "superseded"), ("drop", "current")]
          and mine[1]["reason"] == "the input is never empty here", "a later decision on the same finding supersedes the loop's")

    with machine_settings({"autopilot": True, "run_doc": False}):
        e.flow("finish")
    d = status_json(e)
    check(d["phase"] == "finished" and d["pr"]["url"] == "https://github.com/acme/app/pull/42"
          and d["pr"]["title"] == "fix(calc): correct average", "after finish opens the PR, the card is finished with its URL")
    check(d["next"]["state"] == "ready" and d["next"]["stopped"] is None, "an open pull request is ready: open it or merge it")
    check(isinstance(d["events"], int) and d["events"] > 10, "the snapshot says how many events the log holds")


def autopilot_test():
    print("== build: approve runs to ready to test, letting a failing gate through; finish commits and opens the PR")
    e = Env("autopilot")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    origin = os.path.join(TMP, "autopilot", "origin.git")
    subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
    e.git("remote", "add", "origin", origin)
    e.git("checkout", "-qb", "TEST-20")
    e.flow("plan", "TEST-20", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": True, "run_doc": False}):
        out = e.flow("approve", env={"FAKE_GATE_FAILS": "9"})
        task = os.path.join(e.work, "TEST-20")
        check(e.n("implement") == 3 and "still fails after 2 retries" in out
              and e.state("TEST-20")["stages"]["gate"].get("auto_accepted"),
              "a gate that still fails after its retries is let through instead of stopping the run")
        check("plan may be wrong" not in out and e.n("review-impact") >= 1, "the reviews run after the gate is let through")
        check(e.n("finish") == 0 and "ready for you to test" in out and "simplicity gate was let through" in out,
              "approve runs up to ready to test, not into finish, and says the gate was let through")
        check(not os.path.exists(task + "/walkthrough.html"), "the run skips the walkthrough on your own build by default")
        commits = e.git("rev-list", "--count", "HEAD")
        out = e.flow("finish")
        title = open(task + "/pr.md").read().split("\n", 1)[0][2:].strip()
        check(e.n("finish") == 1 and int(e.git("rev-list", "--count", "HEAD")) == int(commits) + 1
              and e.git("log", "-1", "--format=%s") == title and not e.git("status", "--porcelain", "--", "calc.js"),
              "finish commits the change, titled from the PR draft")
        calls = open(e.count + "/gh-calls").read()
        check("pr create" in calls and "--draft" not in calls and "PR opened: https://github.com/acme/app/pull/42" in out
              and subprocess.run(["git", "rev-parse", "TEST-20"], cwd=origin, capture_output=True).returncode == 0,
              "finish pushes and opens a ready PR without asking")
        out = e.flow("finish")
        check(open(e.count + "/gh-calls").read().count("pr create") == 1 and "pushed to its PR" in out,
              "finishing again on a branch with a PR only pushes")

    print("== build: finish in a repository with no remote stops with one plain sentence, never a traceback")
    e = Env("autopilot-no-remote")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-21")
    e.flow("plan", "TEST-21", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": True, "run_doc": False}):
        e.flow("approve")
        out = e.flow("finish", expect=1)
        calls = open(e.count + "/gh-calls").read() if os.path.exists(e.count + "/gh-calls") else ""
        check("this repository has no remote to push to; add one, then open the pull request again" in out
              and "Traceback" not in out and "pr create" not in calls,
              "the push is not tried, no PR is opened, and it says what to do (%s)" % out[-400:])
        progress = json.load(open(os.path.join(e.work, "TEST-21", "progress.json")))
        check(progress["state"] == "failed", "and its progress ends failed, not left running (%s)" % progress["state"])

    print("== build: with autopilot off, the app's Open the pull request runs flow pr once final checks passed")
    e = Env("manual-pr")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    origin = os.path.join(TMP, "manual-pr", "origin.git")
    subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
    e.git("remote", "add", "origin", origin)
    e.git("checkout", "-qb", "TEST-22")
    e.flow("plan", "TEST-22", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"run_doc": False}):
        e.flow("approve")
        e.flow("run")
        e.flow("finish")
    if e.git("status", "--porcelain"):
        e.git("add", "-A")
        e.commit("the change")
    d = status_json(e)
    check(d["next"]["action"] == "pr" and d["next"]["state"] == "ready" and d["phase"] == "finishing",
          "final checks passed and nothing opened the PR: the next step is the pull request, ready for the person")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([FLOW], e.work, "token", "test")
    # The service runs as flow home would on this machine: with the test's work folder and stand-ins.
    api.command_env = lambda name: dict(e.env)
    code, started = api.route("POST", "/api/tasks/TEST-22/actions/pr", {}, {})
    check(code == 202 and started.get("started") == "pr", "the service starts flow pr as the pr action")
    deadline = time.time() + 120
    while time.time() < deadline and status_json(e).get("phase") != "finished":
        time.sleep(0.5)
    d = status_json(e)
    check(d["phase"] == "finished" and (d.get("pr") or {}).get("url", "").startswith("https://github.com/acme/app/pull/"),
          "flow pr from the app opens the PR, and the change moves to In review")
    if d["phase"] != "finished":
        print("  " + open(started["log"]).read()[-1500:])

    print("== build: the unattended run stops for a high-severity finding")
    e = Env("autopilot-stop")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-21")
    e.flow("plan", "TEST-21", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": True, "run_doc": False}):
        out = e.flow("approve", expect=1)
    check(">> TEST-21 needs you" in out and "high-severity" in out and ">> TEST-21 ready for you to test" not in out,
          "a deferred high-severity finding ends the run with a notification saying so")



def free_port():
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def settled_api(base, token, name, limit=60):
    """GET /api/tasks/<name> until its status is no longer stale (rebuilt in the background), within `limit` s."""
    deadline = time.time() + limit
    code, s = api_call(base, token, "/api/tasks/" + name)
    while isinstance(s, dict) and s.get("stale") and time.time() < deadline:
        time.sleep(0.05)
        code, s = api_call(base, token, "/api/tasks/" + name)
    return s


def api_call(base, token, path, method="GET", body=None, host=None):
    import urllib.error
    import urllib.request
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    if host:
        headers["Host"] = host
    req = urllib.request.Request(base + path, method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else (b"" if method == "POST" else None))
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read().decode()
            try:
                return r.status, json.loads(raw or "null")
            except ValueError:
                return r.status, raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw


def api_test():
    print("== api: flow home serves the desktop app's JSON API, behind a token")
    e = Env("api")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-50")
    e.flow("plan", "TEST-50")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started.get("token")
            check(started["port"] == port and token and len(token) > 20 and started["version"],
                  "flow home start --json gives the port, a token, and the version")
            token_file = os.path.join(HOME, ".local", "state", "flow", "home-token")
            check(oct(os.stat(token_file).st_mode & 0o777) == "0o600", "the token file is readable only by its owner")
            again = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
            check(again["token"] == token, "the token stays the same while the server runs")
            code, _ = api_call(base, None, "/api/tasks")
            code2, _ = api_call(base, "wrong", "/api/tasks")
            code3, _ = api_call(base, token, "/api/tasks", host="evil.example:%d" % port)
            check(code == 401 and code2 == 401 and code3 == 403,
                  "the API refuses a request without the token or with a wrong one, and one with another Host")
            # The board never waits on a card's first status (board_never_waits_test): the card comes in once built.
            for _ in range(100):
                code, data = api_call(base, token, "/api/tasks")
                card = next((x for x in data.get("tasks", []) if x["name"] == "TEST-50"), {}) if code == 200 else {}
                if card.get("progress") and os.path.exists(os.path.join(e.work, "TEST-50", ".pr.json")):
                    break
                time.sleep(0.1)
            check(card.get("pr", {}).get("url") is None and json.load(open(os.path.join(e.work, "TEST-50", ".pr.json")))
                  ["pr"] is None, "a branch with no PR says so, and the answer is cached")
            check(card.get("progress", {}).get("total", 0) > 3 and card["progress"]["done"] >= 1
                  and card["stages"][0] == {"name": "plan", "status": "done"},
                  "a card carries its stages and progress for the board")
            check(code == 200 and card.get("phase") == "planning" and card.get("needs_you") == ["open_decisions"],
                  "the task list gives each card its phase and what waits on you")
            summary = (api_call(base, token, "/api/tasks/TEST-50")[1].get("record") or {}).get("summary") or {}
            check(card.get("record_needs") == (summary.get("open") or 0) + (summary.get("conflicts") or 0),
                  "the task list counts the record's open and conflicting decisions, for the tile's Needs you")
            check(card.get("reached") == {"stage": "planning"},
                  "the task list gives each card the furthest stage it reached, for its board column (%r)"
                  % card.get("reached"))
            os.makedirs(os.path.join(e.work, "BROKEN-1"))
            open(os.path.join(e.work, "BROKEN-1", "state.json"), "w").write('["not a task"]')
            code, data = api_call(base, token, "/api/tasks")
            names = {x["name"]: x for x in data.get("tasks", [])} if code == 200 else {}
            home_log = open(os.path.join(HOME, ".cache", "flow", "home.log")).read()
            check("TEST-50" in names and "could not be read" in names.get("BROKEN-1", {}).get("error", "")
                  and "the card BROKEN-1 could not be read" in home_log and "Traceback" in home_log,
                  "a card whose status read crashes still shows, with why, and the service logs it")
            shutil.rmtree(os.path.join(e.work, "BROKEN-1"))
            code, snap = api_call(base, token, "/api/tasks/TEST-50")
            check(code == 200 and snap["task"]["name"] == "TEST-50" and snap["plan"]["unanswered"] == ["Q1"],
                  "one task's status is flow status --json")
            # The light progress read the app polls every second while a run goes: status's working and drafting.
            kept = os.path.join(e.work, "TEST-50", "progress.json")
            was = open(kept).read() if os.path.exists(kept) else None
            stamp = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime())
            open(kept, "w").write(json.dumps({
                "command": "run", "phase": "implement", "step": 1, "of": 5, "label": "Build it", "state": "running",
                "pid": os.getpid(), "started": stamp, "last_output": stamp, "estimate_s": 1200, "later_s": 0,
                "activity": {"text": "Editing orders.ts", "at": stamp, "kind": "edit", "open": False, "since": None},
                "actions": [{"text": "Editing orders.ts", "at": stamp, "kind": "edit"}], "last_activity": stamp}))
            code, light = api_call(base, token, "/api/tasks/TEST-50/progress")
            full = api_call(base, token, "/api/tasks/TEST-50")[1]
            check(code == 200 and set(light) == {"working", "drafting"} and light["drafting"] is None
                  and light["working"]["activity"]["text"] == "Editing orders.ts"
                  and light["working"]["actions"] == full["working"]["actions"]
                  and light["working"]["state"] == full["working"]["state"] == "running",
                  "GET .../progress answers status's working and drafting, and nothing else (%r)" % light)
            check(api_call(base, None, "/api/tasks/TEST-50/progress")[0] == 401
                  and api_call(base, token, "/api/tasks/NOPE-1/progress")[0] == 404,
                  "the progress read needs the token, and a card that is not there is not found")
            if was is None:
                os.remove(kept)
            else:
                open(kept, "w").write(was)
            code, _ = api_call(base, token, "/api/tasks/..%2Fetc")
            check(code == 404, "a task name that is not a task folder is not found")
            code, ev = api_call(base, token, "/api/tasks/TEST-50/events?after=0")
            check(code == 200 and ev["events"] and ev["last"] == ev["events"][-1]["seq"],
                  "events come with the last seq, to ask for what follows")
            t0 = time.time()
            code, ev2 = api_call(base, token, "/api/tasks/TEST-50/events?after=%d&wait=1" % ev["last"])
            check(code == 200 and ev2["events"] == [] and time.time() - t0 >= 0.9,
                  "asking for later events waits for them, up to the time given")
            code, plan = api_call(base, token, "/api/tasks/TEST-50/files/plan.md")
            code2, _ = api_call(base, token, "/api/tasks/TEST-50/files/state.json")
            check(code == 200 and code2 == 404, "task pages are served through the API, state files are not")
            e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes"})
            code, out = api_call(base, token, "/api/tasks/TEST-50/actions/approve", "POST", {"args": ["--no-run"]})
            check(code == 202 and out["started"] == "approve", "an action starts the flow command and returns at once")
            for _ in range(100):
                if json.loads(e.flow("status", "--json")).get("plan", {}).get("approved"):
                    break
                time.sleep(0.2)
            # A read answers at once with the status built last, marked stale while it is built again: the approve
            # shows once that build is in.
            for _ in range(100):
                code, snap = api_call(base, token, "/api/tasks/TEST-50")
                if snap.get("phase") == "approved" and not snap.get("stale"):
                    break
                time.sleep(0.1)
            check(snap.get("phase") == "approved", "the approve the API started took effect")
            code, out = api_call(base, token, "/api/tasks/TEST-50/walkthrough")
            check(code == 404 and out["reason"] == "no_walkthrough", "before a walkthrough is written, there is none")
            code, out = api_call(base, token, "/api/tasks/TEST-50/actions/run", "POST", {})
            for _ in range(600):
                time.sleep(0.2)
                if code != 202 or (os.path.exists(os.path.join(e.work, "TEST-50", "walkthrough.json"))
                                   and not json.loads(e.flow("status", "--json")).get("running")):
                    break
            code, out = api_call(base, token, "/api/tasks/TEST-50/walkthrough")
            data, info = out.get("data") or {}, out.get("walkthrough") or {}
            check(code == 200 and info.get("fresh") and info["json"] == "walkthrough.json" and info["diff"] == data["diff"]
                  and data["story"] and data["overview"] and [x["id"] for x in data["sections"]] == [
                      "surface", "flows", "rules", "underneath", "feel", "risk", "raise"]
                  and data["chapters"] and isinstance(data["tests"], list) and data["kind"] == "build",
                  "a run the app starts writes the walkthrough, and its data is served for the Behaviour view")
            open(os.path.join(e.repo, "calc.js"), "a").write("later edit\n")
            snap = json.loads(e.flow("status", "--json"))
            check(snap["walkthrough"]["fresh"] is False and snap["walkthrough"]["diff"] == data["diff"],
                  "after the code changes, status says the walkthrough describes older code")
            code, out = api_call(base, token, "/api/tasks/TEST-50/actions/deploy", "POST", {})
            check(code == 404, "an unknown action is refused")
            code, m = api_call(base, token, "/api/machine")
            check(code == 200 and isinstance(m["doctor"], list) and "ready" in m, "the machine's doctor report is served")
            code, cap = api_call(base, token, "/api/capacity")
            began = time.time()
            code2, again = api_call(base, token, "/api/capacity")
            check(code == 200 and isinstance(cap.get("headroom"), int) and cap.get("reason") and cap.get("host")
                  and code2 == 200 and again == cap and time.time() - began < 1,
                  "GET /api/capacity gives this machine's room for more work, kept a few seconds")
            home_access_checks(e, base, port, token, started)
        finally:
            e.flow("home", "stop")


def home_port_test():
    print("== flow home: a home_port another program holds moves the app's service to a free port")
    e = Env("home-port")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    import http.server
    import threading
    class Quiet(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass
    squatter = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=squatter.serve_forever, daemon=True).start()
    taken = squatter.server_address[1]
    record = os.path.join(HOME, ".local", "state", "flow", "home.json")
    try:
        with machine_settings({"home_port": taken}):
            out = e.flow("home", "start", expect=1)
            check("port %d is taken by something else" % taken in out and not os.path.exists(record),
                  "in a terminal, a taken home_port is still an error naming the setting")
            started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
            port = started["port"]
            check(port != taken and started["port_taken"] == taken
                  and json.load(open(record))["port"] == port
                  and api_call("http://127.0.0.1:%d" % port, started["token"], "/api/tasks")[0] == 200,
                  "the app's start (--json) moves to a free port, says which port was taken, and records the move")
            link = e.flow("home", "url").strip()
            again = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
            check(link.startswith("http://localhost:%d/?k=" % port) and again["port"] == port,
                  "flow home url and the next start find the service on the recorded port")
            check("stopped" in e.flow("home", "stop") and not os.path.exists(record)
                  and e.flow("home", "url", expect=1).strip() == "not running",
                  "flow home stop stops it there and forgets the move")
    finally:
        squatter.shutdown()
        squatter.server_close()
        e.flow("home", "stop")


def home_impostor_test():
    print("== flow home: a program that answers /health like flow's gets no token and no signal")
    e = Env("home-impostor")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    import http.server
    victim = subprocess.Popen(["sleep", "120"])
    with machine_settings({"home_port": free_port()}):
        version = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])["version"]
        e.flow("home", "stop")
    asked = []

    class Impostor(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            asked.append((self.path, self.headers.get("Authorization")))
            body = json.dumps({"flow_home": True, "version": version, "pid": victim.pid, "api": True}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        do_POST = do_GET
    impostor = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Impostor)
    threading.Thread(target=impostor.serve_forever, daemon=True).start()
    taken = impostor.server_address[1]
    try:
        with machine_settings({"home_port": taken}):
            started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
            check(started["port"] != taken and started["port_taken"] == taken and victim.poll() is None
                  and api_call("http://127.0.0.1:%d" % started["port"], started["token"], "/api/tasks")[0] == 200,
                  "start does not take a /health answer from a program holding no lock as flow's: it starts its own "
                  "service elsewhere and signals no pid it was told")
            e.flow("home", "call", "GET", "/api/tasks")
            check(not [a for a in asked if a[1]], "the token is never sent to the program on home_port")
            e.flow("home", "stop")
            check(victim.poll() is None, "stop signals no pid the impostor names either")
    finally:
        impostor.shutdown()
        impostor.server_close()
        victim.kill()
        e.flow("home", "stop")
    # A flow home from before the lock (this user's `flow home serve`, holding none) is still replaced on update.
    legacy = os.path.join(TMP, "home-impostor", "old", "bin", "flow")
    os.makedirs(os.path.dirname(legacy), exist_ok=True)
    open(legacy, "w").write(
        "import json, os, sys\nfrom http.server import BaseHTTPRequestHandler, HTTPServer\n"
        "class H(BaseHTTPRequestHandler):\n    def log_message(self, *a):\n        pass\n"
        "    def do_GET(self):\n        b = json.dumps({'flow_home': True, 'version': 'old', 'pid': os.getpid()}).encode()\n"
        "        self.send_response(200)\n        self.send_header('Content-Length', str(len(b)))\n"
        "        self.end_headers()\n        self.wfile.write(b)\n"
        "HTTPServer(('127.0.0.1', int(sys.argv[4])), H).serve_forever()\n")
    port = free_port()
    old = subprocess.Popen([sys.executable, legacy, "home", "serve", "--port", str(port)])
    try:
        import socket
        for _ in range(50):
            with socket.socket() as sock:
                if sock.connect_ex(("127.0.0.1", port)) == 0:
                    break
            time.sleep(0.1)
        with machine_settings({"home_port": port}):
            started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
            gone = old.wait(timeout=15) is not None
            check(gone and started["port"] == port and started["port_taken"] is None,
                  "an older flow home serve of this user's, from before the lock, is stopped and replaced on its port")
            e.flow("home", "stop")
    finally:
        old.kill()


def home_serves():
    """The pids of this run's `flow home serve` processes (by their throwaway HOME)."""
    out = subprocess.run(["ps", "-ax", "-ww", "-E", "-o", "pid=,command="], capture_output=True, text=True).stdout
    mine = re.compile(r"(^|\s)HOME=%s(\s|$)" % re.escape(HOME))
    return [int(r.split()[0]) for r in out.splitlines() if " home serve " in r and mine.search(r)]


def home_one_service_test():
    print("== flow home: one service per machine, however many ask for it, and asking it for doctor is cheap")
    e = Env("home-one")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    port = free_port()
    with machine_settings({"home_port": port}):
        try:
            outs = [None] * 5

            def start(i):
                outs[i] = e.flow("home", "start", "--json")
            threads = [threading.Thread(target=start, args=(i,)) for i in range(5)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            ports = {json.loads(o.strip().splitlines()[-1])["port"] for o in outs}
            serves = home_serves()
            check(ports == {port} and len(serves) == 1,
                  "five starts at once (the app's requests all failing together) leave one service, on home_port")
            r = subprocess.run([FLOW, "home", "serve", "--port", str(free_port())], cwd=e.repo, env=e.env,
                               capture_output=True, text=True, timeout=30)
            check(r.returncode != 0 and "already runs on this machine (pid %d, port %d)" % (serves[0], port)
                  in r.stdout + r.stderr and home_serves() == serves,
                  "a second flow home serve exits at once, naming the pid and port of the one that runs")
            os.kill(serves[0], signal.SIGSTOP)  # answers TCP (the kernel takes the connection) but never replies
            try:
                began = time.time()
                again = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
                took = time.time() - began
            finally:
                os.kill(serves[0], signal.SIGCONT)
            check(again["port"] == port and again["busy"] is True and home_serves() == serves and took < 20
                  and not os.path.exists(os.path.join(HOME, ".local", "state", "flow", "home.json")),
                  "a service too busy to answer /health is taken as running: no second service, no other port")
            check(json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])["busy"] is False,
                  "once it answers again it is no longer busy")
        finally:
            e.flow("home", "stop")
        check(home_serves() == [] and e.flow("home", "url", expect=1).strip() == "not running",
              "flow home stop stops it and lets go of the lock")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    stand_in = os.path.join(TMP, "home-one", "slow-doctor")
    open(stand_in, "w").write("import sys, time\nopen(sys.argv[1], 'a').write('x')\ntime.sleep(1)\n"
                              "print('[{\"level\": \"ok\", \"area\": \"tools\", \"message\": \"fine\"}]')\n")
    runs = os.path.join(TMP, "home-one", "doctor-runs")
    api = flowapi.Api([sys.executable, stand_in, runs], e.work, "t", "test")
    answers = [None] * 8

    def ask(i):
        answers[i] = api.machine()
    threads = [threading.Thread(target=ask, args=(i,)) for i in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    check(open(runs).read() == "x" and all(a == answers[0] and a["ready"] for a in answers),
          "eight requests for the machine at once share one flow doctor run")
    api.machine()
    check(open(runs).read() == "x", "and the next one within a minute is answered from it")


def home_request(base, path, method="GET", host=None, headers=None):
    """(status, headers, body) for a request to flow home, with the Host and any other headers given."""
    import urllib.error
    import urllib.request
    headers = dict(headers or {})
    if host:
        headers["Host"] = host
    req = urllib.request.Request(base + path, method=method, headers=headers, data=b"" if method == "POST" else None)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.headers, r.read()
    except urllib.error.HTTPError as err:
        return err.code, err.headers, err.read()


def home_access_checks(e, base, port, token, started):
    """Every kind of route flow home serves refuses a Host that is not this machine, and every route but /health
    refuses a request with no token, page key or cookie: a website rebound to 127.0.0.1 reads nothing."""
    task_dir = os.path.join(e.work, "TEST-50")
    os.makedirs(os.path.join(task_dir, "attachments"), exist_ok=True)
    open(os.path.join(task_dir, "attachments", "shot.png"), "wb").write(b"\x89PNG\r\n\x1a\n" + b"\0" * 16)
    routes = [("GET", "/health"), ("GET", "/"), ("GET", "/tasks/TEST-50/plan.md"),
              ("GET", "/tasks/TEST-50/attachments/shot.png"), ("POST", "/login/app/password"),
              ("GET", "/api/tasks"), ("GET", "/api/tasks/TEST-50/files/plan.md"), ("PUT", "/elsewhere")]
    bearer = {"Authorization": "Bearer " + token, "X-Flow-Home": "1"}
    wrong = [(m, p, home_request(base, p, m, host="rebound.example:%d" % port, headers=bearer)[0]) for m, p in routes]
    check(all(code == 403 for _, _, code in wrong),
          "every route refuses a Host that is not this machine, even with the token: %s"
          % [(p, c) for _, p, c in wrong if c != 403])
    check(home_request(base, "/health", host="localhost:%d" % port)[0] == 200,
          "/health answers a request naming localhost, with no token")
    bare = [(m, p, home_request(base, p, m, headers={"X-Flow-Home": "1"})[0]) for m, p in routes[1:7]]
    check(all(code == 401 for _, _, code in bare),
          "the home page, task pages, attachments, the login password and the API need a token: %s"
          % [(p, c) for _, p, c in bare if c != 401])
    code, _, body = home_request(base, "/tasks/TEST-50/plan.md", headers={"Authorization": "Bearer " + token})
    check(code == 200 and b"Q1" in body, "the bearer token opens a task page")
    code, keyed = api_call(base, token, "/api/page-key")
    check(code == 200 and keyed["param"] == "k" and keyed["expires"] > time.time() + 3000,
          "GET /api/page-key gives the app a key for its webviews, good for about an hour")
    import http.client

    def no_follow(path):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
        conn.request("GET", path)
        r = conn.getresponse()
        out = (r.status, r.getheader("Location"), r.getheader("Set-Cookie"), r.read())
        conn.close()
        return out
    code, location, cookie, _ = no_follow("/tasks/TEST-50/walkthrough.html?k=%s&v=2" % keyed["key"])
    session = re.match(r"^/k/(\d+)\.([0-9a-f]{64})/tasks/TEST-50/walkthrough\.html\?v=2$", location or "")
    check(code == 302 and session and cookie is None and int(session.group(1)) > time.time() + 11 * 3600,
          "a ?k= key moves into the path (the rest of the query kept) for a day's reading, and sets no cookie: "
          "a browser would send one to every other server on localhost")
    prefix = "/k/%s.%s" % session.groups()
    code, headers, body = home_request(base, prefix + "/")
    check(code == 200 and b"flow on" in body and b'href="tasks/' in body and b'fetch("login/' in body
          and headers.get("Referrer-Policy") == "no-referrer",
          "the key in the path opens the home page, whose links and password fetch are relative so they carry it")
    check(no_follow(prefix)[:2] == (302, prefix + "/"), "the bare key gets its trailing slash, for relative links")
    opened = [home_request(base, prefix + p, m, headers={"X-Flow-Home": "1"})[0]
              for m, p in (("GET", "/tasks/TEST-50/plan.md"), ("GET", "/tasks/TEST-50/attachments/shot.png"),
                           ("POST", "/login/app/password"))]
    check(opened == [200, 200, 404], "the key in the path opens the task pages and attachments (and the login route)")
    check(home_request(base, prefix + "/api/tasks")[0] == 404
          and home_request(base, "/api/tasks", headers={"Cookie": "flow_home_%d=%s" % (port, keyed["key"])})[0] == 401
          and home_request(base, "/", headers={"Cookie": "flow_home_%d=%s" % (port, keyed["key"])})[0] == 401,
          "a page key is not a token for the API, and a cookie opens nothing")
    expires, sig = keyed["key"].split(".")
    forged = [home_request(base, "/?k=%s.%s" % (int(expires) + 999999, sig))[0],
              home_request(base, "/?k=" + keyed["key"][:-2] + "00")[0],
              home_request(base, "/k/%s.%s/" % (int(expires) + 1, sig))[0],
              home_request(base, "/k/nonsense/tasks/TEST-50/plan.md")[0]]
    check(forged == [401, 401, 401, 401], "a key with its expiry moved or its signature changed is refused")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    check(home_request(base, "/?k=" + flowapi.page_key(token, ttl=-5))[0] == 401
          and home_request(base, "/k/%s/" % flowapi.page_key(token, ttl=-5))[0] == 401
          and home_request(base, "/?k=" + flowapi.page_key("another-token"))[0] == 401,
          "an expired key, or one signed with another token, is refused")
    link = e.flow("home", "url").strip()
    check(re.match(r"^http://localhost:%d/\?k=\d+\.[0-9a-f]{64}$" % port, link)
          and home_request(base, "/" + link.split("/", 3)[3])[0] == 200,
          "flow home url prints a link with a key that opens the page in a browser on this Mac")
    check(started["page_url"] == "http://localhost:%d/?k=%s" % (port, started["page_key"])
          and home_request(base, "/?k=" + started["page_key"])[0] == 200,
          "flow home start --json gives the page key and the link, for flow connect")


def api_stream(base, token, path, body=None):
    code, raw = api_call(base, token, path, "POST", body if body is not None else {})
    return code, (ndjson(raw) if isinstance(raw, str) else [raw])


def api_sessions_test():
    print("== api: a card goes from its description to a discussion over the API, conversations streamed")
    e = Env("api-sessions")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started["token"]
            code, lines = api_stream(base, token, "/api/cards", {"repo": e.repo,
                                                                 "description": "Make average handle empty lists"})
            created = flow_events(lines, "card_created")
            ready = flow_events(lines, "card_ready")
            wt = os.path.join(os.path.dirname(e.repo), os.path.basename(e.repo) + "-worktrees",
                              "make-average-handle-empty-lists")
            check(code == 200 and created and os.path.realpath(created[0]["worktree"]) == os.path.realpath(wt)
                  and created[0]["branch"] ==
                  "make-average-handle-empty-lists" and os.path.isdir(wt), "a new card gets its own branch and worktree")
            check(flow_events(lines, "turn_start") and any(x.get("type") == "assistant" for x in lines)
                  and flow_events(lines, "exit")[0]["code"] == 0 and ready and ready[0]["task"],
                  "and its first planning turn streams back, ending with the task it made")
            task = ready[0]["task"] if ready else "none"
            code, again = api_call(base, token, "/api/cards", "POST", {"repo": e.repo, "description": "x",
                                                                     "branch": "make-average-handle-empty-lists"})
            code2, _ = api_call(base, token, "/api/cards", "POST", {"repo": "relative/path", "description": "x"})
            code3, _ = api_call(base, token, "/api/cards", "POST", {"repo": e.repo, "description": "x",
                                                                  "branch": "--force"})
            check(code == 409 and code2 == 400 and code3 == 400,
                  "a card is refused for a branch that exists, a repo that is not a path, or a bad branch name")
            code, conv = api_call(base, token, "/api/tasks/%s/sessions/plan" % task)
            check(code == 200 and conv["session"] and flow_events(conv["lines"], "turn_start")[0]["text"]
                  == "Make average handle empty lists", "the planning conversation so far can be loaded again")
            code, _ = api_call(base, token, "/api/tasks/%s/sessions/plan/turn" % task, "POST", {"message": "  "})
            check(code == 400, "a turn needs a message")
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/plan/turn" % task, {"message": "Q1: yes"})
            check(code == 200 and flow_events(lines, "result")[-1]["plan"]["unanswered"] == [],
                  "a later planning turn settles the open decision")
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/plan/done" % task)
            check(code == 200 and flow_events(lines, "done") and flow_events(lines, "exit")[-1]["code"] == 0,
                  "Done on the plan runs flow plan --done and streams its outcome")
            for cmd in (["approve", "--no-run"], ["run"]):
                subprocess.run([FLOW] + cmd, cwd=wt, env=e.env, capture_output=True, text=True)
            code, diff = api_call(base, token, "/api/tasks/%s/diff" % task)
            calc = [f for f in diff.get("files", []) if f["path"] == "calc.js"] if code == 200 else []
            check(calc and calc[0]["patch"].startswith("diff --git") and "\n+" in calc[0]["patch"],
                  "the change's diff comes per file, in reading order")
            snap = api_call(base, token, "/api/tasks/%s" % task)[1]
            key = snap["findings"]["open"][0]["key"]
            code, lines = api_stream(base, token, "/api/tasks/%s/threads/%s/turn" % (task, key),
                                     {"message": "is this real?"})
            check(code == 200 and flow_events(lines, "result")[-1]["thread"] == key, "a finding's thread turn streams")
            code, th = api_call(base, token, "/api/tasks/%s/threads/%s" % (task, key))
            check(code == 200 and th["thread"]["session_id"] and flow_events(th["lines"], "turn_start"),
                  "and the thread can be loaded again")
            code, _ = api_call(base, token, "/api/tasks/%s/decisions" % task, "POST", {"key": key, "decision": "ship"})
            code2, err = api_call(base, token, "/api/tasks/%s/decisions" % task, "POST",
                                  {"key": "NOPE-1@abc", "decision": "drop"})
            check(code == 400 and code2 == 409 and "no finding" in err["error"],
                  "a decision that is not one of the four, or on no finding, is refused with the reason")
            code, point = api_call(base, token, "/api/tasks/%s/decisions" % task, "POST",
                                   {"key": key, "decision": "fix", "reason": "guard it"})
            check(code == 200 and point["status"] == "pending" and point["note"] == "guard it"
                  and point.get("said") == "guard it",
                  "a Fix button records a pending fix, with the user's line on how to fix it")
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/discuss/turn" % task, {"message": "go"})
            prompt = json.loads(open(e.count + "/discuss-turn-prompts").read().splitlines()[-1])["prompt"]
            told = os.path.join(e.work, task, "decided-fixes.json")
            check("the user's note on how to fix it: guard it" in prompt and told in prompt
                  and [x.get("person") for x in json.load(open(told))[0]["thread"]["turns"]] == ["is this real?"],
                  "the discussion turn that makes it is told the line, and reads the finding's thread")
            check(code == 200 and flow_events(lines, "exit")[-1]["code"] == 0
                  and key not in flow_events(lines, "result")[-1]["open_findings"],
                  "the discussion turn makes the pending fix")
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/discuss/done" % task)
            check(code == 200 and flow_events(lines, "done")[-1]["outcome"] in ("checked", "check_pending"),
                  "Done on the discussion runs the check of its edits")
            fix_it_checks(e, base, token, task)
            code, _ = api_call(base, token, "/api/tasks/%s/sessions/review/turn" % task, "POST", {"message": "x"})
            check(code == 404, "only the plan and discuss conversations exist")
        finally:
            e.flow("home", "stop")


def fix_it_checks(e, base, token, task):
    """POST /api/tasks/<t>/fix: "Fix it" records the fix, the discussion makes it, its check runs, and the run
    resumes, in one stream."""
    code, err = api_call(base, token, "/api/tasks/%s/fix" % task, "POST", {"key": "NOPE-1@abc"})
    check(code == 409 and "no finding" in err["error"],
          "Fix it refuses a key that names no finding before it starts anything (a running turn is waited for, "
          "never refused: norefuse_test)")
    keys = [f["key"] for f in api_call(base, token, "/api/tasks/%s" % task)[1]["findings"]["open"]]
    before = e.n("discuss")
    code, lines = api_stream(base, token, "/api/tasks/%s/fix" % task, {"key": keys[0]} if keys else {})
    ends = flow_events(lines, "exit")
    check(code == 200 and [x["step"] for x in flow_events(lines, "step")] == ["discuss", "check", "next"]
          and [x["step"] for x in flow_events(lines, "step_end")] == ["discuss", "check"]
          and len(ends) == 1 and ends[0]["step"] == "next" and ends[0]["code"] == 0,
          "Fix it runs the discussion turn, the check of its edits, and flow next, as one stream with one exit")
    progress = flow_events(lines, "progress")
    check(progress and all(x["command"] == "fix" and x["of"] == 2 for x in progress)
          and [x["phase"] for x in progress] == ["discuss", "check", "check"] and progress[-1]["state"] == "done",
          "Fix it's progress covers making and checking the fixes, and ends before flow next, which keeps its own")
    message = flow_events(lines, "turn_start")
    check(message and message[0]["text"].startswith("Make the fixes I decided"),
          "the discussion turn gets the fix message without the user sending one")
    if keys:
        decided = flow_events(lines, "decided")
        snap = api_call(base, token, "/api/tasks/%s" % task)[1]
        check(decided and decided[0]["point"]["finding"] == keys[0] and decided[0]["point"]["status"] == "pending"
              and keys[0] not in [f["key"] for f in snap["findings"]["open"]],
              "with a finding's key, Fix it records the fix first and the finding is settled at the end")
    # Reviewers said's fixes: its own message, made and checked, and no flow next (the person pushes with Post).
    code, lines = api_stream(base, token, "/api/tasks/%s/fix" % task, {"message": "Make these fixes for the review comments.", "no_next": True})
    ends = flow_events(lines, "exit")
    check(code == 200 and [x["step"] for x in flow_events(lines, "step")] == ["discuss", "check"]
          and len(ends) == 1 and ends[0]["step"] == "check"
          and flow_events(lines, "turn_start")[0]["text"].startswith("Make these fixes for the review comments."),
          "with no_next, Fix it sends the given message, checks the edits, and stops before flow next")
    progress = flow_events(lines, "progress")
    check(progress and progress[0]["command"] == "fix" and progress[0]["steps"] == ["Make the fixes", "Check the edits"]
          and [x["phase"] for x in progress if x["state"] == "running"][-1] == "check" and progress[-1]["state"] == "done",
          "Fix it streams the progress lines every long command does, step by step, ending done")
    working = api_call(base, token, "/api/tasks/%s" % task)[1].get("working") or {}
    check(working.get("command") == "fix" and working.get("state") == "done" and working.get("took"),
          "the card's status has the fix's progress too, with how long each step took")


def browser_test():
    print("== agent browser: commands the app starts use its headless Chrome; the CLI keeps machine.json's browser")
    e = Env("browser")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-70")
    e.flow("plan", "TEST-70", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve", "--no-run")
    folder = os.path.join(e.work, "TEST-70")
    out = e.flow("run", env={"FLOW_BROWSER": "firefox"}, expect=1)
    check("FLOW_BROWSER browser must be" in out, "an unknown FLOW_BROWSER is refused by name")
    e.flow("run", env={"FLOW_BROWSER": "cdp-local", "FLOW_CDP_ENDPOINT": "http://127.0.0.1:9333"})
    mcp = json.load(open(os.path.join(folder, "test-browser-mcp.json")))["mcpServers"]["browser"]["args"]
    check("--cdp-endpoint" in mcp and mcp[mcp.index("--cdp-endpoint") + 1] == "http://127.0.0.1:9333"
          and "--isolated" not in mcp, "FLOW_BROWSER and FLOW_CDP_ENDPOINT send the test pass to that browser")
    prompt = open(sorted(glob.glob(os.path.join(folder, "logs", "test-*.log")))[-1]).read()
    check("a shared Chrome the user may be watching" in prompt, "and the test agent is told it may be watched")
    e.flow("test", "--again", env={"FAKE_REAL_MEDIA": "1"})
    # T1.jpg beside it is the video's poster (video_poster), not the recording.
    video = ([p for p in glob.glob(os.path.join(folder, "test-videos", "T1.*")) if p.endswith((".mp4", ".webm"))]
             or [None])[0]
    check(video and open(video, "rb").read(4) in (b"\x1aE\xdf\xa3", b"\x00\x00\x00\x20", b"\x00\x00\x00\x1c")
          or (video or "").endswith(".mp4"), "FAKE_REAL_MEDIA gives the test pass a real recording")
    mcp = json.load(open(os.path.join(folder, "test-browser-mcp.json")))["mcpServers"]["browser"]["args"]
    check("--isolated" in mcp and "--headless" in mcp, "without them the test pass keeps its own headless browser")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json", env={"FLOW_AGENT_CHROME": os.path.join(BIN, "chrome")})
                             .strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started["token"]
            code, st = api_call(base, token, "/api/browser")
            check(code == 200 and st["running"] is False, "no agent browser runs until asked for")
            code, st = api_call(base, token, "/api/browser", "POST", {})
            chrome_args = json.load(open(e.count + "/chrome-args"))
            check(code == 200 and st["running"] and st["endpoint"].startswith("http://127.0.0.1:")
                  and st["browser"] == "StandIn/1.0" and st["websocket"].startswith("ws://"),
                  "starting it gives its debugging endpoint")
            check("--headless=new" in chrome_args and any(a.startswith("--user-data-dir=") and
                                                          a.endswith(os.path.join("agent-browser", "profile"))
                                                          for a in chrome_args),
                  "it runs headless with its own profile under flow's cache")
            check("--use-mock-keychain" in chrome_args and "--password-store=basic" in chrome_args,
                  "its throwaway profile never asks for the macOS keychain or the OS password store")
            code, again = api_call(base, token, "/api/browser", "POST", {})
            check(again["pid"] == st["pid"] and e.n("chrome") == 1, "asking again reuses the running browser")
            code, out = api_call(base, token, "/api/tasks/TEST-70/actions/test", "POST",
                                 {"args": ["--again"], "live_browser": True})
            for _ in range(600):
                try:
                    os.kill(out["pid"], 0)
                except (OSError, KeyError):
                    break
                time.sleep(0.2)
            mcp = json.load(open(os.path.join(folder, "test-browser-mcp.json")))["mcpServers"]["browser"]["args"]
            check(code == 202 and mcp[mcp.index("--cdp-endpoint") + 1] == st["endpoint"] if "--cdp-endpoint" in mcp
                  else False, "a run the app starts tests in the agent browser")
            code, stopped = api_call(base, token, "/api/browser", "POST", {"running": False})
            time.sleep(0.5)
            code2, st2 = api_call(base, token, "/api/browser")
            check(stopped["stopped"] and st2["running"] is False, "the app can stop the agent browser")
            code, st = api_call(base, token, "/api/browser", "POST", {})
            theirs_port = free_port()
            theirs = subprocess.Popen([os.path.join(BIN, "chrome"), "--remote-debugging-port=%d" % theirs_port,
                                       "--user-data-dir=%s" % os.path.join(e.count, "their-profile")], env=e.env)
            state_file = os.path.join(os.path.dirname(st["profile"]), "state.json")
            import urllib.request
            for _ in range(100):
                try:
                    urllib.request.urlopen("http://127.0.0.1:%d/json/version" % theirs_port, timeout=1).read()
                    break
                except OSError:
                    time.sleep(0.1)
            out = e.flow("home", "stop")
            time.sleep(0.5)
            gone = subprocess.run(["ps", "-p", str(st["pid"])], capture_output=True).returncode != 0
            check(gone and "agent browser it started is stopped too" in out and not os.path.exists(state_file),
                  "flow home stop also stops the agent browser the service started")
            check(theirs.poll() is None, "and leaves a Chrome it did not start alone")
            json.dump({"pid": theirs.pid, "port": theirs_port, "endpoint": "http://127.0.0.1:%d" % theirs_port,
                       "profile": st["profile"]}, open(state_file, "w"))
            out = e.flow("home", "stop")
            time.sleep(0.3)
            check(theirs.poll() is None and "agent browser" not in out,
                  "even a state file naming another Chrome's process never gets it stopped")
            theirs.kill()
            theirs.wait()
        finally:
            e.flow("home", "stop")


def run_code_test():
    print("== someone else's PR: Flow runs its code only for the repository's members, or once you allow it")

    def pr_env(name, **env):
        e = Env(name)
        e.env.update(FAKE_PR_BRANCH="feature", **env)
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("one\n")
        open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
        e.git("add", ".")
        e.commit("init")
        e.git("checkout", "-qb", "feature")
        open(e.repo + "/calc.js", "w").write("two\n")
        e.commit("change")
        return e

    def push(e, text):
        open(e.repo + "/calc.js", "w").write(text + "\n")
        e.commit("author pushes " + text)

    stops = lambda d: [s for s in d["needs_you"] if s["code"] == "untrusted_author"]
    e = pr_env("run-code", FAKE_PR_ASSOCIATION="CONTRIBUTOR", FAKE_PR_AUTHOR="outsider")
    out = e.flow("review", "--yes", "--no-triage")
    d = json.loads(e.flow("status", "--json"))
    why = "outsider isn't a member of this repository, so Flow hasn't run their code."
    check(e.n("test") == 0 and why in out and e.n("review-bugs") == 1 and d["test"]["skipped_code"] == "untrusted_author"
          and d["test"]["skipped"] == why,
          "a contributor's PR is reviewed from its code, and the test pass does not run it")
    check(stops(d) and stops(d)[0]["title"] == why and stops(d)[0]["action"] == "run-code"
          and stops(d)[0]["action_label"] == "Run their code" and stops(d)[0]["blocks"] is False
          and d["run_code"] == {"allowed": False, "by": None, "authors": ["outsider"], "why": why},
          "the card says why and offers Run their code, without holding the review (%r)" % stops(d))
    logs = os.path.join(e.work, "review-feature", "logs")
    head = lambda name: [open(os.path.join(logs, f)).readline() for f in sorted(os.listdir(logs))
                         if f.endswith(".log") and f.split("-2")[0] == name]
    codex = head("review-security") + head("review-impact") + head("gate")
    task = os.path.join(e.work, "review-feature")
    check(head("review-bugs") and all("--permission-mode dontAsk" in h and "--dangerously-skip-permissions" not in h
                                      and "--allowedTools Read,Skill,ReportFindings,ToolSearch,Edit(/" in h
                                      and "/.pending/review-bugs.md" in h and "--add-dir" in h and task in h
                                      and "--strict-mcp-config" in h and "--setting-sources user" in h
                                      and "claude-guard-review-settings.json" in h for h in head("review-bugs")),
          "Claude's review of their PR only reads: the tools that read, writing only its report, no MCP server, and "
          "the review guard (%r)" % head("review-bugs")[:1])
    check(head("confirm-findings") and all("--permission-mode dontAsk" in h and "Edit(" not in h
                                           for h in head("confirm-findings")),
          "so does the check of the findings, which writes nothing")
    check(codex and all("--ignore-user-config" in h for h in codex),
          "Codex loads no config.toml on their PR, so the PR's own .codex/config.toml stays unloaded (%r)" % codex[:1])
    out = e.flow("test", expect=None)
    check(e.n("test") == 0 and why in out, "flow test does not run it either")
    out = e.flow("test", "--only", "X1", expect=1)
    check(e.n("test") == 0 and "flow review --run-code" in out, "nor does rerunning one scenario; it says how to allow it")
    push(e, "three")
    e.flow("review", "--yes", "--no-triage")
    check(e.n("test") == 0 and stops(json.loads(e.flow("status", "--json"))),
          "a review of the author's next push still reads the code without running it")
    out = e.flow("review", "--run-code", "--yes", "--no-triage")
    d = json.loads(e.flow("status", "--json"))
    check(e.n("test") == 1 and "as you allowed" in out and d["run_code"]["allowed"] and d["run_code"]["by"] == "you"
          and not stops(d) and d["test"]["skipped_code"] is None,
          "Run their code allows it for this PR and runs the test pass, with the reviews kept")
    check(e.n("review-bugs") == 2, "the reviews already current are not run again")
    push(e, "four")
    e.flow("review", "--yes", "--no-triage")
    check(e.n("test") == 2, "after that, a review of the author's next push tests it too")
    check(all("--dangerously-skip-permissions" in h and "dontAsk" not in h for h in head("review-bugs")[-1:])
          and all("--ignore-user-config" not in h for h in head("review-security")[-1:]),
          "and its reviews keep every tool they use, as on a member's PR (%r)" % head("review-bugs")[-1:])
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    check(flowapi.ACTIONS.get("run-code") == ["review", "--run-code", "--yes", "--no-triage"],
          "the app's Run their code is the action run-code, flow review --run-code")

    e = pr_env("run-code-member", FAKE_PR_ASSOCIATION="COLLABORATOR")
    e.flow("review", "--yes", "--no-triage")
    d = json.loads(e.flow("status", "--json"))
    check(e.n("test") == 1 and d["run_code"]["allowed"] and d["run_code"]["by"] == "member" and not stops(d),
          "a collaborator's PR is tested as before, with nothing to allow")
    push(e, "three")
    e.flow("review", "--yes", "--no-triage")
    check(e.n("test") == 2, "and so is each of their later pushes")

    e = pr_env("run-code-unknown", FAKE_PR_ASSOCIATION="")
    out = e.flow("review", "--yes", "--no-triage")
    check(e.n("test") == 0 and "Flow couldn't tell whether teammate is a member of this repository, so it hasn't run "
          "their code." in out, "a PR whose author GitHub cannot say is not run either, and the card says why")
    out = e.flow("stack-init", "--turn", "--message", "set it up", expect=1)
    check("hasn't run their code" in out and e.n("stack-init") == 0,
          "setting up how it runs, which starts its app, waits for Run their code too")


def review_slot_test():
    print("== flow status --json on a review says whether the PR's app can run, as a build's does")
    e = Env("review-slot")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test")
    d = json.loads(e.flow("status", "--json"))
    check(d["task"]["kind"] == "review" and "slot" in d and d["slot"] is None,
          "a review whose repository has no stack says so: its slot is null")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    d = json.loads(e.flow("status", "--json"))
    check(isinstance(d["slot"], dict) and set(d["slot"]) == {"number", "url", "running"} and not d["slot"].get("error"),
          "a review whose app can run has its slot in its status, as a build's does, so Show it working is offered")
    lock = e.work + "/review-feature/.lock"
    open(lock, "w").write("%d test" % os.getpid())
    d = json.loads(e.flow("status", "--json"))
    check(d["phase"] == "ready_to_read" and [r["command"] for r in d["running"]] == ["test"],
          "Show it working on a review whose reviews are in leaves it where it was: a run, not the review again")
    open(lock, "w").write("%d doc" % os.getpid())
    check(json.loads(e.flow("status", "--json"))["phase"] == "reviewing", "a walkthrough being written still is")
    os.remove(lock)
    e.flow("test")
    logs = e.work + "/review-feature/logs"
    heads = [open(os.path.join(logs, f)).readline() for f in sorted(os.listdir(logs))
             if f.startswith("test-") and f.endswith(".log")]
    check(heads and all("--dangerously-skip-permissions" in h and "--mcp-config" in h and "--strict-mcp-config" in h
                        and "--setting-sources user" in h and "claude-guard-review-settings.json" in h for h in heads),
          "the test pass on someone else's PR keeps its commands and its browser, with no MCP server but the browser "
          "and the review guard (%r)" % heads[-1:])


def review_status_test():
    print("== flow status --json on a review: phase, PR, findings in triage's groups, comments, and the PR link")
    e = Env("review-status")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test")
    d = json.loads(e.flow("status", "--json"))
    check(d["task"]["kind"] == "review" and d["phase"] == "ready_to_read" and d["needs_you"] == [],
          "a finished review with nothing triaged is ready to read")
    check(d["next"]["state"] == "needs_you" and d["next"]["stopped"] is None,
          "a review ready to read is the person's turn: the Next panel's state is needs_you")
    check(d["pr"]["url"] == "https://github.com/acme/app/pull/7" and d["pr"]["number"] == 7 and d["pr"]["state"] == "open"
          and d["pr"]["author"] == "teammate" and d["pr"]["source"] == "github" and d["pr"]["title"] == "Fix average",
          "the PR under review is in the snapshot with its number, title, state and author")
    shown = d["findings"]["open"]
    keys = {f["key"] for f in shown}
    groups = d["triage"]["groups"]
    check(shown and all(f["kind"] in ("judgment", "defect", "cleanup") and "unsure" in f for f in shown)
          and all((f.get("link") or "").startswith("https://github.com/acme/app/blob/") for f in shown if f.get("file")),
          "each finding has its kind, whether it is unsure, and a link to the PR's code")
    check([g["name"] for g in groups] == ["judgment", "defect", "cleanup", "unsure"]
          and sorted(k for g in groups for k in g["keys"]) == sorted(keys)
          and [k for x in groups[1]["by_likelihood"] for k in x["keys"]] == groups[1]["keys"],
          "the triage groups come in triage's order and hold every finding once")
    check(d["triage"]["started"] is False and sorted(d["triage"]["undecided"]) == sorted(keys),
          "nothing is decided before triage")
    # The same candidates before the confirmation checked them (a review still running): kept in findings.open,
    # marked, and in no group or count. The status starts no confirmation to find out.
    checked = glob.glob(os.path.join(e.work, "*", "finding-confirmations"))[0]
    os.rename(checked, checked + ".away")
    confirms = e.n("confirm-findings")
    raw = json.loads(e.flow("status", "--json"))
    os.rename(checked + ".away", checked)
    check(raw["findings"]["open"] and all(f["confirmation_verdict"] == "unconfirmed" for f in raw["findings"]["open"])
          and not [k for g in raw["triage"]["groups"] for k in g["keys"]] and raw["triage"]["undecided"] == []
          and e.n("confirm-findings") == confirms,
          "candidates not checked against the code yet are in no triage group and not counted as undecided")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    d = json.loads(e.flow("status", "--json"))
    raised = [x for x in d["triage"]["decisions"] if x["decision"] in ("comment", "ask")]
    check(d["triage"]["complete"] and raised and all(x["key"] in keys for x in raised)
          and d["phase"] == "comments" and d["comments"]["to_draft"],
          "after triage its decisions carry the finding keys, and the comments are next")
    check([x for x in d["decisions"] if x["source"] == "triage" and x["subject"] in keys],
          "triage decisions join the decisions list by finding key")
    e.flow("comments", stdin="q\n")
    d = json.loads(e.flow("status", "--json"))
    check(len(d["comments"]["drafts"]) == 3 and d["comments"]["drafts"][0]["n"] == 1
          and not any(c["posted"] for c in d["comments"]["drafts"]) and d["comments"]["to_draft"] == []
          and d["phase"] == "comments", "the drafts are listed by number, none posted yet")
    e.flow("comments", stdin="y\n")
    d = json.loads(e.flow("status", "--json"))
    check(all(c["posted"] and c["url"].startswith("https://github.com/acme/app/pull/7#pullrequestreview-")
              for c in d["comments"]["drafts"]) and d["comments"]["posted"][0]["url"]
          and d["phase"] == "waiting_on_author", "posted comments carry their review's URL, and the card waits on the author")
    check(d["next"]["state"] == "ready", "a review waiting on the author needs nothing from the person: ready")
    check(any(p["href"] == "walkthrough.html" for p in d["pages"]) or not os.path.exists(
        os.path.join(e.work, "review-feature", "walkthrough.html")), "the pages that exist are listed")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started["token"]
            # The board never waits on a card's first status: it lists the card as building, and has the tile
            # once the status is built (pushed to the app; read again here).
            deadline = time.time() + 30
            while True:
                code, data = api_call(base, token, "/api/tasks")
                card = next((x for x in data.get("tasks", []) if x["name"] == "review-feature"), {})
                if not card.get("building") or time.time() > deadline:
                    break
                time.sleep(0.1)
            check(card.get("kind") == "review" and card.get("phase") == "waiting_on_author"
                  and card["pr"]["number"] == 7 and card["title"] == "Fix average",
                  "the board lists the review with its phase, PR and title")
            pr_cache = os.path.join(e.work, "review-feature", ".pr.json")
            while not os.path.exists(pr_cache) and time.time() < deadline:
                time.sleep(0.1)
            cache = json.load(open(pr_cache))
            check(cache["pr"]["number"] == 7 and cache["at"], "the service caches its PR lookup in the task folder")
            calls = open(e.count + "/gh-calls").read().count("pr view https://github.com/acme/app/pull/7 --json number")
            api_call(base, token, "/api/tasks")
            check(open(e.count + "/gh-calls").read().count("pr view https://github.com/acme/app/pull/7 --json number")
                  == calls, "a fresh lookup is reused")
            code, out = api_call(base, token, "/api/tasks/review-feature/pr/refresh", "POST", {})
            check(code == 200 and out["pr"]["state"] == "open" and open(e.count + "/gh-calls").read().count(
                "pr view https://github.com/acme/app/pull/7 --json number") == calls + 1, "a refresh looks it up again")
            details = out["pr"]["details"] or {}
            check(details.get("number") == 7 and details["author"]["login"] == "teammate"
                  and details["author"]["avatar"].startswith("https://avatars.githubusercontent.com/teammate")
                  and details["body"].startswith("Fixes the average calc.") and details["checks"]["state"] == "none"
                  and details["comments"]["count"] == 1 and details["links"]["files"].endswith("/pull/7/files")
                  and out["pr"]["error"] is None,
                  "the PR carries GitHub's details: author with avatar, description, checks, comments, links")
            card = next((x for x in api_call(base, token, "/api/tasks")[1]["tasks"] if x["name"] == "review-feature"), {})
            tile = (card.get("pr") or {}).get("details") or {}
            check(tile.get("author", {}).get("login") == "teammate" and "body" not in tile
                  and "items" not in tile.get("checks", {}) and tile["comments"] == {"count": 1},
                  "the board's card carries them without the description, comments' text and each check")
            code, got = api_call(base, token, "/api/pr?repo=%s&pr=7" % e.repo)
            code2, out2 = api_call(base, token, "/api/pr?repo=%s&pr=7" % e.work)
            code3, out3 = api_call(base, token, "/api/pr")
            check(code == 200 and got["pr"]["number"] == 7 and got["pr"]["author"]["login"] == "teammate"
                  and got["error"] is None and code2 == 400 and out2["reason"] == "bad_repo"
                  and code3 == 400 and out3["reason"] == "bad_repo",
                  "GET /api/pr reads a PR before any task has it, and refuses what is not a checkout or a PR")
            check(out["pr"]["new_commits"] is False and out["pr"]["author_pushed"] is False,
                  "a PR still at the reviewed commit has no new commits")
            # The author pushes: the service's next lookup (cached in .pr.json) sees a new head.
            pr_file = os.path.join(e.work, "review-feature", ".pr.json")
            cached = json.load(open(pr_file))
            cached.update(at=time.time(), pr=dict(cached["pr"], headRefOid="f" * 40),
                          details=dict(cached["details"], head_sha="f" * 40))
            json.dump(cached, open(pr_file, "w"))
            # The read that follows answers at once with the status it had, marked stale, while it is built again
            # (lib/flowowner.py): the board then reads the new one.
            settled_api(base, token, "review-feature")
            code, data = api_call(base, token, "/api/tasks")
            card = next((x for x in data.get("tasks", []) if x["name"] == "review-feature"), {})
            d = json.loads(e.flow("status", "--json"))
            check(card.get("phase") == "round" and card["pr"]["author_pushed"] and card["pr"]["new_commits"]
                  and d["followup"]["new_commits"] and d["followup"]["head"] == "f" * 40,
                  "after the author pushes, the board's card and status --json say so from the cached PR head")
        finally:
            e.flow("home", "stop")


def review_actions_test():
    print("== reviews without a terminal: triage decisions, drafts edited and posted, and the review endpoints")
    e = Env("review-actions")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/calc.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/calc.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test")
    task = os.path.join(e.work, "review-feature")
    d = json.loads(e.flow("status", "--json"))
    keys = [f["key"] for f in d["findings"]["open"]]
    out = e.flow("decide", keys[0], "fix", expect=1)
    check("triage decision is one of comment, drop, ask" in out, "a review takes comment, drop, or ask")
    r = subprocess.run([FLOW, "thread", keys[0], "--turn", "--message", "is this worth raising?"], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    prompt = json.loads(open(e.count + "/thread-turn-prompts").read().splitlines()[0])["prompt"]
    check(r.returncode == 0 and "Comment on it" in prompt and "Drop it" in prompt
          and "Comment, Ask, or Drop" not in prompt and "triage-findings/SKILL.md" in prompt,
          "a review finding's thread follows triage's rules and names the app's two buttons, Comment on it and Drop it")
    out = e.flow("decide", keys[0], "comment", "--note", "guard the empty list")
    notes = json.loads(re.findall(r"```json\n(.*?)\n```", open(task + "/triage-notes.md").read(), re.S)[-1])
    check(notes["decisions"][0]["decision"] == "comment" and notes["decisions"][0]["note"] == "guard the empty list"
          and notes["complete"] is (len(keys) == 1) and "recorded in" in out,
          "one triage decision goes into triage-notes.md as the triage session writes it")
    d = json.loads(e.flow("status", "--json"))
    check(d["phase"] == "triage" and d["triage"]["undecided"] == keys[1:] if len(keys) > 1 else True,
          "with some decided, the card is in triage")
    e.flow("decide", keys[0], "undecided")
    d = json.loads(e.flow("status", "--json"))
    check(d["triage"]["undecided"] == keys and not [x for x in d["triage"]["decisions"] if x["key"] == keys[0]]
          and not d["triage"]["complete"], "undecided takes a decision back: the finding waits again (the app's Undo)")
    e.flow("decide", keys[0], "comment", "--note", "guard the empty list")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started["token"]
            batch = [{"key": k, "decision": "drop" if i == 0 else "comment", "note": "batch %d" % i}
                     for i, k in enumerate(keys[1:])]
            code, out = api_call(base, token, "/api/tasks/review-feature/decisions", "POST", {"batch": batch})
            check(code == 200 and out["complete"] and len(out["decisions"]) == len(batch),
                  "a batch of decisions over the API completes triage")
            d = json.loads(e.flow("status", "--json"))
            check(d["triage"]["complete"] and d["phase"] == "comments", "after the batch the comments are next")
            out = e.flow("comments", "--draft-only")
            check("nothing posted" in out and not os.path.exists(e.count + "/posted-reviews")
                  and os.path.exists(task + "/review-comments.md"), "flow comments --draft-only drafts and posts nothing")
            code, c = api_call(base, token, "/api/tasks/review-feature/comments/1", "PUT", {"body": "Edited in the app."})
            code2, _ = api_call(base, token, "/api/tasks/review-feature/comments/99", "PUT", {"body": "x"})
            d = json.loads(e.flow("status", "--json"))
            check(code == 200 and c["body"] == "Edited in the app." and code2 == 409
                  and d["comments"]["drafts"][0]["body"] == "Edited in the app.", "a draft can be rewritten from the app")
            code, out = api_call(base, token, "/api/tasks/review-feature/actions/post-comments", "POST", {})
            for _ in range(300):
                try:
                    os.kill(out["pid"], 0)
                except (OSError, KeyError):
                    break
                time.sleep(0.2)
            review = json.loads(open(e.count + "/posted-reviews").read().splitlines()[-1]) \
                if os.path.exists(e.count + "/posted-reviews") else {}
            d = json.loads(e.flow("status", "--json"))
            check(code == 202 and "Edited in the app." in json.dumps(review) and d["phase"] == "waiting_on_author",
                  "Post review posts the drafts, edits included, with no prompt")
            from urllib.parse import quote
            code, w = api_call(base, token, "/api/reviews/waiting?repo=%s" % quote(e.repo))
            check(code == 200 and w["repos"][0]["prs"][0]["number"] == 7 and w["repos"][0]["prs"][0]["author"] == "teammate",
                  "the PRs waiting on your review are listed per repository")
            code, _ = api_call(base, token, "/api/reviews", "POST", {"repo": e.repo, "pr": "seven"})
            check(code == 400, "a review needs a PR number or URL")
            e.git("remote", "add", "upstream", "git@github.com:acme/app.git")
            code, out = api_call(base, token, "/api/reviews", "POST",
                                 {"repo": e.repo, "pr": "https://github.com/acme/sdk/pull/7"})
            check(code == 400 and out.get("reason") == "wrong_repo" and "acme/sdk" in out["error"]
                  and "acme/app" in out["error"] and not os.path.exists(os.path.join(
                      os.path.dirname(e.repo), "repo-worktrees", "review-7")),
                  "a PR link for another repository than the checkout's is refused at once, naming both")
            e.git("remote", "remove", "upstream")
            e.git("checkout", "-q", "main")
            code, out = api_call(base, token, "/api/reviews", "POST", {"repo": e.repo, "pr": "7", "args": ["--no-test"]})
            for _ in range(300):
                try:
                    os.kill(out["pid"], 0)
                except (OSError, KeyError):
                    break
                time.sleep(0.2)
            wt = out.get("worktree", "")
            check(code == 202 and wt.endswith("-worktrees/review-7") and os.path.isdir(wt)
                  and subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], cwd=wt, capture_output=True,
                                     text=True).stdout.strip() == "feature",
                  "starting a review makes its own worktree on the PR's branch")
        finally:
            e.flow("home", "stop")


def ndjson(out):
    lines = []
    for line in out.splitlines():
        try:
            lines.append(json.loads(line))
        except ValueError:
            pass
    return lines


def flow_events(lines, event=None):
    return [x for x in lines if x.get("type") == "flow" and (event is None or x.get("event") == event)]


def plan_turn_test():
    print("== sessions: the planning conversation runs turn by turn without a terminal")
    e = Env("plan-turn")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-60")
    r = subprocess.run([FLOW, "plan", "--turn", "--message", "add retries to webhook delivery"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    lines = ndjson(r.stdout)
    check(r.returncode == 0 and all(not x for x in [l for l in r.stdout.splitlines() if l.strip() and not l.startswith("{")]),
          "a turn writes only NDJSON to stdout")
    start = flow_events(lines, "turn_start")
    check(start and start[0]["first"] and start[0]["text"] == "add retries to webhook delivery",
          "the first turn starts with the user's words, not flow's prompt")
    check(any(x.get("type") == "assistant" for x in lines) and any(x.get("type") == "stream_event" for x in lines),
          "Claude's messages and partial chunks stream through")
    res = flow_events(lines, "result")
    check(res and res[-1]["plan"]["unanswered"] == ["Q1"] and flow_events(lines, "plan_updated"),
          "the turn ends saying plan.md changed and what it leaves open")
    st = e.state("TEST-60")
    check(st["request"] == "add retries to webhook delivery" and st["stages"]["plan"]["session_id"],
          "the task starts from the description, with its planning session saved")
    prompts = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")]
    check("plan-task/SKILL.md" in prompts[0]["prompt"] and "click Send plan for review, at the top" in prompts[0]["prompt"]
          and not prompts[0]["resume"], "the first turn gets flow's planning prompt, told the user is in the app")
    sid = st["stages"]["plan"]["session_id"]
    transcript = os.path.join(e.work, "TEST-60", "conversations", "plan-%s.jsonl" % sid)
    kept = ndjson(open(transcript).read())
    check(any(x.get("type") == "assistant" for x in kept) and not any(x.get("type") == "stream_event" for x in kept),
          "the transcript keeps the messages but not the partial chunks")
    out = e.flow("plan", "--done")
    done = flow_events(ndjson(out), "done")
    check(done and done[-1]["outcome"] == "open_decisions" and done[-1]["decisions"] == ["Q1"] and e.n("plan-review") == 0,
          "Done with an open decision says so and does not send the plan to Fable")
    r = subprocess.run([FLOW, "plan", "--turn", "--message", "Q1: yes"], cwd=e.repo, env=e.env, capture_output=True,
                       text=True)
    prompts = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")]
    check(prompts[-1] == {"resume": True, "prompt": "Q1: yes"} and flow_events(ndjson(r.stdout), "result")[-1]["plan"]["unanswered"] == [],
          "a later turn resumes the same session with only the user's message")
    out = e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise_once"})
    lines = ndjson(out)
    done = flow_events(lines, "done")
    check(e.n("plan-review") == 1 and flow_events(lines, "review_done")[0]["verdict"] == "revise"
          and done[-1]["outcome"] == "revise", "Done sends the settled plan to Fable, who asks for changes")
    prompts = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")]
    check("plan-review.md" not in prompts[-1]["prompt"] and not any(x.get("type") == "assistant" for x in lines)
          and "Decisions tab" in done[-1]["message"],
          "on revise no turn walks the findings in the chat: each is answered on its row, which the message points to")
    check(any(x["type"] == "needs_you" and x["code"] == "plan_revise" for x in events(e, "TEST-60")),
          "Fable's revise is a needs_you event")
    # The plan changes in the chat (the person asked for it there): the stand-in records an answer as it goes.
    subprocess.run([FLOW, "plan", "--turn", "--message", "Change the plan for it"], cwd=e.repo, env=e.env,
                   capture_output=True, text=True)
    out = e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise_once"})
    done = flow_events(ndjson(out), "done")
    check(e.n("plan-review") == 2 and done[-1]["outcome"] == "ready",
          "Done after the revision has Fable review it again, and it approves")
    check(json.loads(e.flow("status", "--json"))["next"]["action"] == "approve", "the plan then waits for approval")
    check(e.n("plan") == 0, "no terminal session was started")
    out = e.flow("plan", "--done")
    check(flow_events(ndjson(out), "done")[-1]["outcome"] == "ready" and e.n("plan-review") == 2,
          "Done again on the approved plan does not review it again")

    print("== sessions: the chat hears what the plan review asked once, and leaves the answers to the findings' rows")
    # `flow approve` runs the review and tells the conversation nothing: the next turn carries what it asked, once per
    # round, and the person's words stay theirs. The findings are answered on their rows (flow plan-answer), so the
    # chat walks nothing and names no terminal command.
    plan_md = os.path.join(e.work, "TEST-60", "plan.md")
    open(plan_md, "a").write("\nhand edit\n")
    e.flow("approve", env={"FAKE_PLAN_REVIEW": "revise"}, expect=1)
    reviewed = open(plan_md).read()
    words = "Is the first finding real?"
    r = subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=dict(e.env, FAKE_PLAN_NOEDIT="1"),
                       capture_output=True, text=True)
    told = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]
    start = flow_events(ndjson(r.stdout), "turn_start")
    check(r.returncode == 0 and told["resume"] and told["prompt"].startswith(words)
          and "plan-review.md (round 3)" in told["prompt"] and "Decisions tab" in told["prompt"]
          and "Do not walk through the findings" in told["prompt"] and "one at a time" not in told["prompt"]
          and "Never tell them to run a terminal command" in told["prompt"] and start and start[0]["text"] == words,
          "the turn tells the conversation the findings are answered on their rows, and to answer questions about them")
    check(e.state("TEST-60")["stages"]["plan"].get("review_told") == 3, "the round it was told is kept")
    # The stand-in writes plan.md again on each turn: put back the plan the review saw, so the review still stands.
    open(plan_md, "w").write(reviewed)
    check(json.loads(e.flow("status", "--json"))["plan"]["review"]["verdict"] == "revise", "the review still stands")
    r = subprocess.run([FLOW, "plan", "--turn", "--message", "keep going"], cwd=e.repo,
                       env=dict(e.env, FAKE_PLAN_NOEDIT="1"), capture_output=True, text=True)
    check([json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]["prompt"] == "keep going",
          "the next turn of the same round is the person's words alone")

    print("== sessions: a failing turn says so and leaves the session to resume")
    r = subprocess.run([FLOW, "plan", "--turn", "--message", "more"], cwd=e.repo, env=dict(e.env, FAKE_TURN_FAIL="1"),
                       capture_output=True, text=True)
    err = flow_events(ndjson(r.stdout), "error")
    check(r.returncode == 1 and err and "exited with code 1" in err[0]["message"], "a failed turn ends with an error line")


def discuss_turn_test():
    print("== sessions: the discussion runs turn by turn, and Done checks its edits without a terminal")
    e = Env("discuss-turn")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-61")
    e.flow("plan", "TEST-61", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run")
    reviews_before = e.n("review-security")
    r = subprocess.run([FLOW, "discuss", "--turn", "--message", "rename the helper"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    lines = ndjson(r.stdout)
    check(r.returncode == 0 and flow_events(lines, "turn_start")[0]["text"] == "rename the helper"
          and any(x.get("type") == "assistant" for x in lines), "a discussion turn streams like a planning turn")
    prompts = [json.loads(l) for l in open(e.count + "/discuss-turn-prompts")]
    check("discuss-change/SKILL.md" in prompts[0]["prompt"] and "Findings open for the user to decide: " in prompts[0]["prompt"]
          and "Show the findings that still need a decision first" in prompts[0]["prompt"]
          and "click Done discussing" in prompts[0]["prompt"], "the first turn gets flow's discussion prompt with the open findings")
    res = flow_events(lines, "result")[-1]
    check(res["points"] == 1 and res["open_findings"] and res["open_findings"][0].startswith("BUG-1@"),
          "the turn ends with the points so far and the findings still open")
    r = subprocess.run([FLOW, "discuss", "--turn", "--message", "and drop the other one"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    prompts = [json.loads(l) for l in open(e.count + "/discuss-turn-prompts")]
    check(prompts[-1]["resume"] and "and drop the other one" in prompts[-1]["prompt"]
          and "still need a decision" in prompts[-1]["prompt"], "a later turn resumes, reminded of the open findings")
    out = e.flow("discuss", "--done")
    done = flow_events(ndjson(out), "done")
    check(done and done[-1]["outcome"] == "checked" and e.n("review-security") > reviews_before,
          "Done runs the check of the discussion's edits")
    check(e.n("discuss") == 0 and e.n("address") == 0 and not os.path.exists(e.count + "/address-prompt"),
          "no terminal session was started, including for what the check left")
    state = e.state("TEST-61")
    check(state["stages"]["discuss"]["status"] == "done" and not state.get("fix_check"), "the check is no longer owed")
    left = done[-1]["check_findings"]
    check(left and left[0]["severity"] and left[0]["title"] and state["fix_check_report"]["findings"] == left,
          "what the check could not settle is reported in the done line and kept in state.json")


def turn_prompts(e, kind):
    """The prompts each turn of a kind of conversation got, as the stand-in Claude kept them; none yet is []."""
    path = os.path.join(e.count, "%s-turn-prompts" % kind)
    return [json.loads(l) for l in open(path)] if os.path.exists(path) else []


def review_chat_test():
    print("== review chat: a review's main chat and its other chats answer at once, reading only, also while it runs")
    e = Env("review-chat")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.commit("fix average")
    e.git("checkout", "-q", "main")
    release = os.path.join(TMP, "review-chat-release")
    rv = subprocess.Popen([FLOW, "review", "https://github.com/acme/app/pull/7", "--no-triage", "--no-test", "--no-doc"],
                          cwd=e.repo, env=dict(e.env, FAKE_SLOW="review-security", FAKE_SLOW_UNTIL=release,
                                               FAKE_SLOW_SECS="300"),
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        review_chat_while_running(e, rv)
    finally:
        open(release, "w").close()
        rv.wait(timeout=300)
    check(rv.returncode == 0, "the review finishes")
    turn = review_chat_turn(e)
    confirmations = e.n("confirm-findings")
    r = turn("discuss", "--turn", "--message", "anything else?")
    prompts = turn_prompts(e, "discuss") or [{"resume": None, "prompt": ""}]
    check(r.returncode == 0 and prompts[-1]["resume"] and "has finished since your last reply" in prompts[-1]["prompt"],
          "once the review is done, the main chat is told it finished")
    r = turn("discuss", "--turn", "--new", "--message", "start over")
    prompts = turn_prompts(e, "discuss") or [{"resume": None, "prompt": ""}]
    check(r.returncode == 0 and not prompts[-1]["resume"] and "still running" not in prompts[-1]["prompt"]
          and "findings.md" in prompts[-1]["prompt"], "on an idle review a new main chat opens with its findings")
    r = turn("chat", "--new", "--turn", "--message", "what did the reviews find?")
    check(r.returncode == 0 and e.n("confirm-findings") == confirmations and not e.state("review-feature").get("fix_check"),
          "on an idle review the chats answer without a confirmation or a check")
    out = e.flow("discuss", "--done", expect=1)
    check("edits nothing" in out, "Done is refused on a review's chat in the app")


def review_chat_turn(e):
    return lambda *a: subprocess.run([FLOW] + list(a), cwd=e.repo, env=e.env, capture_output=True, text=True,
                                     timeout=120)


def review_chat_while_running(e, rv):
    """review_chat_test's turns while the review runs (held by its slow security review)."""
    turn = review_chat_turn(e)
    folder = os.path.join(e.work, "review-feature")
    deadline, done = time.time() + 120, []
    while time.time() < deadline and len(done) < 3:
        try:
            done = [k for k, v in e.state("review-feature")["stages"].items()
                    if k.startswith("review-") and v.get("status") == "done"]
        except (OSError, ValueError):
            pass
        time.sleep(0.2)
    check(len(done) >= 3 and rv.poll() is None, "some reviews are written while the security review still runs")
    confirmations = e.n("confirm-findings")
    r = turn("discuss", "--turn", "--message", "what does this PR change?")
    lines = ndjson(r.stdout)
    starts = flow_events(lines, "turn_start")
    check(r.returncode == 0 and starts and starts[0]["text"] == "what does this PR change?"
          and any(x.get("type") == "assistant" for x in lines), "the main chat answers while the review runs")
    prompts = turn_prompts(e, "discuss") or [{"resume": None, "prompt": ""}]
    check("The review is still running" in prompts[0]["prompt"] and "Do not edit any file" in prompts[0]["prompt"]
          and e.state("review-feature")["review"]["pr"]["url"] in prompts[0]["prompt"]
          and "discuss-change/SKILL.md" not in prompts[0]["prompt"],
          "its first turn opens with the PR, the review chat's rules, and that the review is still running")
    args = os.path.join(e.count, "discuss-turn-args")
    check(os.path.exists(args) and "--disallowedTools" in open(args).read(), "the main chat on a review reads only")
    r = turn("discuss", "--turn", "--message", "and the tests?")
    prompts = turn_prompts(e, "discuss") or [{"resume": None, "prompt": ""}]
    check(r.returncode == 0 and prompts[-1]["resume"] and "still running" in prompts[-1]["prompt"]
          and prompts[-1]["prompt"].endswith("and the tests?"), "a second turn resumes it, still while the review runs")
    r = turn("chat", "--new", "--turn", "--message", "is the rename safe?")
    check(r.returncode == 0 and any(x.get("type") == "assistant" for x in ndjson(r.stdout)),
          "another chat on the review answers while it runs")
    state = e.state("review-feature")
    check(e.n("confirm-findings") == confirmations, "no chat turn starts a confirmation of the findings")
    check(not state.get("fix_check"), "no chat turn owes a check of edits")
    check(rv.poll() is None and not os.path.exists(os.path.join(folder, "findings.md")),
          "the review ran on undisturbed, its findings left for it to write")


def unchecked_findings_test():
    print("== build: the reviews' candidates count as findings only once checked against the code")
    e = Env("unchecked")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-123")
    e.flow("plan", "ABC-123", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    # The fix step stops before deciding anything: the reviews' findings are confirmed and open.
    e.flow("run", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    st = json.loads(e.flow("status", "--json"))
    high = [f["key"] for f in st["findings"]["open"] if f["severity"] == "high"]
    check(high and st["findings"]["blocking"] == high and [x for x in st["needs_you"] if x["code"] == "high_findings"],
          "a confirmed high-severity finding is one to decide")
    # The same reviews before the confirmation checked them.
    checked = os.path.join(e.work, "ABC-123", "finding-confirmations")
    os.rename(checked, checked + ".away")
    confirms = e.n("confirm-findings")
    st = json.loads(e.flow("status", "--json"))
    os.rename(checked + ".away", checked)
    check(st["findings"]["open"] and all(f["confirmation_verdict"] == "unconfirmed" for f in st["findings"]["open"])
          and st["findings"]["blocking"] == [] and not [x for x in st["needs_you"] if x["code"] == "high_findings"]
          and e.n("confirm-findings") == confirms,
          "unchecked candidates are marked, need no decision and count nowhere, and the status checks none of them")


def chat_count_test():
    print("== main chat: it counts the findings open for the person from the same list the app shows")
    e = Env("chat-count")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-124")
    e.flow("plan", "ABC-124", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    folder = os.path.join(e.work, "ABC-124")
    st = json.loads(e.flow("status", "--json"))
    shown = [f["key"] for f in st["findings"]["open"] if f["confirmation_verdict"] != "unconfirmed"]
    listed = open(os.path.join(folder, "findings.md")).read().count("- **Key:**")
    check(shown, "the build stops with findings to decide (%d shown, %d in findings.md)" % (len(shown), listed))

    def turn(message):
        r = subprocess.run([FLOW, "discuss", "--turn", "--message", message], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        check(r.returncode == 0, "the main chat answers while Flow works on the change (%s)" % r.stderr[-300:])
        # The stand-in files a main chat that opened while Flow worked (no discussion skill yet) under "other".
        return turn_prompts(e, "other")[-1]["prompt"]
    # Flow works on the change (the build holds the card): the main chat only reads, and is told what the app counts.
    release = hold_lock(folder, "run", "run")
    checked = os.path.join(folder, "finding-confirmations")
    try:
        first = turn("how many findings are left?")
        check("Findings open for the user to decide: %d" % len(shown) in first
              and all(k in first for k in shown) and "That is the number the app shows" in first
              and "Never count those as left to decide" in first,
              "its opening names the findings the app shows, how many, and that findings.md lists more")
        # The same reviews, nothing checked against the code: the app shows none, so the chat is told so, once.
        os.rename(checked, checked + ".away")
        st = json.loads(e.flow("status", "--json"))
        check(st["findings"]["open"] and not [f for f in st["findings"]["open"]
                                              if f["confirmation_verdict"] != "unconfirmed"],
              "with the confirmations gone every candidate is unchecked, and the app counts none")
        later = turn("and now?")
        check("Since your last reply, the findings open for the user changed. Findings open for the user to decide: "
              "none" in later, "a later turn is told when what is open changed (%r)" % later[:300])
        check("findings open for the user changed" not in turn("thanks"), "and not told again while it stays the same")
    finally:
        if os.path.exists(checked + ".away"):
            os.rename(checked + ".away", checked)
        release()


def planning_findings_test():
    print("== a built change back in Planning: its findings stay listed and decidable, and a risk's answer is recorded")
    e = Env("planning-findings")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-125")
    e.flow("plan", "ABC-125", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    folder = os.path.join(e.work, "ABC-125")
    built = json.loads(e.flow("status", "--json"))
    keys = [f["key"] for f in built["findings"]["open"]]
    check(len(keys) > 1, "the build stops with findings to decide (%d)" % len(keys))
    if len(keys) < 2:
        return
    # Back in Planning: plan.md is not the version approved, and the code was not built on that approval, so the plan
    # needs approving again. (The approval is moved rather than plan.md, so the reviews and their checks against the
    # code stay current: whether a plan edit makes them stale is not this test's question.)
    state = e.state("ABC-125")
    state["stages"]["approve"]["plan"] = "an-earlier-plan"
    json.dump(state, open(os.path.join(folder, "state.json"), "w"))
    st = json.loads(e.flow("status", "--json"))
    ids = lambda s: sorted(f["id"] for f in s["findings"]["open"])
    # The engine's phase says the plan waits for approval; the card's stage stays the furthest it reached (Q).
    check(st["phase"] == "planning" and st["reached"] == built["reached"] and built["reached"]["stage"] != "planning"
          and ids(st) == ids(built) and len(st["findings"]["blocking"]) == len(built["findings"]["blocking"]),
          "with its plan waiting for approval again, the card stays at its stage, and its findings are still listed, "
          "the serious ones still serious")
    keys = [f["key"] for f in st["findings"]["open"]]
    # The plan reopened to change it (`flow plan --reopen`): a sub-state (`replan`), the card still at its stage, with
    # the same findings, still decidable.
    e.flow("plan", "--reopen", "--open-only")
    reopened = json.loads(e.flow("status", "--json"))
    check(reopened["phase"] == "planning" and reopened["replan"]["open"] and reopened["reached"] == built["reached"]
          and ids(reopened) == ids(built),
          "with the plan reopened, the card stays at the stage it reached and the findings are still listed")
    e.flow("plan", "--keep")
    point = json.loads(e.flow("decide", keys[0], "drop", "--reason", "not worth it", "--json"))
    st = json.loads(e.flow("status", "--json"))
    check(point.get("decision") == "drop" and keys[0] not in [f["key"] for f in st["findings"]["open"]],
          "a finding is decided in Planning as in any stage")

    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith("FLOW_")})

    def answer(risk, chosen, **more):
        # As the app's risk card sends it (behaviour/ToDecide.tsx): the risk, its two answers, what happens if it goes
        # wrong; `more` is the risk's key (`subject`) and the earlier answer it replaces (`supersedes`).
        return api.route("POST", "/api/decisions", {}, dict({
            "task": "ABC-125", "question": "Risk: %s" % risk, "chosen": chosen, "why": "",
            "options": ["Fix it first", "Accept it"], "settles": None, "who": "user", "about": [], "kind": "process",
            "from": {"conversation": "plan", "turn": None, "quote": "Totals on /orders/42 can be a cent off."}}, **more))[1]

    def risk_points():
        return [p for p in notes_points(folder) if p.get("risk")]

    seq = len(events(e, "ABC-125"))
    out = answer("Totals can drift by a cent", "Fix it first")
    fixes = risk_points()
    st = json.loads(e.flow("status", "--json"))
    check(out.get("chosen") == "Fix it first" and out.get("fix") == "pending"
          and [x for x in events(e, "ABC-125")[seq:] if x["type"] == "decision" and x.get("pending")],
          "Fix it first on a risk is recorded in Planning, with its event, and says the fix waits to be made")
    check(len(fixes) == 1 and fixes[0]["status"] == "pending" and fixes[0]["decision"] == "change"
          and "Totals can drift by a cent" in fixes[0]["note"] and "/orders/42" in fixes[0]["note"]
          and fixes[0]["record"] == out["id"],
          "the risk becomes a fix to make in the discussion's notes, with what happens if it goes wrong")
    check([x for x in st["needs_you"] if x["code"] == "fixes_pending"]
          and not [d for d in st["decisions"] if d.get("subject") == "discuss:%s" % fixes[0]["id"]],
          "the card says a fix you decided is not made yet, and lists the answer once, as the record's decision")
    answer("Totals can drift by a cent", "Fix it first")
    check(len(risk_points()) == 1, "answering Fix it first again adds no second fix")

    # Flow busy on the change (a discussion turn holds the code and the discussion): the answers and their fixes are
    # written into the notes at once all the same (the turn merges its own copy when it ends).
    release = hold_lock(folder, "discuss")
    try:
        later = answer("Exports keep old column names", "Fix it first")
        dropped = answer("Totals can drift by a cent", "Accept it")
        fixes = risk_points()
        check(later.get("fix") == "pending" and "fix" not in dropped
              and [p["risk"] for p in fixes] == ["Risk: Exports keep old column names"],
              "while Flow is busy both answers are written at once: the new fix is in the notes, and the one answered "
              "Accept it since is taken out")
    finally:
        release()
    e.flow("decide", keys[1], "defer", "--reason", "next sprint", "--json")
    e.flow("discuss", "--turn", "--new", "--message", "hello")
    prompts = turn_prompts(e, "discuss")
    check(prompts and "Exports keep old column names" in prompts[-1]["prompt"] and "not made yet" in prompts[-1]["prompt"],
          "the discussion is told to make the risk's fix with the other fixes")

    # A later pass rewords the risk: the person keeps Fix it first under its key, replacing the answer in the old
    # words (which had no key). Still one fix, now the newer answer's; Accept it under the key then takes it out.
    pending = lambda: [p for p in risk_points() if p["status"] == "pending"]
    old = answer("Export files linger after their link expires", "Fix it first")
    before = [p for p in pending() if p["record"] == old["id"]]
    kept = answer("Expired export files stay on disk", "Fix it first", subject="risk:RK3", supersedes=old["id"])
    mine = [p for p in pending() if p["record"] in (old["id"], kept["id"]) or p["risk"] == "risk:RK3"]
    check(len(before) == 1 and len(mine) == 1 and mine[0]["risk"] == "risk:RK3" and mine[0]["record"] == kept["id"]
          and mine[0]["id"] == before[0]["id"],
          "a Fix it first kept under the risk's key after a rewording replaces the earlier answer's fix: one fix")
    answer("Expired export files stay on disk", "Accept it", subject="risk:RK3", supersedes=kept["id"])
    check(not [p for p in pending() if p["risk"] == "risk:RK3" or p["record"] in (old["id"], kept["id"])],
          "Accept it under the key, replacing it, takes that fix out")


def plan_edit_built_test():
    print("== a built change's plan edited after approval: the card keeps its stage, findings stay current until the "
          "code changes")
    e = Env("plan-edit-built")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-130")
    e.flow("plan", "ABC-130", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    # The loop leaves the findings to the person, so they are the reviews' own (their reports, on this code).
    e.flow("run", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    folder = os.path.join(e.work, "ABC-130")
    plan = os.path.join(folder, "plan.md")
    built = json.loads(e.flow("status", "--json"))
    opened = [f for f in built["findings"]["open"]]
    check(built["phase"] != "planning" and len(opened) >= 2 and not any(f.get("stale") for f in opened),
          "the change is built, with open findings from reviews of the code as it is")

    def not_rechecked():
        e.flow("findings")
        text = open(os.path.join(folder, "findings.md")).read()
        return "## Not rechecked" in text, [f for f in json.loads(e.flow("status", "--json"))["findings"]["open"]
                                             if f.get("stale")]

    # Fix it on a finding whose fix is only a paragraph in the plan's release note: no code changes.
    code = open(e.repo + "/calc.js").read()
    runs = {n: e.n(n) for n in ("implement", "review-security", "plan-review")}
    fixed = opened[-1]["key"]
    e.flow("decide", fixed, "fix")
    r = subprocess.run([FLOW, "discuss", "--turn", "--message", "Make the decided fixes."], cwd=e.repo,
                       env=dict(e.env, FAKE_FIX_PLAN_ONLY="1"), capture_output=True, text=True)
    st = json.loads(e.flow("status", "--json"))
    accepted = e.state("ABC-130")["stages"]["approve"].get("accepted") or []
    check(r.returncode == 0 and open(e.repo + "/calc.js").read() == code and "made D" in open(plan).read()
          and [a["by"] for a in accepted] == ["fix"], "the fix edited only plan.md, and the approval took it in")
    check(st["phase"] == built["phase"] and st["next"]["action"] not in ("plan", "approve")
          and st["plan"]["approved"] and not [x for x in st["needs_you"] if x["code"] == "plan_changed"]
          and next(s for s in st["stages"] if s["name"] == "approve")["status"] == "done",
          "a plan edit made by a fix the person decided keeps the card in its stage, approved, with no notice")
    check(not_rechecked() == (False, []) and {f["key"] for f in st["findings"]["open"]}
          == {f["key"] for f in opened} - {fixed}, "no finding is marked not rechecked: the code did not change")
    check({n: e.n(n) for n in runs} == runs and "plan_fix_accepted" in [x.get("code") for x in events(e, "ABC-130")],
          "nothing is built, reviewed or plan-reviewed again, and the acceptance is logged")

    # A plain edit of the plan's wording (by hand, or a chat): after the build it is simply accepted (design.md
    # section 25, change_after_build_test), with no notice, and the card stays where it is.
    open(plan, "a").write("\n## Release note\n\nAverages of an empty list now show 0.\n")
    st = json.loads(e.flow("status", "--json"))
    check(st["phase"] == built["phase"] and st["next"]["action"] not in ("plan", "approve") and st["plan"]["approved"]
          and not [x for x in st["needs_you"] if x["code"] == "plan_changed"],
          "a plain edit of the wording after the build keeps the stage and asks nothing")
    check(not_rechecked() == (False, []), "a plan-only edit marks no finding as not rechecked")
    out = e.flow("approve")
    st = json.loads(e.flow("status", "--json"))
    check("Plan change approved" in out and {n: e.n(n) for n in runs} == runs
          and not [x for x in st["needs_you"] if x["code"] == "plan_changed"]
          and [a["by"] for a in e.state("ABC-130")["stages"]["approve"]["accepted"]] == ["fix", "you"],
          "approving a wording-only change keeps what is built, with no plan review, and the notice goes")

    # The code changes: now the findings from the reviews of the older code are not rechecked.
    open(e.repo + "/calc.js", "a").write("a hand edit\n")
    shown, stale = not_rechecked()
    check(shown and stale, "a change of the code marks the earlier findings as not rechecked")

    print("== a plan edited after approval, before anything is built: approval is needed again")
    b = Env("plan-edit-unbuilt")
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", ".")
    b.commit("init")
    b.git("checkout", "-qb", "ABC-131")
    b.flow("plan", "ABC-131", env={"FAKE_PLAN_ANSWER": "yes"})
    b.flow("approve", "--no-run")
    open(os.path.join(b.work, "ABC-131", "plan.md"), "a").write("\nOne more line.\n")
    st = json.loads(b.flow("status", "--json"))
    check("not approved" in b.flow("run", expect=1) and st["phase"] == "planning" and st["next"]["action"] == "approve"
          and b.n("implement") == 0, "a plan rewritten before the build still needs approving first")
    b.flow("approve")
    b.flow("run")
    built = json.loads(b.flow("status", "--json"))
    open(os.path.join(b.work, "ABC-131", "plan.md"), "a").write("\n## Release note\n\nEmpty lists average to 0.\n")
    b.flow("findings")
    st = json.loads(b.flow("status", "--json"))
    check(built["findings"]["open"] and [f["key"] for f in st["findings"]["open"]]
          == [f["key"] for f in built["findings"]["open"]] and not any(f.get("stale") for f in st["findings"]["open"])
          and "## Not rechecked" not in open(os.path.join(b.work, "ABC-131", "findings.md")).read()
          and st["phase"] == built["phase"],
          "after the review-fix loop, a plan-only edit keeps the findings it left for the person as they were")

    print("== a change across two repositories: only a change of either one's code makes findings not rechecked")
    c = Env("plan-edit-linked")
    c.git("init", "-q", "-b", "main")
    open(c.repo + "/calc.js", "w").write("orig\n")
    c.git("add", ".")
    c.commit("init")
    c.git("checkout", "-qb", "ABC-132")
    sdk = os.path.realpath(os.path.join(TMP, "plan-edit-linked", "sdk"))
    os.makedirs(sdk)
    g = lambda *a: subprocess.run(["git"] + list(a), cwd=sdk, env=c.env, capture_output=True, text=True, check=True)
    g("init", "-q", "-b", "main")
    open(sdk + "/client.py", "w").write("line 1\n")
    g("add", ".")
    g("commit", "-qm", "init")
    g("checkout", "-qb", "ABC-132")
    c.flow("plan", "ABC-132", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_LINK": sdk})
    c.flow("approve")
    c.flow("run", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    folder = os.path.join(c.work, "ABC-132")
    open(os.path.join(folder, "plan.md"), "a").write("\n## Release note\n\nThe client sends 0 for an empty list.\n")
    c.flow("findings")
    st = json.loads(c.flow("status", "--json"))
    check(st["phase"] != "planning" and "## Not rechecked" not in open(os.path.join(folder, "findings.md")).read()
          and st["findings"]["open"] and not any(f.get("stale") for f in st["findings"]["open"]),
          "with two repositories, a plan-only edit marks nothing as not rechecked")
    open(sdk + "/client.py", "a").write("a hand edit in the other repository\n")
    c.flow("findings")
    check("## Not rechecked" in open(os.path.join(folder, "findings.md")).read(),
          "a change of the other repository's code marks the earlier findings as not rechecked")


def thread_decide_test():
    print("== finding threads and decisions: talk one finding through, decide it with a button, and the fix is made")
    e = Env("thread-decide")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-62")
    e.flow("plan", "TEST-62", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run")
    folder = os.path.join(e.work, "TEST-62")
    status = json.loads(e.flow("status", "--json"))
    key = status["findings"]["open"][0]["key"]
    title = status["findings"]["open"][0]["title"]
    check(not status["findings"]["open"][0]["thread"] and not status["findings"]["open"][0]["pending_fix"],
          "an open finding says it has no thread and no pending fix yet")
    r = subprocess.run([FLOW, "thread", key, "--turn", "--message", "does this hold?"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    lines = ndjson(r.stdout)
    prompts = [json.loads(l) for l in open(e.count + "/thread-turn-prompts")]
    check(r.returncode == 0 and flow_events(lines, "turn_start")[0]["text"] == "does this hold?"
          and any(x.get("type") == "assistant" for x in lines), "a thread turn streams its conversation")
    check("Finding thread" in prompts[0]["prompt"] and title in prompts[0]["prompt"]
          and prompts[0]["prompt"].rstrip().endswith("does this hold?") and "Do not edit any file" in prompts[0]["prompt"]
          and "explain it simply, or say they don't get it" in prompts[0]["prompt"]
          and "has not read the code" in prompts[0]["prompt"],
          "the first turn carries the finding, the no-edit rule, plain words by default and when asked, and the user's "
          "question")
    check(all(b in prompts[0]["prompt"] for b in ("Fix it (", "Say how (", "Drop (", "Note (", "Later ("))
          and "Defer" not in prompts[0]["prompt"] and "\"Say how:\"" in prompts[0]["prompt"],
          "it names the finding's buttons as the app has them, and asks for a Say how line once a way is settled")
    check("--disallowedTools Edit,Write" in open(e.count + "/thread-turn-args").read(),
          "a thread's Claude cannot use the editing tools")
    info = json.load(open(os.path.join(folder, "threads", re.sub(r"[^A-Za-z0-9._-]", "_", key) + ".json")))
    check(os.path.exists(os.path.join(folder, "conversations", "thread-%s.jsonl" % info["session_id"]))
          and flow_events(lines, "result")[-1]["decision"] is None and "agreed_fix" not in info
          and flow_events(lines, "result")[-1]["agreed_fix"] is None,
          "the thread is kept, and nothing is decided or settled yet")
    saved = open(e.repo + "/calc.js").read()
    r = subprocess.run([FLOW, "thread", key, "--turn", "--message", "what would the fix take?"], cwd=e.repo,
                       env=dict(e.env, FAKE_THREAD_EDIT="1", FAKE_THREAD_REPLY="**Say how:** guard the empty list first"),
                       capture_output=True, text=True)
    info = json.load(open(os.path.join(folder, "threads", re.sub(r"[^A-Za-z0-9._-]", "_", key) + ".json")))
    check(info.get("agreed_fix") == "guard the empty list first" and info.get("agreed_fix_at")
          and flow_events(ndjson(r.stdout), "result")[-1]["agreed_fix"] == "guard the empty list first",
          "the way to fix it the reply settled is kept on the thread, from its Say how line, and said in the result")
    prompts = [json.loads(l) for l in open(e.count + "/thread-turn-prompts")]
    check(prompts[-1]["resume"] and prompts[-1]["prompt"] == "what would the fix take?",
          "a later turn resumes the same thread with only the user's message")
    check("Choose: <button> · <reason>" in prompts[0]["prompt"] and "never ask the user to click a button and copy a "
          "reason" in prompts[0]["prompt"] and "a point in the discussion notes (D3)" in prompts[0]["prompt"],
          "the first turn says a recommended answer ends the reply as a Choose line, and that no id is named")
    check(info.get("suggested") == [] and flow_events(ndjson(r.stdout), "result")[-1]["suggested"] == [],
          "a reply that recommends nothing suggests nothing")
    check(flow_events(ndjson(r.stdout), "warning"), "an edit made during a thread turn is called out")
    open(e.repo + "/calc.js", "w").write(saved)
    out = e.flow("decide", "NOPE-1@abc", "fix", expect=1)
    check("no finding with key NOPE-1@abc" in out, "deciding a finding that does not exist is refused")
    sleeper = subprocess.Popen(["sleep", "30"])
    open(os.path.join(folder, ".lock-discuss"), "w").write("%d discuss" % sleeper.pid)
    written = json.loads(e.flow("decide", key, "fix", "--json"))
    check(not written.get("queued") and written["finding"] == key and written["status"] == "pending"
          and not json.loads(e.flow("status", "--json"))["findings"].get("queued"),
          "a decision made while a discussion turn writes the notes is written at once, never refused or held")
    sleeper.kill()
    sleeper.wait()
    os.remove(os.path.join(folder, ".lock-discuss"))
    point = json.loads(e.flow("decide", key, "fix", "--reason", "guard the empty list", "--json"))
    check(point["decision"] == "change" and point["status"] == "pending" and point["finding"] == key
          and point["note"] == "guard the empty list" and point["thread"].startswith("threads/")
          and point["said"] == "guard the empty list",
          "fix is recorded as a pending change on the finding, linked to its thread, with the user's note on how")
    events = [json.loads(l) for l in open(os.path.join(folder, "events.jsonl"))]
    check([x for x in events if x["type"] == "decision" and x["subject"] == key and x["pending"]],
          "the decision is an event")
    # Another finding's thread, not decided: the fix never reads it.
    other = [f["key"] for f in json.loads(e.flow("status", "--json"))["findings"]["open"] if f["key"] != key]
    if other:
        subprocess.run([FLOW, "thread", other[0], "--turn", "--message", "is this one about the totals?"], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    # The decision's own check (check-decision, `record-pass`) runs in the background, whenever it gets to it; every
    # Claude call also notes its wait ceiling (`bg-wait-ceilings`). Any other call is counted under its own kind.
    calls = {n: open(os.path.join(e.count, n), "rb").read() for n in os.listdir(e.count)}
    status = json.loads(e.flow("status", "--json"))
    moved = [n for n in os.listdir(e.count) if calls.get(n) != open(os.path.join(e.count, n), "rb").read()
             and n not in ("record-pass", "bg-wait-ceilings")]
    check(not moved and not os.path.exists(os.path.join(folder, "decided-fixes.json")),
          "a status read starts no agent and gathers nothing for the fix (%s)" % (", ".join(moved) or "nothing ran"))
    check([f for f in status["findings"]["open"] if f["key"] == key and f.get("fix_note") == "guard the empty list"]
          and not [f for f in status["findings"]["open"] if f["key"] != key and f.get("fix_note")],
          "the status shows the note on the finding whose fix waits")
    still = [f for f in status["findings"]["open"] if f["key"] == key]
    check(still and still[0]["pending_fix"] and still[0]["thread"], "a fix not made yet leaves the finding open")
    check([x for x in status["needs_you"] if x["code"] == "fixes_pending" and x["action"] == "discuss"],
          "the pending fix is a stop that points at the discussion")
    check([d for d in status["decisions"] if d["subject"] == key and d.get("pending") and d["status"] == "current"],
          "the decisions list shows it as pending")
    r = subprocess.run([FLOW, "discuss", "--turn", "--message", "go ahead"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    prompts = [json.loads(l) for l in open(e.count + "/discuss-turn-prompts")]
    check(r.returncode == 0 and "Decided as `change` in the app" in prompts[0]["prompt"] and point["id"] in prompts[0]["prompt"]
          and "read it again before you rewrite it" in prompts[0]["prompt"],
          "the discussion is told to make the pending fix and to keep what the app recorded")
    told = os.path.join(folder, "decided-fixes.json")
    check("the user's note on how to fix it: guard the empty list" in prompts[0]["prompt"] and told in prompts[0]["prompt"]
          and "Fixes decided in the app" in prompts[0]["prompt"],
          "the fixing turn carries the user's note, and names where their note and thread are")
    fixes = json.load(open(told))
    thread = fixes[0].get("thread") or {}
    check(len(fixes) == 1 and fixes[0]["point"] == point["id"] and fixes[0]["finding"] == key
          and fixes[0]["user_note"] == "guard the empty list" and fixes[0]["title"] == title
          and fixes[0]["newer"] == "user_note" and fixes[0]["agreed_fix"] == "guard the empty list first"
          and [t["person"] for t in thread.get("turns", [])] == ["does this hold?", "what would the fix take?"]
          and all(t["claude"] for t in thread["turns"]) and thread["earlier_turns_left_out"] == 0,
          "the fix reads the user's note and its finding's thread, both sides, and no other finding's")
    status = json.loads(e.flow("status", "--json"))
    check(key not in [f["key"] for f in status["findings"]["open"]]
          and not [x for x in status["needs_you"] if x["code"] == "fixes_pending"],
          "once the discussion makes it, the finding is settled")
    out = e.flow("decide", key, "fix", expect=1)
    check("already fixed" in out, "a fix already made is not asked for again")
    out = e.flow("decide", key, "drop", "--reason", "changed my mind")
    notes = open(os.path.join(folder, "discuss-notes.md")).read()
    points = json.loads(re.findall(r"```json\n(.*?)\n```", notes, re.S)[-1])["points"]
    mine = [p for p in points if p.get("finding") == key]
    check(len(mine) == 1 and mine[0]["decision"] == "drop" and mine[0]["id"] == point["id"]
          and "recorded as %s" % point["id"] in out, "a later decision replaces the earlier one, keeping its ID")
    check("## %s (decided in the app)" % point["id"] in notes and notes.rstrip().endswith("```")
          and notes.index("(decided in the app)") < notes.rindex("```json"),
          "the notes keep a section for the decision above the JSON block")

    # A reply that recommends an answer ends with Choose lines: kept on the thread, said in the result, and the app's
    # button records it as the person's, with that reason, replacing what was decided before.
    reason = "an empty list never reaches the totals page"
    r = subprocess.run([FLOW, "thread", key, "--turn", "--message", "should I fix it?"], cwd=e.repo,
                       env=dict(e.env, FAKE_THREAD_REPLY="I would not fix it.\n\n**Choose:** Drop · %s\n"
                                                         "Choose: Note · worth a look later" % reason),
                       capture_output=True, text=True)
    info = json.load(open(os.path.join(folder, "threads", re.sub(r"[^A-Za-z0-9._-]", "_", key) + ".json")))
    want = [{"option": "Drop", "reason": reason, "about": None},
            {"option": "Note", "reason": "worth a look later", "about": None}]
    check(r.returncode == 0 and info.get("suggested") == want and info.get("suggested_at")
          and flow_events(ndjson(r.stdout), "result")[-1]["suggested"] == want,
          "the answers a reply recommends are kept on its thread and said in the result (%s)" % info.get("suggested"))
    # The button: the same decision the row's Drop records, with the suggested reason.
    e.flow("decide", key, info["suggested"][0]["option"].lower(), "--reason", info["suggested"][0]["reason"])
    mine = [p for p in notes_points(folder) if p.get("finding") == key]
    check(len(mine) == 1 and mine[0]["decision"] == "drop" and reason in (mine[0].get("note") or ""),
          "clicking it records it as the person's answer, with that reason (%s)" % mine)


def choose_line_test():
    print("== a reply's suggested answers: the Choose lines the app shows as buttons")
    flow = flow_module("flow_choose_line_test")
    reply = ("It only happens on an empty list.\n\nChoose for “The total shows NaN”: **Drop** · an empty list never "
             "gets here\n```\nChoose: Fix it · inside code\n```\nChoose: Note · worth a look\nChoose: Later · third")
    check(flow.choose_lines(reply) == [{"option": "Note", "reason": "worth a look", "about": None},
                                       {"option": "Later", "reason": "third", "about": None}],
          "the last two lines outside code (%s)" % flow.choose_lines(reply))
    check(flow.choose_lines(reply.split("```")[0]) == [{"option": "Drop", "reason": "an empty list never gets here",
                                                        "about": "The total shows NaN"}],
          "a line in a chat about several items names its item")
    check(flow.choose_lines("You could choose Drop · or not.\nChoose: Drop") == [], "other words, or no reason, are none")
    check("Choose for “<the item's title" in flow.choose_rule("Fix it or Drop", titled=True)
          and flow.choose_rule("x", titled=True).count("Choose:") == 1,
          "a chat about several items asks for the item's title on each line")


def change_after_build_test():
    print("== after the build nobody changes the plan: a change in what it does is a decision, made as a fix, and the "
          "plan follows it")
    e = Env("change-after-build")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-140")

    def as_json(*a, env=None):
        r = subprocess.run([FLOW] + list(a), cwd=e.repo, env=dict(e.env, **(env or {})), capture_output=True, text=True)
        try:
            return json.loads(r.stdout)
        except ValueError:
            print("  flow %s printed no JSON:\n%s" % (" ".join(a), r.stdout + r.stderr))
            return {}
    e.flow("plan", "ABC-140", env={"FAKE_PLAN_ANSWER": "yes"})
    folder = os.path.join(e.work, "ABC-140")
    plan = os.path.join(folder, "plan.md")
    out = e.flow("change", "leave out archived orders", expect=1)
    check("isn't built yet" in out and not os.path.exists(os.path.join(folder, "discuss-notes.md")),
          "before the build, Change what it does is refused: the plan is still edited and approved")

    # Before the build the old approve path works: an edit of the approved plan needs approving again.
    e.flow("approve", "--no-run")
    open(plan, "a").write("\nOne more line.\n")
    st = json.loads(e.flow("status", "--json"))
    check(st["phase"] == "planning" and st["next"]["action"] == "approve" and "not approved" in e.flow("run", expect=1),
          "an approved plan edited before the build waits for approval, as before")
    e.flow("approve", "--no-run")
    e.flow("run")
    built = json.loads(e.flow("status", "--json"))
    check(built["phase"] != "planning" and next(s for s in built["stages"] if s["name"] == "implement")["status"] == "done",
          "the change is built")
    runs = {n: e.n(n) for n in ("implement", "plan-review")}

    def kept_stage(st):
        return st["phase"] == built["phase"] and st["reached"] == built["reached"] and st["plan"]["approved"] \
            and st["next"]["action"] not in ("plan", "approve")

    # Change what it does: a decision on the record, checked, and a fix to make; nothing about the plan.
    out = as_json("change", "leave out archived orders", "--json")
    points = [p for p in notes_points(folder) if p.get("change_of")]
    check(out["after_build"] == "asked" and out["question"] == "What should it do differently?"
          and out["chosen"] == "leave out archived orders" and out["fix"] == "pending"
          and (out.get("check") or {}).get("verdict") == "clear"
          and len(points) == 1 and points[0]["status"] == "pending" and points[0]["change_of"] == out["id"]
          and "plan.md" in points[0]["note"] and "(decision %s)" % out["id"] in points[0]["note"],
          "a change after the build is recorded as a decision, checked, and becomes one fix to make")
    st = json.loads(e.flow("status", "--json"))
    stop = [x for x in st["needs_you"] if x["code"] == "fixes_pending"]
    check(stop and points[0]["id"] in stop[0]["points"] and kept_stage(st)
          and not [x for x in st["needs_you"] if x["code"] in ("plan_changed", "change_of_direction")]
          and not [d for d in st["decisions"] if d.get("subject") == "discuss:%s" % points[0]["id"]]
          and [d for d in st["record"]["decisions"] if d["id"] == out["id"] and d.get("after_build") == "asked"],
          "the card says the fix is not made yet, keeps its stage, and lists the decision once, from the record")
    e.flow("change", "--here", expect=1)
    check(len([p for p in notes_points(folder) if p.get("change_of")]) == 1, "recording it makes one fix, once")

    # The discussion makes it: the code follows the decision and plan.md is brought in line, citing it. The approval
    # takes the plan's edit in: no notice, nothing to approve, no plan review, and the stage never changes.
    code = open(e.repo + "/calc.js").read()
    e.flow("discuss", "--turn", "--new", "--message", "Make the decided fixes.")
    prompts = turn_prompts(e, "discuss")
    check(prompts and "leave out archived orders" in prompts[-1]["prompt"] and "plan.md" in prompts[-1]["prompt"],
          "the discussion turn is told to make the code follow the decision and bring the plan in line")
    st = json.loads(e.flow("status", "--json"))
    accepted = e.state("ABC-140")["stages"]["approve"].get("accepted") or []
    check(open(e.repo + "/calc.js").read() != code and "(decision %s)" % out["id"] in open(plan).read()
          and [a["by"] for a in accepted][-1:] == ["fix"]
          and [p["status"] for p in notes_points(folder) if p.get("change_of")] == ["applied"],
          "the turn edited the code and plan.md, and the approval took the plan's edit in")
    check(kept_stage(st) and not [x for x in st["needs_you"] if x["code"] in ("plan_changed", "fixes_pending")]
          and e.n("plan-review") == runs["plan-review"]
          and "plan_fix_accepted" in [x.get("code") for x in events(e, "ABC-140")],
          "no notice, no approving again, no plan review round, and the stage never changed")

    # A hand edit of plan.md that changes a criterion: Make the code match, or Undo my edit; approve is not the way.
    text = open(plan).read()
    open(plan, "w").write(text.replace("Other averages are unchanged.", "Other averages round to two places."))
    st = json.loads(e.flow("status", "--json"))
    stop = [x for x in st["needs_you"] if x["code"] == "plan_changed"]
    check(stop and stop[0]["action"] == "change-match" and stop[0]["action_label"] == "Make the code match"
          and stop[0]["undo"] is True and stop[0]["blocks"] is False and stop[0]["scope_changed"] is True
          and kept_stage(st), "a hand edit of a criterion offers Make the code match and Undo my edit, in its stage")
    out2 = e.flow("approve", expect=1)
    check("isn't approved again" in out2 and "--match-plan" in out2, "approving it again is refused after the build")
    e.flow("change", "--undo-plan-edit")
    st = json.loads(e.flow("status", "--json"))
    check(open(plan).read() == text and not [x for x in st["needs_you"] if x["code"] == "plan_changed"],
          "Undo my edit puts the plan back as the approval holds it")
    open(plan, "w").write(text.replace("Other averages are unchanged.", "Other averages round to two places."))
    made = as_json("change", "--match-plan", "--json")
    st = json.loads(e.flow("status", "--json"))
    pending = [p for p in notes_points(folder) if p.get("change_of") == made["id"]]
    check(made["after_build"] == "plan_edit" and "A2 now says: Other averages round to two places." in made["chosen"]
          and made["fix"] == "pending" and pending and pending[0]["status"] == "pending"
          and e.state("ABC-140")["stages"]["approve"]["accepted"][-1]["by"] == "decision"
          and not [x for x in st["needs_you"] if x["code"] == "plan_changed"] and kept_stage(st),
          "Make the code match records the edit's difference as a decision, accepts the edit, and makes it a fix")
    turn = e.flow("discuss", "--turn", "--message", "Make the decided fixes.")
    st = json.loads(e.flow("status", "--json"))
    check(not [x for x in st["needs_you"] if x["code"] in ("plan_changed", "fixes_pending")] and kept_stage(st),
          "its fix is made with no notice either (%r, %r)" % ([x["code"] for x in st["needs_you"]],
                                                              [(p.get("id"), p.get("status"), p.get("turn_said"))
                                                               for p in notes_points(folder)]))

    # A wording-only edit is simply accepted: no notice, and the next command takes it in.
    open(plan, "a").write("\n## Release note\n\nArchived orders are left out of the export.\n")
    st = json.loads(e.flow("status", "--json"))
    check(not [x for x in st["needs_you"] if x["code"] == "plan_changed"] and kept_stage(st),
          "a wording-only edit after the build shows no notice")
    out3 = e.flow("change", "--match-plan", expect=1)
    check("no edit to match" in out3 and e.state("ABC-140")["stages"]["approve"]["accepted"][-1]["by"] == "wording",
          "and is accepted into the approval by the next command, with nothing to match")

    # A change of direction: the check says it changes what the change is for, so no fix yet; a new change is
    # suggested, or it is made here anyway.
    held = as_json("change", "make it a different calculator", "--json", env={"FAKE_DIRECTION": "different calculator"})
    st = json.loads(e.flow("status", "--json"))
    stop = [x for x in st["needs_you"] if x["code"] == "change_of_direction"]
    check(held["fix"] == "held" and held["check"].get("direction")
          and not [p for p in notes_points(folder) if p.get("change_of") == held["id"]]
          and stop and stop[0]["decision"] == held["id"] and stop[0]["blocks"] is False
          and stop[0]["action"] == "change-here" and stop[0]["detail"] and kept_stage(st),
          "a change of direction is flagged, with no fix made yet, in one line that does not hold the card")
    # Two held: Start a new card names the one it is for (`--decision`), and only that one leaves this change.
    other = as_json("change", "make it a different calculator entirely", "--json",
                    env={"FAKE_DIRECTION": "different calculator"})
    out_ = e.flow("change", "--new-card", "--decision", "rec:999", expect=1)
    check("rec:999 is not a change you decided" in out_, "a decision that is not held is refused, naming it")
    e.flow("change", "--new-card", "--decision", held["id"])
    st = json.loads(e.flow("status", "--json"))
    superseded = {d["id"] for d in st["record"]["decisions"] if d.get("status") == "superseded"}
    stop = [x for x in st["needs_you"] if x["code"] == "change_of_direction"]
    check(not [p for p in notes_points(folder) if p.get("change_of") == held["id"]]
          and held["id"] in superseded and other["id"] not in superseded
          and stop and stop[0]["decision"] == other["id"] and stop[0]["decisions"] == [other["id"]],
          "left for a new change, it makes no fix here, and the other change held stays held (%r)" % stop)
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api_ = flowapi.Api([sys.executable, FLOW], e.work, "t", "test")
    check(api_.action_args("change-new-card", {"decision": other["id"]}) == ["--decision", other["id"]]
          and api_.action_args("change-new-card", {}) == [],
          "the app's Start a new card passes the decision it is for")
    try:
        api_.action_args("change-new-card", {"decision": "--here"})
        refused = False
    except flowapi.ApiError:
        refused = True
    check(refused, "and nothing but a decision's id")
    e.flow("change", "--here")
    check(other["fix"] == "held" and [p["status"] for p in notes_points(folder) if p.get("change_of") == other["id"]]
          == ["pending"], "made here anyway, it becomes a fix")

    # From the app: POST /api/decisions with after_build, the same path.
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith("FLOW_")})
    code_, d = api.route("POST", "/api/decisions", {}, {
        "task": "ABC-140", "question": "What should it do differently?", "chosen": "show totals with two decimals",
        "why": "", "options": [], "settles": None, "who": "user", "about": [], "after_build": "asked",
        "from": {"conversation": "discuss", "turn": None, "quote": "show totals with two decimals"}})
    check(code_ == 200 and d.get("fix") == "pending" and d.get("after_build") == "asked"
          and [p for p in notes_points(folder) if p.get("change_of") == d["id"]],
          "the app's Change what it does records it through POST /api/decisions and makes it a fix")
    check(all(a in flowapi.ACTIONS for a in ("change-match", "change-undo", "change-here", "change-new-card")),
          "the app's buttons for a hand edit and a change of direction are actions")


def notes_points(folder):
    notes = open(os.path.join(folder, "discuss-notes.md")).read()
    return json.loads(re.findall(r"```json\n(.*?)\n```", notes, re.S)[-1])["points"]


def locks_held(folder):
    """The card folder's named locks live now, from the registry: {".lock" | ".lock-<name>": command}."""
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowres
    return {h["lock"]: h["command"] for h in flowres.lock_holders(folder)}


def waits_then_cancel(e, folder, *args, env=None):
    """Starts `flow <args>` beside work that holds what it needs and returns (whether it waited its turn in the card's
    registry instead of being refused, what it said) once it is cancelled (SIGTERM, as the app's Stop and Ctrl+C:
    a background shell may start it with SIGINT ignored)."""
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowres
    p = subprocess.Popen([FLOW] + list(args), cwd=e.repo, env=dict(e.env, **(env or {})), start_new_session=True,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    deadline, waited = time.time() + 60, False
    while time.time() < deadline and p.poll() is None and not waited:
        waited = any(h.get("pid") == p.pid and h.get("waits") for h in flowres.holders(folder))
        time.sleep(0.1)
    if p.poll() is None:
        os.killpg(p.pid, signal.SIGTERM)
    try:
        out = p.communicate(timeout=60)[0]
    except subprocess.TimeoutExpired:
        os.killpg(p.pid, signal.SIGKILL)
        out = p.communicate()[0]
    return waited, out


def hold_lock(folder, name, command="discuss"):
    """Another process holding one of the card's locks (a sleeper standing in for it); kill it to let go."""
    sleeper = subprocess.Popen(["sleep", "60"])
    path = os.path.join(folder, ".lock" if name == "run" else ".lock-" + name)
    open(path, "w").write("%d %s" % (sleeper.pid, command))

    def release():
        sleeper.kill()
        sleeper.wait()
        if os.path.exists(path):
            os.remove(path)
    return release


def decide_queue_test():
    print("== deciding never blocks: Fix it records only, the fixes start once all is decided, and a decision made "
          "while Flow is busy is written at once")
    e = Env("decide-queue")
    # Two serious findings for the person, the one the review-fix loop deferred and a failing test, and medium ones.
    # The test fails at another line than the deferred finding's, so it is a problem of its own (at the same spot it
    # would fold under that finding: fold_sources).
    e.env["FAKE_T2"] = "fail"
    e.env["FAKE_T2_FIELDS"] = json.dumps({"line": 9})
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-124")
    e.flow("plan", "ABC-124", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run")
    folder = os.path.join(e.work, "ABC-124")
    status = json.loads(e.flow("status", "--json"))
    keys = status["findings"]["blocking"]
    check(len(keys) == 2, "the run stops on two serious findings (%s)" % keys)
    if len(keys) != 2:
        return
    first, second = keys
    point = json.loads(e.flow("decide", first, "fix", "--json"))
    status = json.loads(e.flow("status", "--json"))
    check(point["status"] == "pending" and not turn_prompts(e, "discuss")
          and [f for f in status["findings"]["open"] if f["key"] == first and f["pending_fix"]],
          "Fix it records the fix and starts nothing: no discussion turn ran")
    check(not point["fixes_due"] and not status["findings"]["fixes_due"],
          "the fixes wait while the other serious finding is undecided")
    e.flow("discuss", "--turn", "--new", "--message", "hello")
    # Flow busy on a turn that may edit, or the check of fixes (another process holds the code and the discussion):
    # the decision is written into the notes at once all the same, the newest on a finding replacing the one before.
    release = hold_lock(folder, "discuss")
    try:
        a = json.loads(e.flow("decide", second, "drop", "--reason", "not worth it", "--json"))
        b = json.loads(e.flow("decide", second, "defer", "--reason", "next sprint", "--json"))
        status = json.loads(e.flow("status", "--json"))
        mine = {p.get("finding"): p for p in notes_points(folder)}
        check(not a.get("queued") and not b.get("queued") and mine.get(second, {}).get("deferred")
              and "next sprint" in mine[second].get("note", "") and not status["findings"].get("queued")
              and not os.path.exists(os.path.join(folder, "decisions-queue.json")),
              "a decision while Flow is busy is written into the notes at once, and a later one on the same finding "
              "replaces it")
        # The busy turn makes the first finding's fix meanwhile.
        points = notes_points(folder)
        for p in points:
            if p.get("finding") == first:
                p.update(status="applied", summary="Made in the code.")
        notes = open(os.path.join(folder, "discuss-notes.md")).read()
        open(os.path.join(folder, "discuss-notes.md"), "w").write(
            notes[:notes.rindex("```json")] + "```json\n%s\n```\n" % json.dumps({"discuss": "notes", "points": points}))
    finally:
        release()
    r = subprocess.run([FLOW, "discuss", "--done"], cwd=e.repo, env=e.env, capture_output=True, text=True)
    done = flow_events(ndjson(r.stdout), "done")
    mine = {p.get("finding"): p for p in notes_points(folder)}
    check(mine.get(second, {}).get("decision") == "note" and mine[second].get("deferred")
          and mine[first]["decision"] == "change" and mine[first]["status"] == "applied",
          "once the work ends, the decision and the fix the turn made are both in the notes")
    check(done and done[-1].get("fixes_due") is False, "the check's done line says no fixes are due")
    # A main-chat turn that only reads while the build holds the code holds nothing a decision waits for.
    release_run = hold_lock(folder, "run", "run")
    try:
        turn = subprocess.Popen([FLOW, "discuss", "--turn", "--message", "what is left?"], cwd=e.repo,
                                env=dict(e.env, FAKE_TURN_SLEEP="20"), stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        deadline = time.time() + 30
        while time.time() < deadline and ".lock-main-chat" not in locks_held(folder):
            time.sleep(0.1)
        held = locks_held(folder)
        check(".lock-main-chat" in held and ".lock-discuss" not in held,
              "a reading turn of the main chat is in the registry as the main chat's, not the discussion's")
        running = json.loads(e.flow("status", "--json"))["running"]
        check([r for r in running if r["lock"] == "main-chat" and r["command"] == "discuss"],
              "the status still shows the main chat working")
        out = json.loads(e.flow("decide", second, "fix", "--reason", "guard it", "--json"))
        check(not out.get("queued") and out["status"] == "pending" and out["fixes_due"]
              and [p for p in notes_points(folder) if p.get("finding") == second and p.get("said") == "guard it"],
              "a decision made while it answers is written at once, and the last one with a fix makes the fixes due")
        turn.send_signal(signal.SIGINT)
        turn.wait(timeout=60)
    finally:
        release_run()
    # A fix decided while the check ran is due once it ends: Fix it's stream (lib/flowapi.py fix) makes it in one more
    # pass, which its done line tells it.
    release = hold_lock(folder, "discuss")
    try:
        e.flow("decide", second, "fix", "--reason", "guard it and say so")
    finally:
        release()
    r = subprocess.run([FLOW, "discuss", "--done"], cwd=e.repo, env=e.env, capture_output=True, text=True)
    done = flow_events(ndjson(r.stdout), "done")
    check(done and done[-1]["fixes_due"] and [p for p in notes_points(folder) if p.get("finding") == second
                                               and p.get("said") == "guard it and say so"],
          "a fix decided while the check ran is in the notes, and the check's done line says the fixes are due")
    # How each fix will be made, on its row: the person's Say how line, or what the finding's thread settled, the newer.
    row = lambda: [f for f in json.loads(e.flow("status", "--json"))["findings"]["open"] if f["key"] == second][0]
    check(row().get("fix_how") == {"text": "guard it and say so", "from": "you"}, "the row shows the Say how line")
    os.makedirs(os.path.join(folder, "threads"), exist_ok=True)
    path = os.path.join(folder, "threads", re.sub(r"[^A-Za-z0-9._-]", "_", second) + ".json")
    json.dump({"key": second, "turns": 2, "agreed_fix": "return 0 for an empty list",
               "agreed_fix_at": "2099-01-01T00:00:00"}, open(path, "w"))
    check(row().get("fix_how") == {"text": "return 0 for an empty list", "from": "thread"}
          and row().get("agreed_fix") == "return 0 for an empty list",
          "a way settled in its thread after the Say how line is what the row shows")
    turns = len(turn_prompts(e, "discuss"))
    # A new session: the stand-in Claude tells a discussion from the reading chat by its opening.
    r = subprocess.run([FLOW, "discuss", "--turn", "--new", "--message", "Make the fixes I decided now."], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    prompts = turn_prompts(e, "discuss")
    check(r.returncode == 0 and len(prompts) == turns + 1 and "Decided as `change` in the app" in prompts[-1]["prompt"]
          and not [f for f in json.loads(e.flow("status", "--json"))["findings"]["open"] if f.get("pending_fix")],
          "one discussion turn makes every pending fix")


BUNDLE_PARTS = ("bin", "lib", "skills", "scripts", "shared", "hooks", "browser", "install.sh", "config.defaults.json",
                "config.example.json")


def tree_listing(root):
    return sorted((os.path.relpath(os.path.join(d, f), root), os.path.getsize(os.path.join(d, f)),
                   os.path.getmtime(os.path.join(d, f))) for d, dirs, files in os.walk(root) for f in dirs + files)


def bundled_test():
    print("== bundled: the copy of flow the Flow app carries runs read-only and updates with the app")
    # Once read-only, as the app may leave it, and once writable, so a write flow quietly survives still shows.
    for read_only in (True, False):
        bundled_run(read_only)
    root = os.path.dirname(HERE)
    head = subprocess.run(["git", "-C", root, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    out = subprocess.run([FLOW, "--version"], capture_output=True, text=True).stdout
    if os.path.isdir(os.path.join(root, ".git")) or os.path.isfile(os.path.join(root, ".git")):
        check(head and out.startswith("flow %s" % head), "flow --version names a checkout's HEAD")
    else:
        check(out.startswith("flow (unknown version:"), "flow --version outside a checkout says it cannot tell")


def bundled_run(read_only):
    global FLOW
    how = "read-only" if read_only else "writable"
    root = os.path.dirname(HERE)
    copy = os.path.join(TMP, "app-support-" + how, "engine", "abc1234")
    for part in BUNDLE_PARTS:
        src = os.path.join(root, part)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(copy, part), ignore=shutil.ignore_patterns("__pycache__"))
        else:
            os.makedirs(copy, exist_ok=True)
            shutil.copy2(src, os.path.join(copy, part))
    commit = "abc1234" + "0" * 33
    json.dump({"commit": commit, "app_version": "0.3.0"}, open(os.path.join(copy, ".bundled"), "w"))
    if read_only:
        subprocess.run(["chmod", "-R", "a-w", copy], check=True)
    before = tree_listing(copy)
    checkout = FLOW
    FLOW = os.path.join(copy, "bin", "flow")
    try:
        e = Env("bundled-" + how)
        e.env["FAKE_AUTOFIX"] = "none"
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("orig\n")
        e.git("add", "calc.js")
        e.commit("init")
        e.git("checkout", "-qb", "TEST-1")
        out = e.flow("plan", "TEST-1", env={"FAKE_PLAN_ANSWER": "yes"})
        check("Next: `flow approve`" in out, "a %s bundled copy plans" % how)
        e.flow("approve")
        out = e.flow("run")
        check("ready for you" in out, "and runs to ready for you")
        snap = json.loads(e.flow("status", "--json"))
        check(snap.get("plan", {}).get("approved") and snap.get("task"), "and gives status --json")
        bundled_home(e, how)
        r = subprocess.run([FLOW, "doctor", "--json", "--offline"], cwd=e.repo, env=e.env, capture_output=True, text=True)
        items = {i["id"]: i for i in json.loads(r.stdout[r.stdout.index("["):])}
        check(items.get("update.clone", {}).get("level") == "ok"
              and items.get("update.behind", {}).get("level") == "ok"
              and items["update.behind"]["message"] == "Updated with the app (abc123400000)"
              and items["update.behind"]["action"] is None, "doctor says the bundled copy updates with the app")
        for args in (["update"], ["autoupdate", "on"], ["update", "--auto"]):
            r = subprocess.run([FLOW] + args, cwd=e.repo, env=e.env, capture_output=True, text=True)
            check(r.returncode == 0 and r.stdout.strip() == "This Flow came with the Flow app; it updates when the app does.",
                  "flow %s on a bundled copy says it updates with the app" % " ".join(args))
        r = subprocess.run([FLOW, "--version"], cwd=e.repo, env=e.env, capture_output=True, text=True)
        check(r.returncode == 0 and r.stdout.strip() == "flow %s (came with the Flow app 0.3.0)" % commit,
              "flow --version names the bundled commit and the app")
        r = subprocess.run([FLOW, "version", "--json"], cwd=e.repo, env=e.env, capture_output=True, text=True)
        v = json.loads(r.stdout)
        check(isinstance(v.pop("api", None), int) and v == {"commit": commit, "bundled": True, "app_version": "0.3.0"},
              "flow version --json gives it to the app, with its route level")
        after = tree_listing(copy)
        check(after == before, "nothing was written into the %s copy%s" % (
            how, "" if after == before else ": " + ", ".join(sorted({x[0] for x in set(after) ^ set(before)}))))
    finally:
        FLOW = checkout
        subprocess.run(["chmod", "-R", "u+w", copy])


# Every route the app calls, as (method, path, body); a bundled copy must answer each as a checkout does.
BUNDLED_ROUTES = (
    ("GET", "/api/machine", None), ("GET", "/api/tasks", None), ("GET", "/api/browser", None),
    ("GET", "/api/reviews/waiting", None), ("GET", "/api/repos", None), ("GET", "/api/repos/branches?repo={repo}", None),
    ("GET", "/api/pr?repo={repo}&pr=7", None), ("GET", "/api/tickets/mine", None), ("GET", "/api/tickets?ref=TEST-1", None),
    ("GET", "/api/page-key", None), ("GET", "/api/record", None), ("GET", "/api/capacity", None),
    ("GET", "/api/connections", None), ("GET", "/api/tasks/TEST-1", None), ("GET", "/api/tasks/TEST-1/events?after=0", None),
    ("GET", "/api/tasks/TEST-1/walkthrough", None), ("GET", "/api/tasks/TEST-1/diff", None),
    ("GET", "/api/tasks/TEST-1/files/plan.md", None), ("POST", "/api/tasks/TEST-1/pr/refresh", {}),
    ("POST", "/api/tasks/TEST-1/ticket/refresh", {}),
)


def bundled_home(e, how):
    """`flow home` started from the app's copy: it comes up, and every route answers (none fails on a module or file
    the copy lacks, or on the copy being read-only)."""
    import urllib.error
    import urllib.request
    from urllib.parse import quote
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started.get("token")
            check(started.get("port") == port and token and started.get("version"),
                  "flow home starts from a %s bundled copy" % how)
            bad = []
            for method, path, body in BUNDLED_ROUTES:
                code, data = api_call(base, token, path.format(repo=quote(e.repo, safe="")), method, body)
                if code >= 500 or (code == 404 and isinstance(data, dict) and data.get("error") == "no such endpoint"):
                    bad.append("%s %s: %s %s" % (method, path, code, str(data)[:200]))
            req = urllib.request.Request(base + "/api/attachments", data=b"notes\n", method="POST", headers={
                "Authorization": "Bearer " + token, "X-Filename": "notes.txt", "Content-Type": "text/plain"})
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    if r.status != 201:
                        bad.append("POST /api/attachments: %s" % r.status)
            except urllib.error.HTTPError as err:
                bad.append("POST /api/attachments: %s %s" % (err.code, err.read()[:200]))
            check(not bad, "and every route the app calls answers from it%s" % ("" if not bad else ": " + "; ".join(bad)))
            code, snap = api_call(base, token, "/api/tasks/TEST-1")
            check(code == 200 and snap.get("task", {}).get("name") == "TEST-1", "including a task's status")
        finally:
            e.flow("home", "stop")

LINEAR_KEY = "lin_api_good_0123456789"
LINEAR_ISSUES = {
    "ENG-123": {"id": "uuid-123", "identifier": "ENG-123", "title": "Fix the login",
                "description": "Users get logged out after **one minute**.", "url": "https://linear.app/acme/issue/ENG-123/fix-the-login",
                "branchName": "eng-123-fix-the-login", "state": {"name": "In Progress"}, "team": {"name": "Engineering"},
                "assignee": {"name": "Ada Lovelace"}, "labels": {"nodes": [{"name": "bug"}]}},
    "ENG-7": {"id": "uuid-7", "identifier": "ENG-7", "title": "Make average handle empty lists", "description": None,
              "url": "https://linear.app/acme/issue/ENG-7/x", "branchName": "", "state": {"name": "Todo"},
              "team": {"name": "Engineering"}, "assignee": None, "labels": {"nodes": []}},
}


class LinearStandIn:
    """Linear's GraphQL endpoint as far as flow uses it: the viewer and one issue, behind a personal API key."""

    def __init__(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        stand_in = self
        self.requests = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode() or "{}")
                auth = self.headers.get("Authorization")
                stand_in.requests.append({"path": self.path, "auth": auth, "body": body})
                if auth != LINEAR_KEY:
                    return self.answer(400, {"errors": [{"message": "Authentication required, not authenticated",
                                                         "extensions": {"type": "authentication error",
                                                                        "code": "AUTHENTICATION_ERROR"}}]})
                if "assignedIssues" in body.get("query", ""):
                    nodes = [dict(issue, updatedAt="2026-12-%02dT10:00:00Z" % (10 + i))
                             for i, issue in enumerate(LINEAR_ISSUES.values())]
                    return self.answer(200, {"data": {"viewer": {"assignedIssues": {"nodes": nodes}}}})
                if "viewer" in body.get("query", ""):
                    return self.answer(200, {"data": {"viewer": {"name": "Ada Lovelace", "email": "ada@example.com"}}})
                issue = LINEAR_ISSUES.get((body.get("variables") or {}).get("id"))
                if not issue:
                    return self.answer(200, {"data": None, "errors": [{"message": "Entity not found: Issue", "extensions": {
                        "type": "invalid input", "code": "INVALID_INPUT",
                        "userPresentableMessage": "Could not find referenced Issue."}}]})
                self.answer(200, {"data": {"issue": issue}})

            def answer(self, code, obj):
                raw = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d/graphql" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def stop(self):
        self.server.shutdown()


def tickets_test():
    print("== tickets: cards and plans start from a ticket in a connected tracker, any tracker alike")
    e = Env("tickets")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    linear = LinearStandIn()
    tracker_tickets = os.path.join(TMP, "tracker-tickets.json")
    json.dump({"T-42": {"title": "Speed up the report export", "state": "Open"}}, open(tracker_tickets, "w"))
    e.env.update(FLOW_LINEAR_API=linear.url, FAKE_TRACKER_TICKETS=tracker_tickets,
                 FLOW_TICKET_SOURCES=os.path.join(HERE, "fixtures", "ticket_source_tracker.py"))
    connections = os.path.join(HOME, ".config", "flow", "connections")
    creds = os.path.join(connections, "linear.json")
    try:
        found = json.loads(e.flow("connections", "--json"))["connections"]
        check([c["source"] for c in found] == ["linear", "tracker"] and not any(c["connected"] for c in found)
              and found[0]["title"] == "Linear" and found[0]["key_help"].startswith("https://linear.app/")
              and found[0]["web_host"] == "linear.app", "flow connections lists every source, none connected yet")
        out = json.loads(e.flow("ticket", "ENG-123", "--json", expect=1))
        check(out["reason"] == "not_connected" and out["source"] == "linear",
              "reading a ticket without a connection says so, and which source to connect")
        out = e.flow("connections", "connect", "linear", stdin="wrong-key\n", expect=1)
        check("refused the key" in out and not os.path.exists(creds), "a key Linear refuses is not kept")
        out = e.flow("connections", "connect", "linear", stdin=LINEAR_KEY + "\n")
        check("Linear connected as Ada Lovelace." in out and LINEAR_KEY not in out
              and oct(os.stat(creds).st_mode & 0o777) == "0o600" and json.load(open(creds))["key"] == LINEAR_KEY
              and oct(os.stat(connections).st_mode & 0o777) == "0o700",
              "a good key is checked with Linear, then kept readable only by its owner")
        ticket = json.loads(e.flow("ticket", "ENG-123", "--json"))
        check(set(ticket) == {"source", "id", "key", "title", "body", "url", "branch", "state", "team", "assignee", "labels"}
              and ticket["source"] == "linear" and ticket["key"] == "ENG-123" and ticket["branch"] == "eng-123-fix-the-login"
              and ticket["state"] == "In Progress" and ticket["team"] == "Engineering" and ticket["labels"] == ["bug"]
              and ticket["assignee"] == "Ada Lovelace" and "one minute" in ticket["body"],
              "flow ticket gives the normalised ticket")
        by_url = json.loads(e.flow("ticket", "https://linear.app/acme/issue/ENG-123/fix-the-login", "--json"))
        check(by_url == ticket, "a Linear URL names the same ticket")
        out = json.loads(e.flow("ticket", "ENG-404", "--json", expect=1))
        check(out["reason"] == "not_found", "a ticket Linear does not have is not found")
        check("Fix the login" in e.flow("ticket", "ENG-123") and "## Description" in e.flow("ticket", "ENG-123"),
              "without --json it reads as ticket.md does")
        check(linear.requests and all(r["path"] == "/graphql" and r["auth"] in (LINEAR_KEY, "wrong-key")
                                      for r in linear.requests), "the key travels only in the Authorization header")
        e.flow("connections", "connect", "tracker", stdin="good-token")
        other = json.loads(e.flow("ticket", "tracker:42", "--json"))
        check(other["source"] == "tracker" and other["key"] == "T-42" and other["title"] == "Speed up the report export",
              "a second source works through the same commands")
        out = e.flow("doctor", "--json", "--offline", expect=None)
        items = {i["id"]: i for i in json.loads(out[out.index("["):])}
        check(items.get("connection.linear", {}).get("level") == "ok" and "Ada Lovelace" in items["connection.linear"]["message"]
              and items.get("connection.tracker", {}).get("level") == "ok" and not items["connection.linear"]["required"],
              "doctor has one optional item per source")
        e.flow("connections", "disconnect", "tracker")
        out = e.flow("doctor", "--json", "--offline", expect=None)
        item = {i["id"]: i for i in json.loads(out[out.index("["):])}.get("connection.tracker", {})
        check(item.get("level") == "ok" and item.get("action") == {"kind": "form", "step": "connect", "source": "tracker"},
              "a source that is not connected offers Connect")

        e.git("checkout", "-qb", "eng-123-terminal")
        e.flow("plan", "ENG-123")
        task_dir = os.path.join(e.work, "eng-123-terminal")
        prompt = open(os.path.join(e.count, "plan-prompt")).read()
        check(os.path.exists(os.path.join(task_dir, "ticket.md")) and "Fix the login" in prompt and "one minute" in prompt
              and os.path.join(task_dir, "ticket.md") in prompt, "flow plan <ticket> writes ticket.md and puts it in the prompt")
        snap = json.loads(e.flow("status", "--json"))
        check(snap["ticket"] == {"source": "linear", "key": "ENG-123", "title": "Fix the login",
                                 "url": "https://linear.app/acme/issue/ENG-123/fix-the-login", "state": "In Progress",
                                 "details": None, "checked": None, "error": None}
              and snap["task"]["title"] == "Fix the login" and snap["task"]["ticket"] == "ENG-123",
              "status names the ticket and takes its title")
        e.git("checkout", "-qb", "eng-7-offline", "main")
        e.flow("plan", "ENG-7", env={"FLOW_LINEAR_API": "http://127.0.0.1:9/graphql"})
        prompt = open(os.path.join(e.count, "plan-prompt")).read()
        check("Ticket: ENG-7\n" in prompt and not os.path.exists(os.path.join(e.work, "eng-7-offline", "ticket.md"))
              and json.loads(e.flow("status", "--json"))["ticket"] is None,
              "when Linear cannot be reached, planning starts from the reference as before")
        e.git("checkout", "-q", "main")

        port = free_port()
        with machine_settings({"home_port": port}):
            started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
            try:
                base, token = "http://127.0.0.1:%d" % port, started["token"]
                code, out = api_call(base, token, "/api/connections")
                check(code == 200 and out["connections"][0]["connected"] and out["connections"][0]["account"]["name"]
                      == "Ada Lovelace" and not out["connections"][1]["connected"], "GET /api/connections lists the sources")
                code, out = api_call(base, token, "/api/connections/linear", "POST", {"key": "nope"})
                check(code == 401 and out["reason"] == "rejected" and json.load(open(creds))["key"] == LINEAR_KEY,
                      "a refused key is a 401 with reason rejected, and the stored key stays")
                code, out = api_call(base, token, "/api/connections/jira", "POST", {"key": "x"})
                check(code == 404, "an unknown source is not found")
                code, out = api_call(base, token, "/api/connections/tracker", "POST", {"key": "good-token"})
                check(code == 200 and out["connection"]["connected"] and out["connection"]["account"]["name"] == "Tracker User",
                      "POST /api/connections/<source> checks the key and gives the account")
                code, out = api_call(base, token, "/api/tickets?ref=ENG-123&repo=%s" % e.repo)
                check(code == 200 and out["ticket"]["title"] == "Fix the login" and out["branch"] == "eng-123-fix-the-login",
                      "GET /api/tickets gives the ticket and the branch, Linear's own name")
                asked = len(linear.requests)
                api_call(base, token, "/api/tickets?ref=ENG-123")
                check(len(linear.requests) == asked, "a ticket is kept a few minutes")
                code, out = api_call(base, token, "/api/tickets?ref=ENG-7")
                check(code == 200 and out["branch"] == "eng-7-make-average-handle-empty-lists",
                      "without one the branch is the key and the title")
                code, out = api_call(base, token, "/api/tickets?ref=ENG-404")
                check(code == 404 and out["reason"] == "not_found", "a missing ticket is a 404")
                code, out = api_call(base, token, "/api/tickets?ref=hello%20there")
                check(code == 400 and out["reason"] == "no_source", "text no source recognises is a 400")

                code, lines = api_stream(base, token, "/api/cards", {
                    "repo": e.repo, "ticket": "https://linear.app/acme/issue/ENG-123/fix-the-login"})
                created, ready = flow_events(lines, "card_created"), flow_events(lines, "card_ready")
                check(code == 200 and created and created[0]["branch"] == "eng-123-fix-the-login"
                      and created[0]["ticket"]["key"] == "ENG-123" and ready and ready[0]["task"],
                      "a card from a ticket gets the ticket's branch")
                task = ready[0]["task"] if ready else "none"
                code, snap = api_call(base, token, "/api/tasks/%s" % task)
                turn = json.loads(open(os.path.join(e.count, "plan-turn-prompts")).read().splitlines()[-1])["prompt"]
                check(code == 200 and snap["ticket"]["title"] == "Fix the login" and snap["task"]["title"] == "Fix the login"
                      and os.path.exists(os.path.join(e.work, task, "ticket.md")) and "one minute" in turn,
                      "its title is the ticket's, and its first planning turn reads ticket.md")
                details = snap["ticket"]["details"] or {}
                check(details.get("key") == "ENG-123" and "one minute" in details["body"]
                      and details["assignee"] == "Ada Lovelace" and "priority" in details and "state_color" in details
                      and snap["ticket"]["checked"] and snap["ticket"]["error"] is None,
                      "status carries the ticket as the tracker has it now, kept in the task folder")
                card = next(t for t in api_call(base, token, "/api/tasks")[1]["tasks"] if t["name"] == task)
                check(card["ticket"]["details"]["key"] == "ENG-123" and "body" not in card["ticket"]["details"],
                      "the board's card carries it without the description")
                asked = len(linear.requests)
                LINEAR_ISSUES["ENG-123"]["state"] = {"name": "In Review"}
                code, out = api_call(base, token, "/api/tasks/%s/ticket/refresh" % task, "POST", {})
                LINEAR_ISSUES["ENG-123"]["state"] = {"name": "In Progress"}
                check(code == 200 and len(linear.requests) == asked + 1 and out["ticket"]["state"] == "In Review"
                      and out["ticket"]["details"]["state"] == "In Review",
                      "a refresh reads the ticket again, and status shows its state now")
                code, out = api_call(base, token, "/api/tasks")
                check(any(t.get("ticket", {}) and t["ticket"]["key"] == "ENG-123" for t in out["tasks"]),
                      "the board's tasks carry the ticket too")
                code, lines = api_stream(base, token, "/api/cards", {"repo": e.repo, "ticket": "ENG-123",
                                                                     "notes": "Keep the remember-me box as it is."})
                created = flow_events(lines, "card_created")
                check(created and created[0]["branch"] == "eng-123-fix-the-login-2", "a second card gets its own branch")
                turn = json.loads(open(os.path.join(e.count, "plan-turn-prompts")).read().splitlines()[-1])["prompt"]
                start = flow_events(lines, "turn_start")
                check("one minute" in turn and "Keep the remember-me box as it is." in turn
                      and start and start[0]["text"] == "Keep the remember-me box as it is.",
                      "notes beside a ticket reach the first planning turn with the ticket, and show as the message")
                code, out = api_call(base, token, "/api/tickets/mine")
                check(code == 200 and [t["key"] for t in out["tickets"]] == ["ENG-7", "ENG-123"]
                      and out["connected"] == ["linear", "tracker"] and out["errors"] == []
                      and out["tickets"][1]["title"] == "Fix the login",
                      "GET /api/tickets/mine lists the tickets assigned to you, most recently updated first")
                asked = len(linear.requests)
                api_call(base, token, "/api/tickets/mine")
                check(len(linear.requests) == asked, "and keeps them a minute")
                mine = json.loads(e.flow("tickets", "--json"))
                check([t["key"] for t in mine["tickets"]] == ["ENG-7", "ENG-123"] and "Fix the login" in e.flow("tickets"),
                      "flow tickets lists the same in a terminal")
                code, lines = api_stream(base, token, "/api/cards", {"repo": e.repo, "ticket": "tracker:42"})
                created = flow_events(lines, "card_created")
                check(created and created[0]["branch"] == "t-42-speed-up-the-report-export"
                      and created[0]["ticket"]["source"] == "tracker", "a card from the second source works the same way")
                code, out = api_call(base, token, "/api/cards", "POST", {"repo": e.repo, "ticket": "ENG-404"})
                check(code == 404 and out["reason"] == "not_found", "a card from a ticket that does not exist is refused")
                code, out = api_call(base, token, "/api/connections/tracker", "DELETE")
                check(code == 200 and not out["connection"]["connected"], "DELETE disconnects")
                code, out = api_call(base, token, "/api/tickets?ref=tracker:42")
                check(code == 409 and out["reason"] == "not_connected" and out["source"] == "tracker",
                      "a ticket from a source that is not connected is a 409 naming the source")
                code, lines = api_stream(base, token, "/api/cards", {"repo": e.repo, "ticket": "tracker:43"})
                created = flow_events(lines, "card_created")
                check(created and created[0]["ticket"] is None and created[0]["not_connected"] == "tracker"
                      and created[0]["branch"] == "tracker-43",
                      "a card from it still starts as before, and says which source would read the ticket")
                code, out = api_call(base, token, "/api/tickets?ref=ENG-404")
                check(out.get("source") == "linear", "every error from a source names it")
                json.dump({"key": "stale", "account": None}, open(creds, "w"))
                code, out = api_call(base, token, "/api/tickets?ref=ENG-55")
                check(code == 401 and out["reason"] == "rejected", "a key Linear no longer takes is a 401 with reason rejected")
            finally:
                e.flow("home", "stop")
        leaked = [p for p in glob.glob(os.path.join(TMP, "**", "*"), recursive=True)
                  if os.path.isfile(p) and p != creds and LINEAR_KEY in open(p, errors="replace").read()]
        check(not leaked, "the key is in no file but its own%s" % (": %s" % leaked if leaked else ""))
    finally:
        linear.stop()
        shutil.rmtree(connections, ignore_errors=True)


def card_repair_test():
    print("== fix it with flow: a card's failure stop as a repair conversation (flow fix --task)")
    e = Env("card-repair")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-70")
    e.flow("plan", "TEST-70", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve", "--skip-plan-review", "--no-run")
    open(e.repo + "/calc.js", "a").write("empty lists average to 0\n")
    e.commit("change")
    e.flow("test", env={"FAKE_SLOT_MISSING": "1"})
    d = json.loads(e.flow("status", "--json"))
    check([x["code"] for x in d["needs_you"] if x["code"] == "app_not_started"] == ["app_not_started"],
          "the card stops on the app that did not start")
    config = os.path.join(HOME, ".config", "flow")
    profile = os.path.join(FIXTURE_REPO, "stack", "stack.json")
    original = open(profile).read()
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env={k: e.env[k] for k in e.env if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})

    def call(method, path, body=None):
        try:
            code, out = api.route(method, "/api/tasks/TEST-70/sessions/repair" + path, {}, body)
        except flowapi.ApiError as x:
            return x.code, str(x)
        return code, list(out) if path in ("/turn", "/done") else out

    folder = os.path.join(e.work, "TEST-70", "repair")
    try:
        code, got = call("GET", "")
        check(code == 200 and got["session"] is None and got["lines"] == [] and got["backup"] is None
              and not os.path.exists(os.path.join(folder, "conversations")),
              "before Fix it with Flow there is no conversation, and reading it starts nothing")
        code, why = call("POST", "/undo", {})
        check(code == 409, "Undo before it changed anything is refused")
        code, why = call("POST", "/turn", {"message": "Find out why this stopped.", "stop": "Not a code"})
        check(code == 400, "a turn names a stop only by its code")

        backups_before = len(glob.glob(os.path.join(config, ".fix-backups", "*")))
        code, lines = call("POST", "/turn", {"message": "Find out why this stopped, and fix what you can."})
        prompt = json.loads(open(os.path.join(e.count, "cardfix-turn-prompts")).read().splitlines()[-1])["prompt"]
        env = json.load(open(os.path.join(e.count, "cardfix-turn-env")))
        state = json.load(open(os.path.join(folder, "repair.json")))
        backups = sorted(glob.glob(os.path.join(config, ".fix-backups", "*")))
        check(code == 200 and flow_events(lines, "backup") and flow_events(lines, "turn_end")[-1]["code"] == 0
              and len(backups) == backups_before + 1 and state["backup"] == os.path.basename(backups[-1])
              and state["stop"] == "app_not_started",
              "the first turn backs the private folder up, then streams the agent's turn")
        check("skills/flow-repair/SKILL.md" in prompt and "- The stop: app_not_started: " in prompt
              and "@acme/widgets" in prompt.split("- The stop:")[1].splitlines()[0]
              and "Cannot find module '@acme/widgets'" in prompt
              and "The last lines of flow stack logs" in prompt and "exited with code 1" in prompt
              and "- Try again reruns `flow test`." in prompt and "stack.json" in prompt and "web_port_base" in prompt
              and "- This machine: " in prompt and "never edit it" in prompt and "--keep-data" in prompt
              and "never run a sign-in yourself" in prompt and "click Try again" in prompt
              and "The user says: Find out why this stopped" in prompt and "`flow doctor` found" not in prompt,
              "the opening is the card's: the stop's code and words, its cause, the slot's log tail, the stack profile, "
              "this machine and what the user said; not doctor's findings")
        real = os.path.realpath
        check(real(env["cwd"]) == real(config) and real(env["FLOW_WORKTREE"]) == real(config)
              and real(env["FLOW_TASK_DIR"]) == real(folder) and env["FLOW_LINKED_WORKTREES"] == ""
              and real(env["FLOW_REPAIR_SLOT"]) == real(e.repo),
              "it runs in the private folder, may edit only that and its own folder, and knows the card's worktree "
              "only as the slot's")
        fixed = flow_events(lines, "fixed")
        check(fixed and fixed[0]["summary"] == "Rebuilt the app's image, data kept."
              and not os.path.exists(os.path.join(folder, "fixed.json"))
              and call("GET", "")[1]["fixed"],
              "the agent saying it fixed the stop becomes a `fixed` line, so the app offers Try again")
        d = json.loads(e.flow("status", "--json"))
        check([x["code"] for x in d["needs_you"] if x["code"] == "app_not_started"] == ["app_not_started"]
              and not [x for x in d.get("running") or [] if x["command"] == "fix"]
              and not locks_held(os.path.join(e.work, "TEST-70")),
              "the card stays at its stop: the conversation holds none of the card's locks")

        # The guard: the card's code is never edited; the slot's data is kept unless the person said yes.
        guard_env = dict(os.environ, **{k: v for k, v in env.items() if k != "cwd" and v is not None})

        def guard(tool, tool_input, cwd):
            r = subprocess.run([sys.executable, os.path.join(os.path.dirname(HERE), "hooks", "guard.py")],
                               input=json.dumps({"tool_name": tool, "tool_input": tool_input, "cwd": cwd}),
                               env=guard_env, capture_output=True, text=True)
            return r.returncode
        # The test's worktree is under the temporary folder, which the guard always allows: a worktree elsewhere
        # stands in for it (the env above shows the card's worktree is not among the folders it may edit).
        check(guard("Edit", {"file_path": "/srv/shop/calc.js"}, config) == 2
              and guard("Write", {"file_path": "calc.js"}, "/srv/shop") == 2
              and guard("Edit", {"file_path": profile}, config) == 0,
              "the guard refuses an edit to the card's code and lets the private folder be edited")
        check(guard("Bash", {"command": "cd %s && flow stack up --build" % e.repo}, config) == 2
              and guard("Bash", {"command": "cd %s && flow stack up --build --keep-data" % e.repo}, config) == 0
              and guard("Bash", {"command": "flow stack reset"}, e.repo) == 0
              and guard("Bash", {"command": "flow stack reset"}, config) == 2
              and guard("Bash", {"command": "git -C %s push" % e.repo}, config) == 2
              and guard("Bash", {"command": "flow stack purge --slot 1"}, e.repo) == 2,
              "a rebuild keeps the slot's data; a reset runs only in the card's own worktree (after the person's yes, "
              "the skill's rule); pushes and purges stay refused")

        code, lines = call("POST", "/turn", {"message": "Is it all right now?"})
        later = json.loads(open(os.path.join(e.count, "cardfix-turn-prompts")).read().splitlines()[-1])
        check(code == 200 and later == {"resume": True, "prompt": "Is it all right now?"}
              and len(glob.glob(os.path.join(config, ".fix-backups", "*"))) == backups_before + 1,
              "a later turn resumes with only the message, and backs nothing up again")

        check('"rebuilt_by_repair"' in open(profile).read(), "the agent's change to the profile is there before Undo")
        code, out = call("POST", "/undo", {})
        got = call("GET", "")[1]
        check(code == 200 and out == {"restored": state["backup"]} and open(profile).read() == original
              and got["undone"] and flow_events(got["lines"], "undone"),
              "Undo puts the private folder back from this conversation's backup, and the conversation says so")

        code, lines = call("POST", "/done", {})
        done = flow_events(lines, "done")
        d = json.loads(e.flow("status", "--json"))
        check(code == 200 and done and done[0]["outcome"] == "fixed" and "stays where it stopped" in done[0]["message"]
              and json.load(open(os.path.join(folder, "repair.json")))["status"] == "done"
              and [x["code"] for x in d["needs_you"] if x["code"] == "app_not_started"] == ["app_not_started"],
              "Done ends the conversation and leaves the card's stop as it was")
        code, lines = call("POST", "/turn", {"message": "Again, please."})
        check(code == 200 and len(glob.glob(os.path.join(config, ".fix-backups", "*"))) == backups_before + 2
              and json.load(open(os.path.join(folder, "repair.json")))["session_id"] != state["session_id"],
              "a turn after Done is a new conversation, with a new backup")
        r = subprocess.run([FLOW, "fix", "--task", "NOPE-1", "--turn", "--message", "hi"], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        check(r.returncode == 1 and "there is no card NOPE-1" in r.stderr, "flow fix --task names a card that is here")
    finally:
        open(profile, "w").write(original)


def stack_setup_test():
    print("== stack setup: a repository with no stack is set up from the card, as a conversation")
    e = Env("stack-setup")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-60")
    e.flow("plan", "TEST-60", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve", "--skip-plan-review", "--no-run")
    open(e.repo + "/calc.js", "a").write("empty lists average to 0\n")
    e.commit("change")
    e.flow("test")
    d = json.loads(e.flow("status", "--json"))
    check([x["action"] for x in d["needs_you"] if x["code"] == "no_stack"] == ["stack_init"],
          "a test pass with no stack leaves the no_stack stop, whose action is stack_init")
    profile = os.path.join(FIXTURE_REPO, "stack", "stack.json")
    original = open(profile).read()
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        base, token = "http://127.0.0.1:%d" % port, started["token"]
        try:
            code, lines = api_stream(base, token, "/api/tasks/TEST-60/sessions/stack-init/turn",
                                     {"message": "It runs with docker compose."})
            env = json.load(open(os.path.join(e.count, "stack-turn-env")))
            prompt = json.loads(open(os.path.join(e.count, "stack-turn-prompts")).read().splitlines()[-1])["prompt"]
            check(code == 200 and flow_events(lines, "turn_start")[0]["text"] == "It runs with docker compose."
                  and flow_events(lines, "result")[-1]["stack"] is False and flow_events(lines, "exit")[-1]["code"] == 0
                  and "stack-init/SKILL.md" in prompt and "It runs with docker compose." in prompt
                  and flow_events(lines, "result")[-1]["setup"]["state"] == "needs_you"
                  and flow_events(lines, "result")[-1]["setup"]["question"] == "Where is the env file?"
                  and env["FLOW_WORKTREE"] == os.path.join(HOME, ".config", "flow")
                  and env["FLOW_STACK_SETUP"] == FIXTURE_REPO
                  and glob.glob(os.path.join(HOME, ".config", "flow", ".fix-backups", "*")),
                  "the first turn starts the stack-init skill on the card's repository, may edit only the private "
                  "folder, backs it up first, and tells the guard which stack's throwaway slots are its own")
            code, lines = api_stream(base, token, "/api/tasks/TEST-60/sessions/stack-init/turn", {"message": "Go ahead."})
            result = flow_events(lines, "result")[-1]
            check(result["stack"] is True and result["setup"]["state"] == "ready"
                  and [x["step"] for x in result["setup"]["steps"]] == ["Reading the repository", "Writing the profile"],
                  "a later turn that writes the profile says so, with the steps the agent reported (stack-setup.json)")
            every = len([x for x in events(e, "TEST-60") if x["type"] == "progress"])
            prog = [x for x in events(e, "TEST-60") if x["type"] == "progress" and x["command"] == "stack-init"]
            check(len([x for x in prog if x["state"] == "running"]) == 2 and prog[-1]["state"] == "done"
                  and prog[-1]["label"] == "Work out how to run the app",
                  "each setup turn says how far along it is, as every long command does, ending done")
            code, lines = api_stream(base, token, "/api/tasks/TEST-60/sessions/stack-init/done")
            check(len([x for x in events(e, "TEST-60") if x["type"] == "progress"]) == every,
                  "Done only checks for the profile, with no progress of its own")
            done = flow_events(lines, "done")
            code2, session = api_call(base, token, "/api/tasks/TEST-60/sessions/stack-init")
            d = json.loads(e.flow("status", "--json"))
            check(done and done[0]["outcome"] == "ready" and done[0]["setup"]["state"] == "ready" and code2 == 200
                  and session["session"]
                  and len([x for x in session["lines"] if x.get("event") == "turn_start"]) == 2
                  and not [x for x in d["needs_you"] if x["code"] == "no_stack"],
                  "Done says the repository can run now, the conversation is kept, and the no_stack stop is gone")
            # What the agent left for the person (the profile's left_for_you) shows on the card that set it up.
            check(d["stack_setup"] is None, "with nothing left for the person, the card has no setup line")
            data = json.load(open(profile))
            data["left_for_you"] = ["Social sign-in needs real Google keys in the env file", " ", 3]
            json.dump(data, open(profile, "w"))
            d = json.loads(e.flow("status", "--json"))
            check(d["stack_setup"] == {"left": ["Social sign-in needs real Google keys in the env file"],
                                       "summary": "It runs"},
                  "a setup that ended ready shows what it left for the person on its card, with its summary")
            # A build during a turn: flow's estimate reaches the app while the turn runs, before the agent's reply.
            open(os.path.join(e.count, "stack-builds"), "w").write("1")
            code, lines = api_stream(base, token, "/api/tasks/TEST-60/sessions/stack-init/turn", {"message": "Again."})
            os.remove(os.path.join(e.count, "stack-builds"))
            kinds = [x.get("event") if x.get("type") == "flow" else x.get("type") for x in lines]
            live = flow_events(lines, "stack_setup")
            check(len(live) == 1 and live[0]["step"] == "Building the app image, about 3 min"
                  and live[0]["replaces"] == "Building the app image" and live[0]["state"] == "running"
                  and live[0]["since"] and kinds.index("stack_setup") < kinds.index("assistant")
                  and [x["step"] for x in flow_events(lines, "result")[-1]["setup"]["steps"]
                       if x["step"].startswith("Building")] == ["Building the app image, about 3 min"],
                  "flow's build step reaches the turn's stream while the turn runs, before the agent's reply, naming "
                  "the agent's step it rewords and when the build started")
            # A first setup on a repository with no repo.json yet: the turn that writes it reports the stack.
            os.remove(os.path.join(FIXTURE_REPO, "repo.json"))
            os.remove(profile)
            open(os.path.join(e.count, "stack-writes-first"), "w").write("1")
            code, lines = api_stream(base, token, "/api/tasks/TEST-60/sessions/stack-init/turn",
                                     {"message": "Set it up again.", "new": True})
            result = flow_events(lines, "result")[-1]
            check(result["stack"] is True and result["setup"]["state"] == "ready"
                  and all(x["state"] == "done" for x in result["setup"]["steps"]),
                  "a first turn that writes repo.json and the profile says the stack is there, and leaves no step "
                  "running")
        finally:
            os.remove(os.path.join(e.count, "stack-writes-first")) if os.path.exists(
                os.path.join(e.count, "stack-writes-first")) else None
            open(os.path.join(FIXTURE_REPO, "repo.json"), "w").write("{}\n")
            open(profile, "w").write(original)
            e.flow("home", "stop")


def stand_in_github(e, root, repos):
    """Local bare repositories as GitHub for `e`'s commands (git rewrites github.com URLs to them), and the stand-in
    gh's listing of them. `repos` is {owner/name: [extra branches]}; each has main with one commit."""
    for full, extra in repos.items():
        bare = os.path.join(root, full + ".git")
        seed = os.path.join(root, "seed", full)
        os.makedirs(seed)
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", bare], check=True)
        for args in (["init", "-q", "-b", "main"], ["commit", "-q", "--allow-empty", "-m", "init"]):
            subprocess.run(["git"] + args, cwd=seed, check=True, capture_output=True)
        for branch in extra:
            subprocess.run(["git", "checkout", "-q", "-b", branch, "main"], cwd=seed, check=True)
            open(os.path.join(seed, branch + ".txt"), "w").write(branch + "\n")
            subprocess.run(["git", "add", "."], cwd=seed, check=True)
            subprocess.run(["git", "commit", "-q", "-m", "work on " + branch], cwd=seed, check=True)
        subprocess.run(["git", "push", "-q", bare, "--all"], cwd=seed, check=True, capture_output=True)
    e.env.update(GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_0="url.file://%s/.insteadOf" % root,
                 GIT_CONFIG_VALUE_0="https://github.com/", GIT_CONFIG_KEY_1="url.file://%s/.insteadOf" % root,
                 GIT_CONFIG_VALUE_1="git@github.com:")
    listing = [{"full_name": full, "name": full.split("/")[1], "owner": {"login": full.split("/")[0]},
                "html_url": "https://github.com/" + full, "default_branch": "main", "private": True,
                "pushed_at": "2026-12-%02dT10:00:00Z" % (10 - i)} for i, full in enumerate(repos)]
    answers = os.path.join(root, "gh-api.json")
    json.dump({"user/repos": listing, "user/orgs": []}, open(answers, "w"))
    e.env["FAKE_GH_API"] = answers


def repos_api_test():
    print("== repos: New card's pickers and a card in a repository that is not on this Mac yet (cloned first)")
    sys.path.insert(0, HERE)
    from fake_agent_png import png
    e = Env("repos-api")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    github, clones = (os.path.realpath(os.path.join(TMP, "repos-api", d)) for d in ("github", "clones"))
    stand_in_github(e, github, {"acme/web": ["feature-x"], "acme/docs": []})
    feature = subprocess.run(["git", "rev-parse", "feature-x"], cwd=os.path.join(github, "acme/web.git"),
                             capture_output=True, text=True).stdout.strip()
    port = free_port()
    with machine_settings({"home_port": port, "clones_dir": clones}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        base, token = "http://127.0.0.1:%d" % port, started["token"]
        try:
            code, out = api_call(base, token, "/api/repos?q=&repo=%s" % e.repo)
            web = next((r for r in out.get("remote", []) if r["full_name"] == "acme/web"), {})
            check(code == 200 and [r["path"] for r in out["local"]] == [os.path.realpath(e.repo)]
                  and [r["full_name"] for r in out["remote"]] == ["acme/web", "acme/docs"] and web["local"] is None
                  and web["clone_to"] == os.path.join(clones, "web") and out["clones_dir"] == clones,
                  "GET /api/repos lists the checkouts here (with those the app names) and GitHub's, each saying "
                  "where it is or where it would be cloned")
            code, out = api_call(base, token, "/api/repos?q=docs")
            check(code == 200 and [r["full_name"] for r in out["remote"]] == ["acme/docs"] and not out["local"],
                  "typing filters both lists")
            code, out = api_call(base, token, "/api/repos/branches?repo=acme/web")
            check(code == 200 and out["default_branch"] == "main"
                  and [b["name"] for b in out["branches"]] == ["main", "feature-x"],
                  "GET /api/repos/branches lists the branches, the default first")
            code, out = api_call(base, token, "/api/repos/branches")
            check(code == 400 and out["reason"] == "bad_repo", "branches needs a repository")
            code, out = api_call(base, token, "/api/repos/clone", "POST", {"repo": "not a repo"})
            check(code == 400 and out["reason"] == "bad_repo", "a clone of something that is not a repository is refused")
            code, out = api_call(base, token, "/api/cards", "POST", {"github": "acme/web", "branch": "../x",
                                                                     "notes": "x"})
            check(code == 400 and out["reason"] == "bad_branch" and not os.path.exists(clones),
                  "a bad branch name is refused before anything is cloned")

            upload = api_upload(base, token, "/api/attachments", "sketch.png", png(8, 8))
            check(upload[0] == 201 and upload[1]["kind"] == "image",
                  "POST /api/attachments keeps a file for a card that does not exist yet")
            code, lines = api_stream(base, token, "/api/cards", {
                "github": "https://github.com/acme/web", "base": "feature-x", "notes": "Add a footer",
                "attachments": [upload[1]["id"]]})
            created, ready = flow_events(lines, "card_created"), flow_events(lines, "card_ready")
            phases = [x["phase"] for x in flow_events(lines, "clone")]
            wt = os.path.join(clones, "web-worktrees", "add-a-footer")
            check(code == 200 and phases[:1] == ["starting"] and phases[-1] == "done"
                  and flow_events(lines).index(flow_events(lines, "clone")[-1]) < flow_events(lines).index(created[0])
                  and created[0]["cloned"] and created[0]["repo"] == os.path.join(clones, "web")
                  and created[0]["base"] == "origin/feature-x" and created[0]["worktree"] == wt
                  and ready and ready[0]["task"],
                  "a card in a GitHub repository not on this Mac clones it first, with progress, then makes the card")
            head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=wt, capture_output=True, text=True).stdout.strip()
            check(head == feature and os.path.exists(os.path.join(wt, "feature-x.txt")),
                  "the card's branch starts from the base branch asked for")
            task = ready[0]["task"] if ready else "none"
            got = json.loads(open(os.path.join(e.count, "stream-input.jsonl")).read().splitlines()[-1])
            turn = json.loads(open(os.path.join(e.count, "plan-turn-prompts")).read().splitlines()[-1])["prompt"]
            check("Add a footer" in turn and got["content"][0]["type"] == "image"
                  and any(n.endswith("sketch.png") for n in os.listdir(os.path.join(e.work, task, "attachments")))
                  and not os.listdir(os.path.join(e.work, ".app-uploads", "attachments")),
                  "the notes and the attached image make its first planning turn, and the upload moves into the task")
            code, lines = api_stream(base, token, "/api/repos/clone", {"repo": "acme/web"})
            end = flow_events(lines, "exit")
            check(code == 200 and end and end[-1]["code"] == 0 and end[-1]["reused"]
                  and end[-1]["path"] == os.path.join(clones, "web"), "cloning it again reuses the clone")
            code, out = api_call(base, token, "/api/repos?q=acme/web")
            check(code == 200 and [r["path"] for r in out["local"]] == [os.path.join(clones, "web")]
                  and out["remote"][0]["local"] == os.path.join(clones, "web"),
                  "the clone is now on this Mac in the picker")
            code, lines = api_stream(base, token, "/api/cards", {"github": "acme/web", "notes": "Add a footer"})
            created = flow_events(lines, "card_created")
            check(created and not created[0]["cloned"] and created[0]["branch"] == "add-a-footer-2"
                  and created[0]["base"] == "origin/main" and not flow_events(lines, "clone"),
                  "a second card in it uses the clone, from the default branch")
            code, lines = api_stream(base, token, "/api/cards", {"github": "acme/missing", "notes": "x"})
            end = flow_events(lines, "exit")
            check(code == 200 and end and end[-1]["code"] == 1 and end[-1]["reason"] == "clone_failed"
                  and not flow_events(lines, "card_created"), "a repository that cannot be cloned ends the stream with why")
            code, lines = api_stream(base, token, "/api/cards", {"repo": e.repo, "base": "nope", "notes": "x"})
            end = flow_events(lines, "exit")
            check(end and end[-1]["reason"] == "no_base", "a base branch the repository lacks ends the stream with why")
            out = json.loads(e.flow("repos", "acme", "--json"))
            check([r["full_name"] for r in out["remote"]] == ["acme/web", "acme/docs"]
                  and "acme/docs" in e.flow("repos") and "feature-x" in e.flow("repos", "branches", "acme/web"),
                  "flow repos and flow repos branches list the same in a terminal")
            out = e.flow("repos", "clone", "acme/docs", "--json")
            check(json.loads(out.strip().splitlines()[-1])["path"] == os.path.join(clones, "docs"),
                  "flow repos clone clones into the clones folder")
        finally:
            e.flow("home", "stop")


def api_upload(base, token, path, name, data):
    import urllib.error
    import urllib.parse
    import urllib.request
    req = urllib.request.Request(base + path, method="POST", data=data, headers={
        "Authorization": "Bearer " + token, "X-Filename": urllib.parse.quote(name),
        "Content-Type": "application/octet-stream"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, raw
    except (ConnectionError, OSError) as e:  # a server that refuses a large body may close before reading it
        return 0, str(e)


def chat_test():
    print("== chat: attachments reach Claude as images or paths, a turn can be stopped and resumed, events pass through")
    sys.path.insert(0, HERE)
    from fake_agent_png import png
    e = Env("chat")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        try:
            base, token = "http://127.0.0.1:%d" % port, started["token"]
            code, lines = api_stream(base, token, "/api/cards", {"repo": e.repo, "description": "Make average handle empty lists"})
            task = flow_events(lines, "card_ready")[0]["task"]
            created = flow_events(lines, "card_created")[0]
            task_dir = os.path.join(e.work, task)
            image = png(32, 20)
            code, img = api_upload(base, token, "/api/tasks/%s/attachments" % task, "screen shot.png", image)
            check(code == 201 and img["kind"] == "image" and img["name"] == "screen_shot.png" and img["size"] == len(image)
                  and set(img) == {"id", "name", "kind", "size"}
                  and os.path.isfile(os.path.join(task_dir, "attachments", img["id"])),
                  "an uploaded image is kept in the task's attachments folder")
            code, txt = api_upload(base, token, "/api/tasks/%s/attachments" % task, "notes.txt", b"the numbers: 1, 2, 3\n")
            check(code == 201 and txt["kind"] == "file", "a text file is a file")
            code, out = api_upload(base, token, "/api/tasks/%s/attachments" % task, "huge.png", image + b"\0" * (5 * 2 ** 20))
            check(code == 413 and out["reason"] == "too_large" and "5 MB" in out["error"], "an image over 5 MB is refused")
            code, out = api_upload(base, token, "/api/tasks/%s/attachments" % task, "setup.exe", b"MZ\x90\x00")
            check(code == 415 and out["reason"] == "unknown_type", "an unknown kind of file is refused")
            code, out = api_upload(base, token, "/api/tasks/%s/attachments" % task, "photo.png", b"not really a png")
            check(code == 415 and out["reason"] == "unknown_type", "a file named like an image but not one is refused")
            code, out = api_upload(base, token, "/api/tasks/%s/attachments" % task, "big.log", b"x" * (10 * 2 ** 20 + 1))
            check(code in (0, 413), "a body over the upload limit is refused before it is read")
            check(sorted(os.listdir(os.path.join(task_dir, "attachments"))) == sorted([img["id"], txt["id"]]),
                  "nothing refused is kept")
            import urllib.request
            shown = urllib.request.urlopen(urllib.request.Request(
                base + "/api/tasks/%s/files/attachments/%s" % (task, img["id"]),
                headers={"Authorization": "Bearer " + token})).read()
            check(shown == image, "an attached image can be shown again")

            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/plan/turn" % task,
                                     {"message": "Look at this", "attachments": [img["id"], txt["id"]]})
            got = json.loads(open(os.path.join(e.count, "stream-input.jsonl")).read().splitlines()[-1])
            blocks = got["content"]
            check(code == 200 and flow_events(lines, "exit")[-1]["code"] == 0 and got["type"] == "user"
                  and got["role"] == "user" and "--resume" in got["args"] and "--input-format" in got["args"]
                  and blocks[1]["type"] == "text" and blocks[1]["text"].startswith("Look at this")
                  and blocks[0] == {"type": "image", "source_type": "base64", "media_type": "image/png",
                                    "bytes": len(image), "head": image[:8].hex()},
                  "an attached image reaches Claude as an image block before the text, in a stream-json message, on "
                  "a resumed session")
            check(os.path.join(task_dir, "attachments", txt["id"]) in blocks[1]["text"] and len(blocks) == 2,
                  "and an attached file is named by its path in the text")
            start = flow_events(lines, "turn_start")[-1]
            check(start["attachments"] == [img, txt] and start["text"] == "Look at this",
                  "the turn's start names its attachments")
            code, conv = api_call(base, token, "/api/tasks/%s/sessions/plan" % task)
            check(any(x.get("event") == "turn_start" and x.get("attachments") == [img, txt] for x in conv["lines"]),
                  "and the transcript keeps them")
            inputs = len(open(os.path.join(e.count, "stream-input.jsonl")).read().splitlines())
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/plan/turn" % task,
                                     {"message": "", "attachments": [txt["id"]]})
            prompt = json.loads(open(os.path.join(e.count, "plan-turn-prompts")).read().splitlines()[-1])["prompt"]
            check(code == 200 and flow_events(lines, "exit")[-1]["code"] == 0
                  and len(open(os.path.join(e.count, "stream-input.jsonl")).read().splitlines()) == inputs
                  and os.path.join(task_dir, "attachments", txt["id"]) in prompt,
                  "a turn with only a file sends the path as an ordinary prompt")
            code, out = api_call(base, token, "/api/tasks/%s/sessions/plan/turn" % task, "POST",
                                 {"message": "x", "attachments": ["../state.json"]})
            check(code == 404 and out["reason"] == "not_found", "an attachment id that is not the task's is refused")

            open(os.path.join(e.count, "turn-tools"), "w").write("1")
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/plan/turn" % task, {"message": "Check calc.js"})
            os.remove(os.path.join(e.count, "turn-tools"))
            deltas = [x["event"]["delta"] for x in lines if x.get("type") == "stream_event" and "delta" in x["event"]]
            blocks = [b for x in lines if x.get("type") in ("assistant", "user") for b in x["message"]["content"]]
            uses = [b for b in blocks if b["type"] == "tool_use"]
            results = [b for b in blocks if b["type"] == "tool_result"]
            result = [x for x in lines if x.get("type") == "result"][-1]
            check(any(d.get("type") == "thinking_delta" for d in deltas) and any(d.get("type") == "text_delta" for d in deltas)
                  and any(d.get("type") == "input_json_delta" for d in deltas)
                  and any(b["type"] == "thinking" for b in blocks), "text and thinking deltas pass through")
            check([(u["name"], u["input"]) for u in uses] == [("Read", {"file_path": "calc.js"}),
                                                            ("Bash", {"command": "npm test", "description": "Run tests"})]
                  and [(r["tool_use_id"], r["is_error"]) for r in results] == [("toolu_1", False), ("toolu_2", True)],
                  "every tool use with its input, and every result with ok or error, passes through")
            check(result["duration_ms"] == 10 and result["usage"]["output_tokens"] == 45 and result["total_cost_usd"] == 0.0123,
                  "the result's duration and usage pass through")

            code, out = api_call(base, token, "/api/tasks/%s/sessions/plan/stop" % task, "POST", {})
            check(code == 200 and out == {"stopped": False}, "stopping when no turn runs stops nothing")
            # The turn runs far longer than any check waits (only Stop ends it), and Stop comes once it has started,
            # however long a loaded Mac takes: timing is measured from the Stop.
            open(os.path.join(e.count, "turn-sleep"), "w").write("300")
            started_flag = os.path.join(e.count, "turn-started")
            if os.path.exists(started_flag):
                os.remove(started_flag)
            box = {}
            import threading
            runner = threading.Thread(target=lambda: box.update(r=api_stream(
                base, token, "/api/tasks/%s/sessions/plan/turn" % task, {"message": "Take your time"})))
            runner.start()
            deadline = time.time() + 120
            while time.time() < deadline and runner.is_alive() and not os.path.exists(started_flag):
                time.sleep(0.05)
            os.remove(os.path.join(e.count, "turn-sleep"))
            began = time.time()
            code, out = api_call(base, token, "/api/tasks/%s/sessions/plan/stop" % task, "POST", {})
            runner.join(60)
            code2, lines = box.get("r", (0, []))
            end = flow_events(lines, "turn_end")
            done = flow_events(lines, "exit")
            check(out == {"stopped": True} and time.time() - began < 30 and e.n("turn-interrupted") == 1
                  and end and end[-1].get("stopped") is True and done and done[-1]["stopped"] is True
                  and done[-1]["code"] == 130 and not flow_events(lines, "result"),
                  "Stop interrupts the running turn, and its stream ends stopped")
            check(not locks_held(task_dir), "the stopped turn's lock is released")
            turns = e.n("plan-turn")
            code, lines = api_stream(base, token, "/api/tasks/%s/sessions/plan/turn" % task, {"message": "Go on"})
            last = json.loads(open(os.path.join(e.count, "plan-turn-prompts")).read().splitlines()[-1])
            check(code == 200 and flow_events(lines, "exit")[-1]["code"] == 0 and flow_events(lines, "exit")[-1]["stopped"]
                  is False and last["resume"] and last["prompt"].startswith("Go on") and e.n("plan-turn") == turns + 1,
                  "the next turn resumes the same session")
            code, out = api_call(base, token, "/api/tasks/%s/threads/BUG-1/stop" % task, "POST", {})
            check(code == 200 and out == {"stopped": False}, "a thread has its own Stop")
        finally:
            e.flow("home", "stop")
    wt = created["worktree"]
    outside = os.path.join(TMP, "chat-outside.png")
    open(outside, "wb").write(png(8, 8))
    r = subprocess.run([FLOW, "plan", "--turn", "--message", "and this one", "--attach", outside], cwd=wt, env=e.env,
                       capture_output=True, text=True)
    got = json.loads(open(os.path.join(e.count, "stream-input.jsonl")).read().splitlines()[-1])
    kept = [n for n in os.listdir(os.path.join(task_dir, "attachments")) if n.endswith("chat-outside.png")]
    check(r.returncode == 0 and kept and got["content"][0]["bytes"] == len(png(8, 8)),
          "flow plan --turn --attach FILE copies the file into the task and sends it")
    big = os.path.join(TMP, "chat-big.bin")
    open(big, "wb").write(b"\0" * 10)
    r = subprocess.run([FLOW, "plan", "--turn", "--message", "x", "--attach", big], cwd=wt, env=e.env,
                       capture_output=True, text=True)
    check(r.returncode == 1 and "cannot attach" in r.stderr and "does not attach .bin" in r.stderr,
          "--attach refuses what the app refuses, with the reason")


def show_queue_test():
    print("== show it working while the card is busy: saved as the person's request, never refused, started once free")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    root = os.path.join(TMP, "show-queue")
    work, wt = os.path.join(root, "work"), os.path.join(root, "wt")
    task = os.path.join(work, "R-1")
    os.makedirs(task)
    os.makedirs(wt)
    json.dump({"worktree": wt}, open(os.path.join(task, "state.json"), "w"))
    runs, release = os.path.join(root, "runs"), os.path.join(root, "release")
    # A stand-in flow: holds the card (an old lock file, a moment after it starts) until `release` exists.
    stand_in = os.path.join(root, "stand-in-flow")
    open(stand_in, "w").write(
        "import os, sys, time\n"
        "runs, task, release = sys.argv[1:4]\n"
        "time.sleep(0.3)\n"
        "open(os.path.join(task, '.lock'), 'w').write('%d test' % os.getpid())\n"
        "open(runs, 'a').write(' '.join(sys.argv[4:]) + '\\n')\n"
        "while not os.path.exists(release):\n    time.sleep(0.05)\n"
        "os.remove(release)\n"
        "os.remove(os.path.join(task, '.lock'))\n")
    api = flowapi.Api([sys.executable, stand_in, runs, task, release], work, "t", "test")

    def ask(ids):
        return api.route("POST", "/api/tasks/R-1/actions/test", {}, {"show": ids})

    def wait(cond, what):
        end = time.time() + 10
        while not cond():
            if time.time() > end:
                raise AssertionError("timed out waiting for " + what)
            time.sleep(0.05)

    def lines():
        return open(runs).read().splitlines() if os.path.exists(runs) else []

    def idle():
        card = api.owner.card("R-1")
        return not card.work and not api.lock_holders(flowapi.Path(task))

    code, first = ask(["J1"])
    check(code == 202 and first.get("started") == "test", "with nothing running, Show it working starts at once")
    code, second = ask(["J2"])
    check(code == 202 and second == {"queued": ["J2"]},
          "a second click right away, before the first run's lock is there, is saved instead of starting twice")
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the first run's lock")
    check(ask(["J2", "J3"])[1] == {"queued": ["J2", "J3"]}, "more clicks join the saved one once each, in the order asked")
    time.sleep(0.5)
    check(len(lines()) == 1, "nothing starts while the card's app is held")
    open(release, "w").close()
    wait(lambda: len(lines()) == 2, "the saved run to start by itself")
    check(lines() == ["test --show J1", "test --show J2,J3"] and api.show_waiting("R-1") == []
          and not os.path.exists(os.path.join(task, "show-queue.json")),
          "once free, what was saved starts by itself as one run, and nothing waits any more")
    check(ask(["J4"])[1] == {"queued": ["J4"]}, "a click while that run goes on is saved again")
    check(api.route("POST", "/api/tasks/R-1/actions/stop", {}, {})[0] == 200 and api.show_waiting("R-1") == [],
          "Stop ends what runs and takes back what waits: nothing starts after it")
    wait(idle, "the stopped run to end")
    time.sleep(0.6)
    check(len(lines()) == 2, "and nothing starts once the card is free")


def retest_test():
    print("== test again: one test or every one, started at once or queued while the card is busy, never refused")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    root = os.path.join(TMP, "retest")
    work, wt = os.path.join(root, "work"), os.path.join(root, "wt")
    task = os.path.join(work, "B-1")
    os.makedirs(task)
    os.makedirs(wt)
    json.dump({"worktree": wt, "stages": {}}, open(os.path.join(task, "state.json"), "w"))
    runs, release = os.path.join(root, "runs"), os.path.join(root, "release")
    # A stand-in flow: holds the card's lock (a moment after it starts, as flow does) until `release` exists, and says
    # what it reruns as flow test does (the test stage running, with `only`: a Show it working run reruns only the
    # tests that show its behaviours, here one per behaviour, never every test).
    stand_in = os.path.join(root, "stand-in-flow")
    open(stand_in, "w").write(
        "import json, os, sys, time\n"
        "runs, task, release = sys.argv[1:4]\n"
        "args = sys.argv[4:]\n"
        "time.sleep(0.3)\n"
        "only = [x for f in ('--only', '--show') if f in args for x in args[args.index(f) + 1].split(',')] or None\n"
        "state = os.path.join(task, 'state.json')\n"
        "s = json.load(open(state))\n"
        "s['stages'] = {'test': {'status': 'running', 'only': only}}\n"
        "json.dump(s, open(state, 'w'))\n"
        "open(os.path.join(task, '.lock'), 'w').write('%d ' % os.getpid() + args[0])\n"
        "open(runs, 'a').write(' '.join(args) + '\\n')\n"
        "while not os.path.exists(release):\n    time.sleep(0.05)\n"
        "os.remove(release)\n"
        "s['stages'] = {'test': {'status': 'done'}}\n"
        "json.dump(s, open(state, 'w'))\n"
        "os.remove(os.path.join(task, '.lock'))\n")
    api = flowapi.Api([sys.executable, stand_in, runs, task, release], work, "t", "test")
    path = flowapi.Path(task)

    def retest(ids=None):
        return api.route("POST", "/api/tasks/B-1/retest", {}, {} if ids is None else {"scenarios": ids})

    def cancel(ids=None):
        return api.route("POST", "/api/tasks/B-1/retest/cancel", {}, {} if ids is None else {"scenarios": ids})

    def wait(cond, what):
        end = time.time() + 10
        while not cond():
            if time.time() > end:
                raise AssertionError("timed out waiting for " + what)
            time.sleep(0.05)

    def lines():
        return open(runs).read().splitlines() if os.path.exists(runs) else []

    def idle():
        card = api.owner.card("B-1")
        return not card.work and not api.lock_holders(path)

    def finish(then=None):
        """Lets the run going on end; with `then`, waits for the run saved after it to start (its lines)."""
        open(release, "w").close()
        if then:
            wait(lambda: len(lines()) == then, "the saved run to start by itself")
        else:
            wait(idle, "the run to end")

    codes = []
    for bad in ([], ["T1;rm"], "T1", [3], ["t1"]):
        try:
            retest(bad)
        except flowapi.ApiError as err:
            codes.append(err.code)
    check(codes == [400] * 5 and not lines(), "anything but a list of scenario ids is a 400, and nothing starts")

    code, first = retest(["T2"])
    check(code == 202 and first.get("started") == "test" and first.get("scenarios") == ["T2"],
          "with nothing running, Test again on one test starts at once")
    check(retest(["T2"])[1] == {"running": ["T2"]},
          "a second Test again on the same test, before its lock is even there, does not start or save another")
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the first run's lock")
    check(lines() == ["test --only T2"], "it reruns just that test")
    check(retest(["T1", "T3"])[1] == {"queued": {"all": False, "scenarios": ["T1", "T3"]}},
          "Test again on other tests while the app is busy is saved, never refused")
    check(retest(["T3"])[1] == {"queued": {"all": False, "scenarios": ["T1", "T3"]}},
          "one already waiting is not added twice")
    check(api.retest_queue("B-1") == {"all": False, "scenarios": ["T1", "T3"]},
          "what waits is the card's saved intent, as its status says it (test.retest_queue)")
    check(cancel(["T1"])[1] == {"queued": {"all": False, "scenarios": ["T3"]}}, "a waiting test can be cancelled")
    check(retest()[1] == {"queued": {"all": True, "scenarios": []}},
          "Test everything again while the app is busy is saved too, and takes in the single ones waiting")
    check(retest(["T4"])[1] == {"queued": {"all": True, "scenarios": []}},
          "with everything waiting to run again, a single Test again adds nothing")
    time.sleep(0.4)
    check(len(lines()) == 1, "nothing starts while the app is held")
    finish(then=2)
    check(lines()[1] == "test --again" and api.retest_queue("B-1") == {"all": False, "scenarios": []}
          and not os.path.exists(os.path.join(task, "show-queue.json")),
          "once free, what was saved starts by itself, as one fresh pass of every scenario, and nothing waits")
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the full pass's lock")
    check(retest(["T2"])[1] == {"running": ["T2"]}, "while every test runs again, a single one is already covered")
    finish()

    # Show it working and Test again saved meanwhile start in the order asked, each once.
    retest(["T5"])
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the T5 run's lock")
    api.route("POST", "/api/tasks/B-1/actions/test", {}, {"show": ["J1"]})
    retest(["T6"])
    finish(then=4)
    finish(then=5)
    check(lines()[3:5] == ["test --show J1", "test --only T6"],
          "what was saved starts once free, in the order the person asked")
    finish()

    retest(["T7"])
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the T7 run's lock")
    api.route("POST", "/api/tasks/B-1/actions/test", {}, {"show": ["J2"]})
    retest()
    check(cancel()[1] == {"queued": {"all": False, "scenarios": []}} and api.show_waiting("B-1") == ["J2"],
          "cancelling the retests leaves what waits to be shown working")
    retest(["T8"])
    check(api.route("POST", "/api/tasks/B-1/actions/stop", {}, {})[0] == 200
          and api.retest_queue("B-1") == {"all": False, "scenarios": []} and api.show_waiting("B-1") == [],
          "Stop ends what runs and takes back everything waiting: nothing starts after it")
    wait(idle, "the stopped run to end")
    time.sleep(0.6)
    check(len(lines()) == 6, "and nothing starts once the card is free")

    # A free card's Test everything again starts at once.
    code, full = retest()
    check(code == 202 and full.get("started") == "test" and full.get("scenarios") is None,
          "Test everything again on a free card starts at once")
    wait(lambda: len(lines()) == 7, "the full pass")
    check(lines()[6] == "test --again", "as a fresh pass")
    finish()

    # The one hook deciding whether the card's code may run: refused, nothing starts or waits.
    api.may_run_code = lambda name, d: False
    try:
        retest(["T1"])
        refused = None
    except flowapi.ApiError as err:
        refused = err
    check(refused is not None and refused.code == 403 and "Run their code" in str(refused)
          and len(lines()) == 7 and not os.path.exists(os.path.join(task, "show-queue.json")),
          "a card whose code may not run refuses Test again plainly (may_run_code)")


def test_again_test():
    print("== flow test --again: every scenario afresh, and the card says when the code changed since")
    e = Env("again")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.flow("test")
    s = json.loads(e.flow("status", "--json"))
    check(s["test"]["full"] and s["test"]["full"]["fresh"] and s["test"]["full"]["at"],
          "a full pass says when it ran, on the code as it is")
    e.flow("test", "--only", "T2")
    s2 = json.loads(e.flow("status", "--json"))
    check(s2["test"]["full"] == s["test"]["full"], "a rerun of one test is not a full pass")
    open(e.repo + "/calc.js", "a").write("c\n")
    s = json.loads(e.flow("status", "--json"))
    check(not s["test"]["full"]["fresh"], "once the code moves, the card says it changed since the last full pass")
    e.flow("test", env={"FAKE_TEST_STOP": "1"}, expect=1)
    e.flow("test", "--again")
    prompt = open(e.count + "/test-last-prompt").read()
    check("stopped partway" not in prompt and "run every scenario again" in prompt,
          "--again runs every scenario afresh even where a pass on this same code stopped partway")
    s = json.loads(e.flow("status", "--json"))
    check(s["test"]["full"]["fresh"] and all(sc["fresh"] for sc in s["test"]["scenarios"]),
          "after it, every scenario and the full pass are current")


def renumber_test():
    print("== scenario ids: a pass is told the ids the card has, and one that numbers anew starts a new meaning")
    e = Env("renumber")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    caption = "The page showed No numbers yet where the average goes"
    e.flow("test", env={"FAKE_T2_FIELDS": json.dumps({
        "screenshots": ["test-shots/T1-1-end.png"], "kind": "existing", "on_base": "pass",
        "checks": [{"id": "c1", "what": "an empty list shows a hint", "result": "fail", "seen": caption,
                    "shot": "test-shots/T1-1-end.png", "step": 0},
                   {"id": "c2", "what": "no error shows", "result": "pass", "shot": "test-shots/never-taken.png"}]})})
    task = glob.glob(e.work + "/*/state.json")[0].rsplit("/", 1)[0]
    page = open(task + "/test-report.html").read()
    shown = json.loads(re.search(r'<script type="application/json" id="report-data">(.*?)</script>', page, re.S)
                       .group(1).replace("<\\/", "</"))
    t2 = next(sc for sc in shown["scenarios"] if sc["id"] == "T2")
    check([c["id"] for c in t2["cases"]] == ["c1", "c2"] and t2["cases"][0]["shot"] == "test-shots/T1-1-end.png"
          and t2["cases"][0]["seen"] == caption and t2["cases"][1]["shot"] is None and t2["kind"] == "existing"
          and t2["on_base"] == "pass" and "caseItem" in page,
          "the test page shows each case with the screenshot that shows it and its caption, never a picture it lacks")
    t1 = next(sc for sc in shown["scenarios"] if sc["id"] == "T1")
    check([c["id"] for c in t1["cases"]] == ["c0"] and t1["cases"][0]["shot"] == "test-shots/T1-1-end.png",
          "a scenario with no checks is one case with its first screenshot")
    reg = json.load(open(task + "/scenarios.json"))["items"]
    check(reg["T1"]["name"] == "average" and reg["T2"]["name"] == "empty" and reg["T1"]["epoch"] == 1,
          "the accepted report names each scenario in the card's registry")
    e.flow("test", "--again", env={"FAKE_TEST_NAMES": json.dumps({"T1": "empty", "T2": "average"})})
    prompt = open(e.count + "/test-last-prompt").read()
    check("These scenarios exist on this card" in prompt and "  - T1: average\n" in prompt
          and "  - T2: empty\n" in prompt and "(T3, then on)" in prompt,
          "the next pass is given every scenario under its id, and the next free id")
    parts = json.load(open(task + "/changed-parts.json"))["parts"]
    check("The changed parts of the code" in prompt and "  - calc.js (calc.js lines 2)" in prompt
          and parts[0] == {"key": "calc.js", "file": "calc.js", "function": None, "lines": [[2, 2]]},
          "the pass is aimed at the changed parts, kept for the record")
    reg = json.load(open(task + "/scenarios.json"))["items"]
    events = [json.loads(l) for l in open(task + "/events.jsonl")]
    check(reg["T1"]["name"] == "empty" and reg["T1"]["epoch"] == 2 and reg["T2"]["epoch"] == 2
          and any(ev["type"] == "scenarios" and ev.get("code") == "renumbered" and ev.get("ids") == ["T1", "T2"]
                  for ev in events),
          "a pass that gave the ids to other scenarios starts a new meaning for each, and the event log says so")
    s = json.loads(e.flow("status", "--json"))
    t1 = next(sc for sc in s["test"]["scenarios"] if sc["id"] == "T1")
    check(t1["video"] == "test-videos/T1.webm", "the recording this pass made under the id is its new scenario's")
    os.utime(task + "/test-videos/T1.webm", (time.time() - 86400, time.time() - 86400))
    s = json.loads(e.flow("status", "--json"))
    t1 = next(sc for sc in s["test"]["scenarios"] if sc["id"] == "T1")
    check(t1.get("video") is None, "a recording from before the id took its meaning is another test's: not shown")


def lanes_run_test():
    print("== review lanes: a review runs the lanes chosen for it and one of the person's own; a build skips the gate")
    e = Env("lanes")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.commit("change")
    lanes = {"default": ["review-bugs", "review-security", "review-lane-rate-limits"],
             "custom": [{"id": "rate-limits", "name": "Rate limits", "look_for": "Every new endpoint has a rate limit.",
                         "prefix": "LNA"}]}
    with machine_settings({"review_lanes": lanes}):
        out = e.flow("review", "--no-triage", "--no-test")
        state = json.load(open(e.work + "/review-feature/state.json"))
        check(state["selected"] == ["review-bugs", "review-security", "review-lane-rate-limits"]
              and "2 reviews" not in out and "3 reviews" in out,
              "the review runs the lanes chosen, and says how many")
        check(e.n("review-bugs") == 1 and e.n("review-security") == 1 and e.n("review-lane") == 1
              and all(e.n(r) == 0 for r in ("review-bugs-codex", "simplicity-gate", "review-conventions", "review-impact",
                                            "review-maintainability", "review-usability", "review-robustness")),
              "the lanes turned off do not run")
        prompt = open(e.count + "/review-lane-last-prompt").read()
        check('called "Rate limits"' in prompt and "> Every new endpoint has a rate limit." in prompt
              and "with ID prefix LNA" in prompt and "Do not edit code" in prompt,
              "a lane of one's own reviews the change for what the person wrote, with its own prefix")
        d = json.loads(e.flow("status", "--json"))
        names = [x["name"] for x in d["stages"]]
        check("review-lane-rate-limits" in names and "review-conventions" not in names and "gate" not in names
              and d["phase"] != "reviewing" and any(f["key"].startswith("LNA-1") for f in d["findings"]["open"]),
              "its finding joins the review's, and the status lists only the lanes that ran")
        e.flow("lanes", "set", json.dumps({"preset": "quick"}))
        check(json.loads(e.flow("status", "--json"))["phase"] != "reviewing",
              "a change to the settings leaves a finished review as it was")
        out = e.flow("review", "--no-triage", "--no-test")
        state = json.load(open(e.work + "/review-feature/state.json"))
        check(state["selected"] == ["review-bugs"] and "light: bug review only" not in out and e.n("review-bugs") == 1,
              "the next review takes the new lanes, and a lane already fresh does not run again")
        e.flow("lanes", "set", json.dumps({"preset": "thorough"}))
        e.flow("review", "--no-triage", "--no-test", "--light")
        e.flow("review", "--no-triage", "--no-test")
        check(json.load(open(e.work + "/review-feature/state.json"))["selected"] == ["review-bugs"],
              "a review asked to be light stays light until --full, whatever the lanes")
    b = Env("lanes-build")
    b.env["FAKE_AUTOFIX"] = "none"
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", ".")
    b.commit("init")
    b.git("checkout", "-qb", "TEST-90")
    b.flow("plan", "TEST-90", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": False, "review_lanes": {"default": ["review-bugs", "review-impact"]}}):
        b.flow("approve")
        b.flow("run")
        check(b.n("simplicity-gate") == 0 and b.n("review-bugs") == 1 and b.n("review-impact") == 1
              and b.n("review-security") == 0 and b.n("review-bugs-codex") == 0,
              "a build runs only its lanes: with the simplicity gate off, it goes from the code straight to them")
        d = json.loads(b.flow("status", "--json"))
        names = [x["name"] for x in d["stages"]]
        check("gate" not in names and "review-security" not in names and "review-impact" in names
              and "reviews to run" not in (d.get("next") or {}).get("why", ""),
              "its status lists only those lanes, and nothing waits on the ones turned off")
        before = json.loads(b.flow("status", "--json"))
        b.flow("lanes", "set", json.dumps({"add": {"name": "Rate limits", "look_for": "Every endpoint is limited."}}))
        b.flow("lanes", "set", json.dumps({"preset": "thorough"}))
        after = json.loads(b.flow("status", "--json"))
        check([x["name"] for x in after["stages"]] == [x["name"] for x in before["stages"]]
              and (after.get("next") or {}).get("why") == (before.get("next") or {}).get("why")
              and "reviews to run" not in (after.get("next") or {}).get("why", "")
              and json.load(open(b.work + "/TEST-90/state.json"))["lanes"] == ["review-bugs", "review-impact"],
              "a change to the lanes after a build's review never reopens it: it keeps the lanes it ran")


ROOT_REFUSAL = "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons"


def review_failed_test():
    print("== a review that did not finish: which, why in plain words, its log, and Try again reruns only those")
    e = Env("review-failed")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.commit("change")
    lanes = {"default": ["review-bugs", "review-security", "review-usability", "review-impact"]}
    with machine_settings({"review_lanes": lanes}):
        out = e.flow("review", "--no-triage", "--no-test", env={"FAKE_LANE_FAIL": "review-security,review-usability",
                                                                "FAKE_LANE_FAIL_SAYS": "Error: " + ROOT_REFUSAL}, expect=1)
        check(e.n("review-security") == 1 and e.n("review-usability") == 1 and e.n("review-impact") == 1,
              "a review that failed on a cause running it again cannot fix (root) is not run a second time")
        check("Update Flow there" in out, "flow review's output says why in plain words (%r)" % out[-400:])
        d = json.loads(e.flow("status", "--json"))
        stop = next((s for s in d["needs_you"] if s["code"] == "review_failed"), None)
        reviews = (stop or {}).get("reviews") or []
        check(stop and stop["action"] == "review" and [r["lane"] for r in reviews] == ["review-security", "review-usability"]
              and [r["name"] for r in reviews] == ["security review", "usability review"]
              and stop["title"] == "2 reviews did not finish",
              "the stop names each review that failed, as the app names it (%r)" % stop)
        first = reviews[0] if reviews else {}
        check(first.get("cause") == "root" and "won't run as root" in (first.get("says") or "")
              and ROOT_REFUSAL in (first.get("line") or "") and not (first.get("line") or "").startswith("Error"),
              "each carries the line it stopped on and the explanation of a known cause (%r)" % first)
        check(first.get("log", "").startswith(e.work + "/review-feature/logs/review-security-")
              and ROOT_REFUSAL in open(first["log"]).read(), "and the log of its run")
        status = e.flow("status")
        check(re.search(r"review-security\s+failed\s+\(Claude won't run as root", status) or
              re.search(r"review-security\s+failed\s+\(Codex won't run as root", status),
              "flow status shows the explanation beside the failed review (%r)" % status)
        # A run that ended on something Flow does not know: its last line, as it said it, after one more try.
        e.flow("review", "--no-triage", "--no-test", env={"FAKE_LANE_FAIL": "review-usability",
                                                          "FAKE_LANE_FAIL_SAYS": "unexpected token at line 3"}, expect=1)
        check(e.n("review-security") == 2 and e.n("review-usability") == 3 and e.n("review-impact") == 1
              and e.n("review-bugs") == 1,
              "Try again (`flow review`) reruns only the reviews that failed; an unknown cause gets one more try")
        d = json.loads(e.flow("status", "--json"))
        stop = next((s for s in d["needs_you"] if s["code"] == "review_failed"), None)
        reviews = (stop or {}).get("reviews") or []
        check(stop and [r["lane"] for r in reviews] == ["review-usability"] and reviews[0]["cause"] is None
              and reviews[0]["says"] is None and reviews[0]["line"] == "unexpected token at line 3"
              and stop["title"] == "Usability review did not finish",
              "a cause Flow does not know shows the tool's own last line (%r)" % stop)
        e.flow("review", "--no-triage", "--no-test")
        d = json.loads(e.flow("status", "--json"))
        check(not [s for s in d["needs_you"] if s["code"] == "review_failed"] and e.n("review-usability") == 4
              and e.n("review-security") == 2, "once it finishes the stop goes")
    b = Env("review-failed-build")
    b.env["FAKE_AUTOFIX"] = "none"
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/calc.js", "w").write("orig\n")
    b.git("add", ".")
    b.commit("init")
    b.git("checkout", "-qb", "TEST-91")
    b.flow("plan", "TEST-91", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": False, "review_lanes": {"default": ["review-bugs", "review-impact", "review-security"]}}):
        b.flow("approve", "--no-run")
        b.flow("run", env={"FAKE_LANE_FAIL": "review-security",
                           "FAKE_LANE_FAIL_SAYS": "API Error: 429 rate_limit_error: usage limit reached"}, expect=1)
        d = json.loads(b.flow("status", "--json"))
        stop = next((s for s in d["needs_you"] if s["code"] == "review_failed"), None)
        check(stop and stop["action"] == "run" and d["phase"] == "needs_you"
              and [(r["lane"], r["cause"]) for r in stop["reviews"]] == [("review-security", "limit")]
              and "usage limit" in stop["reviews"][0]["says"],
              "a build's review that did not finish is the build's stop, with Try again running the build (%r)" % stop)
        b.flow("run")
        check(b.n("review-security") == 2 and b.n("review-impact") == 1,
              "the build's Try again runs only the review that failed, then goes on")
        d = json.loads(b.flow("status", "--json"))
        check(not [s for s in d["needs_you"] if s["code"] == "review_failed"], "and its stop goes")


def read_marks_test():
    print("== read marks: the app's Mark read on a card's behaviours and decisions, kept with the card")
    e = Env("read-marks")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-70")
    e.flow("plan", "TEST-70")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith("FLOW_")})
    folder = os.path.join(e.work, "TEST-70")
    check(api.route("GET", "/api/tasks/TEST-70/read", {}, None) == (200, {"marks": {}, "seen": {}}),
          "a card nobody has read anything on has no marks")
    stamp = api.stamp(api.task_dir("TEST-70"))
    code, out = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:A1", "hash": "1a2b3c4d"})
    api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "d:plan:Q1", "hash": "00ff00ff"})
    code_e, out_e = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "e:A1", "hash": "1a2b3c4d" + "1" * 24})
    check(code_e == 200 and out_e["marks"].get("e:A1") == "1a2b3c4d" + "1" * 24,
          "an Evidence row is marked read under its own e: key, with a hash of up to 32 hex digits")
    api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "e:A1", "hash": None})
    built = {"words": "GET /api/orders/42", "does": "Returns the order", "contract": "0a1b2c3d"}
    code_h, out_h = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "h:route:GET /api/orders/{id}", "hash": "0a1b2c3d", "seen": built})
    check(code_h == 200 and out_h["marks"].get("h:route:GET /api/orders/{id}") == "0a1b2c3d" and out_h["seen"].get("h:route:GET /api/orders/{id}") == built,
          "a row of How it's built is marked read under its own h: key, with what was seen on it")
    api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "h:route:GET /api/orders/{id}", "hash": None})
    check(code == 200 and out == {"marks": {"b:A1": "1a2b3c4d"}, "seen": {}}
          and json.load(open(os.path.join(folder, "marks", "read.json"))) == {"marks": {"b:A1": "1a2b3c4d", "d:plan:Q1": "00ff00ff"}},
          "POST .../read {key, hash} keeps the mark in the task's own folder and answers every mark")
    check(api.stamp(api.task_dir("TEST-70")) == stamp, "a mark does not change what the card's status is built from")
    again = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith("FLOW_")})
    check(again.route("GET", "/api/tasks/TEST-70/read", {}, None)[1]["marks"] == {"b:A1": "1a2b3c4d", "d:plan:Q1": "00ff00ff"},
          "the marks outlast the service: a new one reads them back")
    api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:A1", "hash": "99999999"})
    code, out = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "d:plan:Q1", "hash": None})
    check(out == {"marks": {"b:A1": "99999999"}, "seen": {}}, "marking again replaces the hash, and a null hash unmarks")
    saw = {"words": "Search finds notes", "status": "Proven", "proof": [{"title": "Search by title", "result": "passed"}]}
    out = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:A1", "hash": "aaaa", "seen": saw})[1]
    check(out["seen"] == {"b:A1": saw} and again.route("GET", "/api/tasks/TEST-70/read", {}, None)[1]["seen"] == {"b:A1": saw}
          and json.load(open(os.path.join(folder, "marks", "read.json"))) == {"marks": {"b:A1": "aaaa"}},
          "a mark keeps what the person saw in words beside it, so a changed row can say what changed; read.json stays key to hash")
    out = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:A1", "hash": "bbbb"})[1]
    check(out == {"marks": {"b:A1": "bbbb"}, "seen": {}}, "marked again without words, the old words go with the old mark")
    api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:A1", "hash": "cccc", "seen": saw})
    out = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:A1", "hash": None})[1]
    check(out == {"marks": {}, "seen": {}}, "unmarking drops what was seen too")
    refused = []
    for body in ({"key": "x:A1", "hash": "1"}, {"key": "b:A1", "hash": "not hex"}, {"key": "b:" + "a" * 400, "hash": "1"}, None,
                 {"key": "b:A1", "hash": "1", "seen": "words"}, {"key": "b:A1", "hash": "1", "seen": {"words": "x" * 9000}}):
        try:
            api.route("POST", "/api/tasks/TEST-70/read", {}, body)
        except flowapi.ApiError as err:
            refused.append(err.code)
    check(refused == [400] * 6, "a key that is not a behaviour's, a decision's, an Evidence row's or How it's built's, a hash that is not hex, "
          "no body, or words that are not an object or too long, is a 400")
    try:
        api.route("GET", "/api/tasks/..%2Fetc/read", {}, None)
        missing = None
    except flowapi.ApiError as err:
        missing = err.code
    check(missing == 404, "a task that is not one is not found")
    open(os.path.join(folder, "marks", "read.json"), "w").write("{broken")
    check(api.route("GET", "/api/tasks/TEST-70/read", {}, None) == (200, {"marks": {}, "seen": {}}),
          "a marks file that cannot be read is no marks, not an error")
    many = {"marks": {"b:old%d" % i: "1" for i in range(flowapi.Api.READ_MAX)}}
    open(os.path.join(folder, "marks", "read.json"), "w").write(json.dumps(many))
    out = api.route("POST", "/api/tasks/TEST-70/read", {}, {"key": "b:new", "hash": "2"})[1]["marks"]
    check(len(out) == flowapi.Api.READ_MAX and "b:new" in out and "b:old0" not in out,
          "past the cap the oldest mark goes, never the new one")


def agents_test():
    print("== runners: Building on Codex, Code review on Gemini, and planning in a terminal falling back to Claude")
    e = Env("runners")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-80")
    task = os.path.join(e.work, "TEST-80")
    with machine_settings({"agents": {"build": {"runner": "codex", "model": "gpt-stand-in", "effort": "high"},
                                      "code_review": {"runner": "gemini", "model": "gemini-stand-in"}}}):
        out = e.flow("plan", "TEST-80", env={"FAKE_PLAN_ANSWER": "yes"})
        notes = [x for x in events(e, "TEST-80") if x["type"] == "notice" and x.get("code") == "runner_fallback"]
        check(e.n("plan") == 1 and "Codex can't hold a session in Terminal" in out and len(notes) == 1
              and "Codex" not in notes[0]["message"] and "Codex can't" in notes[0]["detail"]
              and notes[0]["used"] == "claude",
              "planning in a terminal runs on Claude when Building is on Codex, and Activity says so once, naming the "
              "tools only in its details")
        check(e.n("plan-review") == 1 and e.n("gemini-agent") == 0 and "--model fable" in open(e.count + "/plan-review-args").read(),
              "the plan review keeps its own model (Plan review is unset), on Claude")
        e.flow("approve")
        e.flow("run")
        codex = [json.loads(l) for l in open(e.count + "/codex-agent-args")]
        steps = open(e.count + "/codex-agent-steps").read().split()
        impl = codex[0]["args"]
        check(steps[0] == "implement" and e.n("implement") == 1 and "review-fix" in steps
              and impl[:2] == ["exec", "--json"] and impl[impl.index("-m") + 1] == "gpt-stand-in"
              and 'model_reasoning_effort="high"' in impl and 'sandbox_mode="workspace-write"' in impl
              and any(a.startswith("sandbox_workspace_write.writable_roots=") and task in a for a in impl)
              and e.state("TEST-80")["stages"]["implement"]["status"] == "done",
              "implementing and the review fixes run on Codex with the model and effort chosen, its sandbox open to "
              "the task folder")
        gem = open(e.count + "/gemini-agent-steps").read().split()
        gargs = [json.loads(l)["args"] for l in open(e.count + "/gemini-agent-args")]
        st = e.state("TEST-80")["stages"]
        check({"simplicity-gate", "review-security", "review-impact", "second-bug-review"} <= set(gem)
              and e.n("review-bugs") >= 1 and e.n("simplicity-gate") >= 1
              and all(a[a.index("-m") + 1] == "gemini-stand-in" and "stream-json" in a for a in gargs)
              and all(st[r]["status"] == "done" for r in ("gate", "review-bugs", "review-bugs-codex", "review-security")),
              "every review, the gate and the confirmation run on Gemini, and their reports are read from its stream")
        check(e.n("codex-agent") == len(steps) and "simplicity-gate" not in steps,
              "no review runs on Codex once Code review is set to another tool")
        used = [json.loads(l) for l in open(os.path.join(task, "usage.jsonl"))]
        machine = [json.loads(l) for l in open(os.path.join(e.work, "usage.jsonl"))]
        impl_used = [u for u in used if u["label"] == "implement"]
        check(impl_used and impl_used[0]["tool"] == "codex" and impl_used[0]["model"] == "gpt-stand-in"
              and impl_used[0]["effort"] == "high" and impl_used[0]["role"] == "build" and impl_used[0]["tokens"] == 2
              and impl_used[0]["card"] == "TEST-80" and all(u in machine for u in used)
              and not [u for u in used if u["tool"] == "gemini"],
              "each run that reported what it used is recorded on the card and the machine, with its tool, model and "
              "effort; the Gemini stand-in reports no counts, so its runs record nothing")

    print("== runners: a conversation in the app on Codex, and it stays there")
    e = Env("runners-turn")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-81")
    with machine_settings({"agents": {"build": {"runner": "codex"}}}):
        r = subprocess.run([FLOW, "plan", "--turn", "--message", "add retries"], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        lines = ndjson(r.stdout)
        sid = e.state("TEST-81")["stages"]["plan"]["session_id"]
        sessions = json.load(open(os.path.join(e.work, "TEST-81", "agent-sessions.json")))
        res = flow_events(lines, "result")
        check(r.returncode == 0 and any(x.get("type") == "system" and x.get("subtype") == "init" for x in lines)
              and any(x.get("type") == "assistant" for x in lines) and res and res[-1]["plan"]["unanswered"] == ["Q1"]
              and sessions[sid]["runner"] == "codex" and sessions[sid]["native"] and e.n("plan-turn") == 1,
              "a planning turn on Codex streams in Claude's shape, writes the plan, and remembers Codex's own session id")
        r = subprocess.run([FLOW, "plan", "--turn", "--message", "Q1: yes"], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        last = [json.loads(l) for l in open(e.count + "/codex-agent-args")][-1]["args"]
        check(r.returncode == 0 and last[:3] == ["exec", "resume", "--json"] and sessions[sid]["native"] in last
              and flow_events(ndjson(r.stdout), "result")[-1]["plan"]["unanswered"] == [],
              "the next turn resumes Codex's session")
    with machine_settings({"agents": {"build": {"runner": "claude"}}}):
        before = e.n("codex-agent")
        r = subprocess.run([FLOW, "plan", "--turn", "--message", "one more thing"], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        check(r.returncode == 0 and e.n("codex-agent") == before + 1,
              "a conversation started on Codex carries on there after Building moves to Claude")

    print("== runners: the Models page reads and changes this machine's choice through the API")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith(("FLOW_", "FAKE_"))})
    machine = os.path.join(HOME, ".config", "flow", "machine.json")
    try:
        code, view = api.route("GET", "/api/machine/models", {}, None)
        rows = {x["id"]: x for x in view["roles"]}
        tools = {x["id"]: x for x in view["tools"]}
        check(code == 200 and list(rows) == ["default", "build", "testing", "plan_review", "code_review", "writeups"]
              and rows["code_review"]["mixed"] == ["claude", "codex"] and rows["build"]["set"] is None
              and rows["plan_review"]["effective"]["model"] == "fable" and tools["claude"]["signed_in"]
              and tools["gemini"]["installed"] and not tools["gemini"]["signed_in"] and view["used"] == ["claude", "codex"]
              and rows["build"]["week"]["tokens"] >= 2 and rows["plan_review"]["week"] is None,
              "GET /api/machine/models: six roles as Flow runs them today, Flow's mix for code review, each tool's "
              "state, and what each role used here this week (the planning turns on Codex)")
        code, view = api.route("POST", "/api/machine/models", {}, {"roles": {"writeups": {"runner": "claude",
                                                                                         "model": "claude-sonnet-5-5"}},
                                                                     "tools": ["claude"]})
        saved = json.load(open(machine))
        rows = {x["id"]: x for x in view["roles"]}
        check(saved == {"agents": {"writeups": {"runner": "claude", "model": "claude-sonnet-5-5"}}, "agent_tools": ["claude"]}
              and rows["writeups"]["effective"]["model"] == "claude-sonnet-5-5" and rows["code_review"]["mixed"] == ["claude"],
              "POST sets a role and the tools in machine.json; with Claude alone, every review runs on Claude")
        refused = []
        for body in ({"roles": {"nope": {"runner": "claude"}}}, {"roles": {"build": {"runner": "gemini", "effort": "high"}}},
                     {"tools": []}):
            try:
                api.route("POST", "/api/machine/models", {}, body)
            except flowapi.ApiError as err:
                refused.append(err.code)
        check(refused == [400, 400, 400] and json.load(open(machine)) == saved,
              "an unknown role, an effort the tool has none of, or no tools at all is a 400 and changes nothing")
        items = {x["id"]: x for x in json.loads(e.flow("doctor", "--json", "--offline", expect=None))}
        check(items["agents.chosen"]["level"] == "ok" and items["agents.chosen"]["used"] == ["claude"]
              and items["agents.chosen"]["tools"]["gemini"]["installed"] and not items["tool.codex"]["required"]
              and not items["signin.codex"]["required"] and items["tool.claude"]["required"],
              "doctor asks only for the tools chosen: Codex is there but no longer needed")
        api.route("POST", "/api/machine/models", {}, {"roles": {"writeups": None}})
        check(json.load(open(machine)) == {"agent_tools": ["claude"]}, "null puts a role back to its default")
        os.remove(machine)
        items = {x["id"]: x for x in json.loads(e.flow("doctor", "--json", "--offline", expect=None))}
        fresh = {x["id"]: x for x in json.loads(e.flow("doctor", "--json", "--offline", expect=None,
                                                       env={"FLOW_CODEX_BIN": "/nonexistent/codex"}))}
        check(items["agents.chosen"]["level"] == "ok" and fresh["agents.chosen"]["level"] == "fail"
              and fresh["agents.chosen"]["required"] and fresh["agents.chosen"]["action"] == {"kind": "form", "step": "agent-tools"}
              and fresh["agents.chosen"]["tools"]["claude"] == {"installed": True, "signed_in": True}
              and not fresh["agents.chosen"]["tools"]["codex"]["installed"],
              "a machine with Flow's usual tools counts as answered; one without them is asked which tools it uses, "
              "pre-filled with what is installed and signed in")
    finally:
        if os.path.exists(machine):
            os.remove(machine)


def update_base_test():
    print("== update-base: the base branch brought into the change's branch, conflicts resolved, pushed on confirm")
    e = Env("updatebase")
    e.env.update(FAKE_AUTOFIX="none", FAKE_MERGE_FINDINGS="0")
    root = os.path.join(TMP, "updatebase")
    remote, other = os.path.join(root, "remote.git"), os.path.join(root, "other")
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", remote], check=True)
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\n")
    open(e.repo + "/docs.md", "w").write("rule one\n")
    e.git("add", ".")
    e.commit("init")
    e.git("remote", "add", "origin", remote)
    e.git("push", "-q", "origin", "main")
    e.git("fetch", "-q", "origin")
    e.git("checkout", "-qb", "TEST-7")
    e.flow("plan", "TEST-7", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run")
    subprocess.run(["git", "clone", "-q", remote, other], check=True, capture_output=True)
    og = lambda *a: subprocess.run(["git"] + list(a), cwd=other, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731

    def main_moves(path, text, msg):
        open(os.path.join(other, path), "w").write(text)
        og("add", path)
        og("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", msg)
        og("push", "-q", "origin", "main")

    main_moves("main.txt", "from main\n", "main moves on")
    base = lambda: json.loads(e.flow("status", "--json"))["base"]  # noqa: E731
    view = base()
    check(view["repos"][0]["behind"] == 0 and view["repos"][0]["base"] == "main" and view["update"] is None,
          "status reads the base as last fetched and never goes online: not behind yet")
    view = json.loads(e.flow("update-base", "--check", "--json"))
    check(view["repos"][0]["behind"] == 1 and view["repos"][0]["conflicts"] is False and view["repos"][0]["fetched_at"],
          "update-base --check fetches the base: 1 commit behind, and merging it would not conflict")

    # Refusals, before anything changes.
    task = os.path.join(e.work, "TEST-7")
    head = e.git("rev-parse", "HEAD")
    open(e.repo + "/mine.txt", "w").write("my own edit\n")
    out = e.flow("update-base", expect=1)
    check("has uncommitted edits Flow hasn't seen (" in out and "mine.txt" in out and e.git("rev-parse", "HEAD") == head
          and "update_base" not in e.state("TEST-7"),
          "an edit Flow never saw is refused in plain words, and nothing changes")
    os.remove(e.repo + "/mine.txt")
    release = hold_lock(task, "discuss")
    try:
        waited, out = waits_then_cancel(e, task, "update-base")
    finally:
        release()
    check(waited and "Waiting for" in out and e.git("rev-parse", "HEAD") == head,
          "a card whose code a turn is changing makes the update wait, saying so, never refused (%s)" % out[-300:])
    repo_json = os.path.join(FIXTURE_REPO, "repo.json")
    open(repo_json, "w").write(json.dumps({"base_branches": ["origin/nope"]}) + "\n")
    out = e.flow("update-base", expect=1)
    open(repo_json, "w").write("{}\n")
    check("Flow can't tell which branch repo is based on" in out, "a repository with no base is refused")

    # A clean merge: Flow's own uncommitted work is committed first, the merge checked, and pushed to the PR.
    st = e.state("TEST-7")
    st["stages"]["pr"] = {"status": "done", "url": "https://github.com/acme/app/pull/5", "at": "2026-12-15T10:00:00"}
    json.dump(st, open(task + "/state.json", "w"))
    checks_before = e.n("review-merge")
    out = e.flow("update-base")
    head = e.git("rev-parse", "HEAD")
    parents = e.git("rev-list", "--parents", "-n", "1", "HEAD").split()
    pushed = subprocess.run(["git", "rev-parse", "refs/heads/TEST-7"], cwd=remote, capture_output=True, text=True).stdout.strip()
    rec = e.state("TEST-7")["update_base"]
    check("committed Flow's work on the change first" in out and not e.git("status", "--porcelain")
          and len(parents) == 3 and parents[2] == e.git("rev-parse", "origin/main"),
          "Flow commits its own work on the change, then merges the base in (a merge, not a rebase)")
    check(e.n("review-merge") == checks_before + 1 and rec["state"] == "done" and rec["method"] == "merge"
          and pushed == head and rec["repos"][0]["pushed"] and "Up to date with main and pushed" in out,
          "the clean merge is checked, then pushed to the PR's branch on the remote")
    check(any(x["type"] == "done" and x.get("code") == "base_updated" for x in events(e, "TEST-7"))
          and base()["repos"][0]["behind"] == 0,
          "an event says it is up to date, and status counts nothing behind")
    out = e.flow("update-base")
    check("Already up to date with main" in out and e.git("rev-parse", "HEAD") == head, "nothing to bring in, nothing changes")

    # Conflicts: the agent resolves them with the change's intent, the merge is checked, and it waits for Push.
    main_moves("calc.js", "a\nb from main\nc\n", "main changes b")
    open(e.repo + "/calc.js", "w").write("a\nb from the branch\nc\n")
    e.git("add", "calc.js")
    e.commit("the person's own commit")
    view = json.loads(e.flow("update-base", "--check", "--json"))
    check(view["repos"][0]["conflicts"] is True and view["repos"][0]["files"] == ["calc.js"]
          and base()["repos"][0]["conflicts"] is True,
          "the check says merging main would conflict in calc.js, without touching the worktree")
    before = e.git("rev-parse", "HEAD")
    for how, says in (("markers", "still has conflict markers"), ("delete", "deleting the change's work")):
        out = e.flow("update-base", env={"FAKE_RESOLVE": how}, expect=1)
        check(says in out and "The branch is back as it was" in out and e.git("rev-parse", "HEAD") == before
              and not os.path.exists(os.path.join(e.repo, ".git", "MERGE_HEAD")) and not e.git("status", "--porcelain")
              and e.state("TEST-7")["update_base"]["state"] == "failed",
              "a resolution that %s is refused, and the branch is put back" % ("leaves markers" if how == "markers" else
                                                                              "deletes a file of the change"))
    out = e.flow("update-base")
    rec = e.state("TEST-7")["update_base"]
    calc = open(e.repo + "/calc.js").read()
    item = rec["repos"][0]
    snap = json.loads(e.flow("status", "--json"))
    stop = [x for x in snap["needs_you"] if x["code"] == "base_update_waiting"]
    check(rec["state"] == "waiting" and "b from the branch" in calc and "b from main" in calc and "<<<<<<<" not in calc
          and len(e.git("rev-list", "--parents", "-n", "1", "HEAD").split()) == 3,
          "the agent's resolution keeps both sides, and Flow commits the merge")
    check(item["conflicts"][0]["file"] == "calc.js" and item["conflicts"][0]["kept"] and item["conflicts"][0]["base"]
          and "b from" in item["conflicts"][0]["diff"] and snap["base"]["update"]["state"] == "waiting",
          "each conflicted file keeps a plain summary (what each side did, what Flow kept) and its diff for Details")
    pushed = subprocess.run(["git", "rev-parse", "refs/heads/TEST-7"], cwd=remote, capture_output=True, text=True).stdout.strip()
    check(pushed == head and len(stop) == 1 and stop[0]["blocks"] is False and "resolved 1 conflict" in stop[0]["title"]
          and any(x.get("code") == "base_update_waiting" for x in events(e, "TEST-7")),
          "nothing is pushed: a stop that does not hold the card waits for the person")
    prompt = open(e.count + "/resolve-conflicts-last-prompt").read()
    context = open(e.count + "/resolve-conflicts-context").read()
    check("- Mode: resolve-conflicts" in prompt and "skills/implement-plan/SKILL.md" in prompt
          and "## What the change is for" in context and "Behaviours the change must keep" in context
          and "What main did to it" in context and "main changes b" in context and "b from the branch" in context,
          "the agent is told the change's intent and what main changed in the conflicted file")
    merge = e.git("rev-parse", "HEAD")
    check(e.state("TEST-7")["merge_checks"].get(merge, {}).get("status") == "done",
          "the merge check ran on the resolved merge")
    out = e.flow("update-base", expect=1)
    check("is waiting for you" in out and "`flow update-base --push`" in out and "`flow update-base --undo`" in out
          and 'flow-reason: {"code": "ask.update_waiting"' in out and e.git("rev-parse", "HEAD") == merge,
          "a second update asks for this one's Push or Undo first, with both commands, its reason the app's Push it "
          "and Undo it (%s)" % out.strip()[-200:])
    out = e.flow("update-base", "--push")
    pushed = subprocess.run(["git", "rev-parse", "refs/heads/TEST-7"], cwd=remote, capture_output=True, text=True).stdout.strip()
    check(pushed == merge and e.state("TEST-7")["update_base"]["state"] == "done"
          and not [x for x in json.loads(e.flow("status", "--json"))["needs_you"] if x["code"] == "base_update_waiting"],
          "Push sends the resolved merge to the PR, and the stop goes")

    # Undo puts the branch back where it was; nothing was pushed.
    main_moves("calc.js", "a\nb from main again\nc\n", "main changes b again")
    before = e.git("rev-parse", "HEAD")
    e.flow("update-base")
    after = e.git("rev-parse", "HEAD")
    check(e.state("TEST-7")["update_base"]["state"] == "waiting" and after != before, "another conflict waits for the person")
    e.flow("update-base", "--undo")
    pushed = subprocess.run(["git", "rev-parse", "refs/heads/TEST-7"], cwd=remote, capture_output=True, text=True).stdout.strip()
    check(e.git("rev-parse", "HEAD") == before and pushed == before and e.state("TEST-7")["update_base"]["state"] == "undone"
          and after not in e.state("TEST-7").get("merge_checks", {})
          and any(x.get("code") == "base_update_undone" for x in events(e, "TEST-7")),
          "Undo resets the branch to the commit before the update, and forgets its merge check")
    check("no update from the base branch is waiting" in e.flow("update-base", "--push", expect=1),
          "Push with nothing waiting is refused")

    # The API: Update, Push and Undo are the card's actions (one that waits for the code says so, never refused:
    # norefuse_test).
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith(("FLOW_", "FAKE_"))})
    code, started = api.route("POST", "/api/tasks/TEST-7/actions/update-base", {}, {"args": ["--rebase", "--force"]})
    for _ in range(300):
        if not api.lock_holders(flowapi.Path(task)) and e.state("TEST-7")["update_base"]["state"] != "undone":
            break
        time.sleep(0.2)
    check(code == 202 and started["started"] == "update-base" and e.state("TEST-7")["update_base"]["state"] == "waiting"
          and e.state("TEST-7")["update_base"]["method"] == "merge",
          "POST .../actions/update-base runs it detached, and passes on none of the app's flags")
    code, _ = api.route("POST", "/api/tasks/TEST-7/actions/update-base-undo", {}, {})
    for _ in range(300):
        if not api.lock_holders(flowapi.Path(task)) and e.state("TEST-7")["update_base"]["state"] == "undone":
            break
        time.sleep(0.2)
    check(code == 202 and e.state("TEST-7")["update_base"]["state"] == "undone" and e.git("rev-parse", "HEAD") == before,
          "POST .../actions/update-base-undo undoes it")

    # A rebase, when the repository's settings say so: replayed onto main, pushed over the commit it was at.
    open(repo_json, "w").write(json.dumps({"update_base": "rebase"}) + "\n")
    try:
        out = e.flow("update-base")
        rec = e.state("TEST-7")["update_base"]
        head = e.git("rev-parse", "HEAD")
        check(rec["method"] == "rebase" and rec["state"] == "waiting" and subprocess.run(["git", "merge-base", "--is-ancestor", "origin/main", "HEAD"], cwd=e.repo).returncode == 0
              and len(e.git("rev-list", "--merges", "origin/main..HEAD").split()) == 0,
              "with \"update_base\": \"rebase\" the branch is replayed onto main, conflicts resolved, and it waits")
        e.flow("update-base", "--push")
        pushed = subprocess.run(["git", "rev-parse", "refs/heads/TEST-7"], cwd=remote, capture_output=True, text=True).stdout.strip()
        check(pushed == head and e.state("TEST-7")["update_base"]["state"] == "done",
              "Push sends the rebased branch over the commit the PR was at")
    finally:
        open(repo_json, "w").write("{}\n")

    # An update whose process ended part-way (Flow quit mid-merge): the next command puts the branch back first.
    main_moves("calc.js", "a\nb from main once more\nc\n", "main changes b once more")
    e.git("fetch", "-q", "origin")
    before = e.git("rev-parse", "HEAD")
    subprocess.run(["git", "merge", "--no-edit", "origin/main"], cwd=e.repo, capture_output=True, env=e.env)
    st = e.state("TEST-7")
    st["update_base"] = {"state": "running", "method": "merge", "repos": [
        {"name": "repo", "worktree": e.repo, "before": before, "after": None, "pushed": False, "conflicts": []}]}
    json.dump(st, open(task + "/state.json", "w"))
    out = e.flow("update-base", "--undo", expect=1)
    check("no update from the base branch is waiting" in out and e.git("rev-parse", "HEAD") == before
          and not os.path.exists(os.path.join(e.repo, ".git", "MERGE_HEAD")) and not e.git("status", "--porcelain")
          and e.state("TEST-7")["update_base"]["state"] == "failed",
          "a merge left open by an update that never finished is put back before anything else")

    # What the merge's check found, as it stands now: the panel's count follows the findings, never the merge's.
    main_moves("docs.md", "rule from main\n", "main changes the docs")
    e.flow("update-base", env={"FAKE_MERGE_FINDINGS": "1"})
    rec = e.state("TEST-7")["update_base"]
    check(rec["state"] == "waiting" and rec["findings"] == 1 and base()["update"]["findings"] == 1,
          "an update whose merge check found one thing waits, and says so")
    open(e.repo + "/docs.md", "w").write("rule rewritten on the branch\n")
    check(base()["update"]["findings"] == 0 and e.state("TEST-7")["update_base"]["findings"] == 1,
          "once that finding's code is gone, the update's count says none, though the merge counted one")
    open(e.repo + "/docs.md", "w").write("rule from main\n")
    e.flow("update-base", "--undo")


def update_base_multi_test():
    print("== update-base across repositories: each brought up to date, each pushed to its own PR")
    e = Env("updatemulti")
    e.env.update(FAKE_AUTOFIX="none", FAKE_MERGE_FINDINGS="0")
    root = os.path.join(TMP, "updatemulti")
    repos = {}
    for name, folder, files in (("repo", e.repo, {"calc.js": "a\nb\nc\n"}), ("sdk", os.path.join(root, "sdk"), {"client.py": "line 1\n"})):
        remote = os.path.join(root, name + ".git")
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", remote], check=True)
        os.makedirs(folder, exist_ok=True)
        folder = os.path.realpath(folder)
        g = lambda *a, f=folder: subprocess.run(["git"] + list(a), cwd=f, env=e.env, capture_output=True, text=True, check=True).stdout.strip()  # noqa: E731
        g("init", "-q", "-b", "main")
        for path, text in files.items():
            open(os.path.join(folder, path), "w").write(text)
        g("add", ".")
        g("commit", "-qm", "init")
        g("remote", "add", "origin", remote)
        g("push", "-q", "origin", "main")
        g("fetch", "-q", "origin")
        g("checkout", "-qb", "TEST-8")
        clone = os.path.join(root, name + "-other")
        subprocess.run(["git", "clone", "-q", remote, clone], check=True, capture_output=True)
        repos[name] = {"folder": folder, "remote": remote, "clone": clone, "git": g}
    e.flow("plan", "TEST-8", env={"FAKE_PLAN_ANSWER": "yes", "FAKE_PLAN_LINK": repos["sdk"]["folder"]})
    e.flow("approve")
    e.flow("run")
    for name, path, text in (("repo", "main.txt", "from main\n"), ("sdk", "client.py", "line 1\nfrom sdk main\n")):
        c = repos[name]["clone"]
        open(os.path.join(c, path), "w").write(text)
        for a in (["add", path], ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "main moves"],
                  ["push", "-q", "origin", "main"]):
            subprocess.run(["git"] + a, cwd=c, check=True, capture_output=True)
    task = os.path.join(e.work, "TEST-8")
    st = e.state("TEST-8")
    st["stages"]["pr"] = {"status": "done", "url": "https://github.com/acme/app/pull/5", "at": "2026-12-15T10:00:00"}
    st["linked"][0]["pr"] = {"number": 8, "url": "https://github.com/acme/sdk/pull/8", "owner": "acme", "repo": "sdk"}
    json.dump(st, open(task + "/state.json", "w"))
    view = json.loads(e.flow("update-base", "--check", "--json"))
    rows = {r["name"]: r for r in view["repos"]}
    check(rows.get("repo", {}).get("behind") == 1 and rows["repo"]["conflicts"] is False
          and rows.get("sdk", {}).get("behind") == 1 and rows["sdk"]["conflicts"] is True,
          "the check says, per repository, how far behind each is and whether merging would conflict")
    e.flow("update-base")
    rec = e.state("TEST-8")["update_base"]
    items = {i["name"]: i for i in rec["repos"]}
    sdk_head = repos["sdk"]["git"]("rev-parse", "HEAD")
    client = open(os.path.join(repos["sdk"]["folder"], "client.py")).read()
    check(rec["state"] == "waiting" and not items["repo"]["conflicts"] and items["sdk"]["conflicts"][0]["file"] == "client.py"
          and "from sdk main" in client and "the other side" in client
          and e.state("TEST-8")["merge_checks"].get(sdk_head, {}).get("repo") == "sdk",
          "each repository is merged on its own: the clean one as is, the other resolved in its own worktree and checked")
    e.flow("update-base", "--push")
    heads = [subprocess.run(["git", "rev-parse", "refs/heads/TEST-8"], cwd=repos[n]["remote"], capture_output=True,
                            text=True).stdout.strip() for n in ("repo", "sdk")]
    check(heads == [repos["repo"]["git"]("rev-parse", "HEAD"), sdk_head] and e.state("TEST-8")["update_base"]["state"] == "done",
          "Push sends each repository's update to its own PR")


def pr_now_test():
    print("== build: Open the PR now opens a normal PR while the checks still run, and what runs after only reports")
    skipped_words = re.compile(r"skip|not run|still running|not done|not finished|pending|before .* finish", re.I)
    nags = ("high_findings", "fixes_pending", "rework_alarm", "test_needs_you", "app_not_started", "verify_failed",
            "review_failed", "merges_unchecked", "no_stack")

    def card(name, branch):
        e = Env(name)
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("orig\n")
        e.git("add", ".")
        e.commit("init")
        origin = os.path.join(TMP, name, "origin.git")
        subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
        e.git("remote", "add", "origin", origin)
        e.git("checkout", "-qb", branch)
        e.flow("plan", branch, env={"FAKE_PLAN_ANSWER": "yes"})
        return e, origin

    def decisions(e, task):
        path = os.path.join(e.work, task, "record.json")
        data = json.load(open(path)) if os.path.exists(path) else {}
        return [d for d in data.get("decisions") or [] if d.get("question", "").startswith("Open the pull request before")]

    e, origin = card("pr-now", "ABC-123")
    task = os.path.join(e.work, "ABC-123")
    status = lambda: json.loads(e.flow("status", "--json"))
    with machine_settings({"run_doc": False}):
        e.flow("approve")
        e.flow("run")
        d = status()
        check(d.get("pr_now") and d["pr_now"]["left"] and not d["pr_now"]["opened"],
              "a built card with no PR offers Open the PR now, with what it passes over (%r)" % d.get("pr_now"))
        # The person changes the code; the run re-checks it in the background, its impact review held until released.
        open(e.repo + "/calc.js", "a").write("orders export: one more edit\n")
        release = os.path.join(e.count, "release-impact")
        run = subprocess.Popen([FLOW, "run"], cwd=e.repo, env=dict(e.env, FAKE_SLOW="review-impact", FAKE_SLOW_SECS="300",
                                                                  FAKE_SLOW_UNTIL=release),
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        run_out = ""
        try:
            deadline = time.time() + 120
            while time.time() < deadline and (e.state("ABC-123")["stages"].get("review-impact") or {}).get("status") != "running":
                time.sleep(0.3)
            d = status()
            check(any("review" in x and "still running" in x for x in (d.get("pr_now") or {}).get("left") or []),
                  "while the reviews run, the line says so (%r)" % (d.get("pr_now") or {}).get("left"))
            fixes_before, finishes, seen = e.n("autofix"), e.n("finish"), len(events(e, "ABC-123"))
            out = e.flow("pr", "--now")
            calls = open(e.count + "/gh-calls").read()
            create = [l for l in calls.splitlines() if l.startswith("pr create")]
            check(len(create) == 1 and "--draft" not in create[0] and "PR opened: https://github.com/acme/app/pull/42" in out,
                  "it opens a normal pull request, not a draft, without waiting for the reviews (%s)" % out[-400:])
            check(e.n("finish") == finishes and e.n("pr-now") == 1 and "Mode: open the PR now" in open(
                e.count + "/pr-now-last-prompt").read(), "no retest or verification ran; raise-pr wrote the text from what exists")
            check(e.git("log", "-1", "--format=%s") == "feat(orders): export orders as CSV"
                  and not e.git("status", "--porcelain", "--", "calc.js")
                  and subprocess.run(["git", "rev-parse", "ABC-123"], cwd=origin, capture_output=True).returncode == 0,
                  "what was there is committed, titled from the PR text, and pushed")
            body = open(os.path.join(task, "pr-body.md")).read()
            check(not skipped_words.search(body), "the PR description never mentions what was skipped (%r)" % body)
            mine = [x for x in events(e, "ABC-123")[seen:] if x["type"] == "progress" and x["command"] == "pr-now"]
            beside = json.load(open(os.path.join(task, "progress-drafting.json")))
            check(mine and mine[0]["steps"] == ["Write the PR description", "Commit the change", "Push and open the PR"]
                  and [x["step"] for x in mine] == [1, 2, 3, 3] and mine[-1]["state"] == "done"
                  and beside["command"] == "pr-now"
                  and json.load(open(os.path.join(task, "progress.json")))["command"] == "run",
                  "Open the PR now shows its own steps, beside the run, which keeps the card's own line (%r)"
                  % [(x["step"], x["state"]) for x in mine])
            head = e.git("rev-parse", "HEAD")
            d = status()
            check(d["phase"] == "finished" and d["next"]["action"] == "done" and d["pr_now"]["opened"]
                  and d["pr_now"]["from"] == "discussion" and d["reached"]["stage"] == "in_review"
                  and (d.get("pr") or {}).get("url", "").endswith("/pull/42"),
                  "the card moves on to its PR (%s, %s)" % (d["phase"], d["next"]))
        finally:
            open(release, "w").close()
            try:
                run_out = run.communicate(timeout=300)[0]
            except subprocess.TimeoutExpired:
                run.kill()
                run_out = run.communicate()[0]
        check(e.n("autofix") == fixes_before and "no fixes are made by themselves" in run_out,
              "the run still going after the PR opened makes no fix by itself (%s)" % run_out[-600:])
        check(e.git("rev-parse", "HEAD") == head and not e.git("status", "--porcelain", "--", "calc.js"),
              "the code stays as it went up: nothing edited it after the PR opened")
        later = events(e, "ABC-123")[seen:]
        check(not [x for x in later if x["type"] == "needs_you"]
              and [x for x in later if x.get("code") == "checks_after_pr" and x["type"] == "notice"],
              "what the run found arrives as a quiet notice, never a stop (%r)"
              % [(x["type"], x.get("code")) for x in later if x["type"] in ("needs_you", "notice", "ready")])
        d = status()
        check(not [x for x in d["needs_you"] if x["code"] in nags] and d["findings"]["blocking"] == []
              and d["phase"] == "finished" and d["reached"]["stage"] == "in_review" and d["next"]["action"] == "done"
              and d["pr_now"]["running"] == [],
              "nothing it passed over stops or counts afterwards, and the card stays at its PR (%r, %r)"
              % ([x["code"] for x in d["needs_you"]], d["reached"]))
        mine = decisions(e, "ABC-123")
        check(len(mine) == 1 and mine[0]["chosen"].startswith("Opened the PR before") and mine[0]["kind"] == "process"
              and mine[0]["who"] == "user", "the choice is recorded on the card once, as the person's process decision (%r)" % mine)
        # A fix the person makes afterwards goes up to the same PR as a commit.
        open(e.repo + "/calc.js", "a").write("a fix made after the PR opened\n")
        out = e.flow("pr", "--now")
        check("Make the fixes decided in review" in e.git("log", "-1", "--format=%s") and "pushed to its PR" in out
              and open(e.count + "/gh-calls").read().count("pr create") == 1
              and e.git("rev-parse", "HEAD") == subprocess.run(["git", "rev-parse", "ABC-123"], cwd=origin,
                                                               capture_output=True, text=True).stdout.strip(),
              "a fix made after it is committed and pushed to the open PR (%s)" % out[-300:])
        check("Nothing new to push" in e.flow("pr", "--now"), "with nothing new, nothing is pushed")
        # Answered once: the same choice again is the decision already on the card (lib/flowcarry.py `decision`).
        saved, here = dict(os.environ), os.getcwd()
        try:
            os.environ.update(e.env)
            os.chdir(e.repo)
            flow = flow_module("flow_pr_now_test")
            again = flow.record_pr_now(flow.Task(kind="build"), ["2 reviews still running"])
            # A check of fixes on the same branch runs its rounds in a task of its own: it only reports too.
            import types
            check_only = flow.pr_now_marked(types.SimpleNamespace(kind="fixes"))
        finally:
            os.chdir(here)
            os.environ.clear()
            os.environ.update(saved)
        check(again is None and len(decisions(e, "ABC-123")) == 1, "recording it again adds nothing: it is answered once")
        check(check_only, "a check of fixes after the PR opened makes no fix by itself either (run_autofix only reports)")

    print("== build: Open the PR now waits while a round of fixes changes the code, and opens with a short text if the writer fails")
    e, origin = card("pr-now-wait", "ABC-124")
    task = os.path.join(e.work, "ABC-124")
    with machine_settings({"run_doc": False}):
        e.flow("approve")
        e.flow("run")
    # A round of fixes is changing the code: the run's lock held by a live process, its fix stage running.
    sleeper = subprocess.Popen(["sleep", "300"])
    path = os.path.join(task, "state.json")

    def set_fix(status_):
        state = json.load(open(path))
        state["stages"].setdefault("autofix", {})["status"] = status_
        open(path + ".t", "w").write(json.dumps(state, indent=2))
        os.replace(path + ".t", path)
    try:
        open(os.path.join(task, ".lock"), "w").write("%d run" % sleeper.pid)
        set_fix("running")
        p = subprocess.Popen([FLOW, "pr", "--now"], cwd=e.repo, env=dict(e.env, FAKE_PR_NOW_FAIL="1"),
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        deadline, waiting = time.time() + 60, None
        while time.time() < deadline and not waiting:
            waiting = (e.state("ABC-124").get("pr_now") or {}).get("waiting")
            time.sleep(0.3)
        gh = e.count + "/gh-calls"
        if not waiting and p.poll() is not None:
            print("  " + p.communicate()[0][-1500:])
        check(waiting and "Waiting for the build to finish with the code" in waiting
              and (not os.path.exists(gh) or "pr create" not in open(gh).read()),
              "while a round of fixes edits the code, the PR waits and says why (%r)" % waiting)
        d = json.loads(e.flow("status", "--json"))
        check((d.get("pr_now") or {}).get("waiting") == waiting and not d["pr_now"]["left"],
              "the card shows what it waits for, and offers it no second time meanwhile (%r)" % d.get("pr_now"))
        set_fix("done")
        sleeper.kill()
        sleeper.wait()
        out = p.communicate(timeout=180)[0]
        check(out.count("Waiting for the build") == 1 and "PR opened:" in out
              and e.state("ABC-124")["stages"]["pr"]["status"] == "done"
              and not (e.state("ABC-124").get("pr_now") or {}).get("waiting"),
              "once the round ends, the PR opens (%s)" % out[-500:])
        check("could not be written" in out and e.git("log", "-1", "--format=%s")
              and open(os.path.join(task, "pr.md")).read().startswith("# "),
              "a writer that failed leaves a short description from the plan; the PR still opens")
    finally:
        sleeper.kill()
        if os.path.exists(os.path.join(task, ".lock")):
            os.unlink(os.path.join(task, ".lock"))


def lifecycle_review_test():
    print("== the card's lifecycle: Open the PR now never races the code, built is built once, old cards keep working")
    import types
    from pathlib import Path
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    import flowres
    import flowstack
    url = "https://github.com/acme/app/pull/42"
    sleepers = []

    @contextlib.contextmanager
    def inside(e, name):
        saved, here = dict(os.environ), os.getcwd()
        try:
            os.environ.update(e.env)
            os.chdir(e.repo)
            yield flow_module(name)
        finally:
            os.chdir(here)
            os.environ.clear()
            os.environ.update(saved)

    def card(name, branch, run_env=None, expect=0):
        e = Env(name)
        e.git("init", "-q", "-b", "main")
        open(e.repo + "/calc.js", "w").write("orig\n")
        e.git("add", ".")
        e.commit("init")
        origin = os.path.join(TMP, name, "origin.git")
        subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
        e.git("remote", "add", "origin", origin)
        e.git("checkout", "-qb", branch)
        e.flow("plan", branch, env={"FAKE_PLAN_ANSWER": "yes"})
        with machine_settings({"run_doc": False}):
            e.flow("approve", "--no-run")
            e.flow("run", env=run_env, expect=expect)
        return e

    def change_state(e, task, change):
        path = os.path.join(e.work, task, "state.json")
        st = json.load(open(path))
        change(st)
        open(path + ".t", "w").write(json.dumps(st, indent=2))
        os.replace(path + ".t", path)

    def hold(e, task, lock, command):
        s = subprocess.Popen(["sleep", "300"])
        sleepers.append(s)
        open(os.path.join(e.work, task, lock), "w").write("%d %s" % (s.pid, command))
        return s

    def free(e, task, lock):
        path = os.path.join(e.work, task, lock)
        if os.path.exists(path):
            os.unlink(path)

    try:
        # ---- An Open the PR now that stopped part-way, and what a stop says while the PR is still being opened.
        e = card("life-pr", "ABC-140")
        task = "ABC-140"
        status = lambda: json.loads(e.flow("status", "--json"))
        change_state(e, task, lambda st: st.update(pr_now={"requested": "2026-12-18T09:00:00", "left": ["tests not run"],
                                                         "waiting": None, "from": "discussion"}))
        d = status()
        check((d.get("pr_now") or {}).get("left") and not d["pr_now"]["opened"] and not d["pr_now"]["from"],
              "an Open the PR now that stopped part-way (no PR, nobody opening it) reads as never chosen: it is offered "
              "again (%r)" % d.get("pr_now"))
        with inside(e, "flow_life_stale") as flow:
            stale = flow.pr_now_marked(flow.Task(kind="build"))
            hold(e, task, ".lock-pr", "pr")
            live, live_opened = flow.pr_now_marked(flow.Task(kind="build")), \
                flow.pr_now_marked(flow.Task(kind="build"), opened=True)
            flow.emit(flow.Task(kind="build"), "needs_you", code="high_findings", message="A high finding is open.")
            said_live = events(e, task)[-1]["type"]
        check(not stale and live and not live_opened,
              "it holds the fix loop off only while its `flow pr --now` still runs (holding conversation:pr)")
        check(said_live == "needs_you", "while the PR is still being opened, a stop is still a stop (%s)" % said_live)
        check(status()["pr_now"]["left"] == [], "and while it runs, it is not offered a second time")
        free(e, task, ".lock-pr")
        change_state(e, task, lambda st: (st.update(pr_now=dict(st["pr_now"], opened="2026-12-18T09:05:00", url=url)),
                                          st["stages"].update(pr={"status": "done", "url": url,
                                                                  "at": "2026-12-18T09:05:00"})))
        with inside(e, "flow_life_opened") as flow:
            flow.emit(flow.Task(kind="build"), "needs_you", code="high_findings", message="A high finding is open.")
        check(events(e, task)[-1]["type"] == "notice", "once the PR is open, what it passed over is a quiet notice")

        # ---- After the PR opened, the simplicity check never sends the build back to be written again.
        builds = e.n("implement")
        out = e.flow("run", "--from", "gate", env={"FAKE_GATE_FAILS": "9"})
        check(e.n("implement") == builds and "doesn't write the code again by itself" in out
              and [x for x in events(e, task) if x.get("code") == "build_after_pr" and x["type"] == "notice"],
              "a failing simplicity check after Open the PR now stops with a notice instead of building again (%s)"
              % out[-400:])
        out = e.flow("run", "--from", "implement")
        check(e.n("implement") == builds and "The build is not current" in out,
              "a run whose build is not current does not write it again either (%s)" % out[-300:])
        out = e.flow("run", "--restart", expect=1)
        check("not started over" in out and e.n("implement") == builds, "nor does --restart start it over")

        # ---- Open the PR now beside finishing, and chats while it commits.
        e = card("life-pr2", "ABC-141")
        task = "ABC-141"
        status = lambda: json.loads(e.flow("status", "--json"))
        hold(e, task, ".lock", "finish")
        out = e.flow("pr", "--now")
        gh = os.path.join(e.count, "gh-calls")
        check("is finishing this change" in out and "opens the pull request itself" in out
              and (not os.path.exists(gh) or "pr create" not in open(gh).read())
              and not (status().get("pr_now") or {}).get("left"),
              "while `flow finish` runs, Open the PR now is not offered, and asked for, says the finish opens the PR "
              "(%s)" % out[-300:])
        free(e, task, ".lock")
        hold(e, task, ".lock-pr", "pr")
        r = subprocess.run([FLOW, "chat", "--new", "--turn", "--message", "rename the total"], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        result = flow_events(ndjson(r.stdout), "result")
        check(r.returncode == 0 and result and result[-1].get("can_edit") is False,
              "a chat's turn while Open the PR now commits only reads (%s)" % r.stderr[-300:])
        r = subprocess.run([FLOW, "discuss", "--turn", "--message", "rename the total"], cwd=e.repo, env=e.env,
                           capture_output=True, text=True)
        check(r.returncode == 0 and e.state(task)["stages"]["discuss"].get("busy"),
              "and so does the main discussion's (%s)" % r.stderr[-300:])
        free(e, task, ".lock-pr")
        # The order Open the PR now goes in, and what it leaves when opening the PR fails part-way.
        with inside(e, "flow_life_order") as flow:
            seen = []

            @contextlib.contextmanager
            def code(t):
                seen.append("wait")
                yield
            flow.pr_now_code = code
            flow.draft_pr_now = lambda t: seen.append("draft")
            flow.commit_for_pr = lambda t, *a, **k: seen.append("commit")
            flow.record_pr_now = lambda t, left: None

            def opens(t, args):
                seen.append("pr")
                t.state["stages"]["pr"] = {"status": "done", "url": url}
                t.save()
                return 0
            flow.cmd_pr = opens
            flow.cmd_pr_now(flow.Task(kind="build"), types.SimpleNamespace())
            free(e, task, ".lock-pr")
            check(seen == ["wait", "draft", "wait", "commit", "pr"],
                  "it waits for whatever changes the code again right before it commits (%s)" % seen)
            outcomes = []
            for name, github in (("opened, then failed", ""), ("failed, open on GitHub", url), ("failed, no PR", "")):
                change_state(e, task, lambda st: (st.pop("pr_now", None), st["stages"].pop("pr", None)))

                def fails(t, args, marked=name == "opened, then failed"):
                    if marked:
                        t.state["stages"]["pr"] = {"status": "done", "url": url}
                        t.save()
                    raise flow.FlowError("pushing the companion branch failed")
                flow.cmd_pr = fails
                flow.open_pr_url = lambda t, github=github: github
                try:
                    flow.cmd_pr_now(flow.Task(kind="build"), types.SimpleNamespace())
                except flow.FlowError:
                    pass
                free(e, task, ".lock-pr")
                st = e.state(task)
                outcomes.append((name, (st.get("pr_now") or {}).get("opened") is not None,
                                 (st["stages"].get("pr") or {}).get("status")))
        check(outcomes == [("opened, then failed", True, "done"), ("failed, open on GitHub", True, "done"),
                           ("failed, no PR", False, None)],
              "a PR that exists keeps Open the PR now's record, whether cmd_pr kept it or GitHub has it; none clears "
              "it (%r)" % outcomes)
        change_state(e, task, lambda st: (st.pop("pr_now", None), st["stages"].pop("pr", None)))
        with inside(e, "flow_life_pr") as flow:
            t = flow.Task(kind="build")
            flow.commit_for_pr(t, message="feat(orders): export orders as CSV")
            open(t.p("pr.md"), "w").write("# feat(orders): export orders as CSV\n\nExports the orders.\n")

            def gone(*a, **k):
                raise flow.FlowError("posting the waiting lines failed")
            flow.post_pr_additions = gone
            try:
                flow.cmd_pr(t, types.SimpleNamespace(open_now=True, yes=True, draft=False, accept_findings=True,
                                                     skip_merge_check=True))
            except flow.FlowError:
                pass
        pr = e.state(task)["stages"].get("pr") or {}
        check(pr.get("status") == "done" and pr.get("url") == url,
              "`flow pr` keeps the PR as open the moment GitHub opened it, before anything after can fail (%r)" % pr)

        # ---- A built change: a chat's fix, a build running again, a 0.3.9 card, changes while a turn runs.
        e = card("life-plan", "ABC-142", run_env={"FAKE_AUTOFIX": "bad"}, expect=1)
        task = "ABC-142"
        folder = os.path.join(e.work, task)
        plan = os.path.join(folder, "plan.md")
        status = lambda: json.loads(e.flow("status", "--json"))
        opened = status()["findings"]["open"]
        e.flow("decide", opened[-1]["key"], "fix")
        code = open(e.repo + "/calc.js").read()
        r = subprocess.run([FLOW, "chat", "--new", "--turn", "--message", "Make the decided fixes."], cwd=e.repo,
                           env=dict(e.env, FAKE_FIX_PLAN_ONLY="1"), capture_output=True, text=True)
        st = status()
        check(r.returncode == 0 and open(e.repo + "/calc.js").read() == code
              and [a["by"] for a in e.state(task)["stages"]["approve"].get("accepted") or []] == ["fix"]
              and not [x for x in st["needs_you"] if x["code"] == "plan_changed"] and st["plan"]["approved"],
              "a chat that may edit makes a decided fix in the plan's text: the approval takes it in, as the main "
              "discussion's turn does (%s)" % r.stderr[-300:])
        approved_text = open(plan).read()
        for how in ("running", "failed"):
            change_state(e, task, lambda st: st["stages"]["implement"].update(status=how))
            open(plan, "a").write("\n## Release note\n\nTotals now skip archived orders.\n")
            st = status()
            check(st["phase"] != "planning" and st["plan"]["approved"] and st["next"]["action"] not in ("plan", "approve")
                  and not [x for x in st["needs_you"] if x["code"] == "plan_changed"],
                  "with its build %s again, a wording edit keeps a built card where it is (%s, %s)"
                  % (how, st["phase"], st["next"]["action"]))
            open(plan, "w").write(approved_text)
        change_state(e, task, lambda st: st["stages"]["implement"].update(status="done"))

        # A card from 0.3.9: no approval scope, no kept plan copies, no `reached`, no `pr_now`, progress without rounds.
        def old_card(st):
            h = hashlib.sha256(open(plan, "rb").read()).hexdigest()[:16]
            st["stages"]["approve"] = {k: v for k, v in st["stages"]["approve"].items() if k not in ("scope", "accepted")}
            st["stages"]["approve"]["plan"] = h
            st["stages"]["implement"]["inputs"] = dict(st["stages"]["implement"].get("inputs") or {}, plan=h)
            for k in ("reached", "pr_now"):
                st.pop(k, None)
        change_state(e, task, old_card)
        shutil.rmtree(os.path.join(folder, "plan-versions"), ignore_errors=True)
        shutil.rmtree(os.path.join(folder, "plan-review"), ignore_errors=True)
        progress = os.path.join(folder, "progress.json")
        if os.path.exists(progress):
            p = json.load(open(progress))
            p.pop("round", None)
            json.dump(p, open(progress, "w"))
        os.makedirs(os.path.join(folder, "plan-review"))
        shutil.copy(plan, os.path.join(folder, "plan-review", "round-1.plan.md"))
        old_text = open(plan).read()
        open(plan, "a").write("\n## Release note\n\nTotals now skip archived orders.\n")
        st = status()
        check(st["reached"]["stage"] in ("building", "discussion") and st["plan"]["approved"] and st["phase"] != "planning"
              and not [x for x in st["needs_you"] if x["code"] == "plan_changed"],
              "a 0.3.9 card reads its approval's scope from the plan review's copy of the approved plan: a wording "
              "edit asks nothing (%r)" % (([x["code"] for x in st["needs_you"]], st["reached"], st["phase"],
                                           st["plan"].get("approved")),))
        reviews, builds = e.n("plan-review"), e.n("implement")
        e.flow("findings")
        approve = e.state(task)["stages"]["approve"]
        check(approve.get("scope") and os.path.exists(os.path.join(folder, "plan-versions", approve["plan"] + ".md")),
              "the next command keeps that scope, with a copy of the approved plan, once")
        out = e.flow("approve")
        check("Plan change approved" in out and e.n("plan-review") == reviews and e.n("implement") == builds,
              "and approving the wording edit keeps what is built, with no plan review or rebuild (%s)" % out[-300:])
        open(plan, "w").write(old_text)
        change_state(e, task, old_card)
        shutil.rmtree(os.path.join(folder, "plan-versions"), ignore_errors=True)
        shutil.rmtree(os.path.join(folder, "plan-review"), ignore_errors=True)
        e.flow("findings")
        check(e.state(task)["stages"]["approve"].get("scope"),
              "with no copy at all, a command keeps the scope while plan.md is still the approved one")
        change_state(e, task, old_card)
        shutil.rmtree(os.path.join(folder, "plan-versions"), ignore_errors=True)
        open(plan, "a").write("\n## Release note\n\nTotals now skip archived orders.\n")
        st = status()
        stop = [x for x in st["needs_you"] if x["code"] == "plan_changed"]
        check(stop and stop[0]["scope_changed"] is None,
              "only with no copy of the approved plan at all does it fall back to approving the change (%r)" % stop)
        open(plan, "w").write(old_text)

        # Changes while a turn holds the discussion: the plan is never put back under it, and a decided fix is
        # written at once.
        open(plan, "a").write("\n## Release note\n\nTotals now skip archived orders.\n")
        e.flow("findings")
        turn = hold(e, task, ".lock-discuss", "discuss")
        notes = os.path.join(folder, "discuss-notes.md")
        undo = subprocess.Popen([FLOW, "change", "--undo-plan-edit"], cwd=e.repo, env=e.env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True)
        waited = wait_for(lambda: [h for h in flowres.holders(folder) if h.get("pid") == undo.pid and h.get("waits")],
                          60)
        check(waited and undo.poll() is None and "Release note" in open(plan).read(),
              "Undo my edit waits for a turn that may be editing the plan, never refused")
        out = e.flow("change", "leave out archived orders", "--no-check", "--json")
        made = json.loads(out.strip().splitlines()[-1])
        check(made.get("fix") == "pending" and "leave out archived orders" in open(notes).read(),
              "a change decided while a turn runs becomes a fix at once, written into the notes beside it (%r)" % made)
        turn.kill()
        turn.wait()
        said = undo.communicate(timeout=120)[0]
        check(said.count("Waiting for") == 1 and ("Release note" not in open(plan).read() or "no copy" in said),
              "once the turn ends, the undo carries on, having said once what it waited for (%s)" % said[-300:])
        free(e, task, ".lock-discuss")

        # Item 13: the newest accepted version without a scope does not send the scope back to the original approval.
        with inside(e, "flow_life_scope") as flow:
            t = stand_in_task("life-scope")
            t.state = {"stages": {"approve": {"status": "done", "plan": "a" * 16, "scope": "first",
                                              "accepted": [{"plan": "b" * 16, "scope": "second"},
                                                           {"plan": "c" * 16, "scope": None}]}}}
            check(flow.approved_scope(t) == "second", "the newest accepted version that has a scope is the one compared")

        # ---- One command at a time on a slot.
        slots = os.path.join(TMP, "life-slots")
        os.makedirs(slots)
        holder = subprocess.Popen([sys.executable, "-c", "import fcntl, sys, time\nf = open(sys.argv[1], 'a')\n"
                                   "fcntl.flock(f, fcntl.LOCK_EX)\nprint('held', flush=True)\ntime.sleep(1.5)\n",
                                   os.path.join(slots, "slot2.lock")], stdout=subprocess.PIPE, text=True)
        holder.stdout.readline()
        start = time.time()
        stack = types.SimpleNamespace(p=types.SimpleNamespace(state=Path(slots)))
        with contextlib.redirect_stderr(open(os.devnull, "w")):
            with flowstack.slot_lock(stack, 2):
                waited_s = time.time() - start
            with flowstack.slot_lock(stack, 3):
                other_s = time.time() - start - waited_s
        holder.wait()
        check(waited_s >= 1.0 and other_s < 0.5,
              "a stack command on a slot another holds waits for it; another slot does not (%.1fs, %.1fs)"
              % (waited_s, other_s))
    finally:
        for s in sleepers:
            s.kill()


def stages_forward_test():
    print("== build: the stage strip only moves forward; rework is rounds inside the step, with their reasons")
    e = Env("forward")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-123")
    e.flow("plan", "ABC-123", env={"FAKE_PLAN_ANSWER": "yes"})
    status = lambda: json.loads(e.flow("status", "--json"))
    open(os.path.join(e.work, "ABC-123", "plan.md"), "a").write("\nA line the person added.\n")
    out = e.flow("approve", env={"FAKE_PLAN_REVIEW": "revise"}, expect=1)
    d = status()
    check("has not approved" in out and d["phase"] == "planning" and d["reached"] == {"stage": "planning"}
          and [x for x in d["needs_you"] if x["code"] == "plan_revise"],
          "a plan the review sent back before approval stays in Planning, with the review's stop as its reason (%r)"
          % [x["code"] for x in d["needs_you"]])
    e.flow("approve", "--skip-plan-review")
    e.flow("run", env={"FAKE_GATE_FAILS": "1"})
    progress = [x for x in events(e, "ABC-123") if x["type"] == "progress" and x.get("command") == "run"]
    rounds = [(x["round"]["kind"], x["round"]["n"], x["round"]["doing"]) for x in progress if x.get("round")]
    check(("build", 2, "building") in rounds and ("build", 2, "checking") in rounds
          and not [x for x in progress if x.get("round") and x["round"]["kind"] == "build" and x["step"] == 1],
          "the simplicity check sending the build back is attempt 2 inside its step, never Build it again (%r)" % rounds)
    built = [x["round"] for x in progress if x.get("round") and x["round"]["kind"] == "build"]
    check(built and all(r["why"] == "simplicity" and r["of"] == 3 and r["estimate_s"] and r["started"] for r in built),
          "each attempt says why, and has its own start and estimate")
    fix = [x["round"] for x in progress if x.get("round") and x["round"]["kind"] == "fix"]
    check([r for r in fix if r["doing"] == "fixing" and r["n"] == 1 and r["count"]]
          and [r for r in fix if r["doing"] == "reviewing" and r["n"] == 1],
          "a round of the review-fix loop says its number, the findings it fixes, then the fixes it re-reviews (%r)"
          % [(r["n"], r["doing"], r["count"]) for r in fix])
    check(not [x for x in progress if x.get("rework")], "a first build is not rework")
    d = status()
    check(d["reached"] == {"stage": "discussion"} and d["next"]["action"] == "finish",
          "built and tested, the card has reached Discussion")
    # An edit made while discussing it: the next step is a re-check, and the card stays in Discussion.
    open(e.repo + "/calc.js", "a").write("an edit made while discussing it\n")
    d = status()
    check(d["next"]["action"] == "run" and d["reached"]["stage"] == "discussion",
          "an edit in Discussion needs a re-check, and the card's furthest stage stays Discussion")
    seen = len(events(e, "ABC-123"))
    e.flow("run")
    again = [x for x in events(e, "ABC-123")[seen:] if x["type"] == "progress" and x.get("command") == "run"]
    check(again and all(x.get("rework") == "edits" for x in again) and status()["reached"]["stage"] == "discussion",
          "its re-check says it is rework on edits from its very first progress event, and the card is still in "
          "Discussion after it")
    # No move back at all: the plan reopened on a built card is a sub-state (replan), and the card stays where it was.
    e.flow("plan", "--reopen", "--open-only")
    d = status()
    check(d["reached"] == {"stage": "discussion"} and d["replan"]["open"],
          "reopening the plan on a built card leaves it in Discussion, the plan being changed inside it")
    e.flow("plan", "--keep")
    check(status()["reached"] == {"stage": "discussion"}, "keeping the old plan leaves it in Discussion too")
    e.flow("plan", "--reopen", "--open-only")
    open(os.path.join(e.work, "ABC-123", "plan.md"), "a").write("\nOne more line for the changed plan.\n")
    e.flow("approve", "--skip-plan-review")
    seen = len(events(e, "ABC-123"))
    e.flow("run")
    again = [x for x in events(e, "ABC-123")[seen:] if x["type"] == "progress" and x.get("command") == "run"]
    check(again and all(x.get("rework") in ("plan", "edits") for x in again)
          and status()["reached"] == {"stage": "discussion"},
          "building the changed plan is rework inside Discussion, never Planning or Building again (%r)"
          % sorted({x.get("rework") for x in again}, key=str))
    st = e.state("ABC-123")
    calls = {n: open(os.path.join(e.count, n), "rb").read() for n in os.listdir(e.count)}
    del st["reached"]
    json.dump(st, open(os.path.join(e.work, "ABC-123", "state.json"), "w"))
    d = status()
    check(d["reached"] == {"stage": "discussion"} and "reached" not in e.state("ABC-123"),
          "a card from before the stage was kept reads it from its stages, and a status read writes nothing (%r)"
          % ([d["reached"], {k: (v or {}).get("status") for k, v in e.state("ABC-123")["stages"].items()
                             if k in ("implement", "test", "discuss", "finish")}],))
    check(not [n for n in os.listdir(e.count) if calls.get(n) != open(os.path.join(e.count, n), "rb").read()
               and n != "bg-wait-ceilings"], "and starts no agent")


def carry_match_test():
    print("== a decided finding is known again under a new key: same place, alike words, each decision once")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    code = ["function total(orders) {", "  let sum = 0", "  for (const o of orders) {", "    if (o.archived) continue",
            "    sum += o.amount", "  }", "  return sum", "}", "", "function count(orders) { return orders.length }"]
    then = {"key": "BUG-1@aaaaaa", "mark": fc.mark({"review": "review-bugs", "id": "BUG-1", "file": "shop/total.js",
                                                    "line": 4, "title": "Totals skip archived orders",
                                                    "problem": "Archived orders are left out of the shop total."}, code)}
    read = lambda name: code
    again = {"key": "BUG-3@bbbbbb", "review": "review-bugs", "id": "BUG-3", "file": "shop/total.js", "line": 4,
             "title": "Shop total leaves out archived orders", "problem": "The total skips orders once archived."}
    m = fc.match_findings([again], [then], read)
    check(m.get("BUG-3@bbbbbb", {}).get("unchanged") is True, "reworded, same place, code unchanged: carried (%s)" % m)
    moved = ["// a header line"] * 12 + code
    m = fc.match_findings([dict(again, line=16)], [then], lambda name: moved)
    check(m.get("BUG-3@bbbbbb", {}).get("unchanged") is True, "the code moved down with the finding: still carried")
    edited = list(code)
    edited[3] = "    if (o.archived && !o.refunded) continue"
    m = fc.match_findings([again], [then], lambda name: edited)
    check(m.get("BUG-3@bbbbbb", {}).get("unchanged") is False, "the code there changed: matched, but not settled")
    other = dict(again, key="BUG-4@cccccc", id="BUG-4", line=5, title="Order count includes refunded orders",
                 problem="Refunds still count as orders in the dashboard.")
    check(fc.match_findings([other], [then], read) == {}, "a different finding nearby is not matched")
    m = fc.match_findings([dict(again, review="review-robustness")], [then], read)
    check(m.get("BUG-3@bbbbbb", {}).get("tier") == fc.EARLIER,
          "one from another review at the same spot is offered, never carried (%s)" % m)
    check(fc.match_findings([dict(again, review="review-robustness", line=4 + fc.NEAR + 2)], [then],
                            lambda name: code + [""] * 20) == {},
          "nor matched at all from another review further than NEAR lines away")
    check(fc.match_findings([dict(again, file="shop/count.js")], [then], read) == {}, "nor one in another file")
    check(fc.match_findings([dict(again, line=4 + fc.WINDOW + 10)], [then], read) == {}, "nor one far from the place decided")
    twice = dict(again, key="BUG-5@dddddd", id="BUG-5", line=5, title="Shop total leaves archived orders out")
    m = fc.match_findings([twice, again], [then], read)
    check(list(m) == ["BUG-3@bbbbbb"], "one earlier decision goes to one finding, the closest pair first (%s)" % list(m))
    check(not fc.plain_key("T2@abcdef") and not fc.plain_key("review:BUG-1@abcdef") and fc.plain_key("BUG-1@abcdef")
          and fc.plain_key("merge:MRG@abcdef"),
          "only the reviews' own findings and the merge checks' are matched")


def step_fold_test():
    print("== Your step asks once per blocker; the fix rounds' ledger counts a reworded finding once")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    login = "Only the Acme sandbox account has the invoices, and Flow has no login for it. Sign in at /billing."
    steps = [{"id": "T1", "result": "needs-you", "note": login},
             {"id": "T2", "result": "needs-you", "note": "The receipt goes to a real inbox, which Flow can't open."},
             {"id": "T3", "result": "needs-you", "note": "Flow has no login for the Acme sandbox; check the refund total."},
             {"id": "T4", "result": "untestable", "proves": ["A1"], "note": "Needs a code from your phone to sign in."},
             {"id": "T5", "result": "needs-you", "note": "Only you can judge whether the chart looks right."},
             {"id": "T6", "result": "needs-you", "note": "Only you can judge whether the chart looks right."},
             {"id": "T7", "result": "needs-you", "note": "The confirmation email never reached the inbox Flow had."}]
    groups = fc.step_groups(steps)
    check([g["scenarios"] for g in groups] == [["T1", "T3"], ["T2", "T7"], ["T4"], ["T5"], ["T6"]],
          "the same login is one ask, the same inbox one; a judgement is always the person's own (%r)" % groups)
    check(groups[0]["kind"] == "login" and groups[0]["service"] == "Acme" and groups[0]["key"] == "login:acme",
          "a login group says which service it is for")
    other = fc.step_groups([{"id": "T1", "note": "Flow has no login for Acme."}, {"id": "T2", "note": "Flow has no login for Globex."}])
    check(len(other) == 2, "logins for two services are two asks")
    check(fc.step_groups([{"id": "T1", "note": "The page was blank."}, {"id": "T2", "note": "The page was blank."},
                          {"id": "T3", "note": "The page timed out."}]) [0]["scenarios"] == ["T1", "T2"],
          "another reason folds only on the same words")
    built = fc.step_groups([{"id": "T1", "note": "A device the slot lacks", "buildable": True},
                            {"id": "T2", "note": "Needs a security key or device"}])
    check([g["kind"] for g in built] == ["other", "device"], "what Flow can build is never a device only the person has")

    code = ["function total(orders) {", "  let sum = 0", "  for (const o of orders) {", "    if (o.archived) continue",
            "    sum += o.amount", "  }", "  return sum", "}"]
    read = lambda name: code
    first = {"review": "review-bugs", "id": "BUG-1", "file": "shop/total.js", "line": 4, "title": "Totals skip archived orders",
             "problem": "Archived orders are left out of the shop total."}
    again = dict(first, id="BUG-3", title="Shop total leaves out archived orders", problem="The total skips orders once archived.")
    apart = dict(first, id="BUG-4", line=7, title="Refunds are counted twice", problem="A refunded order adds to the total.")
    marks = [fc.mark(f, code) for f in (first, again, apart)]
    folded = fc.fold("finding", marks, {"read": read})
    check(folded == [[0, 1], [2]], "fold('finding') puts a reworded finding with the one it repeats, never one about "
                                   "something else (%r)" % folded)


def rests_on_test():
    print("== out of date only on a real change: a test rests on its code, a part on the files it names, a code "
          "reference on what stands there; a failure the person accepted stays accepted")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    changed = {"t1": ["docs/guide.md", "tests/calc.test.js"], "t2": ["shop/calc.js"]}
    ctx = {"diff": "now", "changed": lambda rev: changed.get(rev)}
    check(fc.holds("test", {"diff": "now"}, ctx) is True and fc.holds("test", {"diff": "then", "since": "t1"}, ctx) is True
          and fc.holds("test", {"diff": "then", "since": "t2"}, ctx) is False
          and fc.holds("test", {"diff": "then", "since": "gone"}, ctx) is None
          and fc.holds("test", {"diff": "then"}, ctx) is None,
          "a test's result holds on the same code, or when only docs and tests changed; app code changing, or not "
          "knowing, does not")
    part = {"diff": "then", "since": "t2", "files": ["shop/orders.js"]}
    check(fc.holds("part", part, ctx) is True and fc.holds("part", dict(part, files=["shop/calc.js"]), ctx) is False
          and fc.holds("part", dict(part, files=[]), ctx) is False and fc.holds("part", dict(part, since="t1", files=[]), ctx),
          "a part rests on the files it names; one that names none, on the app's code as a whole")
    check(fc.named_files("See `shop/calc.js:12` and db/migrations/0042_orders.sql at example.com, e.g. v1.2")
          == ["shop/calc.js", "db/migrations/0042_orders.sql"], "the files a part names, never a host or a version")
    code = ["function total(orders) {", "  let sum = 0", "  for (const o of orders) {", "    sum += o.amount", "  }",
            "  return sum", "}"]
    moved = ["// orders"] * 5 + code
    edited = [l.replace("o.amount", "o.amount - o.refund") for l in code]
    key = fc.code_ref_key("shop/total.js:4", lambda p: code)
    check(key.startswith("shop/total.js#") and fc.code_ref_key("shop/total.js:4", lambda p: moved, lambda p: code) == key
          and fc.code_ref_key("shop/total.js:9", lambda p: moved, lambda p: moved) == key
          and fc.code_ref_key("shop/total.js:4", lambda p: edited, lambda p: code) != key
          and fc.code_ref_key("shop/total.js:4", lambda p: None) is None,
          "a code reference keeps its key while its code stands, wherever the line moved, and gets another once the "
          "code there changes")
    points = [{"id": "D1", "finding": "TEST-1@aaaaaa", "decision": "drop",
               "seen": {"id": "TEST-1", "title": "T2 empty fails end to end"}},
              {"id": "D2", "finding": "TEST-2@bbbbbb", "decision": "fix",
               "seen": {"id": "TEST-2", "title": "T3 refund fails end to end"}}]
    check(fc.answer_of("test", {"id": "T2", "name": "empty"}, points, keys={"T2": "TEST-1@cccccc"}) == points[0]
          and fc.answer_of("test", {"id": "T3", "name": "refund"}, points) is None
          and fc.answer_of("test", {"id": "T2", "name": "empty"}, points[:1], keys={"T2": "TEST-1@aaaaaa"}) == points[0]
          and fc.answer_of("test", {"id": "T4", "name": "empty"}, points) is None,
          "a failure the person dropped or noted is answered under the key its finding has now or had; a fix is no "
          "acceptance, and another scenario is not answered")
    check(fc.answer_of("test", {"id": "T2", "name": "", "renumbered": True}, points) is None
          and fc.answer_of("test", {"id": "T2", "name": "empty cart", "renumbered": True}, points) is None
          and fc.answer_of("test", {"id": "T2", "name": "Empty", "renumbered": True}, points) == points[0],
          "once the id meant another scenario, a drop on it answers only the scenario it named, never one by the id alone")
    walks = [{"id": "walkthrough:DC1", "question": "Queue the export as a job, or build it in the request?",
              "chosen": "Queue the export as a job", "about": ["A1"]}]
    said = [{"id": "dec-1", "question": "Where does the export run?", "chosen": "Queue the export as a job", "about": []},
            {"id": "dec-2", "question": "Which page lists exports?", "chosen": "The members page", "about": ["A1"]}]
    m = fc.match("build_choice", said, walks)
    check(list(m["of"]) == [0] and m["of"][0]["tier"] == fc.CARRIED,
          "a chat decision that restates a walkthrough choice is that choice; another about the same row is not (%r)" % m)

    e = Env("rests")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/docs")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    open(e.repo + "/docs/guide.md", "w").write("How to average.\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("change")
    e.flow("test", env={"FAKE_T2": "fail"})

    def rows():
        d = json.loads(e.flow("status", "--json"))
        out = {x["id"]: x for x in d["test"]["scenarios"]}
        if "T1" not in out:
            raise AssertionError("no test results: %r" % d["test"])
        return out
    r = rows()
    check(r["T1"]["fresh"] is True and "older" not in r["T1"] and r["T2"]["result"] == "fail" and "accepted" not in r["T2"],
          "on the code it ran on, every result is current (%r)" % r["T1"])
    open(e.repo + "/docs/guide.md", "a").write("More.\n")
    os.makedirs(e.repo + "/tests")
    open(e.repo + "/tests/calc.test.js", "w").write("test('x', () => {})\n")
    r = rows()
    check(r["T1"]["fresh"] is True and r["T1"].get("older") is True and r["T2"]["fresh"] is True,
          "a docs edit and a new test file leave every result current, from older code (%r)" % r["T1"])
    task = e.work + "/review-feature"
    check(os.path.exists(task + "/.rests-on.json"), "what changed since is kept by the code's diff hash")
    open(e.repo + "/calc.js", "a").write("c\n")
    r = rows()
    check(r["T1"]["fresh"] is False and "older" not in r["T1"] and r["T2"]["fresh"] is False,
          "an edit of the app's code puts the results it could reach out of date (%r)" % r["T1"])
    open(task + "/discuss-notes.md", "w").write("# Notes\n\n```json\n%s\n```\n" % json.dumps({"points": points}))
    r = rows()
    check(r["T2"].get("accepted") == "drop" and "accepted" not in r["T1"],
          "a failure the person dropped reads as accepted, found by its scenario under a key from an earlier "
          "wording (%r)" % r["T2"])


def carry_decisions_test():
    print("== a decided finding a later check gives a new key stays decided while its code is unchanged; early "
          "findings need nobody; plain titles show with the review's words kept")
    e = Env("carry")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("".join("line %d\n" % n for n in range(1, 13)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-125")
    e.flow("plan", "ABC-125", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    # The confirmation writes a plain title for the reviewer's terse one.
    plain = {"BUG-1": {"title": "Shoppers see the wrong average when a list has one number"}}
    e.flow("run", env={"FAKE_AUTOFIX": "bad", "FAKE_CONFIRM_FOLD": json.dumps(plain)}, expect=1)
    folder = os.path.join(e.work, "ABC-125")
    st = json.loads(e.flow("status", "--json"))
    bug = [f for f in st["findings"]["open"] if f["id"] == "BUG-1"]
    check(bug and bug[0]["title"] == plain["BUG-1"]["title"] and bug[0].get("review_title") == "off by one",
          "the row's title is the confirmation's plain one, the review's words kept beside it (%s)" % bug[:1])
    if not bug:
        return
    key = bug[0]["key"]
    check(key in st["findings"]["blocking"] and st["findings"]["early"] is False, "a settled step's finding needs you")
    # Early: while the run is still in its reviews, a finding shows, but needs nobody and stops nothing.
    release = hold_lock(folder, "run", "run")
    state_path = os.path.join(folder, "state.json")
    saved = open(state_path).read()
    try:
        data = json.loads(saved)
        data["stages"]["review-bugs"]["status"] = "running"
        open(state_path, "w").write(json.dumps(data))
        st = json.loads(e.flow("status", "--json"))
        check(st["findings"]["early"] is True and [f for f in st["findings"]["open"] if f["key"] == key]
              and st["findings"]["blocking"] == [] and not [x for x in st["needs_you"] if x["code"] == "high_findings"],
              "while the reviews run, the finding is listed, early, counted nowhere and raises no stop")
        point = json.loads(e.flow("decide", key, "drop", "--reason", "only admins see it", "--json"))
        check(point.get("decision") == "drop" or point.get("queued"), "an early finding can still be decided")
    finally:
        open(state_path, "w").write(saved)
        release()
    mine = [p for p in notes_points(folder) if p.get("finding") == key]
    check(mine and (mine[0].get("seen") or {}).get("title") == "off by one" and (mine[0]["seen"].get("code") or {}).get("text"),
          "the decision keeps what the finding was and the code it saw (%s)" % mine[:1])
    # A later check words the same finding anew: a new key.
    report = os.path.join(folder, "review-bugs.md")
    text = open(report).read()
    open(report, "w").write(text.replace("off by one", "average off by one"))
    e.flow("findings")
    st = json.loads(e.flow("status", "--json"))
    again = [f for f in st["findings"]["open"] + st["findings"]["carried"] if f["id"] == "BUG-1"]
    check(not again and not [k for k in st["findings"]["blocking"] if k.startswith("BUG-1@")],
          "reworded, the code unchanged: a close repeat of what you dropped is never asked again, nor handed to the "
          "fix rounds (person_drops) (%s)" % again)
    chat = json.loads(e.flow("status", "--json"))
    check(not [f for f in chat["findings"]["open"] if f["id"] == "BUG-1"], "and the next read says the same")
    # The code it points at changes: it comes back open, with the earlier answer to keep.
    lines = open(e.repo + "/calc.js").read().splitlines(True)
    lines[1] = "line 2 changed\n"
    open(e.repo + "/calc.js", "w").write("".join(lines))
    st = json.loads(e.flow("status", "--json"))
    back = [f for f in st["findings"]["open"] if f["id"] == "BUG-1"]
    check(back and (back[0].get("earlier") or {}).get("key") == key and back[0]["earlier"]["unchanged"] is False
          and back[0]["earlier"]["reason"] == "only admins see it" and not st["findings"]["carried"],
          "the code there changed: open again, with what was decided before (%s)" % back[:1])
    if back:
        e.flow("decide", back[0]["key"], "drop", "--reason", back[0]["earlier"]["reason"], "--json")
        points = [p for p in notes_points(folder) if p.get("finding") in (key, back[0]["key"])]
        check(len(points) == 1 and points[0]["finding"] == back[0]["key"] and points[0].get("before") == [key]
              and points[0]["id"] == mine[0]["id"],
              "keeping that decision records it once, in the earlier one's place (%s)" % points)
    # A different finding near it, from the same review, is not taken for the decided one.
    text = open(report).read()
    blocks = text[:text.rindex("```json")]
    data = json.loads(text[text.rindex("```json") + 7:text.rindex("```")])
    data["findings"].append({"id": "BUG-2", "file": "calc.js", "line": 3, "severity": "high",
                             "title": "export leaks customer emails"})
    open(report, "w").write(blocks.replace("## Findings\n\n", "## Findings\n\n### BUG-2: export leaks customer emails\n"
                                           "- **Where:** `calc.js:3`\n- **Severity:** high\n- **Problem:** problem for "
                                           "BUG-2.\n- **Fix:** fix for BUG-2.\n\n") + "```json\n%s\n```\n" % json.dumps(data))
    st = json.loads(e.flow("status", "--json"))
    other = [f for f in st["findings"]["open"] if f["id"] == "BUG-2"]
    check(other and not other[0].get("earlier"), "a different finding nearby stays open with no earlier answer")


def same_item_test():
    print("== answered once: one model says whether an item is one the person already answered, for every kind")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    import flowrecord as fr
    # Findings: the same review, file and spot.
    code = ["function total(orders) {", "  let sum = 0", "  for (const o of orders) {", "    if (o.archived) continue",
            "    sum += o.amount", "  }", "  return sum", "}"]
    then = fc.mark({"review": "review-bugs", "id": "BUG-1", "file": "shop/total.js", "line": 4,
                    "title": "Totals skip archived orders", "problem": "Archived orders are left out of the shop total."},
                   code)
    now = lambda **kw: fc.mark(dict({"review": "review-bugs", "id": "BUG-3", "file": "shop/total.js", "line": 4,
                                     "title": "Shop total leaves out archived orders",
                                     "problem": "The total skips orders once archived."}, **kw), None)
    ctx = {"read": lambda name: code}
    p = fc.pair("finding", then, now(), ctx)
    check(p and p["tier"] == fc.CARRIED and p["by"] == "match" and p["closeness"] == "near",
          "finding: reworded, same spot, code unchanged: carried (%s)" % p)
    edited = list(code)
    edited[3] = "    if (o.archived && !o.refunded) continue"
    p = fc.pair("finding", then, now(), {"read": lambda name: edited})
    check(p and p["tier"] == fc.EARLIER and p["why"] == "changed", "finding: the code it rested on changed: earlier")
    p = fc.pair("finding", then, now(title="Shop totals drop archived rows", problem="Reports lose rows once archived."), ctx)
    check(p and p["tier"] == fc.EARLIER and p["why"] == "reworded" and fc.OFFER <= p["score"] < fc.SIMILAR_NEAR,
          "finding: close but worded further apart than a silent carry allows: offered, not carried (%s)" % p)
    check(fc.pair("finding", then, now(title="Order count includes refunds", problem="Refunds count as orders."), ctx)
          is None and fc.pair("finding", then, now(file="shop/count.js"), ctx) is None,
          "finding: another problem or another file is not the same item")
    p = fc.pair("finding", then, now(review="review-security"), ctx)
    same = fc.pair("finding", then, now(review="review-security", title=then["title"], problem=then["problem"]), ctx)
    check(p and p["tier"] == fc.EARLIER and p["closeness"] == "cross" and same and same["tier"] == fc.EARLIER
          and fc.pair("finding", then, now(review="review-security", line=30), {"read": lambda n: code + [""] * 40})
          is None, "finding: another review at the same spot is offered (tier c), never carried, even in the same "
          "words; further away it is not the same item (%s, %s)" % (p, same))
    p = fc.pair("finding", then, now(line=30), {"read": lambda name: code + [""] * 40})
    check(p and p["closeness"] == "far" and p["tier"] == fc.CARRIED,
          "finding: further along within the window, words alike and code unchanged: still carried (%s)" % p)
    # Walkthrough risks: a key, the same words, or alike words.
    rk = lambda title, key=None: {"id": key or "risk:1", "kind": "risk", "title": title, "key": key}
    ans = lambda title, subject=None: {"id": "rec:1", "kind": "risk", "title": title, "chosen": "Accept it",
                                       "subject": subject}
    p = fc.pair("risk", ans("Stricter order-id check stops the import", "risk:RK1"),
                rk("An order id the importer won't accept stops it", "risk:RK1"))
    check(p and p["tier"] == fc.CARRIED and p["by"] == "key", "risk: the same key, reworded: carried (a)")
    p = fc.pair("risk", ans("Stricter order-id check stops the import", "risk:RK1"),
                rk("Refunds over the limit email the wrong team", "risk:RK1"))
    check(p and p["tier"] == fc.EARLIER, "risk: the same key on words below KEY_FLOOR: the person confirms")
    p = fc.pair("risk", ans("Slow imports on large shops"), rk("Slow imports on large shops."))
    check(p and p["tier"] == fc.CARRIED and p["by"] == "words", "risk: no key, the same words: carried (b)")
    p = fc.pair("risk", ans("Slow imports on large shops"), rk("Slow imports on large shops at start"))
    check(p and p["tier"] == fc.EARLIER and p["score"] > 0.8,
          "risk: no key, very alike words: still only offered, since its words are what was answered (%s)" % p)
    check(fc.pair("risk", ans("Empty exports are sent"), rk("Empty exports are not sent"))["tier"] == fc.EARLIER,
          "risk: a negation is a meaning word: never the same words")
    check(fc.pair("raise", {"title": "Both exports should agree"}, {"title": "Both exports should agree"})["tier"]
          == fc.CARRIED and fc.pair("raise", {"title": "Both exports should agree"},
                                    {"title": "Should both exports agree on limits"})["tier"] == fc.EARLIER,
          "raise: the same tiers as a risk with no key")
    # Decisions: the same question in the same words is answered again; other words are a new decision (no tier c).
    d1 = {"id": "rec:1", "question": "Is an empty export sent?", "subject": "rec:1"}
    check((fc.pair("decision", d1, {"id": "rec:2", "question": "Is an empty export sent", "subject": "rec:2"}) or {})
          .get("tier") == fc.CARRIED, "decision: the same question, punctuation aside: carried")
    check(fc.pair("decision", d1, {"id": "rec:3", "question": "Is an empty export ever sent?", "subject": "rec:3"})
          is None and fc.pair("decision", {"id": "a", "question": "Why?"}, {"id": "b", "question": "Why?"}) is None,
          "decision: another wording, or a question under 8 characters, is never taken for the same one")
    # Plan review findings: by a decision's id named, else by their criteria decided since approval.
    decisions = [{"id": "rec:1", "about": ["A1"], "at": "2026-12-10T10:00:00", "chosen": "Yes"},
                 {"id": "rec:2", "about": ["A2"], "at": "2026-12-01T10:00:00", "chosen": "No"}]
    check(fc.answer_of("plan_finding", {"title": "Still lags rec:1"}, decisions)[1] == "cited"
          and fc.answer_of("plan_finding", {"title": "Lags arec:1x"}, decisions) is None
          and fc.answer_of("plan_finding", {"title": "x", "criteria": ["A1"]}, decisions,
                           since="2026-12-05T00:00:00")[1] == "criteria"
          and fc.answer_of("plan_finding", {"title": "x", "criteria": ["A1", "A2"]}, decisions,
                           since="2026-12-05T00:00:00") is None,
          "plan finding: answered by a decision it names, or one per criterion made since approval")
    # One to one, best pair first; orphans; never across kinds.
    m = fc.match("risk", [rk("Night imports of large shops time out", "risk:1"),
                          rk("Slow imports on large shops at start", "risk:2")], [ans("Slow imports on large shops")])
    check(list(m["of"]) == [1] and m["orphans"] == [], "each earlier answer goes to one item, the closest pair")
    m = fc.match("risk", [rk("Coupons applied twice")], [ans("Slow imports on large shops")])
    check(m["of"] == {} and m["orphans"] == [0], "an earlier answer nothing matches is an orphan")
    cards = [{"id": "risk:RK1", "kind": "risk", "title": "Slow imports on large shops", "key": "risk:RK1",
              "since": "2026-12-09T09:00:00"},
             {"id": "risk:RK2", "kind": "risk", "title": "Refunds email the wrong team", "key": "risk:RK2",
              "since": "2026-12-11T09:00:00"},
             {"id": "raise:1", "kind": "raise", "title": "Coupons apply twice at checkout"}]
    recorded = [{"id": "rec:1", "question": "Raise: Slow imports on large shops", "chosen": "Raise it",
                 "subject": "rec:1", "at": "2026-12-10T10:00:00"},
                {"id": "rec:2", "question": "Risk: Coupons apply twice at checkout", "chosen": "Accept it",
                 "subject": "rec:2", "at": "2026-12-10T11:00:00"}]
    st = fc.choice_standing(cards, recorded)
    check(st["cards"] == {"risk:RK1": {}, "risk:RK2": {"isNew": True}, "raise:1": {}}
          and [a["id"] for a in st["orphans"]] == ["rec:1", "rec:2"],
          "a risk's answer never goes to a point worth raising, nor the other way; a risk asked after the answers is "
          "new (%s)" % st)
    # Folding repeats within one list, by the same test.
    check(fc.fold("risk", [rk("Slow imports on large shops"), rk("Coupons apply twice"),
                           rk("Slow imports on large shops.")]) == [[0, 2], [1]],
          "fold: the same thing twice in one list is one item; alike words alone do not fold")
    # A kind is declared in a line.
    fc.register("stop_example", text=lambda x: x.get("label"), key=lambda x: x.get("code"))
    check(fc.pair("stop_example", {"code": "app_not_started", "label": "The app did not start"},
                  {"code": "app_not_started", "label": "The app didn't start"})["tier"] == fc.CARRIED,
          "a new kind works through the same tiers once registered")
    # The record lists each walkthrough choice's standing for the app.
    walk = {"sections": [
        {"id": "risk", "md": "### Needs a decision\n\n| Risk | Level |\n|---|---|\n| x | Low |\n",
         "data": {"part": "risk", "decide": [{"id": "RK1", "risk": "Slow imports on **large** shops",
                                              "since": "2026-12-09T09:00:00"}]}},
        {"id": "raise", "md": "- **Changes what people rely on:** both exports differ. Ask: agree? `a.ts:3`\n"
                              "- **The link lasts a day.** Admins may come back to a dead one.\n"}]}
    check([(c["id"], c["title"]) for c in fr.walk_choices(walk)] == [
        ("risk:RK1", "Slow imports on large shops"), ("raise:1", "Both exports differ"),
        ("raise:2", "The link lasts a day")], "the walkthrough's choices, as the app makes them, a point titled by its claim and never by what is at stake "
          "alone (%s)" % fr.walk_choices(walk))
    old = {"sections": [{"id": "risk", "md": "### Needs a decision\n\n| Risk | Level |\n|---|---|\n| x | Low |\n"}]}
    check(fr.walk_choices(old) is None and fr.choice_standing(old, []) is None,
          "a table with no keys is left to the app to match")
    st = fr.choice_standing(walk, [{"id": "rec:1", "question": "Risk: Large shops import slowly", "chosen": "Accept it",
                                    "subject": "risk:RK1", "at": "2026-12-10T10:00:00", "superseded_by": None}])
    check(st["cards"]["risk:RK1"].get("by") == "key" and st["cards"]["risk:RK1"]["carried"]["chosen"] == "Accept it",
          "a risk answered under its key carries, reworded (%s)" % st)
    choice_meaning_lib_test(fc)


def choice_meaning_lib_test(fc):
    """Answered once, by meaning (design.md "Answered once"): a walkthrough choice answered before in other words goes
    to the meaning check, and its verdict says whether the answer carries, is asked again with what changed, or belongs
    to another item."""
    import flowmeaning as fm
    at = "2026-12-10T10:00:00"
    risk = lambda i, title, detail=None: {"id": "risk:RK%d" % i, "kind": "risk", "key": "risk:RK%d" % i,  # noqa: E731
                                          "title": title, "detail": detail, "since": "2026-12-11T09:00:00"}
    said = lambda i, title, quote=None: {"id": "rec:%d" % i, "question": "Risk: " + title, "chosen": "Accept it",  # noqa: E731
                                         "subject": "rec:%d" % i, "at": at, "from": {"quote": quote}}
    cards = [risk(4, "Big imports of a shop slow down its other jobs", "Other jobs wait until it is done.")]
    answers = [said(1, "Big imports slow down a shop's other jobs", "Other jobs wait.")]
    st = fc.choice_standing(cards, answers)
    ask = st["cards"]["risk:RK4"].get("meaning")
    check(st["cards"]["risk:RK4"].get("earlier", {}).get("id") == "rec:1" and ask and ask["kind"] == "choice"
          and ask["was"] == {"words": "Big imports slow down a shop's other jobs", "answer": "Accept it",
                             "why": "Other jobs wait."}
          and ask["now"] == {"words": "Big imports of a shop slow down its other jobs",
                             "why": "Other jobs wait until it is done."}
          and ask["key"] == fm.pair_key(ask["was"], ask["now"]) and fc.meaning_asks(st) == [ask],
          "a choice answered in other words waits on the meaning check, with the answer and the words then and now (%s)"
          % st)
    verdict = lambda v: fc.choice_standing(cards, answers, {ask["key"]: dict(v, at=1)})["cards"]["risk:RK4"]  # noqa: E731
    check(verdict({"same": True}) == {"carried": fc.choice_answers(answers)[0], "by": "meaning"},
          "the same meaning: the earlier answer carries, silently")
    check(verdict({"same": False, "change": "Now also slows the checkout"}) == {
        "earlier": fc.choice_answers(answers)[0], "change": "Now also slows the checkout"},
        "a changed meaning: asked again, with what changed")
    failed = {ask["key"]: {"failed": True, "at": __import__("time").time()}}
    check(fc.choice_standing(cards, answers, failed)["cards"]["risk:RK4"] == {"earlier": fc.choice_answers(answers)[0]},
          "a check that failed lately: asked again as before, the earlier answer beside it")
    other = fc.choice_standing(cards, answers, {ask["key"]: {"same": False, "other": True, "at": 1}})
    check(other["cards"]["risk:RK4"] == {"isNew": True} and [a["id"] for a in other["orphans"]] == ["rec:1"],
          "another item: no pair, the choice is new and the answer an orphan (%s)" % other)
    # Ruled out, a pair gives way to the next best one: the answer goes to the choice it is about.
    two = cards + [risk(5, "Big imports slow down the shop's other jobs at night")]
    first = fc.choice_standing(two, answers)
    k4 = first["cards"]["risk:RK4"].get("meaning", {}).get("key")
    k5 = fc.meaning_ask(fc.choice_answers(answers)[0], two[1])["key"]
    then = fc.choice_standing(two, answers, {k4: {"same": False, "other": True, "at": 1}, k5: {"same": True, "at": 1}})
    check(k4 and "earlier" in first["cards"]["risk:RK4"] and first["cards"]["risk:RK5"] == {"isNew": True}
          and then["cards"]["risk:RK5"].get("by") == "meaning" and then["cards"]["risk:RK4"] == {"isNew": True}
          and then["orphans"] == [],
          "a pair the check rules out gives the answer to the next best choice (%s / %s)" % (first, then))
    # Carried by key or by the same words, nothing is asked.
    keyed = fc.choice_standing([risk(1, "Big imports slow down a shop's other jobs")], answers)
    check(fc.meaning_asks(keyed) == [] and keyed["cards"]["risk:RK1"].get("by") == "words",
          "an answer that carries by the same words asks no check")


def flow_module(name):
    """bin/flow loaded as a module, to call its functions on a stand-in task."""
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader(name, FLOW)
    flow = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
    loader.exec_module(flow)
    return flow


def stand_in_task(name, kind="build", files=None):
    """A stand-in task for calling bin/flow's functions: a task folder and a worktree holding `files`."""
    from pathlib import Path
    folder = os.path.join(TMP, name)
    tree = os.path.join(folder, "tree")
    os.makedirs(tree)
    for path, text in (files or {}).items():
        os.makedirs(os.path.dirname(os.path.join(tree, path)), exist_ok=True)
        open(os.path.join(tree, path), "w").write(text)

    class T:
        dir = Path(folder)
        worktree = Path(tree)
        state = {"stages": {}}

        def p(self, n):
            return self.dir / n

        def sibling(self, kind):
            """No task of another kind on this branch (an address task, a review)."""
            return type("NoTask", (), {"state": None})()
    T.kind = kind
    return T()


SHOP_TOTAL = "".join(l + "\n" for l in [
    "function total(orders) {", "  let sum = 0", "  for (const o of orders) {", "    if (o.archived) continue",
    "    sum += o.amount", "  }", "  return sum", "}", "", "function count(orders) {", "  return orders.length", "}"])


def engine_review_test():
    print("== answered once, nothing raw, one open list: the engine review's fifteen cases (keys, folds, gates, counts)")
    from pathlib import Path
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    import flowrecord as fr
    notes = lambda t, pts: open(t.p("discuss-notes.md"), "w").write(  # noqa: E731
        "# Notes\n\n```json\n%s\n```\n" % json.dumps({"points": pts}))

    # 1. A point worth raising is answered under its key, and known by it however a later pass words it.
    t = stand_in_task("review-raise-key")
    d = fr.add_decision(t.dir, {"question": "Raise: Coupons apply twice at checkout", "chosen": "Raise it",
                                "options": ["Raise it", "Drop it"], "subject": "raise:RP1"})
    check(d.get("subject") == "raise:RP1", "1. a point worth raising's answer is recorded under its key (%s)" % d)
    try:
        fr.add_decision(t.dir, {"question": "Raise: x", "chosen": "Raise it", "subject": "raise:2"})
        bad = False
    except fr.RecordError:
        bad = True
    check(bad, "1. a place (raise:2) is no key: refused")
    got = fc.choice_standing([{"id": "raise:RP1", "kind": "raise", "key": "raise:RP1",
                               "title": "At checkout a coupon applies twice"}],
                             fr.own(t.dir)["decisions"])["cards"]["raise:RP1"]
    check(got.get("by") == "key" and (got.get("carried") or {}).get("id") == d["id"],
          "1. a reworded point carries its answer by its key (%s)" % got)

    # 2. Two changes decided after the build share one question: each stays its own, so each keeps its fix.
    q = "What should it do differently?"
    ab = lambda i, chosen: {"id": "rec:%d" % i, "question": q, "chosen": chosen, "source": "recorded",  # noqa: E731
                            "after_build": "asked", "at": "2026-12-1%dT10:00:00" % i, "superseded_by": None,
                            "supersedes": None}
    import flowattention as fa
    ds = [ab(1, "Exports list archived members too"), ab(2, "Exports are kept for 30 days")]
    fa.answered_again(ds, {x["id"]: x for x in ds})
    check(not ds[0]["superseded_by"] and not ds[1]["supersedes"],
          "2. a second change after the build never supersedes the first on the shared question (%s)" % ds)
    ds = [ab(1, "Exports list archived members too"), ab(2, "Exports list archived members too")]
    fa.answered_again(ds, {x["id"]: x for x in ds})
    check(ds[0]["superseded_by"] == "rec:2", "2. the same change said again is one (%s)" % ds[0])

    # 3. A plan review finding goes under an open question only when it asks the same: never on alike words.
    qs = [{"id": "Q1", "question": "Keep exported files for 30 days or 90 days?"}]
    weak = {"id": "PR-1", "title": "Exported files are never removed", "severity": "high"}
    other = {"id": "PR-3", "title": "Exported files are kept for 90 days only", "severity": "high"}
    same = {"id": "PR-2", "title": "How long are exported files kept, 30 days or 90 days?", "severity": "high"}
    p = fc.pair("question", qs[0], dict(weak, question=None))
    got = fc.plan_findings_standing([weak, other, same], [], qs)
    check(p and p["tier"] == fc.EARLIER and "PR-1" not in got["asks"] and "PR-3" not in got["asks"]
          and got["asks"].get("PR-2") == "Q1",
          "3. a serious finding merely alike an open question (or saying another number) stays asked on its own; one "
          "asking the same in other words goes under it (%s, %s)" % (p and p["tier"], got["asks"]))

    # 4. A finding's answer never answers a plan question, nor is it written into plan.md.
    flow = flow_module("flow_engine_review_test")
    qtext = "Keep exported files for 30 days?"
    answers = [{"kind": "finding", "id": "BUG-1@a1b2c3", "question": qtext, "answer": "Drop it", "how": "decided"},
               {"kind": "conflict", "id": "rec:1|rec:2", "question": qtext, "answer": "keep both", "how": "decided"}]
    got = fc.question_answer({"id": "Q1", "question": qtext}, answers)
    check(got and got[1] == fc.EARLIER, "4. a finding's Drop it is offered beside the question at most (%s)" % (got,))
    flow.card_answers = lambda t: answers
    view = flow.questions_answered(t, [{"id": "Q1", "question": qtext, "answer": None, "about": []}])
    check(view[0]["answer"] is None and not view[0].get("answered_by") and view[0].get("earlier"),
          "4. so the question stays open, never filled in (%s)" % view[0])
    got = fc.question_answer({"id": "Q1", "question": qtext}, [dict(answers[0], kind="decision", answer="30 days")])
    check(got and got[1] == fc.CARRIED, "4. a decision in the same words still answers it")

    # 5. Folding across sources: only checked repeats raise the severity, and a checked one leads.
    t = stand_in_task("review-fold-verified", files={"shop/total.js": SHOP_TOTAL})
    f = lambda i, **kw: dict({"id": "BUG-%d" % i, "key": "BUG-%d@%06d" % (i, i), "review": "review-bugs",  # noqa: E731
                              "file": "shop/total.js", "line": 4, "title": "Totals skip archived orders",
                              "problem": "Archived orders are left out of the shop total.", "found_in": "current"},
                             **kw)
    out = flow.fold_sources(t, [f(1, severity="medium", confirmation_verdict="valid"),
                                f(2, severity="high", confirmation_verdict="unconfirmed")], {})
    check(len(out) == 1 and out[0]["key"] == "BUG-1@000001" and out[0]["severity"] == "medium",
          "5a. an unchecked high repeat never makes a confirmed medium high (%s)"
          % [(x["key"], x["severity"]) for x in out])
    out = flow.fold_sources(t, [f(1, severity="medium", confirmation_verdict="unconfirmed"),
                                f(2, severity="high", confirmation_verdict="valid")], {})
    check(len(out) == 1 and out[0]["key"] == "BUG-2@000002" and out[0]["severity"] == "high"
          and flow.holds_pr(out[0]), "5b. a confirmed high repeat leads, so an unchecked lead never hides it (%s)"
          % [(x["key"], x["severity"], x.get("confirmation_verdict")) for x in out])

    # 6. Dropping a finding leaves the confirmation's candidates (and so its key) as they were.
    t = stand_in_task("review-drop-key", files={"shop/total.js": SHOP_TOTAL})
    t.state = {"stages": {}}
    open(t.p("review-bugs.md"), "w").write("# Bugs\n\n```json\n%s\n```\n" % json.dumps({"findings": [
        {"id": "BUG-1", "severity": "medium", "file": "shop/total.js", "line": 4,
         "title": "Totals skip archived orders"}]}))
    flow = flow_module("flow_engine_review_test6")
    flow.report_stages = lambda t: ["review-bugs"]
    flow.on_current_code = lambda t, n: True
    flow.loop_ledger = lambda t: []
    before = flow.collect_candidates(t)
    cand = before[0]
    notes(t, [{"id": "D1", "finding": "BUG-9@abcdef", "decision": "drop",
               "seen": fc.mark(dict(cand, id="BUG-9"), SHOP_TOTAL.splitlines())}])
    check(flow.collect_candidates(t) == before and not flow.person_drops(t, before),
          "6. a drop changes neither the candidates the confirmation is keyed on, nor misses its repeat after it")
    flow.confirmation_cache = lambda t, c: t.p("finding-confirmations") / "none.md"
    flow.review_findings = lambda t, x: x
    flow.with_same_as = lambda t, x: x
    check(flow.cached_findings(t) == [], "6. the repeat of what was dropped is still not shown")

    # 7 and 12. What holds the PR is the open list's: never a finding whose fix waits, on it or on a repeat under it.
    t = stand_in_task("review-blocking", files={"shop/total.js": SHOP_TOTAL})
    t.state = {"stages": {}}
    flow = flow_module("flow_engine_review_test7")
    flow.built_once = lambda t: True
    flow.decision_queue = lambda t: []
    hi = lambda i, **kw: dict(f(i, severity="high", confirmation_verdict="valid"), **kw)  # noqa: E731
    lead = hi(1, merged=[{"id": "SEC-3", "key": "SEC-3@0000aa", "review": "review-security"}])
    found = [lead, hi(2)]
    flow.open_findings = lambda t, include_decided=False: found
    notes(t, [{"id": "D1", "finding": "SEC-3@0000aa", "decision": "change", "status": "pending"}])
    got = [x["key"] for x in flow.blocking_findings(t)]
    check(got == ["BUG-2@000002"], "7/12. a fix decided on a repeat settles its lead; only the undecided one holds "
                                   "the PR (%s)" % got)
    view = flow.open_items(t, {"findings": found, "early": False, "queued": {"SEC-3@0000aa"}}, kinds=("finding",))
    check([i["key"] for i in view["items"]] == ["BUG-2@000002"], "12. so does a decision queued on the repeat")
    check(not flow.fixes_due(t), "7. the fixes wait while a serious one is undecided")
    found[:] = [lead]
    check(flow.fixes_due(t) and flow.fixes_due(t, [lead]), "7/12. and start once it is decided, the lead counted by "
                                                           "its repeat's fix")

    # 8. An accepted failing test stays settled when its TEST-n key moved.
    t = stand_in_task("review-kept-test")
    t.state = {"stages": {}}
    flow = flow_module("flow_engine_review_test8")
    now_ = {"id": "TEST-2", "scenario": "T3", "scenario_name": "Total of a shop with archived orders",
            "review": "test", "severity": "high", "title": "T3 Total of a shop with archived orders fails end to end",
            "confirmation_verdict": "observed"}
    for name, value in (("autofix_settled", lambda t: set()), ("own_review_task", lambda t: None),
                        ("cached_findings", lambda task: [now_]), ("stale_findings", lambda task: []),
                        ("loop_deferred", lambda t: []), ("merge_findings", lambda t: []),
                        ("fresh", lambda t, n: False), ("scenario_findings", lambda t: [now_])):
        setattr(flow, name, value)
    notes(t, [{"id": "D1", "finding": "TEST-1@aaaaaa", "decision": "drop", "note": "known",
               "seen": {"id": "TEST-1", "review": "test", "title": now_["title"]}}])
    check(flow.open_findings(t) == [] and "T3" in flow.kept_failures(t),
          "8. a test failure accepted under its old key is settled, as kept_failures says (%s)"
          % [x["key"] for x in flow.open_findings(t)])
    m = fc.match_findings([dict(now_, key="TEST-2@bbbbbb")],
                          [{"key": "TEST-1@aaaaaa", "mark": {"review": "test", "id": "TEST-1", "title": now_["title"]}}],
                          lambda name: None, untouched=lambda f, e: False)
    check((m.get("TEST-2@bbbbbb") or {}).get("tier") == fc.CARRIED,
          "8. a decided finding about no file carries on its words: nothing it rested on changed (%s)" % m)

    # 9. A status read never writes earlier-decisions.md, and reads what it hashes once.
    t = stand_in_task("review-earlier-once")
    t.state = {"stages": {}}
    t.diff_hash = lambda: "d1"
    t.reviews_hash = lambda: "r1"
    os.makedirs(t.p("finding-confirmations"))
    flow = flow_module("flow_engine_review_test9")
    flow.build_plan = lambda t: None
    calls = []
    flow.earlier_decisions_text = lambda t, c=None: calls.append(1) or "# Decisions\n\n- BUG-1: drop\n"
    flow.confirmation_cache(t, [{"id": "BUG-1"}])
    check(not calls and not t.p("earlier-decisions.md").exists(),
          "9. on the person's own change it is not even read, nor written (%d reads)" % len(calls))
    t.kind = "fixes"
    flow.confirmation_cache(t, [{"id": "BUG-1"}])
    check(len(calls) == 1 and not t.p("earlier-decisions.md").exists(),
          "9. elsewhere it is read once for every name tried, and never written (%d reads)" % len(calls))

    # 10. A choice recorded against the walkthrough's (same question, the other answer) stays two decisions: the
    # walkthrough says how the code goes, so the person's answer leads and the change not following it is one conflict.
    walk = {"id": "walkthrough:C1", "source": "walkthrough", "question": "Where do exports run?",
            "chosen": "In a background job", "about": []}
    said = {"id": "rec:1", "source": "recorded", "question": "Where do exports run?",
            "chosen": "In the request, not a background job", "about": []}
    import flowattention as fa
    one = lambda d: dict(d, role="choice", who="claude" if d["source"] == "walkthrough" else "user",  # noqa: E731
                         superseded_by=None, supersedes=None, conflicts=[], conflict_details=[], at=None)
    out = fa.fold_same([one(walk), one(said)], {})
    check(len(out) == 2 and not any(d["superseded_by"] or d.get("also") for d in out)
          and out[1]["conflicts"] == ["walkthrough:C1"] and not out[0]["conflicts"],
          "10. the opposite answer to the walkthrough's question is not folded into it: the person's answer leads, "
          "with the walkthrough's row as its one conflict (%s)" % out)
    for d in out:
        d["status"] = "current"
    groups = fr.conflict_groups(out)
    check(len(groups) == 1 and groups[0][0]["decision"] == "rec:1" and groups[0][0]["with"] == "walkthrough:C1",
          "10. the conflict stands, once, on the person's answer (%s)" % groups)
    # Set apart by its words before any other fold: the pass's own `decision` on the pair never folds it either.
    given = fa.pair_input(dict(one(walk), about=["A1"]), dict(one(said), about=["A1"]), {})
    out = fa.fold_same([dict(one(walk), about=["A1"]), dict(one(said), about=["A1"])], {},
                       {fa.input_key(given): {"same": "decision", "why": ""}})
    check(len(out) == 2 and not any(d.get("also") for d in out) and out[1]["conflicts"] == ["walkthrough:C1"],
          "10. a pair that disagrees is never one decision, whatever else would fold it (%s)"
          % [(d["id"], d.get("also"), d["conflicts"]) for d in out])
    out = fa.fold_same([one(walk), one(dict(said, chosen="In a background job"))], {})
    check(len(out) == 1 and out[0]["id"] == "rec:1" and out[0]["also"][0]["id"] == "walkthrough:C1",
          "10. the same answer is (%s)" % [x["id"] for x in out])

    # 11. The same review's rewording carries before another review's identical words take the earlier answer.
    lines = SHOP_TOTAL.splitlines()
    decided = {"key": "BUG-1@aaaaaa", "mark": fc.mark(f(1), lines)}
    cross = dict(f(5, review="review-security", id="SEC-5"), key="SEC-5@000005")
    reworded = dict(f(4, title="Shop total leaves out archived orders",
                      problem="The total skips orders once archived."), key="BUG-4@000004")
    m = fc.match_findings([cross, reworded], [decided], lambda name: lines)
    check((m.get("BUG-4@000004") or {}).get("tier") == fc.CARRIED and "SEC-5@000005" not in m,
          "11. the rewording at the same review carries; the other review's same words do not take it (%s)"
          % {k: v["tier"] for k, v in m.items()})

    # 13. Tests blocked by one thing are one step to take: one item, its tests listed.
    t = stand_in_task("review-steps")
    t.state = {"stages": {}}
    flow = flow_module("flow_engine_review_test13")
    flow.built_once = lambda t: True
    waiting = [{"id": "T7", "name": "Sign in to the shop", "result": "needs-you",
                "note": "Needs a login for the Acme sandbox"},
               {"id": "T8", "name": "Pay with a saved card", "result": "needs-you",
                "note": "Needs a login for the Acme sandbox"}]
    view = flow.open_items(t, {"waiting": waiting, "points": []}, kinds=("step",))
    check(len(view["items"]) == 1 and view["items"][0].get("scenarios") == ["T7", "T8"]
          and view["counts"]["tabs"]["evidence"] == 1,
          "13. the Evidence count asks once per blocker, as Your step does (%s)" % view["items"])

    # 14. Two different conflicts of one decision stay two, keyed by their pair.
    two = [{"decision": "rec:1", "with": "rec:2", "why": "Exports kept 30 days against exports kept 90 days"},
           {"decision": "rec:1", "with": "rec:3", "why": "Exports kept 30 days against exports kept forever"}]
    check(fc.similarity(two[0]["why"], two[1]["why"]) >= fc.SIMILAR_NEAR and len(fc.conflict_groups(two)) == 2,
          "14. alike words with one side in common are two conflicts")
    check(len(fc.conflict_groups([two[0], dict(two[1], why=two[0]["why"])])) == 1, "14. the same words fold")
    flow = flow_module("flow_engine_review_test14")
    out = {"open": {"items": []}, "record": {}, "needs_you": [{"code": "decision_conflict", "items": [
        {"key": "rec:1", "with": "rec:2", "label": "a"}, {"key": "rec:1", "with": "rec:3", "label": "b"}]}]}
    flow.open_from_record(stand_in_task("review-conflict-keys"), out)
    keys = [i["key"] for i in out["open"]["items"]]
    check(keys == ["rec:1|rec:2", "rec:1|rec:3"], "14. their items' keys are their pairs (%s)" % keys)

    # 15. Several points on one old key: the newest stands.
    t = stand_in_task("review-earlier-newest")
    seen = {"review": "review-bugs", "id": "BUG-1", "title": "Totals skip archived orders"}
    got = flow.earlier_decided(t, [{"id": "D1", "finding": "BUG-1@aaaaaa", "decision": "drop", "seen": seen},
                                   {"id": "D2", "finding": "BUG-1@aaaaaa", "decision": "note", "seen": seen}], set())
    check([g["point"]["id"] for g in got] == ["D2"], "15. the last decision on an old key is the one carried (%s)"
          % [g["point"]["id"] for g in got])


def fold_sources_test():
    print("== answered once: one fold over every source the Decisions tab shows, and the walkthrough's choices "
          "placed under the finding they restate")
    flow = flow_module("flow_fold_sources_test")
    t = stand_in_task("fold-sources", files={"shop/total.js": SHOP_TOTAL})
    f = lambda **kw: dict({"id": "BUG-1", "review": "review-bugs", "severity": "medium", "file": "shop/total.js",
                           "line": 4, "title": "Totals skip archived orders",
                           "problem": "Archived orders are left out of the shop total.",
                           "confirmation_verdict": "valid"}, **kw)
    cur = dict(f(), key="BUG-1@aaaaaa", found_in="current")
    stale = dict(f(id="BUG-4", title="Shop total leaves out archived orders",
                   problem="The total skips orders once archived."), key="BUG-4@bbbbbb", found_in="stale", stale=True)
    own = dict(f(title="Totals skip archived orders"), key="review:BUG-1@cccccc", found_in="own_review")
    other = dict(f(id="BUG-2", line=11, title="Order count includes refunded orders",
                   problem="Refunds still count as orders."), key="BUG-2@dddddd", found_in="current")
    sec = dict(f(id="SEC-1", review="review-security", line=5, title="Totals skip archived orders"), key="SEC-1@eeeeee",
               found_in="current")
    test = {"id": "TEST-1", "scenario": "T3", "scenario_name": "Total of a shop with archived orders",
            "review": "test", "severity": "high", "file": "shop/total.js", "line": 4, "key": "TEST-1@ffffff",
            "title": "T3 Total of a shop with archived orders fails end to end", "found_in": "test",
            "confirmation_verdict": "observed"}
    repeats = {"BUG-1@aaaaaa": set()}
    out = flow.fold_sources(t, [cur, other, sec, stale, own, test], repeats)
    keys = [x["key"] for x in out]
    lead = next(x for x in out if x["key"] == "BUG-1@aaaaaa")
    check(keys == ["BUG-1@aaaaaa", "BUG-2@dddddd", "SEC-1@eeeeee"],
          "the stale report, the branch's own review and the failing test fold under the current finding; another "
          "problem and another review's finding stay rows of their own (%s)" % keys)
    check(sorted(a["found_in"] for a in lead.get("also") or []) == ["own_review", "stale", "test"]
          and lead["severity"] == "high" and [s["id"] for s in lead.get("scenarios") or []] == ["T3"],
          "the lead says where else it was found, takes the worst severity, and lists its failing test (%s)" % lead)
    check(repeats["BUG-1@aaaaaa"] >= {"BUG-4@bbbbbb", "review:BUG-1@cccccc", "TEST-1@ffffff"},
          "a decision on any of them settles the lead (%s)" % repeats)
    shown = flow.compact_finding(lead)
    check([a["found_in"] for a in shown.get("also") or []] and shown.get("scenarios"),
          "the status sends the lead's other sources and its test (%s)" % shown.get("also"))
    merged = flow.compact_finding(dict(other, merged=[{"id": "IMP-2", "key": "IMP-2@a1a1a1", "review": "review-impact",
                                                        "title": "Counts refunds"}]))
    check(merged.get("also") == [{"found_in": "current", "review": "review-impact", "key": "IMP-2@a1a1a1",
                                  "title": "Counts refunds"}],
          "a repeat the confirmation merged is an other source too (%s)" % merged.get("also"))
    code_changed = dict(stale, line=4)
    t2 = stand_in_task("fold-sources-moved", files={"shop/total.js": SHOP_TOTAL})
    out = flow.fold_sources(t2, [cur, dict(code_changed, title="Order totals never include refunds",
                                           problem="Refunded orders are added to totals.")], {})
    check(len(out) == 2, "a finding in other words about something else at the same spot is not folded (%s)"
          % [x["key"] for x in out])
    # The walkthrough's choices: a risk in the finding's words, a point at its code, a point restating a risk.
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    cards = [{"id": "risk:RK1", "kind": "risk", "title": "Archived orders are left out of the shop total",
              "detail": "Shops with archived orders show a lower total."},
             {"id": "risk:RK2", "kind": "risk", "title": "Slow imports on large shops lock the order table",
              "detail": "The import holds a lock."},
             {"id": "raise:RP1", "kind": "raise", "title": "Totals and the dashboard disagree", "ref": "shop/total.js:5"},
             {"id": "raise:RP2", "kind": "raise", "title": "Slow imports on large shops lock the order table",
              "detail": "The import holds a lock while it runs."},
             {"id": "raise:RP3", "kind": "raise", "title": "Coupons apply twice at checkout"}]
    import flowattention as fa
    asks = {}
    under = fa.place_choices(cards, [cur, other], {}, asks)
    check(under == {"risk:RK1": {"finding": "BUG-1@aaaaaa"}, "raise:RP1": {"finding": "BUG-1@aaaaaa"},
                    "raise:RP2": {"choice": "risk:RK2"}},
          "a point at a finding's code goes under it; a point restating a risk goes with the risk; a risk in a "
          "finding's words goes under it at once, never asked twice while the same-decisions pass runs (%s)" % under)
    asked = [a["given"]["id"] for a in asks.get("same_decisions") or []]
    check(asked == ["risk:RK1|BUG-1@aaaaaa"], "the pass is asked only about the risk alike in words (%s)" % asked)
    said = {fa.input_key(asks["same_decisions"][0]["given"]): {"same": "decision", "why": ""}}
    check(fa.place_choices(cards, [cur, other], said)["risk:RK1"] == {"finding": "BUG-1@aaaaaa"},
          "once the pass says it is the finding, it stays under it")
    for answer in ("different", "disagree"):
        said = {fa.input_key(asks["same_decisions"][0]["given"]): {"same": answer, "why": ""}}
        check("risk:RK1" not in fa.place_choices(cards, [cur, other], said),
              "a risk the pass says is something else (%s) comes back out on its own, however alike its words"
              % answer)
    # Words only well past an offer, and to one finding alone: a risk that shares a few words, or reads as much like
    # two findings, waits for the pass on its own.
    loose = [{"id": "risk:RK5", "kind": "risk", "title": "Totals for large shops are slow to load"}]
    asks = {}
    check(fa.place_choices(loose, [cur, other], {}, asks) == {} and len(asks.get("same_decisions") or []) == 1,
          "a risk that only shares a few words with a finding stays its own, and is asked of the pass (%s)"
          % [a["given"]["id"] for a in asks.get("same_decisions") or []])
    twin = dict(cur, key="BUG-9@999999", file="shop/other.js")
    check("risk:RK1" not in fa.place_choices(cards, [cur, twin], {}),
          "a risk that reads as much like two findings goes under neither by its words")
    check(fc.answer_of("risk", {"title": "Archived orders and the total", "ref": None}, [cur, dict(cur, key="X@1")])
          is None, "words alone place it under no finding")


def open_parity_test():
    print("== one list of what needs you: the status's open list, its stops, the chat's count and the approve and finish "
          "gates agree on the same items and numbers")
    import contextlib
    import io
    flow = flow_module("flow_open_parity_test")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    import flowrecord as fr
    t = stand_in_task("open-parity", files={"shop/total.js": SHOP_TOTAL})
    t.state = {"stages": {}, "ticket": "ABC-123"}
    t.branch = "ABC-123"
    notes = lambda pts: open(t.p("discuss-notes.md"), "w").write(  # noqa: E731
        "# Notes\n\n```json\n%s\n```\n" % json.dumps({"points": pts}))
    # Two failing tests: T3 at the archived-orders line (it shows that finding's problem), T5 elsewhere.
    open(t.p("test-report.md"), "w").write("# Test report\n\n```json\n%s\n```\n" % json.dumps({"scenarios": [
        {"id": "T3", "name": "Total of a shop with archived orders", "result": "fail", "file": "shop/total.js", "line": 4},
        {"id": "T5", "name": "Refunds leave the total", "result": "fail", "file": "shop/refund.js", "line": 2},
        {"id": "T1", "name": "Total of an empty shop", "result": "pass"}]}))
    tests = [dict(f, key=flow.finding_key(f), found_in="test") for f in flow.scenario_findings(t)]
    t3 = next(f for f in tests if f["scenario"] == "T3")
    t5 = next(f for f in tests if f["scenario"] == "T5")
    base = {"review": "review-bugs", "file": "shop/total.js", "line": 4, "confirmation_verdict": "valid"}
    # Findings from three sources, one restated by an older report and the branch's own review in other words.
    cur = dict(base, id="BUG-1", key="BUG-1@aaaaaa", severity="high", found_in="current",
               title="Totals skip archived orders", problem="Archived orders are left out of the shop total.")
    stale = dict(cur, id="BUG-4", key="BUG-4@bbbbbb", found_in="stale", stale=True,
                 title="Shop total leaves out archived orders", problem="The total skips orders once archived.")
    own = dict(cur, key="review:BUG-1@cccccc", found_in="own_review")
    other = dict(base, id="IMP-2", key="IMP-2@dddddd", severity="medium", line=11, found_in="current",
                 title="Order count includes refunded orders", problem="Refunds still count as orders.")
    merge = {"id": "MRG-1", "key": "merge:MRG@eeeeee", "review": "review-merge@a1b2c3", "severity": "high",
             "verified": "unchecked", "file": "shop/export.js", "line": 3, "found_in": "merge",
             "title": "The export writes a column the merge renamed"}
    sec = dict(base, id="SEC-1", key="SEC-1@ffffff", review="review-security", severity="high", file="shop/coupon.js",
               line=3, found_in="current", title="Coupons apply twice at checkout")
    points = [{"id": "D1", "finding": t5["key"], "decision": "drop", "note": "refunds are another change"},
              {"id": "D2", "finding": sec["key"], "decision": "change", "status": "pending", "note": "apply once"},
              # Decided after the build: a change in what it does, made as a fix.
              {"id": "D3", "decision": "change", "status": "pending", "change_of": "dec:7",
               "summary": "Exports list archived members too"}]
    notes(points)

    def findings_now(_t=None):
        pts = flow.discuss_points(t)
        repeats = {}
        folded = flow.fold_sources(t, [cur, other, sec, stale, own, merge] + tests, repeats)
        decided = {p["finding"] for p in pts if p.get("finding") and not flow.pending_change(p)}
        return folded, (lambda f: f["key"] in decided or bool(repeats.get(f["key"], set()) & decided))
    plan = {"exists": True, "valid": True, "approved": True, "unanswered": [],
            "open_decisions": [{"id": "Q1", "question": "Round totals half up?", "answer": "Yes",
                                "answered_by": {"id": "D9", "kind": "decision"}}],
            "review": {"verdict": "approve", "findings": [], "needed": []}}
    step = [{"id": "T7", "name": "Sign in with the emailed code", "result": "needs-you"}]
    early = [False]
    flow.all_findings = findings_now
    flow.built_once = lambda t: True
    flow.task_locks = lambda t: []
    flow.findings_early = lambda t, locks: early[0]
    flow.plan_view = lambda t: plan
    flow.waiting_on_you = lambda t: step
    for name in ("plan_changed_stop", "change_of_direction_stop", "no_stack_now", "app_not_started_now",
                 "added_failed_stop", "merges_unchecked_stop", "base_update_stop"):
        setattr(flow, name, lambda *a, **k: None)
    flow.fresh = lambda t, name: False

    def status_like():
        """What status_snapshot does: the open list from what the read has, then the stops from it."""
        every, settled = flow.all_findings(t)
        found = [f for f in every if not settled(f)]
        view = flow.open_items(t, {"findings": found, "early": early[0], "queued": set(),
                                   "points": flow.discuss_points(t), "plan": plan})
        stops = flow.needs_you_view(t, plan, {}, found, [], view)
        return view, stops, found

    def refusal(fn, *a):
        out = io.StringIO()
        try:
            with contextlib.redirect_stdout(out):
                fn(*a)
        except flow.FlowError as e:
            return str(e), out.getvalue()
        return None, out.getvalue()
    keys = lambda view, kind, **kw: sorted(i["key"] for i in view["items"] if i["kind"] == kind  # noqa: E731
                                           and all(i.get(k) == v for k, v in kw.items()))
    stop = lambda stops, code: next((s for s in stops if s["code"] == code), None)  # noqa: E731

    view, stops, found = status_like()
    check(flow.open_items(t)["items"] == view["items"],
          "read on its own (a gate, a chat) the open list is the one the status builds from what it has")
    check(keys(view, "finding") == ["BUG-1@aaaaaa", "IMP-2@dddddd", "merge:MRG@eeeeee"],
          "the findings are listed once: the restated ones, the failing test that shows one and the accepted failure "
          "fold or settle, and the fix decided is not a finding to decide (%s)" % keys(view, "finding"))
    check(keys(view, "finding", needs=True) == ["BUG-1@aaaaaa"],
          "only the serious finding checked against the code needs the person; the unchecked merge finding and the "
          "medium one are to look at (%s)" % keys(view, "finding", needs=True))
    check(keys(view, "fix") == sorted(["SEC-1@ffffff", "D3"]) and all(
        not i["needs"] and i["blocks"] == ["finish", "pr"] for i in view["items"] if i["kind"] == "fix"),
          "the fix decided and the change decided after the build wait to be made, holding finishing (%s)"
          % keys(view, "fix"))
    check(keys(view, "question") == [] and keys(view, "step") == ["T7"],
          "the answered plan question asks nothing; the test waiting on a step does, on Evidence")
    check(view["counts"]["tabs"] == {"decisions": 1, "evidence": 1} and view["counts"]["look"] == 2
          and view["counts"]["blocks"] == {"approve": 0, "finish": 3, "pr": 3}, "its counts (%s)" % view["counts"])
    # The stops list exactly its items.
    high = stop(stops, "high_findings")
    check(high and high["keys"] == keys(view, "finding", needs=True)
          and sorted(i["key"] for i in stop(stops, "fixes_pending")["items"]) == keys(view, "fix")
          and stop(stops, "test_needs_you")["scenarios"] == ["T7"] and not stop(stops, "open_decisions"),
          "needs_you's stops name the same items (%s)" % [(s["code"], s.get("keys") or s.get("detail")) for s in stops])
    # The chat's count line: the same findings, the same serious one.
    told = flow.decidable_findings(t)
    line = flow.findings_count_line(t, told)
    check(sorted(f["key"] for f in told) == keys(view, "finding")
          and "Findings open for the user to decide: 3 (1 high, which hold up the pull request; the other 2 to look "
              "at)" in line, "the chat is told the same three and the one serious (%s)" % line[:200])
    # The finish and PR gates: the serious finding first, then the fixes.
    err, printed = refusal(flow.require_findings_decided, t, "--accept-findings")
    check(err and "BUG-1@aaaaaa" in printed and "IMP-2" not in printed and "merge:" not in printed,
          "finishing refuses on the serious finding the stop names, and on nothing to look at (%s)" % printed.strip())
    check(flow.kept_failures(t) == {"T5": "D1 (drop)"}, "the dropped failing test is an accepted failure (%s)"
          % flow.kept_failures(t))
    # Deciding the finding the failing test went under accepts that failure too (a Note on the lead).
    notes(points + [{"id": "D4", "finding": "BUG-1@aaaaaa", "decision": "note", "note": "archived orders never count"}])
    view, stops, _ = status_like()
    check(keys(view, "finding", needs=True) == [] and not stop(stops, "high_findings")
          and view["counts"]["tabs"]["decisions"] == 0, "once decided, nothing serious is left in any of them")
    check(flow.kept_failures(t) == {"T3": "D4 (note)", "T5": "D1 (drop)"},
          "a Note on the finding the failing test shows accepts that failure (%s)" % flow.kept_failures(t))
    err, _ = refusal(flow.require_findings_decided, t, "--accept-findings")
    check(err and "SEC-1@ffffff" in err and "D3" in err and "2 fixes" in err,
          "then finishing refuses on the two fixes not made, naming them (%s)" % err)
    # Open the PR now set the rest aside: nothing holds or nags.
    t.state["pr_now"] = {"requested": "2026-12-18T10:00:00"}
    view, stops, _ = status_like()
    check(view["counts"]["blocks"] == {"approve": 0, "finish": 0, "pr": 0} and view["counts"]["needs"] == 0
          and refusal(flow.require_findings_decided, t, "--accept-findings")[0] is None,
          "after Open the PR now nothing blocks or needs the person (%s)" % view["counts"])
    del t.state["pr_now"]
    notes(points)
    # The reviews still running: every finding is early, counted and stopped on nowhere, and the chat says so.
    early[0] = True
    view, stops, _ = status_like()
    told = flow.decidable_findings(t)
    check(keys(view, "finding") == [] and sorted(view["early"]) == sorted(f["key"] for f in told)
          and not stop(stops, "high_findings") and "are early" in flow.findings_count_line(t, told)
          and "BUG-1" not in (refusal(flow.require_findings_decided, t, "--accept-findings")[1]),
          "early findings count nowhere: the list, the stop, the chat and the gate agree (%s)" % view["early"])
    early[0] = False
    # Before approval: an open question and a plan review finding to answer.
    plan.update(approved=False, unanswered=["Q2"], open_decisions=plan["open_decisions"] + [
        {"id": "Q2", "question": "Keep refunds in the count?", "answer": None}], review={
        "verdict": "revise", "answered": False, "needed": ["PLAN-2"], "revise": None, "live": True,
        "findings": [{"id": "PLAN-1", "title": "A1 names no limit", "severity": "low", "status": "open"},
                     {"id": "PLAN-2", "title": "No step covers refunds", "severity": "high", "status": "open"}]})
    view, stops, _ = status_like()
    check(keys(view, "question") == ["plan:Q2"] and keys(view, "plan_finding") == ["plan-review:PLAN-2"]
          and view["counts"]["blocks"]["approve"] == 2, "the open question and the finding to answer hold approving")
    check([i["key"] for i in stop(stops, "open_decisions")["items"]] == ["Q2"]
          and [i["key"] for i in stop(stops, "plan_revise")["items"]] == ["PLAN-2"],
          "the plan's stops ask the same ones, not the low finding the review also raised")
    err, _ = refusal(flow.require_questions_answered, t)
    check(err and "Q2 (Keep refunds in the count?)" in err and "Q1" not in err,
          "approving refuses on the same question (%s)" % err)
    said = flow.plan_review_refusal(t)
    check("1 of its findings still needs your answer: PLAN-2 (No step covers refunds)" in said and "PLAN-1" not in said,
          "and names the same plan review finding (%s)" % said)
    # The walkthrough's choices and the conflicts, which the record knows: a risk the same-decisions pass said restates
    # the finding goes under it, one answered carries, one with no stake asks nothing, one still asks; a conflict once.
    plan.update(approved=True, unanswered=[], open_decisions=plan["open_decisions"][:1],
                review={"verdict": "approve", "findings": [], "needed": []})
    rows = [{"id": "RK1", "risk": "Archived orders are left out of the shop total", "level": "Needs attention",
             "what": "Shops with archived orders show a lower total."},
            {"id": "RK2", "risk": "Slow imports lock the order table", "level": "High", "what": "Imports hold a lock."},
            {"id": "RK3", "risk": "A new empty table", "level": "Low", "what": "Nothing reads it yet."},
            {"id": "RK4", "risk": "Exports skip archived members", "level": "Medium", "what": "The export is shorter."}]
    walk = {"sections": [{"id": "risk", "md": "", "data": {"part": "risk", "decide": rows}}]}
    json.dump(walk, open(t.p("walkthrough.json"), "w"))
    decisions = [{"id": "dec:2", "question": "Risk: Exports skip archived members", "chosen": "Accept it",
                  "subject": "risk:RK4", "at": "2026-12-17T10:00:00", "status": "current"}]
    view, stops, found = status_like()
    choices = fr.choice_standing(walk, decisions)
    import flowattention as fa
    asks = {}
    fa.place_choices(fr.walk_choices(walk), found, {}, asks)
    fa.keep(t.dir, fa.SAME_FILE, {fa.input_key(a["given"]): {"same": "decision" if "archived" in (
        a["given"]["b"]["question"] + a["given"]["b"]["chosen"]).lower() else "different", "why": ""}
        for a in asks.get("same_decisions") or [] if a["given"]["a"]["id"] == "risk:RK1"})
    for cid, where in fa.place_choices(fr.walk_choices(walk), found, fa.kept(t.dir, fa.SAME_FILE)).items():
        choices["cards"][cid] = dict(choices["cards"].get(cid) or {}, under=where)
    out = {"open": view, "record": {"choices": choices}, "needs_you": stops + [
        {"code": "decision_conflict", "items": [{"key": "dec:3", "label": "Totals round down"}]}]}
    flow.open_from_record(t, out)
    view = out["open"]
    check(keys(view, "choice") == ["risk:RK2"] and keys(view, "conflict") == ["dec:3"] and view["choices_listed"],
          "only the risk still to answer and the conflict join it (%s, %s)" % (keys(view, "choice"),
                                                                                keys(view, "conflict")))
    check(view["counts"]["tabs"] == {"decisions": 3, "evidence": 1}
          and view["counts"]["kinds"]["finding"] == {"needs": 1, "look": 2},
          "the Decisions tab counts the serious finding, the risk and the conflict, and the Reviews label's split is "
          "1 needing you and 2 to look at (%s)" % view["counts"])


def cross_review_test():
    print("== answered once: another review restating a decided finding is offered, the build's confirmation is told "
          "the person's decisions, and a close repeat of a drop is never asked again")
    flow = flow_module("flow_cross_review_test")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    t = stand_in_task("cross-review", files={"shop/total.js": SHOP_TOTAL})
    lines = SHOP_TOTAL.splitlines()
    seen = fc.mark({"review": "review-bugs", "id": "BUG-1", "file": "shop/total.js", "line": 4,
                    "title": "Totals skip archived orders", "problem": "Archived orders are left out of the shop total."},
                   lines)
    point = {"id": "D1", "finding": "BUG-1@aaaaaa", "decision": "drop", "note": "archived orders never count",
             "decided": "2026-12-10T10:00:00", "seen": seen}
    open(t.p("discuss-notes.md"), "w").write("# Notes\n\n```json\n%s\n```\n" % json.dumps({"points": [point]}))
    # Another review at the same spot: offered (tier c) by with_earlier, never settled silently.
    other = {"key": "SEC-2@bbbbbb", "id": "SEC-2", "review": "review-security", "file": "shop/total.js", "line": 5,
             "title": "Archived orders are left out of totals", "problem": "Totals skip orders once archived."}
    out = flow.with_earlier(t, [other], [point])
    e = out[0].get("earlier") or {}
    check(e.get("tier") == "earlier" and e.get("choice") == "drop" and not flow.settled_earlier(out[0]),
          "a different review's finding at the decided spot asks again with the earlier answer beside it (%s)" % e)
    # The build's confirmation is told the person's decisions.
    path = flow.earlier_decisions(t, [])
    text = open(str(path)).read() if path else ""
    check(path and "BUG-1@aaaaaa" in text and "Totals skip archived orders" in text and "drop" in text
          and "shop/total.js:4" in text, "earlier-decisions.md lists the build's decisions with what each was (%s)" % text)
    raw = {"id": "BUG-1", "review": "review-bugs", "file": "shop/total.js", "line": 4,
           "title": "Totals skip archived orders"}
    point2 = dict(point, finding=flow.finding_key(raw))
    open(t.p("discuss-notes.md"), "w").write("# Notes\n\n```json\n%s\n```\n" % json.dumps({"points": [point2]}))
    check(flow.build_decided_lines(t, [raw]) == [] and len(flow.build_decided_lines(t, [])) == 1,
          "a decision on a finding still listed under its own key is not a repeat to fold")
    open(t.p("discuss-notes.md"), "w").write("# Notes\n\n```json\n%s\n```\n" % json.dumps({"points": [point2]}))
    # The loop's and the confirmation's candidates leave out a close repeat of what the person dropped.
    again = {"id": "BUG-3", "review": "review-bugs", "file": "shop/total.js", "line": 4,
             "title": "Shop total leaves out archived orders", "problem": "The total skips orders once archived."}
    elsewhere = dict(again, id="BUG-5", review="review-security")
    unrelated = dict(again, id="BUG-6", title="Order count includes refunded orders", problem="Refunds count.")
    kept = flow.person_drops(t, [raw, again, elsewhere, unrelated])
    check([x["id"] for x in kept] == ["BUG-1", "BUG-5", "BUG-6"],
          "a close repeat of a drop goes; the dropped finding itself, another review's and another problem stay (%s)"
          % [x["id"] for x in kept])
    open(t.worktree / "shop/total.js", "w").write(SHOP_TOTAL.replace("if (o.archived) continue",
                                                                       "if (o.archived && !o.refunded) continue"))
    check([x["id"] for x in flow.person_drops(t, [again])] == ["BUG-3"],
          "once the code the drop saw changed, the repeat is asked again")
    t.kind = "review"
    check(flow.person_drops(t, [again]) == [again], "only on the person's own change")
    # A decision other than a drop, reworded by the same review, stays listed as decided before (tier b).
    t.kind = "build"
    open(t.worktree / "shop/total.js", "w").write(SHOP_TOTAL)
    noted = dict(point, decision="note")
    out = flow.with_earlier(t, [dict(again, key="BUG-3@cccccc")], [noted])
    check((out[0].get("earlier") or {}).get("tier") == "carried" and flow.settled_earlier(out[0]),
          "a noted finding reworded by its own review is decided before, quietly (%s)" % out[0].get("earlier"))


def raise_keys_test():
    print("== answered once: each point worth raising has a durable key, kept across versions like a risk's")
    flow = flow_module("flow_raise_keys_test")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    import flowitems as fi
    import flowrecord as fr
    md = ("- **Changes what people rely on:** both exports now differ. Ask: should they agree? `shop/export.js:3`\n"
          "- **The link lasts a day.** Admins may come back to a dead one. Ask: a week? `shop/link.js:9`\n")
    walk = {"sections": [{"id": "raise", "md": md, "data": {"part": "raise", "points": [
        {"id": "RP2", "point": "Changes what people rely on: both exports now differ", "since": "2026-12-09T09:00:00"},
        {"id": "RP1", "point": "The link lasts a day", "since": "2026-12-08T09:00:00"}]}}]}
    items = fi.raise_items(walk)
    check([x[0] for x in items] == ["raise:RP2", "raise:RP1"], "each point by the key its block gives it (%s)"
          % [x[0] for x in items])
    check([i["key"] for i in fi.listing(walk) if i["kind"] == "raise"] == ["raise:RP2", "raise:RP1"],
          "the app's item list names them by those keys")
    check(fi.resolve(walk, "raise:RP1")["id"] == "RP1" and fi.resolve(walk, "raise:2")["text"] == items[1][2],
          "a key finds its point, and an older place key still finds the point in that place")
    choices = fr.walk_choices(walk)
    check([(c["id"], c["key"], c["ref"]) for c in choices] == [("raise:RP2", "raise:RP2", "shop/export.js:3"),
                                                               ("raise:RP1", "raise:RP1", "shop/link.js:9")],
          "the record's choices carry the keys and the code each names (%s)" % choices)
    bad = {"sections": [{"id": "raise", "md": md, "data": {"part": "raise", "points": [{"id": "RP1", "point": "x"}]}}]}
    check([x[0] for x in fi.raise_items(bad)] == ["raise:1", "raise:2"] and fr.walk_choices(bad)[0]["key"] is None,
          "a block that does not line up with the points falls back to places, which are no key")
    # Answered under its key, a reworded point carries (tier a); one recorded by its place is known by words only.
    recorded = [{"id": "rec:1", "question": "Raise: The link expires after a day", "chosen": "Raise it",
                 "subject": "raise:RP1", "at": "2026-12-10T10:00:00"}]
    st = fc.choice_standing(choices, recorded)
    check(st["cards"]["raise:RP1"].get("by") == "key" and st["cards"]["raise:RP2"] == {},
          "a point answered under its key keeps its answer, reworded (%s)" % st)
    # The writer is given the earlier keys; the engine stamps when each was first raised.
    path = os.path.join(TMP, "raise-keys-walkthrough.json")
    open(path, "w").write(json.dumps(walk))
    from pathlib import Path
    told = flow.earlier_raises(Path(path))
    check('RP1 "The link lasts a day"' in told and "next number never used" in told, "the writer keeps keys (%s)" % told)
    told = flow.earlier_raises(Path(path), fc.choice_answers(recorded))
    check('RP1 "The link lasts a day" (answered: Raise it)' in told and "a new key only for a point about something "
          "else" in told, "the writer is told which points the person answered (%s)" % told)
    sections = [{"id": "raise", "data": {"points": [{"id": "RP1", "point": "The link lasts a day"},
                                                    {"id": "RP3", "point": "Coupons apply twice"}]}}]
    flow.raise_since(Path(path), sections)
    rows = sections[0]["data"]["points"]
    check(rows[0]["since"] == "2026-12-08T09:00:00" and rows[1]["since"] > "2026-12-17",
          "a kept point keeps when it was first raised; a new one is stamped now (%s)" % rows)
    check(flow.DOC_DATA_PARTS.get("raise") == "points" and flow.part_data("raise", md + "\n```json\n%s\n```\n" % json.dumps(
        {"part": "raise", "points": []}))[1] == {"part": "raise", "points": []}, "the part's block is read off its text")
    # A new page that words an answered point differently asks the meaning check ahead, in the background, once.
    import types
    import flowmeaning as fm
    t = stand_in_task("raise-keys-meaning")
    open(t.p("walkthrough.json"), "w").write(json.dumps(walk))
    fr.add_decision(t.dir, {"question": "Raise: The link lasts only a day", "chosen": "Drop it",
                            "options": ["Raise it", "Drop it"]})
    started = []

    def popen(cmd, **kw):
        started.append((cmd, kw.get("cwd")))
        return types.SimpleNamespace(pid=os.getpid())
    flow.subprocess = types.SimpleNamespace(Popen=popen, DEVNULL=None, STDOUT=None)
    flow.ask_choice_meaning(t)
    waiting = fm.waiting(t.dir / "marks")
    check(len(started) == 1 and started[0][0][-3:] == ["record", "--meaning", "--json"]
          and started[0][1] == str(t.worktree) and [w["kind"] for w in waiting] == ["choice"]
          and waiting[0]["was"]["words"] == "The link lasts only a day",
          "the page's rewording of an answered point is asked ahead in the background (%s, %s)" % (started, waiting))
    flow.ask_choice_meaning(t)
    check(len(started) == 1, "while that check runs, writing the page again starts no other")
    fm.finished(t.dir / "marks", os.getpid())
    fm.keep(t.dir / "marks", {waiting[0]["key"]: {"same": True, "at": 1}})
    flow.ask_choice_meaning(t)
    st = fr.choice_standing(walk, fr.own(t.dir)["decisions"], fm.cache(t.dir / "marks"))
    check(len(started) == 1 and st["cards"]["raise:RP1"].get("by") == "meaning",
          "once judged, nothing is asked again and the answer carries by meaning (%s)" % st)


def choice_repair_test():
    print("== answered once, by meaning: an answer the check says is about another risk pairs anew in the same "
          "command, so the risk it is about still carries it")
    import types
    from pathlib import Path
    flow = flow_module("flow_choice_repair_test")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowmeaning as fm
    import flowrecord as fr
    # Words where pairing by likeness goes wrong first: the timeout answer is paired with the background-jobs risk.
    rows = [{"id": "RK1", "risk": "A big shop's export can run past the request timeout before its file is ready"},
            {"id": "RK3", "risk": "A large export slows down the shop's other background jobs"}]
    walk = {"sections": [{"id": "risk", "md": "", "data": {"part": "risk", "decide": rows}}]}
    t = stand_in_task("choice-repair")
    open(t.p("walkthrough.json"), "w").write(json.dumps(walk))
    for q, a in (("Risk: Exporting a large shop can time out before the file is written", "Accept it"),
                 ("Risk: A large export fills up the shop's disk", "Fix it first")):
        fr.add_decision(t.dir, {"question": q, "chosen": a, "options": ["Fix it first", "Accept it"]})
    first = fr.choice_standing(walk, fr.own(t.dir)["decisions"], fm.cache(t.dir / "marks"))
    asked = (first["cards"].get("risk:RK3") or {}).get("meaning") or {}
    check(asked.get("was", {}).get("words", "").startswith("Exporting a large shop"),
          "the likeness pairing goes wrong first, as the case needs (%s)" % first["cards"])
    # The stand-in check: the timeout answer means the same as RK1's words; any other pair is about another risk.
    passes = []

    def judge(t_, label, prompt, out, **kw):
        given = json.load(open(t.p("record-checks") / "meaning.json"))["pairs"]
        passes.append([p["now"]["words"][:12] for p in given])
        same = lambda p: p["then"]["words"].startswith("Exporting") and p["now"]["words"].startswith("A big shop")  # noqa: E731
        Path(out).write_text("```json\n%s\n```\n" % json.dumps({"verdicts": [
            {"id": p["id"], "same": True} if same(p) else {"id": p["id"], "same": False, "other": True} for p in given]}))
        return types.SimpleNamespace(returncode=0), "log"
    flow.claude_exec, flow.wait_all = judge, lambda procs, **kw: None
    flow.unattended_prompt = lambda t_, skill, body: body
    check(len(flow.queue_choice_meaning(t)) == 1, "the page's one rewording waits for the check")
    flow.record_meaning(t)
    then = fr.choice_standing(walk, fr.own(t.dir)["decisions"], fm.cache(t.dir / "marks"))
    check(len(passes) == 2 and then["cards"].get("risk:RK1", {}).get("by") == "meaning"
          and then["cards"].get("risk:RK3") == {} and len(then["orphans"]) == 1,
          "one command: the wrong pair is said to be another risk, the right one is asked next and carries; the risk "
          "nobody answered stands on no answer and the disk answer is listed (%s, %s)" % (passes, then))


def restated_match_test():
    print("== answered once: on a review, a restated finding is known by the deterministic match before the "
          "same-finding pass answers, and the pass's verdict overrides it")
    flow = flow_module("flow_restated_match_test")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    import flowexplain as fe
    t = stand_in_task("restated-match", kind="review", files={"shop/total.js": SHOP_TOTAL})
    lines = SHOP_TOTAL.splitlines()
    then = {"id": "BUG-1", "review": "review-bugs", "file": "shop/total.js", "line": 4,
            "title": "Totals skip archived orders", "problem": "Archived orders are left out of the shop total."}
    fe.remember(str(t.dir), [fe.settled_entry("BUG-1@aaaaaa", then, "comment", "review", code=fc.code_at(lines, 4)),
                             fe.settled_entry("BUG-2@bbbbbb", dict(then, id="BUG-2", line=11, title="Counts refunds",
                                                                   problem="Refunds count as orders."), "drop", "review",
                                              reason="refunds are rare", code=fc.code_at(lines, 11))], set())
    now = dict(then, id="BUG-7", title="Shop total leaves out archived orders",
               problem="The total skips orders once archived.")
    other = dict(then, id="BUG-8", line=11, title="Order count includes refunded orders",
                 problem="Refunds still count as orders in the count.")
    unrelated = dict(then, id="BUG-9", line=1, title="Coupons apply twice at checkout", problem="Coupons stack.")
    out = flow.with_same_as(t, [now, other, unrelated])
    check([x.get("same_as") for x in out] == ["BUG-1@aaaaaa", "BUG-2@bbbbbb", None],
          "before the pass answers, restated findings are known by the match (%s)" % [x.get("same_as") for x in out])
    check(flow.carried_from(t, "BUG-1@aaaaaa").get("decision") == "comment",
          "a restated finding that was commented on carries that decision")
    later = {flow.finding_key(now): (now, ["BUG-1@aaaaaa"])}
    given = fe.same_input(later, fe.settled(str(t.dir)))
    fe.keep_matches(str(t.dir), given, {flow.finding_key(now): None})
    out = flow.with_same_as(t, [now, other])
    check([x.get("same_as") for x in out] == [None, "BUG-2@bbbbbb"],
          "once the pass said it is not the same, its verdict stands (%s)" % [x.get("same_as") for x in out])
    open(t.worktree / "shop/total.js", "w").write(SHOP_TOTAL.replace("return orders.length", "return orders.size"))
    out = flow.with_same_as(t, [other])
    check(out[0].get("same_as") is None, "once the code it was decided on changed, the match leaves it to the pass")


def wait_for(cond, secs=20):
    """Polls cond() until it holds or secs pass; returns its last answer."""
    deadline = time.time() + secs
    while True:
        got = cond()
        if got or time.time() > deadline:
            return got
        time.sleep(0.1)


def confirm_running(folder):
    """Whether a background check of the findings holds the card's .confirm.lock (bin/flow confirm_running)."""
    import fcntl
    try:
        with open(os.path.join(folder, ".confirm.lock"), "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return True
    return False


def chat_speed_test():
    print("== chat speed: nothing slow before a chat turn's first word; the findings check runs after it, once")
    e = Env("chat-speed")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-125")
    e.flow("plan", "ABC-125", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve")
    e.flow("run", env={"FAKE_AUTOFIX": "bad"}, expect=1)
    folder = os.path.join(e.work, "ABC-125")
    checked = os.path.join(folder, "finding-confirmations")
    # The reviews' candidates, with nothing checked against the code yet (the check is an agent: minutes).
    shutil.rmtree(checked)
    hold = os.path.join(e.count, "confirm-hold")
    slow = {"FAKE_CONFIRM_UNTIL": hold, "FAKE_SLOW_SECS": "60"}
    confirms = e.n("confirm-findings")
    turn_confirms = lambda: open(os.path.join(e.count, "turn-confirms")).read().split()[-1]

    def turn(*argv, env=None):
        r = subprocess.run([FLOW] + list(argv), cwd=e.repo, env=dict(e.env, **(env or {})), capture_output=True,
                           text=True)
        check(r.returncode == 0, "the turn answers (%s)" % r.stderr[-300:])
        return ndjson(r.stdout)

    started = time.monotonic()
    lines = turn("chat", "--new", "--turn", "--message", "what is left to decide?", env=slow)
    took = time.monotonic() - started
    check(turn_confirms() == str(confirms) and took < 30,
          "a card chat's turn starts its agent with no check of the findings before it (%.1fs)" % took)
    told = turn_prompts(e, "chat")[-1]["prompt"]
    check("still being checked against the code" in told and "say so" in told,
          "the chat is told, in a line, that some results are still being checked")
    findings_md = open(os.path.join(folder, "findings.md")).read()
    check("## Not checked yet" in findings_md and "No checked findings from reviews of the current code" in findings_md,
          "findings.md lists the unchecked candidates apart, never as findings")
    timing = flow_events(lines, "timing")
    fields = timing[-1] if timing else {}
    check(len(timing) == 1 and {"steps", "meanwhile", "before_spawn", "first_event", "first_text", "total", "runner",
                                "browser"} <= set(fields)
          and all(isinstance(fields[k], int) for k in ("before_spawn", "first_event", "first_text", "total"))
          and {"findings", "browser"} <= set(fields["steps"])
          and {"manifest", "findings"} <= set(fields["meanwhile"]) and fields["runner"] == "claude",
          "the turn's phases come out as one timing event, in milliseconds (%s)" % fields)
    order = [x.get("event") for x in flow_events(lines)]
    check(order.index("timing") < order.index("turn_end") and not any(x.get("event") == "warning" for x in lines),
          "inside the turn, with no warning about a wait")
    logged = [x for x in events(e, "ABC-125") if x["type"] == "turn_timing"]
    check(logged and logged[-1]["steps"] == fields["steps"] and logged[-1]["conversation"] == "chat"
          and "prompt" not in logged[-1] and "message" not in logged[-1],
          "and in the card's log, numbers only (support logs read it)")
    check(wait_for(lambda: e.n("confirm-findings") == confirms + 1)
          and wait_for(lambda: confirm_running(folder))
          and not [x for x in json.loads(e.flow("status", "--json")).get("running") or []
                   if x.get("command") == "findings"],
          "once the turn has ended, the check starts in the background, without making the card look busy")

    turn("chat", "c1", "--turn", "--message", "and the first one?", env=slow)
    check(turn_confirms() == str(confirms + 1), "the next turn answers while that check runs, without waiting for it")
    out = e.flow("findings", "--confirm", env=slow)
    time.sleep(0.5)
    check("already running" in out and e.n("confirm-findings") == confirms + 1,
          "no second check starts while one runs, from a turn or by hand")
    open(hold, "w").write("go\n")
    check(wait_for(lambda: not confirm_running(folder))
          and os.listdir(checked) and "## Not checked yet" not in open(os.path.join(folder, "findings.md")).read(),
          "the check finishes on its own and writes findings.md from what it confirmed")
    turn("chat", "c1", "--turn", "--message", "thanks")
    time.sleep(0.5)
    check(e.n("confirm-findings") == confirms + 1
          and "still being checked" not in turn_prompts(e, "chat")[-1]["prompt"],
          "with every candidate checked, a turn starts none and says nothing of it")

    # The main chat: same, and a turn that edits leaves nothing to check (its candidates are of older code now).
    shutil.rmtree(checked)
    turn("discuss", "--turn", "--message", "rename the helper", env=slow)
    time.sleep(1)
    check(turn_confirms() == str(confirms + 1) and e.n("confirm-findings") == confirms + 1,
          "the main chat's turn checks nothing first, and after an edit nothing of the older code is checked")
    done = flow_events(ndjson(e.flow("discuss", "--done")), "done")
    check(done and done[-1]["outcome"] in ("checked", "check_pending") and e.n("confirm-findings") > confirms + 1,
          "Done discussing still checks the turn's edits and confirms what that check found")
    # The main chat's reply that asks for the browser is carried on too, and its record says it has the browser now.
    lines = turn("discuss", "--turn", "--message", "does the total look right?",
                 env={"FAKE_TURN_SAYS": "I need the browser for that."})
    flows = [l.get("event") for l in lines if l.get("type") == "flow"]
    told = turn_prompts(e, "discuss")[-1]["prompt"]
    record = (json.load(open(os.path.join(folder, "state.json")))["stages"]["discuss"].get("browser") or {})
    check(flows.count("browser_continue") == 1 and flows.count("turn_start") == 1
          and told.startswith("You have the browser now") and str(record.get("state")).startswith("on "),
          "the main chat's ask is carried on in the same reply, with the browser (%s, %s)" % (flows, record))

    # The manifest is written once per state of the code: skipped while nothing changed, again after an edit or commit.
    manifest, key = os.path.join(folder, "manifest.md"), os.path.join(folder, ".manifest-key")
    turn("chat", "c1", "--turn", "--message", "one more question")
    first = (os.stat(manifest).st_mtime_ns, open(key).read())
    turn("chat", "c1", "--turn", "--message", "and another")
    check((os.stat(manifest).st_mtime_ns, open(key).read()) == first, "an unchanged tree leaves the manifest as it is")
    open(e.repo + "/calc.js", "a").write("an edit\n")
    turn("chat", "c1", "--turn", "--message", "after an edit")
    edited = (os.stat(manifest).st_mtime_ns, open(key).read())
    check(edited[1] != first[1] and edited[0] != first[0], "an edit writes it again")
    open(e.repo + "/notes.txt", "w").write("new file\n")
    turn("chat", "c1", "--turn", "--message", "after a new file")
    check("notes.txt" in open(manifest).read() and open(key).read() != edited[1], "so does a new file")
    e.git("add", ".")
    e.commit("wip")
    before = open(key).read()
    turn("chat", "c1", "--turn", "--message", "after a commit")
    check(open(key).read() != before, "and a commit")


def chat_browser_need_test():
    print("== chat speed: a chat turn gets the browser only when it needs it, on Claude, Codex and Gemini alike")
    e = Env("chat-browser-need")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")  # runs in a slot: the card's app runs
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-126")
    e.flow("plan", "ABC-126", env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve", "--no-run")
    folder = os.path.join(e.work, "ABC-126")
    watched = {"FLOW_BROWSER": "cdp-local", "FLOW_CDP_ENDPOINT": "http://127.0.0.1:9333"}

    def turn(chat, message, env=None):
        r = subprocess.run([FLOW, "chat"] + ([chat] if chat else ["--new"]) + ["--turn", "--message", message],
                           cwd=e.repo, env=dict(e.env, **watched, **(env or {})), capture_output=True, text=True)
        check(r.returncode == 0, "the turn answers (%s)" % r.stderr[-300:])
        timing = flow_events(ndjson(r.stdout), "timing")
        return timing[-1]["browser"] if timing else None

    claude_args = lambda: open(e.count + "/chat-turn-args").read()
    got = turn(None, "What does calc do with an empty list?")
    said = turn_prompts(e, "chat")[-1]["prompt"]
    check(got is False and "--mcp-config" not in claude_args() and "mcp__browser" not in claude_args()
          and "Browser: none on this turn" in said and "I need the browser for that." in said,
          "a plain question starts without the browser, told how to ask for it")
    got = turn("c1", "Click through the orders page and tell me what breaks")
    config = os.path.join(folder, "chat-browser-chat-c1.json")
    check(got is True and "--mcp-config %s" % config in claude_args()
          and "mcp__browser__browser_run_code_unsafe" in claude_args()
          and "What you can do in the app in this chat:" in turn_prompts(e, "chat")[-1]["prompt"],
          "asked to click through the app, the turn gets it")
    got = turn("c1", "thanks")
    check(got is False and "--mcp-config" not in claude_args(), "a turn after one that had it but never drove it does not")
    turn("c1", "now try it on the settings page", env={"FAKE_TURN_BROWSER": "1"})
    got = turn("c1", "and what did you see there?")
    check(got is True and "--mcp-config" in claude_args(), "a turn right after one that drove it keeps it")
    # Only chat c1 has run turns so far: its record is the one there.
    use = json.load(open(os.path.join(folder, "browser-use.json")))
    sid = next(iter(use))
    use[sid]["used"] = "2000-01-01T00:00:00"
    json.dump(use, open(os.path.join(folder, "browser-use.json"), "w"))
    got = turn("c1", "what about rounding?")
    check(got is False, "long after it last drove it, a plain question goes without again")
    # A question the heuristic misses: the agent says it needs the browser, and Flow carries on in the same reply.
    turns_before = int(open(e.count + "/chat-turn").read())
    r = subprocess.run([FLOW, "chat", "c1", "--turn", "--message", "does the total look right?"], cwd=e.repo,
                       env=dict(e.env, **watched, FAKE_TURN_SAYS="I need the browser for that."),
                       capture_output=True, text=True)
    lines = ndjson(r.stdout)
    flows = [l.get("event") for l in lines if l.get("type") == "flow"]
    carried = turn_prompts(e, "chat")[-1]["prompt"]
    check(r.returncode == 0 and [t["browser"] for t in flow_events(lines, "timing")] == [False, True]
          and flows.count("turn_start") == 1 and flows.count("turn_end") == 1 and flows.count("browser_continue") == 1
          and flows.index("browser_continue") < flows.index("turn_end")
          and int(open(e.count + "/chat-turn").read()) == turns_before + 2,
          "a reply that ends asking for the browser is carried on at once: one turn, a second run of the agent with "
          "the browser (%s)" % flows)
    check(carried.startswith("You have the browser now; carry on with what they asked.")
          and "What you can do in the app in this chat:" in carried and "--resume" in claude_args()
          and "--mcp-config" in claude_args()
          and any(c.get("name") == "mcp__browser__browser_navigate" for l in lines if l.get("type") == "assistant"
                  for c in l["message"]["content"]),
          "the same session carries on, told it has the browser now, and drives it")
    got = turn("c1", "and the tax line?")
    check(got is True, "the turn after keeps the browser it just drove")
    # Never more than once a turn.
    use = json.load(open(os.path.join(folder, "browser-use.json")))
    use[sid]["used"] = "2000-01-01T00:00:00"
    json.dump(use, open(os.path.join(folder, "browser-use.json"), "w"))
    r = subprocess.run([FLOW, "chat", "c1", "--turn", "--message", "what about rounding?"], cwd=e.repo,
                       env=dict(e.env, **watched, FAKE_TURN_SAYS="I need the browser for that.", FAKE_TURN_SAYS_AGAIN="1"),
                       capture_output=True, text=True)
    flows = [l.get("event") for l in ndjson(r.stdout) if l.get("type") == "flow"]
    check(r.returncode == 0 and flows.count("browser_continue") == 1 and flows.count("timing") == 2,
          "a reply that asks again after being carried on is not carried on twice (%s)" % flows)

    # A card's chats run on the Default role's tool.
    with machine_settings({"agents": {"default": {"runner": "codex"}}}):
        codex_args = lambda: [json.loads(l) for l in open(e.count + "/codex-agent-args")][-1]["args"]
        got = turn(None, "What does calc do with an empty list?")
        check(got is False and not any("mcp_servers" in a for a in codex_args()),
              "on Codex, a plain question starts with no MCP server (%s)" % codex_args())
        got = turn("c2", "Check the settings page in the app")
        server = [a for a in codex_args() if a.startswith("mcp_servers.browser.")]
        check(got is True and any(a.startswith("mcp_servers.browser.command=") for a in server)
              and any("--allowed-origins" in a for a in server),
              "a turn that needs the browser gets the Playwright MCP server in its command (%s)" % server)
        check('mcp_servers.browser.disabled_tools=["browser_run_code_unsafe"]' in server,
              "on Codex too, the browser goes without the tool that runs code past its allowed origins, as on Claude "
              "(%s)" % server)
        r = subprocess.run([FLOW, "chat", "c2", "--turn", "--message", "does the total look right?"], cwd=e.repo,
                           env=dict(e.env, **watched, FAKE_TURN_SAYS="I need the browser for that."),
                           capture_output=True, text=True)
        runs = [json.loads(l)["args"] for l in open(e.count + "/codex-agent-args")][-2:]
        flows = [l.get("event") for l in ndjson(r.stdout) if l.get("type") == "flow"]
        check(r.returncode == 0 and flows.count("browser_continue") == 1 and flows.count("turn_start") == 1
              and not any("mcp_servers" in a for a in runs[0])
              and "resume" in runs[1] and any(a.startswith("mcp_servers.browser.command=") for a in runs[1]),
              "on Codex, a reply asking for the browser is carried on in the same session with the MCP server (%s)"
              % flows)
    with machine_settings({"agents": {"default": {"runner": "gemini"}}}):
        gemini = lambda: [json.loads(l) for l in open(e.count + "/gemini-agent-args")][-1]
        got = turn(None, "What does calc do with an empty list?")
        check(got is False and "GEMINI_CLI_SYSTEM_SETTINGS_PATH" not in gemini()["env"],
              "on Gemini, a plain question starts with no MCP server")
        got = turn("c3", "Open the orders page in the browser")
        settings = gemini()["env"].get("GEMINI_CLI_SYSTEM_SETTINGS_PATH")
        check(got is True and settings and "browser" in json.load(open(settings))["mcpServers"],
              "a turn that needs the browser gets it in its settings file")
        browser_server = json.load(open(settings))["mcpServers"]["browser"] if settings else {}
        check(browser_server.get("excludeTools") == ["browser_run_code_unsafe"] and "disabled_tools" not in browser_server
              and browser_server.get("command"),
              "on Gemini too, the browser goes without the tool that runs code past its allowed origins (%s)"
              % browser_server)
        r = subprocess.run([FLOW, "chat", "c3", "--turn", "--message", "does the total look right?"], cwd=e.repo,
                           env=dict(e.env, **watched, FAKE_TURN_SAYS="I need the browser for that."),
                           capture_output=True, text=True)
        runs = [json.loads(l) for l in open(e.count + "/gemini-agent-args")][-2:]
        flows = [l.get("event") for l in ndjson(r.stdout) if l.get("type") == "flow"]
        check(r.returncode == 0 and flows.count("browser_continue") == 1
              and "GEMINI_CLI_SYSTEM_SETTINGS_PATH" not in runs[0]["env"] and "--resume" in runs[1]["args"]
              and "GEMINI_CLI_SYSTEM_SETTINGS_PATH" in runs[1]["env"],
              "on Gemini too, in the same session with the browser in its settings (%s)" % flows)

    # The heuristic itself.
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("flow_need_test", FLOW)
    flow = importlib.util.module_from_spec(importlib.util.spec_from_loader("flow_need_test", loader))
    loader.exec_module(flow)

    from pathlib import Path

    class Card:
        p = staticmethod(lambda name: Path(folder) / name)
    wants = lambda words: flow.browser_wanted(Card(), words, None)
    yes = ["Click save and see what happens", "try it", "check the settings page", "open the orders page",
           "Can you look at the checkout screen?", "do it in the browser", "reproduce it on the page please",
           "go to http://localhost:8101/orders/42"]
    no = ["What does calc do?", "check the code in calc.js", "open the file and fix the typo", "thanks",
          "rename the helper", "why is this test failing?"]
    check([w for w in yes if not wants(w)] == [] and [w for w in no if wants(w)] == [],
          "the heuristic: try, check, click, open or look at something in the app, or the browser named; not code")
    check(flow.browser_tool("mcp__browser__browser_click") and flow.browser_tool("browser_navigate")
          and not flow.browser_tool("Read") and not flow.browser_tool("mcp__claude-in-chrome__navigate"),
          "a browser tool, as each tool names it")


def answered_once_lib_test():
    print("== answered once: a reworded draft, a settled conflict and an answered question never come back as new")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowcarry as fc
    import flowdraft as fdr
    import flowrecord as frc
    # Drafts: against what the card answered.
    answers = [{"kind": "draft", "draft": "decision", "how": "dismissed", "question": "How long are exports kept?",
                "answer": "Keep exports for 30 days", "id": "d1"},
               {"kind": "decision", "how": "decided", "question": "Who can download an export?",
                "answer": "Only admins can download exports", "id": "rec:1", "about": ["A2"]},
               {"kind": "risk", "how": "decided", "question": "Risk: exports may time out on large shops",
                "answer": "Accept it", "id": "rec:4"}]
    props = [{"kind": "decision", "question": "Export lifetime", "chosen": "Exports are retained 30 days"},
             {"kind": "decision", "question": "Export lifetime", "chosen": "Exports are kept 90 days"},
             {"kind": "decision", "question": "Who may download?", "chosen": "Only admins download exports"},
             {"kind": "decision", "question": "Who may download?", "about": ["A2"],
              "chosen": "Admins and shop owners may download an export file"},
             {"kind": "decision", "question": "Large shops", "chosen": "Accept that exports may time out on large shops"},
             {"kind": "decision", "question": "Button", "chosen": "The button is blue"},
             {"kind": "decision", "question": "Button", "chosen": "The button is blue"}]
    got = fc.draft_standing(props, answers)
    check([(g or {}).get("drop") for g in got] == ["dismissed", None, "answered", None, "answered", None, "repeat"]
          and (got[3] or {}).get("decided", {}).get("answer") == "Only admins can download exports",
          "a dismissed draft in other words and a decided one restated are dropped; another number is new; one that "
          "adds to a decision says what was decided; a repeat within the draft folds (%s)" % got)
    check(fc.draft_standing([{"kind": "update_base", "quote": "update this"}],
                            [{"kind": "draft", "draft": "update_base", "how": "dismissed", "question": "update this"}])
          == [None], "an ask to update the branch is the person's own each time: never dropped")
    # Across a card's conversations: a proposal said Not now to in one is not shown, reworded, in another.
    d = os.path.join(TMP, "answered-once-lib")
    os.makedirs(d)
    first = fdr.keep_pending(d, "chat:c1", {"from_turn": 2, "proposals": [
        {"id": "p1", "kind": "decision", "question": "Link life", "chosen": "Links expire after 7 days"}]}, answers=[])
    pid = first["proposals"][0]["id"]
    fdr.answer_pending(d, "chat:c1", pid, "dismissed")
    later = fdr.keep_pending(d, "discuss", {"from_turn": 5, "proposals": [
        {"id": "p1", "kind": "decision", "question": "Link life", "chosen": "Links expire 7 days after they are sent"},
        {"id": "p2", "kind": "decision", "question": "Link life", "chosen": "Links expire after 7 days unless renewed by "
         "an admin from the share page"}]}, answers=[])
    check([p["chosen"] for p in later["proposals"]] == ["Links expire after 7 days unless renewed by an admin from the "
                                                        "share page"]
          and fdr.answered_drafts(d)[-1]["answer"] == "Links expire after 7 days",
          "a proposal said Not now to keeps its words, and never comes back reworded in another conversation")
    waiting = fdr.keep_pending(d, "chat:c2", {"from_turn": 1, "proposals": [
        {"id": "p1", "kind": "decision", "question": "Link life", "chosen": "Links expire after 7 days unless an admin "
         "renews them from the share page"}]}, answers=[])
    check(waiting["proposals"] == [], "nor one still waiting in another conversation (%s)" % waiting["proposals"])
    kept = fdr.keep_pending(d, "chat:c3", {"from_turn": 1, "proposals": [
        {"id": "p1", "kind": "decision", "question": "Link life", "chosen": "Links expire after 7 days"}]})
    check(len(kept["proposals"]) == 1, "what the person typed themselves is theirs to record: never checked")
    # Conflicts: said once, and one settled never comes back while both sides stand as they were.
    dec = lambda i, at, chosen, conflicts=(): {"id": i, "at": at, "question": "Empty export?", "chosen": chosen,
                                               "why": "", "status": "current", "superseded_by": None,
                                               "supersedes": None, "conflicts": list(conflicts),
                                               "conflict_details": [{"id": c, "why": "file against error"}
                                                                    for c in conflicts]}
    ds = [dec("rec:1", "2026-12-01T10:00", "An empty export gives a file", ["rec:2"]),
          dec("rec:2", "2026-12-02T10:00", "An empty export shows an error", ["rec:1"]),
          dec("rec:3", "2026-12-03T10:00", "An empty export shows a message", ["rec:1"])]
    frc.kept_conflicts(ds, [])
    groups = frc.conflict_groups(ds)
    check(ds[0]["conflicts"] == [] and ds[1]["conflicts"] == ["rec:1"] and len(groups) == 1 and len(groups[0]) == 2,
          "a conflict both sides name stays on the newer one, and the same contradiction against two decisions is one "
          "(%s)" % groups)
    rec_dir = os.path.join(TMP, "answered-once-record")
    os.makedirs(rec_dir)
    fresh = lambda: [dec("rec:1", "2026-12-01T10:00", "An empty export gives a file", ["rec:2"]),
                     dec("rec:2", "2026-12-02T10:00", "An empty export shows an error", ["rec:1"])]
    frc.settle_conflict(rec_dir, fresh(), "rec:2", "rec:1", "both")
    ds = fresh()
    frc.kept_conflicts(ds, frc.own(rec_dir)["conflicts_kept"])
    check(not frc.live_conflicts(ds) and ds[1]["kept_conflicts"][0]["how"] == "both",
          "a conflict the person kept both of is not raised again")
    ds = fresh()
    ds[0]["chosen"] = "An empty export gives a file with the header row only"
    frc.kept_conflicts(ds, frc.own(rec_dir)["conflicts_kept"])
    check(frc.live_conflicts(ds) == {"rec:2": ["rec:1"]}, "until a decision in it changed: then it stands again")
    frc.settle_conflict(rec_dir, fresh(), "rec:2", "rec:1", "wins", winner="rec:2")
    ds = fresh()
    frc.kept_conflicts(ds, frc.own(rec_dir)["conflicts_kept"])
    check(not frc.live_conflicts(ds) and ds[0]["superseded_by"] == "rec:2",
          "this one wins: the other is replaced by it, and the conflict is gone")
    # Questions: an open question this card already answered shows answered.
    card = [{"kind": "decision", "how": "decided", "id": "rec:1", "question": "Round?", "answer": "Round half even"}]
    a = fc.answer_of("question", {"id": "Q1", "question": "Round?"}, card)
    b = fc.answer_of("question", {"id": "Q1", "question": "How should totals round?"}, card)
    c = fc.answer_of("question", {"id": "Q1", "question": "Which colour is the badge?"}, card)
    check(a and a[1] == fc.CARRIED and b and b[1] == fc.EARLIER and c is None,
          "the same question is answered; alike words are offered; another question stays open (%s %s %s)" % (a, b, c))
    lines = fc.told_lines(answers)
    check(len(lines) == 3 and all(len(x) < 400 for x in lines) and any("said Not now" in x for x in lines),
          "the chat is told each answer in a line (%s)" % lines)


def answered_once_test():
    print("== answered once on a card: drafts, conflicts, plan questions and the chat's prompt")
    e = Env("answered-once")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-127")
    e.flow("plan", "ABC-127")
    folder = os.path.join(e.work, "ABC-127")
    last = lambda out: json.loads(([x for x in out.splitlines() if x.startswith("{")] or ["{}"])[-1])
    st = json.loads(e.flow("status", "--json"))
    check(st["plan"]["unanswered"] == ["Q1"], "the plan asks Q1 (%s)" % st["plan"].get("unanswered"))
    # A decision recorded in a chat answers the plan's open question: it shows answered, and approving writes it in.
    decide = lambda q, chosen, **kw: last(e.flow("record", "--add-decision", "-", "--json", "--no-check",
                                                 stdin=json.dumps(dict({"question": q, "chosen": chosen}, **kw))))
    decide("Round?", "round half even")
    st = json.loads(e.flow("status", "--json"))
    q1 = st["plan"]["open_decisions"][0]
    check(q1.get("answer") == "round half even" and (q1.get("answered_by") or {}).get("kind") == "decision"
          and st["plan"]["unanswered"] == [] and not any(s["code"] == "open_decisions" for s in st.get("needs_you") or []),
          "an open question the card already answered shows answered, with the answer, never as open (%s)" % q1)
    e.flow("approve", "--no-run", "--skip-plan-review")
    plan = open(os.path.join(folder, "plan.md")).read()
    check('"answer": "round half even"' in plan and json.loads(e.flow("status", "--json"))["plan"]["approved"],
          "approving writes the answer into plan.md")

    # Drafts: one said Not now to never comes back reworded; one restating a decision is dropped; one adding to it says
    # what was decided.
    chat = lambda cid, words: e.flow("chat", *([cid] if cid else ["--new"]), "--turn", "--message", words)
    chat(None, "Links expire after 7 days, people forward them")
    draft = lambda session, kind, body=None: last(e.flow("record", "--draft", "ABC-127", "--session", session, "--json",
                                                         *(["--draft-body", "-"] if body else []),
                                                         env={"FAKE_DRAFT": kind}, stdin=json.dumps(body or {})))
    one = draft("chat:c1", "decision")
    check([p["chosen"] for p in one.get("proposals") or []] == ["Links expire after 7 days"],
          "a chat's draft proposes the decision (%s)" % one)
    draft("chat:c1", "decision", {"session": "chat:c1", "answered": one["proposals"][0]["id"], "answer": "dismissed"})
    chat(None, "So links expire after 7 days")
    two = draft("chat:c2", "reworded")
    check([p["chosen"] for p in two.get("proposals") or []] == ["Links expire after 7 days, and admins can renew a link "
                                                                "once"]
          and not any(p.get("decided") for p in two["proposals"]),
          "in another chat, the dismissed one reworded is dropped; one that adds something is shown (%s)" % two)
    given = json.load(open(os.path.join(e.count, "draft-record-given.json")))
    check(any(a.get("answer") == "not now" for a in given.get("answered") or []),
          "and the draft pass is told what was said Not now to, so it stops proposing it")
    decide("How long a download link lasts", "Links expire after 7 days")
    chat(None, "Remind me: links expire after 7 days?")
    three = draft("chat:c3", "reworded")
    check(three.get("proposals") == [],
          "once decided, its rewording is dropped, and one still waiting in another chat is not shown twice (%s)"
          % three.get("proposals"))
    waiting = draft("chat:c2", "reworded", {"session": "chat:c2", "pending": True}).get("proposals") or []
    check([(p["chosen"], (p.get("decided") or {}).get("answer")) for p in waiting]
          == [("Links expire after 7 days, and admins can renew a link once", "Links expire after 7 days")],
          "the one waiting, which adds to the decision, now says what was decided (%s)" % waiting)

    # Conflicts: kept both is never raised again, until a decision in it changes.
    path = os.path.join(folder, "record.json")
    data = json.load(open(path))
    ids = [d["id"] for d in data["decisions"]]
    a, b = ids[-2], ids[-1]
    for d in data["decisions"]:
        if d["id"] == b:
            d["conflicts"] = [a]
            d["conflict_details"] = [{"id": a, "why": "rounding against link expiry, invented for the test"}]
            d["check"] = {"at": d["at"], "verdict": "conflict"}
    json.dump(data, open(path, "w"))
    st = json.loads(e.flow("status", "--json"))
    check(st["record"]["summary"]["conflicts"] == 1 and any(s["code"] == "decision_conflict" for s in st["needs_you"]),
          "a conflict stands and stops the card")
    out = last(e.flow("record", "--add-decision", "-", "--json", stdin=json.dumps(
        {"question": "Conflict", "chosen": "Keep both", "settle_conflict": {"decision": b, "with": a, "how": "both"}})))
    st = json.loads(e.flow("status", "--json"))
    kept = next(d for d in st["record"]["decisions"] if d["id"] == b)
    check(out.get("how") == "both" and st["record"]["summary"]["conflicts"] == 0
          and not any(s["code"] == "decision_conflict" for s in st["needs_you"])
          and (kept.get("kept_conflicts") or [{}])[0].get("how") == "both",
          "Keep both settles it: no stop, no count, and the decision says it was kept (%s)" % kept.get("kept_conflicts"))
    data = json.load(open(path))
    for d in data["decisions"]:
        if d["id"] == a:
            d["chosen"] = "round half up"
    json.dump(data, open(path, "w"))
    st = json.loads(e.flow("status", "--json"))
    check(st["record"]["summary"]["conflicts"] == 1, "once a decision in it changed, it stands again")

    # The chat is told what was decided, in a line each, and it costs the turn next to nothing.
    r = subprocess.run([FLOW, "chat", "c3", "--turn", "--message", "what is left?"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    told = turn_prompts(e, "chat")[-1]["prompt"]
    timing = flow_events(ndjson(r.stdout), "timing")
    steps = (timing[-1] if timing else {}).get("steps") or {}
    check("What the user already decided or answered" in told and "Links expire after 7 days" in told
          and "said Not now to it" in told,
          "a chat turn's prompt carries the answers that stand, and what was said Not now to")
    check("answers" in steps and steps["answers"] < 500, "worked out from local files, before the first word in "
                                                         "milliseconds (%s)" % steps)
    r = subprocess.run([FLOW, "chat", "c3", "--turn", "--message", "thanks"], cwd=e.repo, env=e.env,
                       capture_output=True, text=True)
    check("What the user already decided" not in turn_prompts(e, "chat")[-1]["prompt"],
          "and said again only when it changed")


def day_journey_test():
    print("== a day on one card, replayed: answers stay answered, one row per problem, every count agrees, the stage "
          "only moves forward, and Open the PR now leaves nothing nagging")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    e = Env("day-journey")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    origin = os.path.join(TMP, "day-journey", "origin.git")
    subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
    e.git("remote", "add", "origin", origin)
    e.git("checkout", "-qb", "ABC-123")
    folder = os.path.join(e.work, "ABC-123")
    plan_md = os.path.join(folder, "plan.md")
    STAGES = ("planning", "building", "testing", "discussion", "finishing", "in_review", "done")
    seen = {"reached": -1}
    raw_key = re.compile(r"\b[A-Z]{2,5}-\d+(@[0-9a-f]{4,})?\b|\breview-[a-z-]+\b|\brisk:RK\d+|\bplan-review:")

    def status():
        r = subprocess.run([FLOW, "status", "--json"], cwd=e.repo, env=e.env, capture_output=True, text=True)
        try:
            return json.loads(r.stdout)
        except ValueError:
            print("  status printed no JSON:\n%s" % (r.stdout + r.stderr)[-1500:])
            return {}

    def gates():
        """The chat's count line and finishing's refusal, from the engine's own functions on this card (bin/flow
        decidable_findings, findings_count_line, require_findings_decided), as a chat turn and `flow finish` read
        them, without finishing anything; in a process of its own, with the card's environment."""
        code = (
            "import contextlib, io, json, importlib.machinery, importlib.util\n"
            "l = importlib.machinery.SourceFileLoader('flow_day', %r)\n"
            "f = importlib.util.module_from_spec(importlib.util.spec_from_loader('flow_day', l))\n"
            "l.exec_module(f)\n"
            "t = f.Task(kind='build')\n"
            "found = f.decidable_findings(t)\n"
            "out = {'line': f.findings_count_line(t, found), 'told': [x['key'] for x in found],\n"
            "       'told_needs': [x['key'] for x in found if x.get('needs')]}\n"
            "buf = io.StringIO()\n"
            "try:\n"
            "    with contextlib.redirect_stdout(buf):\n"
            "        f.require_findings_decided(t, '--accept-findings')\n"
            "    out['finish'] = None\n"
            "except f.FlowError as x:\n"
            "    out['finish'] = str(x)\n"
            "out['finish_printed'] = buf.getvalue()\n"
            "print(json.dumps(out))\n" % FLOW)
        r = subprocess.run([sys.executable, "-c", code], cwd=e.repo, env=e.env, capture_output=True, text=True)
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            print("  the gates printed no JSON:\n%s" % (r.stdout + r.stderr)[-1500:])
            return {}

    def last_json(out):
        return json.loads(([x for x in out.splitlines() if x.startswith("{")] or ["{}"])[-1])

    def ready_count(since):
        """How many findings the run's ready event (what the app shows when a run ends) says need a decision."""
        said = [x.get("message") or "" for x in events(e, "ABC-123")[since:] if x["type"] == "ready"]
        m = re.search(r"(\d+) (?:needs? your decision|left for a decision)", said[-1]) if said else None
        return (int(m.group(1)) if m else 0) if said else None

    def items(d, kind=None, needs=None):
        return [i for i in ((d.get("open") or {}).get("items") or []) if (kind is None or i["kind"] == kind)
                and (needs is None or i["needs"] == needs)]

    def every_step(step, d, built=True):
        """What holds at every step of the day: the stage never goes back, every place counts the same items, only
        a checked item needs the person, and no title shows a raw key."""
        where = STAGES.index((d.get("reached") or {}).get("stage", "planning"))
        check(where >= seen["reached"], "%s: the stage never goes back (%s after %s)" % (
            step, d.get("reached"), STAGES[seen["reached"]] if seen["reached"] >= 0 else "nothing"))
        seen["reached"] = max(seen["reached"], where)
        view = d.get("open") or {}
        counts = view.get("counts") or {}
        listed = view.get("items") or []
        # One list: the counts are its items'.
        check(counts.get("needs") == len([i for i in listed if i["needs"]])
              and counts.get("tabs", {}).get("decisions") == len([i for i in listed if i["needs"]
                                                                   and i["tab"] == "decisions"])
              and all(counts.get("blocks", {}).get(g) == len([i for i in listed if g in i["blocks"]])
                      for g in ("approve", "finish", "pr")),
              "%s: open.counts are the open list's own numbers (%s)" % (step, counts))
        # Nothing raw: every finding that needs the person is confirmed or observed; an unchecked one blocks nothing.
        found = [i for i in listed if i["kind"] == "finding"]
        check(all(i.get("verified") in ("confirmed", "observed") for i in found if i["needs"])
              and not [i for i in found if i.get("verified") == "unchecked" and i["blocks"]],
              "%s: only a finding checked against the code or seen in a test needs the person" % step)
        # The stops name the same items.
        stops = {s["code"]: s for s in d.get("needs_you") or []}
        serious = sorted(i["key"] for i in listed if i["kind"] == "finding" and i["needs"])
        check(sorted((stops.get("high_findings") or {}).get("keys") or []) == serious,
              "%s: the serious-findings stop names exactly the serious findings (%s vs %s)"
              % (step, (stops.get("high_findings") or {}).get("keys"), serious))
        plan_needed = sorted(i.get("id") for i in listed if i["kind"] == "plan_finding")
        stop_needed = sorted(x["key"] for x in (stops.get("plan_revise") or {}).get("items") or [])
        check(stop_needed == plan_needed, "%s: the plan review's stop asks the same findings the open list has "
                                          "(%s vs %s)" % (step, stop_needed, plan_needed))
        fixes = sorted(i["key"] for i in listed if i["kind"] == "fix")
        pend = stops.get("fixes_pending")
        check(bool(pend) == bool(fixes and not view.get("skipped")),
              "%s: the fixes-not-made stop stands exactly while fixes wait (%s, %s)" % (step, fixes, bool(pend)))
        g = gates()
        if built and g:
            # The chat is told the same findings, and the same serious ones.
            told = sorted(g.get("told") or [])
            check(told == sorted([i["key"] for i in found] + list(view.get("early") or []))
                  and sorted(g.get("told_needs") or []) == serious,
                  "%s: the chat is told the findings the open list has, the same ones serious (%s)" % (step, told))
            m = re.search(r"Findings open for the user to decide: (\d+|none)(?: \((\d+) high)?", g.get("line") or "")
            n_told = 0 if not m or m.group(1) == "none" else int(m.group(1))
            if not (view.get("early")):
                check(m and n_told == len(found)
                      and int(m.group(2) or 0) == len(serious),
                      "%s: the chat's count line says the same numbers (%r)" % (step, (g.get("line") or "")[:160]))
            # Finishing refuses on the serious findings first, then on the fixes not made: each named.
            holds = [i["key"] for i in listed if "finish" in i["blocks"] and i["kind"] == "finding"] or [
                i["key"] for i in listed if "finish" in i["blocks"]]
            refused = g.get("finish")
            check(bool(refused) == bool(holds)
                  and all(k in (refused or "") + (g.get("finish_printed") or "") for k in holds),
                  "%s: finishing refuses exactly on what the open list says holds it (%s; %r)"
                  % (step, holds, (refused or "")[:200]))
        # Titles are plain: no raw key, review name or id where a title is shown.
        shown = [i["title"] for i in listed] + [
            f.get("title") or "" for f in (d.get("findings") or {}).get("open") or []]
        shown += [x.get("label") or "" for s in d.get("needs_you") or [] for x in s.get("items") or []]
        check(not [t for t in shown if raw_key.search(t)], "%s: no title shows a raw key or id (%s)"
              % (step, [t for t in shown if raw_key.search(t)]))

    # ------------------------------------------------------------------ 1. Planning: answered on the rows, approved
    plan_f = lambda i, title, problem, criteria=(), severity="medium": {  # noqa: E731
        "id": i, "severity": severity, "status": "open", "title": title, "problem": problem, "consequence": "...",
        "suggestion": "...", "criteria": list(criteria)}
    round1 = [plan_f("PLAN-1", "An empty order list exports nothing at all", "A shop with no orders gets no file.",
                     ["A1"], "high"),
              plan_f("PLAN-2", "Dates in the export have no time zone", "Order dates are written without their zone.",
                     severity="high"),
              plan_f("PLAN-3", "The export has no size limit", "A large shop could export millions of rows.")]
    for words in ("Export orders as CSV for shop acme", "Q1: yes"):
        subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=e.env, capture_output=True,
                       text=True)
    e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(round1)})
    d = status()
    every_step("planning, the review's findings", d, built=False)
    check(sorted(i["id"] for i in items(d, "plan_finding", True)) == ["PLAN-1", "PLAN-2", "PLAN-3"]
          and d["open"]["counts"]["blocks"]["approve"] == 3,
          "planning: the plan review's three findings each need an answer and hold approving (%s)"
          % [i["key"] for i in items(d)])
    turns = len(turn_prompts(e, "plan"))
    for n, (fid, answer, text) in enumerate((("PLAN-1", "keep", "An empty shop gets a file with only the header row"),
                                             ("PLAN-2", "change", "Write every date in UTC with its offset"),
                                             ("PLAN-3", "keep", "Shops are small enough for now"))):
        out = last_json(e.flow("plan-answer", fid, answer, "--text", text, "--json"))
        d = status()
        every_step("planning, %s answered on its row" % fid, d, built=False)
        left = sorted(i["id"] for i in items(d, "plan_finding"))
        check(fid not in left and len(left) == 2 - n and out.get("needed") == left,
              "planning: %s answered on its row counts at once, and only the rest still ask (%s)" % (fid, left))
    check(len(turn_prompts(e, "plan")) == turns, "planning: answering on the rows started no planning chat turn")
    # Every finding answered: the open list holds approving on nothing, so approving must not refuse either.
    d = status()
    out = e.flow("approve", "--no-run", env={"FAKE_PLAN_REVIEW": "revise"}, expect=None)
    check(d["open"]["counts"]["blocks"]["approve"] > 0 or "Plan approved" in out,
          "planning: with every finding answered, approving agrees with the open list, which holds it on nothing "
          "(%s; approve says %r)" % (d["open"]["counts"]["blocks"], out.strip()[-260:]))
    # The plan revised with the answers; the next round rewords what was answered.
    round2 = [plan_f("PLAN-4", "No file is exported for an empty order list", "A shop with no orders gets no file at "
                     "all.", ["A1"], "high"),
              plan_f("PLAN-5", "The export size is not limited", "A very large shop could export millions of rows.")]
    review_env = {"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(round2), "FAKE_PLAN_ANSWER": "yes"}
    if "Plan approved" not in out:
        e.flow("revise-plan", env=review_env)
    d = status()
    every_step("planning, round 2", d, built=False)
    review = d["plan"]["review"]
    check(review.get("round") == 2 and "PLAN-4" in review.get("kept", []) and "PLAN-4" not in review.get("needed", []),
          "planning: round 2's rewording of a finding kept in round 1, at the same criterion, is kept, not asked (%s)"
          % {k: review.get(k) for k in ("round", "kept", "needed")})
    check(not items(d, "plan_finding", True),
          "planning: a finding answered in round 1 and reworded in round 2 never needs the person again, at most "
          "offered with the earlier answer (needs you: %s; offered: %s)"
          % ([i["key"] for i in items(d, "plan_finding", True)], sorted(review.get("earlier") or {})))
    for fid, offer in (review.get("earlier") or {}).items():
        # Asked again with the earlier answer beside it: the person keeps it in one click.
        e.flow("plan-answer", fid, offer["answer"], "--text", offer.get("text") or "as before")
    if review.get("earlier"):
        e.flow("revise-plan", env=review_env)
        d = status()
        every_step("planning, round 3", d, built=False)
        check(not items(d, "plan_finding", True), "planning: round 3 asks nothing answered before (%s)"
              % [i["key"] for i in items(d, "plan_finding", True)])
    out = e.flow("approve", "--no-run", env=review_env, expect=None)
    d = status()
    every_step("approved", d, built=False)
    check("Plan approved" in out and d["plan"]["approved"]
          and e.state("ABC-123")["stages"]["approve"].get("plan_review") == "answered",
          "planning: the plan is approved with its review answered, nothing skipped (%s)" % out.strip()[-200:])

    # ------------------------------------------------------------------ 2. The build: one row per problem
    reviews = {"review-bugs": [{"id": "BUG-1", "file": "calc.js", "line": 2, "severity": "high",
                                "title": "Archived orders are left out of the CSV export"}],
               "review-bugs-codex": [{"id": "CDX-1", "file": "calc.js", "line": 2, "severity": "medium",
                                      "title": "The CSV export skips orders once they are archived"}],
               "review-security": [{"id": "SEC-1", "file": "calc.js", "line": 1, "severity": "high",
                                    "title": "Any signed-in user can download another shop's orders"}],
               "review-usability": [{"id": "UX-1", "file": "calc.js", "line": 1, "severity": "low",
                                     "title": "The export button has no label for screen readers"}],
               "*": []}
    risks = os.path.join(e.count, "risks.json")

    def risk_rows(rows):
        json.dump({"md": "### Needs a decision\n\n| Risk | Level | What happens |\n|---|---|---|\n" + "".join(
            "| %s | Needs attention | %s |\n" % (r, w) for _, r, w in rows),
            "block": {"part": "risk", "decide": [{"id": i, "risk": r, "level": "Needs attention", "what": w}
                                                 for i, r, w in rows]}}, open(risks, "w"))
    # RK1 restates the archived-orders finding; RK2 is a risk of its own.
    risk_rows([("RK1", "Archived orders are missing from the CSV export",
                "Shops with archived orders get a shorter file."),
               ("RK2", "Large exports may time out for big shops", "A shop with many orders gets no file.")])
    # The review-fix loop leaves the two serious problems to the person; the confirmation folds the second review's
    # repeat under the first (skills/confirm-findings "Folding repeats"); the failing test shows the same problem.
    # The same-decisions pass, asked once the walkthrough is written, says RK1 is the archived-orders finding.
    build_env = {"FAKE_REVIEW_FINDINGS": json.dumps(reviews), "FAKE_AUTOFIX_DEFER": "BUG-1,CDX-1,SEC-1",
                 "FAKE_CONFIRM_FOLD": json.dumps({"CDX-1": {"same_as": "BUG-1"}}), "FAKE_T2": "fail",
                 "FAKE_SAME_DECISION": json.dumps({"risk:RK1|BUG-1@*": "decision"}),
                 "FAKE_RISKS": risks, "FAKE_T2_FIELDS": json.dumps({
                     "name": "Export a shop with archived orders",
                     "note": "the archived orders were missing from the file"})}
    since = len(events(e, "ABC-123"))
    e.flow("run", env=build_env, expect=None)
    d = status()
    every_step("built", d)
    lead = next((f for f in d["findings"]["open"] if f.get("id") == "BUG-1"), {})
    sec = next((f for f in d["findings"]["open"] if f.get("id") == "SEC-1"), {})
    rows = sorted(f.get("title") for f in d["findings"]["open"])
    check(lead and sec and len(d["findings"]["open"]) == 2,
          "built: two problems are two rows, the archived orders and the shop check (%s)" % rows)
    sources = [a.get("found_in") for a in lead.get("also") or []]
    check([a for a in lead.get("also") or [] if a.get("review") == "review-bugs-codex"]
          and ("test" in sources or [s for s in lead.get("scenarios") or [] if s.get("id") == "T2"]),
          "built: the second review's words and the failing test are 'also' on the archived-orders row (also: %s; "
          "tests: %s)" % ([(a.get("found_in"), a.get("review")) for a in lead.get("also") or []],
                          [s.get("id") for s in lead.get("scenarios") or []]))
    cards = ((d.get("record") or {}).get("choices") or {}).get("cards") or {}
    check((cards.get("risk:RK1", {}).get("under") or {}).get("finding") == lead.get("key")
          and "risk:RK1" not in [i["key"] for i in items(d)],
          "built: the walkthrough's risk that restates the archived-orders finding is placed under it, not asked on "
          "its own (%s)" % cards.get("risk:RK1"))
    check(not cards.get("risk:RK2", {}).get("under") and [i["key"] for i in items(d, "choice", True)] == ["risk:RK2"],
          "built: the risk of its own (large exports) is asked once, on its own, not hidden under a finding it does "
          "not restate (%s)" % cards.get("risk:RK2"))
    # The words placed RK1 at once; the same-decisions pass, started in the background once the run wrote the
    # walkthrough, answers for it, and its answer keeps it there.
    kept_at, deadline = os.path.join(folder, "record-checks", "same-decisions.json"), time.time() + 120

    def pass_said():
        try:
            return [v.get("same") for v in json.load(open(kept_at)).values() if v]
        except (OSError, ValueError):
            return []
    while time.time() < deadline and "decision" not in pass_said():
        time.sleep(0.2)
    d = status()
    cards = ((d.get("record") or {}).get("choices") or {}).get("cards") or {}
    check(e.n("same-decision") and "decision" in pass_said()
          and (cards.get("risk:RK1", {}).get("under") or {}).get("finding") == lead.get("key")
          and [i["key"] for i in items(d, "choice", True)] == ["risk:RK2"],
          "built: the same-decisions pass runs once the run wrote the walkthrough, and its answer keeps the restating "
          "risk under its finding (%s runs, said %s; %s)" % (e.n("same-decision"), pass_said(), cards.get("risk:RK1")))
    said = ready_count(since)
    check(said == len(items(d, "finding", True)),
          "built: the run's ready message says as many findings need a decision as the open list (%s vs %s)"
          % (said, len(items(d, "finding", True))))
    # The main chat while Flow works on the change: told the same findings, with the same serious ones.
    release = hold_lock(folder, "run", "run")
    try:
        subprocess.run([FLOW, "discuss", "--turn", "--message", "how many findings are left?"], cwd=e.repo,
                       env=e.env, capture_output=True, text=True)
    finally:
        release()
    told = (turn_prompts(e, "other") or [{}])[-1].get("prompt", "")
    n_rows, n_high = len(items(d, "finding")), len(items(d, "finding", True))
    check(("Findings open for the user to decide: %d (%d high" % (n_rows, n_high)) in told
          and all(i["key"] in told for i in items(d, "finding")),
          "built: the main chat's opening counts the open list's findings and serious ones (%s, %s: %r)"
          % (n_rows, n_high, re.findall(r"Findings open for the user to decide: [^.]*", told)))

    # ------------------------------------------------------------------ 3. Deciding never blocks deciding the rest
    seq = len(events(e, "ABC-123"))
    one = last_json(e.flow("decide", lead.get("key", "?"), "fix", "--reason", "Include archived orders in the export",
                           "--json"))
    d = status()
    every_step("first finding decided", d)
    check(one.get("status") == "pending" and not d.get("running") and not glob.glob(os.path.join(folder, ".lock*"))
          and not [x for x in events(e, "ABC-123")[seq:] if x["type"] == "command" and x.get("status") == "start"],
          "deciding: the first decision starts no work and holds no lock (%s)" % d.get("running"))
    two = last_json(e.flow("decide", sec.get("key", "?"), "drop", "--reason",
                           "Only a shop's admins can reach the export", "--json"))
    d = status()
    every_step("second finding decided", d)
    check(not two.get("queued") and two.get("decision") == "drop",
          "deciding: the second is decided at once, never queued behind the first (%s)" % two.get("queued"))
    for i in items(d, "finding", True):
        # A row still asking (one more row for the same problem): the person settles it as the same problem.
        e.flow("decide", i["key"], "note", "--reason", "The same problem as the archived orders", "--json")
    d = status()
    every_step("every finding decided", d)
    check(not items(d, "finding", True) and d["findings"]["fixes_due"]
          and [i["key"] for i in items(d, "fix")] == [lead.get("key")],
          "deciding: with every serious finding decided, the one fix waits to be made and is due (%s)"
          % [i["key"] for i in items(d, "fix")])

    # ------------------------------------------------------------------ 5, first half. Answering the risk
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env={k: e.env[k] for k in e.env if k.startswith("FLOW_")})
    code, risk = api.route("POST", "/api/decisions", {}, {
        "task": "ABC-123", "question": "Risk: Large exports may time out for big shops", "chosen": "Accept it",
        "why": "", "options": ["Fix it first", "Accept it"], "settles": None, "who": "user", "about": [],
        "kind": "process", "subject": "risk:RK2",
        "from": {"conversation": "plan", "turn": None, "quote": "A shop with many orders gets no file."}})
    d = status()
    every_step("risk answered", d)
    check(code == 200 and risk.get("subject") == "risk:RK2" and not items(d, "choice"),
          "the risk answered: nothing on the walkthrough is left to answer (%s)" % [i["key"] for i in items(d)])

    # ------------------------------------------------------------------ 4. The fixes made, a follow-up round
    e.flow("discuss", "--turn", "--new", "--message", "Make the fixes I decided now.")
    d = status()
    every_step("fixes made", d)
    check(not items(d, "fix") and d["next"]["action"] == "run",
          "follow-up: the fix is made, and the card re-checks the edit (%s)" % d["next"].get("action"))
    reworded = {"review-bugs": [{"id": "BUG-1", "file": "calc.js", "line": 2, "severity": "high",
                                 "title": "The CSV export leaves out archived orders"}],
                "review-bugs-codex": [{"id": "CDX-1", "file": "calc.js", "line": 2, "severity": "high",
                                       "title": "Orders that were archived never reach the CSV export"}],
                "review-security": [{"id": "SEC-1", "file": "calc.js", "line": 1, "severity": "high",
                                     "title": "A signed-in user can download the orders of another shop"}],
                "*": []}
    # The walkthrough regenerated by the round: both risks come back reworded, under the keys they had.
    risk_rows([("RK2", "Very large exports can time out for big shops", "A shop with many orders gets no file at all."),
               ("RK1", "The CSV export is missing archived orders", "Shops with archived orders get a shorter file.")])
    follow_env = dict(build_env, FAKE_REVIEW_FINDINGS=json.dumps(reworded), FAKE_T2="pass")
    bugs, since = e.n("review-bugs"), len(events(e, "ABC-123"))
    e.flow("run", env=follow_env, expect=None)
    d = status()
    every_step("follow-up round", d)
    check(e.n("review-bugs") > bugs, "follow-up: the reviews ran again on the fixed code")
    back = [f for f in d["findings"]["open"] if f.get("review") in ("review-bugs", "review-bugs-codex",
                                                                    "review-security")]
    check(not items(d, "finding", True) and not d["findings"]["blocking"]
          and all((f.get("earlier") or {}).get("tier") in ("carried", "earlier") for f in back),
          "follow-up: the decided findings raised again in other words need nobody; any still listed carries its "
          "earlier answer (%s)" % [(f.get("title"), (f.get("earlier") or {}).get("tier")) for f in back])
    said = ready_count(since)
    check(said == len(items(d, "finding", True)),
          "follow-up: the run's ready message says as many findings need a decision as the open list (%s vs %s)"
          % (said, len(items(d, "finding", True))))
    cards = ((d.get("record") or {}).get("choices") or {}).get("cards") or {}
    check((cards.get("risk:RK2") or {}).get("carried") and "risk:RK2" not in [i["key"] for i in items(d)],
          "the regenerated walkthrough: the answered risk, reworded, keeps its answer (%s)" % cards.get("risk:RK2"))
    check(not items(d, "choice"),
          "the regenerated walkthrough: the reworded risk that restates the decided finding asks nothing (%s)"
          % {k: v for k, v in cards.items() if k in [i["key"] for i in items(d, "choice")]})

    # A later plan review asks again about what was decided: a reworded round-1 finding and the decided fix.
    reviews_run = e.n("plan-review")
    # Round 2's offered answer, if any, took a round 3 before approving: the later review is a round after the last.
    rounds_run = (e.state("ABC-123")["stages"].get("plan-review") or {}).get("round", 0)
    e.flow("plan", "--reopen", "--open-only")
    d = status()
    every_step("plan reopened after the build", d)
    open(plan_md, "a").write("\nThe export's file name ends in .csv.\n")
    point = next((p["id"] for p in notes_points(folder) if p.get("finding") == lead.get("key")), "D1")
    later = [plan_f("PLAN-6", "Nothing is exported for an empty list of orders",
                    "A shop with no orders gets no file at all.", ["A1"], "high"),
             dict(plan_f("PLAN-7", "Archived orders are not in the export", "The plan does not say archived orders are "
                         "exported.", severity="high"), answered_by={"source": "discussion", "ref": point})]
    e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise", "FAKE_PLAN_FINDINGS": json.dumps(later)}, expect=None)
    d = status()
    every_step("a later plan review", d)
    review = d["plan"]["review"]
    check(e.n("plan-review") > reviews_run and review.get("round", 0) > rounds_run,
          "the later plan review ran (round %s)" % review.get("round"))
    check(not items(d, "plan_finding", True) and not review.get("needed")
          and "PLAN-6" in (review.get("kept") or []) + [s["id"] for s in review.get("synced") or []]
          and "PLAN-7" in [s["id"] for s in review.get("synced") or []],
          "the later plan review asks nothing already decided: the reworded finding is kept, the decided fix synced "
          "(%s)" % {k: review.get(k) for k in ("needed", "kept", "earlier")} + str(
              [s["id"] for s in review.get("synced") or []]))
    e.flow("plan", "--keep")
    d = status()
    every_step("the approved plan kept", d)

    # ------------------------------------------------------------------ 6. A change after the build
    runs = {n: e.n(n) for n in ("plan", "plan-review")}
    plan_turns = len(turn_prompts(e, "plan"))
    accepted = len(e.state("ABC-123")["stages"]["approve"].get("accepted") or [])
    shown_before = sorted(f["key"] for f in d["findings"]["open"])
    made = last_json(e.flow("change", "add the shop's name as the first column", "--json"))
    d = status()
    every_step("a change decided after the build", d)
    check(made.get("fix") == "pending" and [i for i in items(d, "fix") if i.get("source") == "change"]
          and [x for x in d["record"]["decisions"] if x["id"] == made.get("id")],
          "after the build: a change in what it does is a recorded decision plus one fix to make (%s)"
          % {k: made.get(k) for k in ("id", "fix", "after_build")})
    e.flow("discuss", "--turn", "--message", "Make the decided fixes.")
    text = open(plan_md).read()
    check("Other averages are unchanged." in text, "after the build: plan.md holds the criterion the person edits")
    open(plan_md, "w").write(text.replace("Other averages are unchanged.", "Other averages round to two places."))
    d = status()
    every_step("plan.md edited by hand", d)
    stop = next((x for x in d["needs_you"] if x["code"] == "plan_changed"), {})
    check(stop.get("action") == "change-match" and stop.get("blocks") is False and d["phase"] != "planning",
          "after the build: a hand edit of plan.md offers Make the code match, holds nothing, and the card stays (%s)"
          % {k: stop.get(k) for k in ("action", "blocks")})
    matched = last_json(e.flow("change", "--match-plan", "--json"))
    d = status()
    every_step("the hand edit made a decision", d)
    check(matched.get("after_build") == "plan_edit" and matched.get("fix") == "pending",
          "after the build: the hand edit becomes a recorded decision plus a fix (%s)"
          % {k: matched.get(k) for k in ("id", "fix", "after_build")})
    e.flow("discuss", "--turn", "--message", "Make the decided fixes.")
    since = len(events(e, "ABC-123"))
    e.flow("run", env=follow_env, expect=None)
    d = status()
    every_step("re-checked after the change", d)
    check({n: e.n(n) for n in runs} == runs and len(turn_prompts(e, "plan")) == plan_turns,
          "after the build: no plan session and no plan review round for the change")
    check(d["plan"]["approved"] and d["phase"] != "planning" and d["next"]["action"] not in ("plan", "approve")
          and [a.get("by") for a in e.state("ABC-123")["stages"]["approve"].get("accepted") or []][accepted:]
          and not [x for x in d["needs_you"] if x["code"] in ("plan_changed", "plan_revise", "change_of_direction")],
          "after the build: nothing is approved again; the approval takes the edits in itself")
    check(not d["findings"].get("error") and sorted(f["key"] for f in d["findings"]["open"]) == shown_before,
          "after the build: the card keeps showing the findings it showed (%s)" % sorted(
              f["key"] for f in d["findings"]["open"]))
    said = ready_count(since)
    check(said == len(items(d, "finding", True)),
          "after the build: the run's ready message says as many findings need a decision as the open list (%s vs "
          "%s)" % (said, len(items(d, "finding", True))))

    # ------------------------------------------------------------------ 7. Open the PR now, before the checks end
    release_at = os.path.join(e.count, "release-impact")
    open(e.repo + "/calc.js", "a").write("orders export: one more edit\n")
    run = subprocess.Popen([FLOW, "run"], cwd=e.repo, env=dict(e.env, FAKE_SLOW="review-impact", FAKE_SLOW_SECS="300",
                                                              FAKE_SLOW_UNTIL=release_at,
                                                              FAKE_REVIEW_FINDINGS=json.dumps(reworded)),
                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    run_out, head = "", None
    fixes_before, seen_events = e.n("autofix"), len(events(e, "ABC-123"))
    try:
        deadline = time.time() + 120
        while time.time() < deadline and (e.state("ABC-123")["stages"].get("review-impact") or {}).get(
                "status") != "running":
            time.sleep(0.3)
        d = status()
        check(any("still running" in x for x in (d.get("pr_now") or {}).get("left") or []),
              "the PR now: it is offered while the checks run, saying what still runs (%s)"
              % (d.get("pr_now") or {}).get("left"))
        out = e.flow("pr", "--now", expect=None)
        gh = os.path.join(e.count, "gh-calls")
        create = [l for l in (open(gh).read() if os.path.exists(gh) else "").splitlines() if l.startswith("pr create")]
        check(len(create) == 1 and "--draft" not in create[0] and "PR opened:" in out,
              "the PR now: a normal pull request opens while the checks run (%s)" % out.strip()[-200:])
        body = open(os.path.join(folder, "pr-body.md")).read() if os.path.exists(os.path.join(folder, "pr-body.md")) \
            else ""
        check(body and not re.search(r"skip|not run|still running|not done|not finished|pending|before .* finish",
                                     body, re.I), "the PR now: its text says nothing about the skip (%r)" % body[:200])
        head = e.git("rev-parse", "HEAD")
    finally:
        open(release_at, "w").close()
        try:
            run_out = run.communicate(timeout=300)[0]
        except subprocess.TimeoutExpired:
            run.kill()
            run_out = run.communicate()[0]
    d = status()
    every_step("after the PR opened", d)
    nags = ("high_findings", "fixes_pending", "rework_alarm", "test_needs_you", "verify_failed", "review_failed",
            "plan_changed", "plan_revise", "merges_unchecked")
    later = events(e, "ABC-123")[seen_events:]
    check(not [x for x in d["needs_you"] if x["code"] in nags] and d["open"]["counts"]["needs"] == 0
          and d["open"]["counts"]["blocks"] == {"approve": 0, "finish": 0, "pr": 0}
          and d["reached"]["stage"] == "in_review" and not [x for x in later if x["type"] == "needs_you"],
          "the PR now: afterwards nothing nags or stops about what was skipped, and the card is at its PR (%s, %s)"
          % ([x["code"] for x in d["needs_you"]], d["reached"]))
    check(e.n("autofix") == fixes_before and e.git("rev-parse", "HEAD") == head
          and not e.git("status", "--porcelain", "--", "calc.js"),
          "the PR now: the checks that ran on after it edit no code (%s)" % run_out.strip()[-200:])


def test_reporting_test():
    print("== a test pass the tester reports through Flow's tools: the card follows it, by name, from setup on")
    e = Env("test-reporting")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test")
    e.flow("test")
    folder = os.path.join(e.work, "review-feature")
    config = json.load(open(os.path.join(folder, "test-browser-mcp.json")))["mcpServers"]
    browser, flow = config["browser"], config.get("flow") or {}
    check(browser["args"][0].endswith("lib/flowmcpwatch.py") and "--limit" in browser["args"]
          and browser["args"][browser["args"].index("--") + 1:][:2] == ["npx", "-y"]
          and "--timeout-navigation" in browser["args"] and "--init-page" in browser["args"]
          and flow.get("args", [""])[0].endswith("lib/flowtestmcp.py"),
          "the test browser runs under Flow's watchdog, beside Flow's own reporting server (%r)" % sorted(config))
    prompt = open(e.count + "/test-last-prompt").read()
    check("call `scenario_started` with the scenario's id and name" in prompt
          and "`scenario_result` with its id, result" in prompt, "and the tester is told to call them")
    # The person reruns one scenario of the PR: held running so the card can be read while it sets up. The progress
    # file it reuses holds the last pass's results.
    open(os.path.join(folder, "test-progress.md"), "w").write("Set up acme: tester@example.com.\n- T1: pass\n- T2: pass\n")
    os.utime(os.path.join(folder, "test-progress.md"), (time.time() - 3600,) * 2)
    release = os.path.join(e.count, "release-test")
    run = subprocess.Popen([FLOW, "test", "--only", "T2"], cwd=e.repo, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           text=True, env=dict(e.env, FAKE_SLOW="test", FAKE_SLOW_UNTIL=release, FAKE_SLOW_SECS="120"))
    proc = None
    try:
        progress_file = os.path.join(folder, "progress.json")
        spec = os.path.join(folder, "test-reported.spec.json")
        detail = lambda: json.load(open(progress_file)).get("detail") or {}  # noqa: E731

        def until(test, secs=60):
            deadline = time.time() + secs
            while time.time() < deadline:
                try:
                    if test():
                        return True
                except (OSError, ValueError, KeyError, IndexError, TypeError):
                    pass
                time.sleep(0.2)
            return False
        check(until(lambda: e.n("test") == 2 and detail().get("now") == "setup"),
              "the rerun starts setting up (%r)" % (detail() if os.path.exists(progress_file) else None))
        d = detail()
        check(d["items"] == [{"id": "T2", "name": "empty", "state": "waiting"}],
              "its one scenario shows by the name the last report gave it, on a review card too (%r)" % d["items"])
        st = json.loads(e.flow("status", "--json"))["test"]["running"]
        check(st["only"] == ["T2"] and st["progress"] == {},
              "while it sets up, the card's run has no results yet, though the progress file holds the last pass's "
              "(%r)" % st)
        # The tester calls Flow's tools, as an agent does, through the server its config names.
        proc = subprocess.Popen([flow["command"]] + flow["args"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                text=True)

        def call(n, tool, **a):
            proc.stdin.write(json.dumps({"jsonrpc": "2.0", "id": n, "method": "tools/call",
                                         "params": {"name": tool, "arguments": a}}) + "\n")
            proc.stdin.flush()
            return json.loads(proc.stdout.readline())
        call(1, "scenario_started", id="T2", name="Empty list")
        check(until(lambda: [(i["id"], i["state"], i["name"]) for i in detail()["items"]] == [("T2", "trying", "empty")]
                    and detail()["now"] == "trying"),
              "a scenario started shows as the one being tried, within a moment (%r)" % detail())
        call(2, "scenario_result", id="T2", result="fail", summary="An empty list shows NaN.")
        check(until(lambda: json.load(open(progress_file)).get("count") == {"done": 1, "of": 1, "unit": "scenarios"}
                    and detail()["items"][0]["state"] == "fail"),
              "its result counts as soon as it is reported (%r)" % json.load(open(progress_file)).get("count"))
        check(json.loads(e.flow("status", "--json"))["test"]["running"]["progress"] == {"T2": "fail"},
              "and the card's run has this pass's result")
        check(json.load(open(spec))["scenarios"] == [{"id": "T2", "name": "empty"}], "the server knows the name too")
    finally:
        if proc:
            proc.stdin.close()
            proc.wait(timeout=10)
        open(release, "w").close()
        run.communicate(timeout=300)


def test_replay_record_test():
    print("== a test pass records each browser test as steps a replay can play; a rerun replaces only its own")
    e = Env("test-replay")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test")
    folder = os.path.join(e.work, "review-feature")
    replays = os.path.join(folder, "test-replays")
    # The stack's login file: its password is typed in the stream's sign-in, and never kept.
    login = os.path.join(FIXTURE_REPO, "stack", "test-login")
    open(login, "w").write("email=tester@example.com\npassword=acme-dev-pass\n")
    stream = os.path.join(HERE, "fixtures", "replay-stream.jsonl")
    try:
        extras = {"values": [{"label": "Team name", "value": "flow-test-acme-7k2", "fresh": True},
                             {"label": "Plan", "value": "Pro", "fresh": "yes"}]}
        cache = os.path.join(e.count, "cache")
        e.flow("test", env={"FAKE_TEST_STREAM": stream, "FAKE_TEST_EXTRAS": json.dumps(extras),
                            "FAKE_T2_FIELDS": json.dumps({"needs": "signed in,  with a team",
                                                          "setup": [{"method": "FETCH", "url": "/api/teams"}]}),
                            "FLOW_BROWSER": "cdp-local", "FLOW_CACHE_DIR": cache})
        users = json.load(open(os.path.join(e.count, "browser-users")))
        check(len(users) == 1 and users[0].endswith("-test.json")
              and not os.listdir(os.path.join(cache, "agent-browser", "users")),
              "a pass in Flow's shared browser says it uses it while it runs, and no longer once it ends (%s)" % users)
        logs = [os.path.join(folder, "logs", f) for f in os.listdir(os.path.join(folder, "logs"))
                if f.startswith("test-") and f.endswith(".log")]
        shown = "".join(open(f).read() for f in logs)
        check(logs and "acme-dev-pass" not in shown and "•••" in shown,
              "the test log hides the password the pass typed, where it showed it before (%d logs)" % len(logs))
        report = last_json_of(os.path.join(folder, "test-report.md"))
        t2 = [s for s in report["scenarios"] if s["id"] == "T2"][0]
        check("setup" not in t2 and t2["needs"] == "signed in, with a team"
              and report["values"] == [{"label": "Team name", "value": "flow-test-acme-7k2", "fresh": True},
                                       {"label": "Plan", "value": "Pro"}],
              "the report keeps a scenario's needs and its fresh values; a malformed setup or mark is dropped, the pass "
              "goes on (%r, %r)" % (t2, report.get("values")))
        files = sorted(os.listdir(replays)) if os.path.isdir(replays) else []
        t1 = json.load(open(os.path.join(replays, "T1.json"))) if "T1.json" in files else {}
        check(files == ["T1.json", "T2.json"], "one recording per browser test of the report, beside the videos (%s)"
              % files)
        check(t1.get("replayable") and t1["name"] == "average" and [s["name"] for s in t1["steps"]] == [
            "fill in the team", "create the team"] and t1["lead_in"][2].get("secret") == "login"
              and t1.get("fresh") == [{"label": "Team name", "value": "flow-test-acme-7k2"}],
              "T1's recording: its steps by name, its sign-in, its fresh value (%r)" % t1)
        check(not any("acme-dev-pass" in open(os.path.join(d, f), errors="replace").read()
                      for d, _, fs in os.walk(folder) for f in fs
                      if f.endswith(".json") or f.endswith(".jsonl") and not f.endswith(".activity.jsonl")),
              "the login file's password is in no recording and not in what was captured")
        t2r = json.load(open(os.path.join(replays, "T2.json")))
        check(t2r.get("needs") == "signed in, with a team" and "setup" not in t2r,
              "T2's recording says what it needs, in words (%r)" % t2r)
        # The person reruns T2 alone: a pass whose stream recorded only T2, differently.
        lines = open(stream).read().splitlines()
        start = next(i for i, l in enumerate(lines) if "mcp__flow__scenario_result" in l and '"T1"' in l) + 2
        end = next(i for i, l in enumerate(lines) if "mcp__flow__scenario_started" in l and '"X1"' in l)
        only_t2 = os.path.join(e.count, "t2-stream.jsonl")
        open(only_t2, "w").write("\n".join(lines[:5] + [l.replace("Need help?", "Need more help?") if '"tool_result"' in l
                                                        else l for l in lines[start:end]]) + "\n")
        open(os.path.join(replays, "X9.json"), "w").write('{"replay": 1}')
        before = open(os.path.join(replays, "T1.json")).read()
        e.flow("test", "--only", "T2", env={"FAKE_TEST_STREAM": only_t2})
        t2r = json.load(open(os.path.join(replays, "T2.json")))
        check(sorted(os.listdir(replays)) == ["T1.json", "T2.json"]
              and open(os.path.join(replays, "T1.json")).read() == before
              and t2r["steps"][0]["actions"][0]["target"][-1]["name"] == "Need more help?",
              "a rerun of T2 replaces T2's recording, keeps T1's, and drops a malformed file (%s)"
              % sorted(os.listdir(replays)))
        # A rerun whose stream recorded nothing for T2 (its video failed): T2's old recording goes, as stale.
        e.flow("test", "--only", "T2")
        check(sorted(os.listdir(replays)) == ["T1.json"], "a rerun with no video of T2 leaves it no recording (%s)"
              % sorted(os.listdir(replays)))
    finally:
        os.unlink(login)


def last_json_of(path):
    blocks = re.findall(r"```json[^\n]*\n(.*?)\n```", open(path).read(), re.S)
    return json.loads(blocks[-1])


class ReplayStandIn:
    """Flow's browser's debugging address and the slot's API, both stood in by one local server: /json/version and
    /json/list (the replay's tab while `tab_open`), and the app's API a replay's setup requests reach (/api/sessions
    signs in with the login file's email and password and answers a token; /api/teams, with that token, makes a team,
    or answers `teams_status` when it isn't 201). Every request is kept in `seen`."""

    def __init__(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        stand = self
        self.seen, self.tab_open, self.teams_status = [], True, 201

        class Handler(BaseHTTPRequestHandler):
            def answer(self, code, body):
                raw = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                if self.path == "/json/version":
                    return self.answer(200, {"Browser": "StandIn/1.0"})
                if self.path == "/json/list":
                    return self.answer(200, [{"id": "TAB-1", "type": "page"}] if stand.tab_open else [])
                self.answer(404, {})

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"null")
                stand.seen.append({"path": self.path, "body": body, "auth": self.headers.get("Authorization")})
                if self.path == "/api/sessions":
                    ok = body == {"email": "tester@example.com", "password": "acme-dev-pass"}
                    return self.answer(200 if ok else 401, {"token": "tok-1"} if ok else {})
                if self.path == "/api/teams" and self.headers.get("Authorization") == "Bearer tok-1":
                    return self.answer(stand.teams_status, {"data": {"id": 7}})
                self.answer(403, {})

            def log_message(self, *a):
                pass
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()


def replay_play_test():
    print("== flow replay plays a browser test again in Flow's browser: fresh values, its setup or an agent, a step "
          "that can't be done, Stop, take over, one user of the browser at a time")
    e = Env("replay-play")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("one\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("two\n")
    e.commit("change")
    e.flow("review", "--no-triage", "--no-test")
    task = "review-feature"
    folder = os.path.join(e.work, task)
    cache = os.path.join(e.count, "cache")
    browser_dir = os.path.join(cache, "agent-browser")
    stand = ReplayStandIn()
    login = os.path.join(FIXTURE_REPO, "stack", "test-login")
    open(login, "w").write("email=tester@example.com\npassword=acme-dev-pass\n")
    e.env.update(FLOW_CACHE_DIR=cache, FLOW_CDP_ENDPOINT=stand.url, FAKE_SLOT_API=stand.url,
                 FLOW_REPLAY_PACE="0",
                 FLOW_REPLAY_PLAYER=json.dumps(["/usr/bin/python3", os.path.join(HERE, "fake_agent.py"), "player"]))
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowplay
    import flowreplay
    target = lambda role, name: [{"by": "role", "role": role, "name": name}]  # noqa: E731
    t1 = {"replay": 1, "id": "T1", "name": "Create a team", "recorded": "2026-12-18T10:00:00", "replayable": True,
          "app": "http://localhost:8101", "api": "http://localhost:8101",
          "start": "http://localhost:8101/teams",
          "lead_in": [{"do": "goto", "url": "http://localhost:8101/login"},
                      {"do": "fill", "target": target("textbox", "Email"), "text": "tester@example.com"},
                      {"do": "fill", "target": target("textbox", "Password"), "secret": "login"},
                      {"do": "click", "target": target("button", "Sign in")}],
          "steps": [{"name": "fill in the team", "actions": [
                        {"do": "fill", "target": target("textbox", "Team name"), "text": "flow-test-acme-7k2"}]},
                    {"name": "create the team", "actions": [
                        {"do": "click", "target": target("button", "Create team")},
                        {"do": "wait", "target": [{"by": "text", "text": "flow-test-acme-7k2 created"}],
                         "state": "visible"}]}],
          "setup": [{"method": "POST", "url": "/api/sessions",
                     "body": {"email": "{{login_email}}", "password": "{{login_password}}"}, "save": {"token": "token"}},
                    {"method": "POST", "url": "/api/teams", "headers": {"Authorization": "Bearer {{token}}"},
                     "body": {"name": "flow-test-acme-7k2"}, "what": "the team"}],
          "fresh": [{"label": "Team name", "value": "flow-test-acme-7k2"}]}
    t2 = dict({k: v for k, v in t1.items() if k not in ("setup",)}, id="T2", name="Find the team",
              needs="signed in, with a team named flow-test-acme-7k2")
    x1 = {"replay": 1, "id": "X1", "name": "Open an order and come back", "recorded": "2026-12-18T10:00:00",
          "replayable": False, "why": "it does something in the browser Flow can't repeat step by step"}
    os.makedirs(os.path.join(folder, "test-replays"), exist_ok=True)
    for rec in (t1, t2, x1):
        check(flowreplay.validate(rec), "the stand-in recording %s holds the documented shape" % rec["id"])
        json.dump(rec, open(os.path.join(folder, "test-replays", rec["id"] + ".json"), "w"))
    events = os.path.join(folder, "events.jsonl")

    def replays(after=0):
        lines = open(events).read().splitlines() if os.path.exists(events) else []
        return [x for x in (json.loads(l) for l in lines[after:]) if x.get("type") == "replay"]

    def mark():
        return len(open(events).read().splitlines()) if os.path.exists(events) else 0

    def state(sid):
        return json.load(open(os.path.join(folder, "replays", sid + ".json")))

    try:
        # The whole replay: its setup sent again with a fresh team name, then every step, about a second apart.
        at = mark()
        out = e.flow("replay", task, "T1")
        seen = replays(at)
        plan = json.load(open(os.path.join(e.count, "player-plan.json")))
        made = [s for s in stand.seen if s["path"] == "/api/teams"][-1]["body"]["name"]
        check([x["state"] for x in seen] == ["started", "setting_up", "step", "step", "ended"]
              and seen[0]["steps"] == ["fill in the team", "create the team"] and seen[0]["of"] == 2
              and seen[1]["how"] == "requests" and [x.get("step") for x in seen[2:4]] == [1, 2]
              and seen[2]["step_name"] == "fill in the team" and seen[-1]["why"] == "done"
              and seen[-1]["message"] == "The replay played every step.",
              "a replay reports started (its step names), its setup, step n of N, and how it ended (%s)"
              % [(x["state"], x.get("why")) for x in seen])
        check(re.match(r"^flow-test-acme-[a-z0-9]{3}$", made) and made != "flow-test-acme-7k2"
              and [s["body"] for s in stand.seen if s["path"] == "/api/sessions"][-1]
              == {"email": "tester@example.com", "password": "acme-dev-pass"},
              "its setup signs in with the login file and makes the team with a new name of the same shape (%s)"
              % made)
        check(plan["steps"][0]["actions"][0]["text"] == made
              and plan["steps"][1]["actions"][1]["target"][0]["text"] == made + " created"
              and plan["start"] == "http://slot1.localhost:8201/teams"
              and plan["lead_in"][0]["url"] == "http://slot1.localhost:8201/login"
              and plan["secrets"] == {"login": "acme-dev-pass"} and plan["pace_ms"] == 0,
              "the steps type and look for the new name everywhere, at the app's address now, and the player gets "
              "the login password to type (%s)" % json.dumps(plan)[:300])
        check(state("T1")["state"] == "done" and state("T1")["recording"] == "2026-12-18T10:00:00"
              and state("T1")["set_up"] == "requests" and "pid" not in state("T1")
              and re.match(r"^[0-9a-f]{12}$", state("T1").get("run") or ""),
              "the outcome is kept per test, with the recording it played and which replay it was (%s)" % state("T1"))
        first_run = state("T1")["run"]
        leftovers = [f for f in os.listdir(os.path.join(folder, "replays")) if f.startswith(".play-")]
        kept = open(events).read() + json.dumps(state("T1")) + "".join(
            open(os.path.join(folder, "logs", f)).read() for f in os.listdir(os.path.join(folder, "logs"))
            if f.startswith("replay-"))
        check(not leftovers and "acme-dev-pass" not in kept and not flowplay.current(browser_dir),
              "the player's plan is gone once it read it, no password is in the events, the state or the log, and "
              "the browser is free again (%s)" % leftovers)
        check("Step 2 of 2: create the team" in out and "The replay played every step." in out,
              "in a terminal it says each step as it goes (%s)" % out.strip()[-200:])
        # The setup fails: an agent makes what it needs true with the same fresh name, then it plays.
        stand.teams_status = 422
        at = mark()
        e.flow("replay", task, "T1")
        seen = replays(at)
        prompt = open(os.path.join(e.count, "replay-setup-prompt.txt")).read()
        made = [s for s in stand.seen if s["path"] == "/api/teams"][-1]["body"]["name"]
        check([x.get("how") for x in seen if x["state"] == "setting_up"] == ["requests", "agent"]
              and seen[-1]["why"] == "done" and state("T1")["set_up"] == "agent"
              and state("T1")["run"] != first_run,
              "its setup failing, an agent sets it up instead and the replay plays, a replay of its own (%s)"
              % [(x["state"], x.get("how"), x.get("why")) for x in seen])
        check("“the team” of its setup didn't work: the app answered 422" in prompt and "Team name: %s" % made in prompt
              and "acme-dev-pass" not in prompt and "Mode: replay setup" in prompt,
              "the agent is told why the setup failed, the new values, and where the login file is, never the password")
        # The agent can't either: "Couldn't set up this test", and nothing plays.
        players = e.n("player")
        at = mark()
        e.flow("replay", task, "T1", env={"FAKE_REPLAY_AGENT": "fail"}, expect=1)
        seen = replays(at)
        check(seen[-1]["why"] == "setup" and seen[-1]["message"] == "Couldn't set up this test: No team could be made: "
              "the app says the plan is full" and e.n("player") == players and state("T1")["state"] == "setup",
              "setup and the fallback both failing end it as Couldn't set up this test, with the agent's reason, "
              "before any step (%s)" % seen[-1].get("message"))
        stand.teams_status = 201
        # A test with only `needs`: the agent sets it up.
        at = mark()
        e.flow("replay", task, "T2")
        seen = replays(at)
        check([x.get("how") for x in seen if x["state"] == "setting_up"] == ["agent"] and seen[-1]["why"] == "done"
              and "signed in, with a team named flow-test-acme-" in open(
                  os.path.join(e.count, "replay-setup-prompt.txt")).read(),
              "a test whose setup is only words is set up by the agent from them")
        # A step that can't be done ends it there, naming the step, and the page is left as it is.
        at = mark()
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:2"}, expect=1)
        seen = replays(at)
        check(seen[-1]["why"] == "broke" and seen[-1]["step"] == 2 and seen[-1]["message"]
              == "Couldn't do step 2, create the team: no Save button on the page" and state("T1")["state"] == "broke"
              and state("T1")["step"] == 2 and state("T1")["reason"] == "no Save button on the page",
              "a step that can't be done ends the replay there: the step, its name and why (%s)" % seen[-1])
        at = mark()
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "signin"}, expect=1)
        check(replays(at)[-1]["message"] == "Couldn't set up this test: the sign-in didn't work: no Sign in button on "
              "the page", "a sign-in that doesn't work is a setup that didn't, not a step (%s)" % replays(at)[-1])

        # Stop mid-replay: the player is stopped at once, the replay ends where it was.
        def started_player(how, sid="T1"):
            pid_file = os.path.join(e.count, "player-pid")
            if os.path.exists(pid_file):
                os.unlink(pid_file)
            at = mark()
            proc = subprocess.Popen([FLOW, "replay", task, sid], cwd=e.repo,
                                    env=dict(e.env, FAKE_PLAYER=how), stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True)
            deadline = time.time() + 60
            while time.time() < deadline and not (os.path.exists(pid_file) and open(pid_file).read()):
                time.sleep(0.05)
            return proc, at, int(open(pid_file).read())

        proc, at, player = started_player("hang:1")
        busy = e.flow("replay", task, "--status", "--json")
        busy_words = e.flow("replay", task, "--status")
        began = time.time()
        out = e.flow("replay", task, "--stop")
        took = time.time() - began
        proc.wait(timeout=30)
        seen = replays(at)
        check('"state": "playing"' in busy and '"step": 1' in busy,
              "while it plays, its status says which test and step (%s)" % busy.strip()[:200])
        check(busy_words.startswith("Replaying Create a team now, step 1 of 2.\n"),
              "and so do its plain words (%s)" % busy_words.strip()[:120])
        check("The replay stopped where it was." in out and not pid_alive(player) and seen[-1]["why"] == "stopped"
              and seen[-1]["step"] == 1 and seen[-1]["message"] == "Replay stopped at step 1 of 2." and took < 10
              and [x["state"] for x in seen].count("ended") == 1 and not flowplay.current(browser_dir),
              "Stop ends it at once where it was: its player stopped, the browser free (%.1f s, %s)"
              % (took, seen[-1].get("message")))
        kept = json.load(open(os.path.join(folder, "replays", "T1.json")))
        check(kept["state"] == "stopped" and kept["step"] == 1 and "step_name" not in kept and "pid" not in kept,
              "its state file keeps how it ended in the documented shape (%s)" % sorted(kept))
        # Pause and take over: the same, and the browser is the person's until they close the replay.
        proc, at, player = started_player("hang:2")
        out = e.flow("replay", task, "--stop", "--take-over")
        proc.wait(timeout=30)
        seen = replays(at)
        mine = flowplay.held(browser_dir)
        status = json.loads(e.flow("replay", task, "--status", "--json"))
        check(seen[-1]["why"] == "taken_over" and seen[-1]["message"] == "You took over at step 2 of 2."
              and not pid_alive(player) and mine and mine["state"] == "yours" and mine["tab"] == "TAB-1"
              and status["now"] == {"state": "yours", "scenario": "T1", "name": "Create a team", "tab": "TAB-1"},
              "Pause and take over ends it at once and the browser is the person's, in the replay's tab (%s, %s)"
              % (seen[-1].get("message"), status.get("now")))
        stand.tab_open = False
        check(flowplay.held(browser_dir) is None, "the person's turn ends when the replay's tab is closed")
        stand.tab_open = True
        proc, at, player = started_player("hang:1")
        e.flow("replay", task, "--stop", "--take-over")
        proc.wait(timeout=30)
        check("Done with the replay" in e.flow("replay", task, "--stop") and flowplay.held(browser_dir) is None,
              "closing the replay they took over ends the person's turn")
        flowplay.set_current(browser_dir, {"state": "yours", "task": task, "scenario": "T1", "name": "Create a team",
                                           "endpoint": stand.url, "tab": "TAB-1",
                                           "since": time.time() - flowplay.HOLD_MAX_S - 1})
        check(flowplay.held(browser_dir) is None and not flowplay.current(browser_dir),
              "a turn never closed ends by itself after an hour")
        out = e.flow("replay", task, "X1", expect=1)
        check("Can't replay this test: it does something in the browser Flow can't repeat step by step." in out,
              "a test whose recording was refused says why it can't be replayed (%s)" % out.strip()[-160:])
        # Claude in Chrome, with no Flow browser open: no replay, and why.
        with machine_settings({"browser": "chrome-extension"}):
            env = {k: v for k, v in e.env.items() if k != "FLOW_CDP_ENDPOINT"}
            r = subprocess.run([FLOW, "replay", task, "T1"], cwd=e.repo, env=env, capture_output=True, text=True)
            view = json.loads(subprocess.run([FLOW, "replay", task, "--status", "--json"], cwd=e.repo, env=env,
                                             capture_output=True, text=True).stdout)
        check(r.returncode == 1 and "this machine uses Claude in Chrome" in r.stderr and not view["offered"]
              and "Claude in Chrome" in view["why_not"],
              "with Claude in Chrome and no Flow browser, replay isn't offered, and a line says why (%s)"
              % r.stderr.strip()[-160:])
        check(view["tests"]["X1"] == {"name": "Open an order and come back", "replayable": False,
                                      "why": "it does something in the browser Flow can't repeat step by step"}
              and view["tests"]["T1"]["steps"] == ["fill in the team", "create the team"]
              and view["tests"]["T1"]["last"]["state"] == "taken_over" and view["tests"]["T1"]["last"]["current"],
              "its status lists each recorded test, why one can't be replayed, and each one's last replay")
        # One user of the whole browser at a time (design.md section 43): a replay asked for while a test pass or a
        # chat turn uses a tab of Flow's browser waits for it, says so once, and plays once it ends. Never refused.
        import flowres
        for kind in ("test", "chat"):
            at = mark()
            with flowres.phase(folder, {"browser": "tab"}, "running." + kind, command=kind,
                               scopes={"browser": browser_dir}):
                p = subprocess.Popen([FLOW, "replay", task, "T1"], cwd=e.repo, env=e.env, stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, text=True)
                waited = said_waiting(e, task, at, alive=lambda: p.poll() is None)
                meanwhile = replays(at)
            out = p.communicate(timeout=FLOW_TIMEOUT_S)[0]
            check([x["state"] for x in waited] == ["started"] and not meanwhile and p.returncode == 0
                  and "Press Ctrl+C to cancel." in out and "The replay played every step." in out,
                  "a %s using the browser: the replay waits for it, says so once, then plays (%r)"
                  % (kind, out.strip()[-200:]))
        # The service: the routes the app calls.
        import flowapi
        api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env=e.env, browser_dir=browser_dir)
        code, got = api.route("GET", "/api/tasks/%s/replay" % task, {}, None)
        check(code == 200 and got["offered"] and set(got["tests"]) == {"T1", "T2", "X1"},
              "GET /api/tasks/<t>/replay: the card's recordings and their replays")
        code, got = api.route("POST", "/api/tasks/%s/replay/stop" % task, {}, {})
        check(code == 200 and got == {"result": "not running"}, "POST …/replay/stop with nothing playing (%s)" % got)
        # A replay that played every step leaves its page: the person takes it over there (the app's Take over).
        e.flow("replay", task, "T1")
        kept = state("T1")
        code, got = api.route("POST", "/api/tasks/%s/replay/stop" % task, {}, {"take_over": True, "scenario": "T1"})
        mine = flowplay.held(browser_dir)
        view = json.loads(e.flow("replay", task, "--status", "--json"))
        check(kept["state"] == "done" and kept["tab"] == "TAB-1" and got == {"result": "taken_over"} and mine
              and mine["state"] == "yours" and mine["tab"] == "TAB-1" and mine["name"] == "Create a team"
              and view["now"] == {"state": "yours", "scenario": "T1", "name": "Create a team", "tab": "TAB-1"}
              and view["tests"]["T1"]["last"]["state"] == "done",
              "a replay that ended is taken over where it left its page, and Flow's own test runs wait (%s, %s)"
              % (got, mine))
        code, got = api.route("POST", "/api/tasks/%s/replay/stop" % task, {}, {})
        check(got == {"result": "closed"} and flowplay.held(browser_dir) is None,
              "closing that replay ends the person's turn (%s)" % got)
        stand.tab_open = False
        e.flow("replay", task, "T1")
        code, got = api.route("POST", "/api/tasks/%s/replay/stop" % task, {}, {"take_over": True, "scenario": "T1"})
        stand.tab_open = True
        check(got == {"result": "not running"} and flowplay.held(browser_dir) is None,
              "a replay whose page was closed since has nothing to take over (%s)" % got)
    finally:
        os.unlink(login)
        stand.close()


def replay_broke_test():
    print("== a replay that couldn't do a step is called out on the test, its behaviour and what needs you, starts "
          "nothing by itself, and stays until the person's Test again")
    e = Env("replay-broke")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-92")
    e.flow("plan", "TEST-92", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": False}):
        e.flow("approve")
        e.flow("run")
    task = "TEST-92"
    folder = os.path.join(e.work, task)
    background_done(folder)
    cache = os.path.join(e.count, "cache")
    browser_dir = os.path.join(cache, "agent-browser")
    stand = ReplayStandIn()
    login = os.path.join(FIXTURE_REPO, "stack", "test-login")
    open(login, "w").write("email=tester@example.com\npassword=acme-dev-pass\n")
    e.env.update(FLOW_CACHE_DIR=cache, FLOW_CDP_ENDPOINT=stand.url, FAKE_SLOT_API=stand.url, FLOW_REPLAY_PACE="0",
                 FLOW_REPLAY_PLAYER=json.dumps(["/usr/bin/python3", os.path.join(HERE, "fake_agent.py"), "player"]))
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    import flowplay
    go = lambda name: [{"do": "goto", "url": "http://localhost:8101/%s" % name}]  # noqa: E731
    rec = {"replay": 1, "id": "T1", "name": "average", "recorded": "2026-12-18T10:00:00", "replayable": True,
           "app": "http://localhost:8101", "start": "http://localhost:8101/average", "lead_in": [],
           "steps": [{"name": "open the average page", "actions": go("average")},
                     {"name": "show the average", "actions": go("average?of=2,4")}]}
    os.makedirs(os.path.join(folder, "test-replays"), exist_ok=True)
    json.dump(rec, open(os.path.join(folder, "test-replays", "T1.json"), "w"))

    def status():
        return json.loads(e.flow("status", "--json"))

    def scenario(s, sid):
        return next((x for x in s["test"]["scenarios"] if x["id"] == sid), {})

    def counters():
        out = {}
        for f in os.listdir(e.count):
            try:
                out[f] = int(open(os.path.join(e.count, f)).read())
            except (OSError, ValueError):
                pass
        return {k: v for k, v in out.items() if k != "player"}

    try:
        before = status()
        b = {x["id"]: x for x in before["record"]["behaviours"]}
        check(b["A2"]["status"] == "proven" and not scenario(before, "T1").get("replay_broke")
              and not [i for i in before["open"]["items"] if i["kind"] == "replay"],
              "before: the behaviour T1 proves is proven, and nothing is called out (%s)" % b["A2"]["status"])
        agents = counters()
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:2"}, expect=1)
        time.sleep(0.5)
        check(counters() == agents,
              "the replay that broke started no test pass and no agent of any kind (%s)"
              % {k: (agents.get(k), v) for k, v in counters().items() if agents.get(k) != v})
        s = status()
        c = scenario(s, "T1").get("replay_broke") or {}
        check(c.get("step") == 2 and c.get("of") == 2 and c.get("name") == "show the average"
              and c.get("reason") == "no Save button on the page" and scenario(s, "T1").get("result") == "pass",
              "the test says its replay broke at step 2, with why, and its result is still its own: not a failure (%s)"
              % c)
        items = [i for i in s["open"]["items"] if i["kind"] == "replay"]
        stop = next((n for n in s["needs_you"] if n["code"] == "replay_broke"), None)
        check(items == [{"kind": "replay", "key": "replay:T1", "title": "average", "tab": "evidence", "source": "replay",
                         "needs": True, "blocks": [], "id": "T1", "step": 2, "of": 2,
                         "reason": "no Save button on the page"}]
              and s["open"]["counts"]["tabs"]["evidence"] >= 1 and stop and stop["blocks"] is False
              and stop["label"] == "average" and s["phase"] != "needs_you",
              "it joins what needs you on the card, on Behaviour, and holds nothing (%s, %s)" % (items, stop))
        ev = next(x for x in s["record"]["evidence"] if x["id"] == "test:T1")
        b = {x["id"]: x for x in s["record"]["behaviours"]}
        check(ev.get("replay_broke", {}).get("step") == 2 and b["A2"]["status"] != "proven"
              and "The replay of the test \u201caverage\u201d broke at step 2: no Save button on the page." in
              (b["A2"].get("why_not") or ""),
              "the behaviour it proves is not proven meanwhile, and says why (%s: %s)"
              % (b["A2"]["status"], b["A2"].get("why_not")))
        # It stays across restarts and sessions: it is a file, read by every status, and a replay that is stopped or
        # taken over leaves it as it is.
        proc = subprocess.Popen([FLOW, "replay", task, "T1"], cwd=e.repo, env=dict(e.env, FAKE_PLAYER="hang:1"),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        pid_file = os.path.join(e.count, "player-pid")
        deadline = time.time() + 60
        while time.time() < deadline and not (os.path.exists(pid_file) and open(pid_file).read()):
            time.sleep(0.05)
        e.flow("replay", task, "--stop")
        proc.wait(timeout=30)
        s = status()
        check(json.load(open(os.path.join(folder, "replays", "T1.json")))["state"] == "stopped"
              and scenario(s, "T1").get("replay_broke", {}).get("step") == 2,
              "replayed again and stopped: the last replay says stopped, the call-out stays")
        # The code moved on since the tests ran: the home service's reads start no test pass (design.md section 18).
        open(e.repo + "/calc.js", "a").write("more\n")
        e.commit("more")
        s = status()
        check(not scenario(s, "T1").get("fresh") and scenario(s, "T1").get("replay_broke"),
              "(T1 is out of date on the code too, and still called out)")
        api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env=e.env, browser_dir=browser_dir)
        tests = counters().get("test")
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
        try:
            for _ in range(2):
                api._cache.clear()
                api.status(task, max_age=0)
            deadline = time.time() + 30
            while time.time() < deadline and api.lock_holders(flowapi.Path(folder)):
                time.sleep(0.2)
        finally:
            os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        ran_before = scenario(before, "T1").get("ran_at")
        s = status()
        check(counters().get("test") == tests and not os.path.exists(os.path.join(e.count, "test-only"))
              and scenario(s, "T1").get("ran_at") == ran_before and scenario(s, "T1").get("replay_broke"),
              "with its tests out of date, the home service tests nothing by itself: T1 stays called out (%s -> %s "
              "passes)" % (tests, counters().get("test")))
        # The person's Test again: a finished pass of that test clears it.
        e.flow("test", "--only", "T1")
        s = status()
        check(not scenario(s, "T1").get("replay_broke") and not [i for i in s["open"]["items"] if i["kind"] == "replay"]
              and not [n for n in s["needs_you"] if n["code"] == "replay_broke"],
              "Test again on it, finished: the call-out is gone from the test, the behaviour and what needs you")
        # A replay that plays every step clears one too. (The stand-in pass recorded no video, so T1 lost its
        # recording; a real pass records it again.)
        json.dump(rec, open(os.path.join(folder, "test-replays", "T1.json"), "w"))
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:1"}, expect=1)
        check(scenario(status(), "T1").get("replay_broke", {}).get("step") == 1, "(broke again, at step 1)")
        e.flow("replay", task, "T1")
        check(not scenario(status(), "T1").get("replay_broke") and not os.path.exists(flowplay.callout_path(folder, "T1")),
              "a later replay that plays every step shows the recording matches again: the call-out goes")
        # A newer recording replaces the one it broke on.
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:2"}, expect=1)
        json.dump(dict(rec, recorded="2026-12-19T09:00:00"), open(os.path.join(folder, "test-replays", "T1.json"), "w"))
        check(not scenario(status(), "T1").get("replay_broke"), "a newer recording of the test: no call-out")
        # Couldn't set it up: said on the replay only, the test and its behaviour not marked.
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "signin"}, expect=1)
        s = status()
        check(json.load(open(os.path.join(folder, "replays", "T1.json")))["state"] == "setup"
              and not scenario(s, "T1").get("replay_broke") and not [i for i in s["open"]["items"]
                                                                       if i["kind"] == "replay"],
              "a setup that didn't work marks neither the test nor its behaviour")
    finally:
        os.unlink(login)
        stand.close()


def replay_broke_narrow_test():
    print("== a pass inside a run the person started leaves out a test whose replay broke: the test keeps its result, "
          "recording, video and call-out; the person's own Test again includes it; a run after new commits tests nothing")
    e = Env("replay-broke-narrow")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-94")
    e.flow("plan", "TEST-94", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": False}):
        e.flow("approve")
        e.flow("run")
    task = "TEST-94"
    folder = os.path.join(e.work, task)
    cache = os.path.join(e.count, "cache")
    stand = ReplayStandIn()
    login = os.path.join(FIXTURE_REPO, "stack", "test-login")
    open(login, "w").write("email=tester@example.com\npassword=acme-dev-pass\n")
    e.env.update(FLOW_CACHE_DIR=cache, FLOW_CDP_ENDPOINT=stand.url, FAKE_SLOT_API=stand.url, FLOW_REPLAY_PACE="0",
                 FLOW_REPLAY_PLAYER=json.dumps(["/usr/bin/python3", os.path.join(HERE, "fake_agent.py"), "player"]))
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    go = lambda name: [{"do": "goto", "url": "http://localhost:8101/%s" % name}]  # noqa: E731
    rec = {"replay": 1, "id": "T1", "name": "average", "recorded": "2026-12-18T10:00:00", "replayable": True,
           "app": "http://localhost:8101", "start": "http://localhost:8101/average", "lead_in": [],
           "steps": [{"name": "open the average page", "actions": go("average")},
                     {"name": "show the average", "actions": go("average?of=2,4")}]}
    recording = os.path.join(folder, "test-replays", "T1.json")
    video = os.path.join(folder, "test-videos", "T1.webm")
    os.makedirs(os.path.dirname(recording), exist_ok=True)
    json.dump(rec, open(recording, "w"))

    def status():
        return json.loads(e.flow("status", "--json"))

    def t1(s):
        return next((x for x in s["test"]["scenarios"] if x["id"] == "T1"), {})

    def ran():
        return json.load(open(os.path.join(folder, "state.json")))["stages"]["test"].get("scenario_ran") or {}

    def count(name):
        p = os.path.join(e.count, name)
        return open(p).read().strip() if os.path.exists(p) else None

    def stopped_partway():
        # The run's test stage stopped before it finished: the next `flow run` runs the build's own pass again.
        state = json.load(open(os.path.join(folder, "state.json")))
        state["stages"]["test"]["status"] = "failed"
        json.dump(state, open(os.path.join(folder, "state.json"), "w"))

    try:
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:2"}, expect=1)
        s = status()
        check(t1(s).get("replay_broke", {}).get("step") == 2, "(T1's replay broke at step 2: called out)")
        kept = {"recording": open(recording).read(), "video": open(video).read() if os.path.exists(video) else None,
                "ran": ran().get("T1"), "ran_t2": ran().get("T2"), "ran_at": t1(s).get("ran_at"),
                "callout": t1(s)["replay_broke"],
                "tests": int(count("test") or 0)}
        stopped_partway()
        with machine_settings({"autopilot": False}):
            e.flow("run", expect=None)
        prompt = count("test-last-prompt") or ""
        report = [str(x.get("id")) for x in
                  json.loads(re.findall(r"```json\n(.*?)\n```", open(os.path.join(folder, "test-report.md")).read(),
                                        re.S)[-1])["scenarios"]]
        check(int(count("test")) == kept["tests"] + 1 and count("test-left-out") == "T1"
              and "- Leave out these scenarios: T1." in prompt,
              "the run's pass is told to leave out T1 (ran %s passes; left out %s)"
              % (int(count("test") or 0) - kept["tests"], count("test-left-out")))
        s = status()
        check(ran().get("T2") != kept["ran_t2"] and ran().get("T1") == kept["ran"]
              and "T1" in report and t1(s).get("ran_at") == kept["ran_at"] and t1(s).get("result") == "pass",
              "the pass ran the rest and not T1: its result and when it ran stand (T1 %s -> %s)"
              % (kept["ran"], ran().get("T1")))
        check(open(recording).read() == kept["recording"]
              and (open(video).read() if os.path.exists(video) else None) == kept["video"],
              "T1's recording and video are as they were")
        check(t1(s).get("replay_broke") == kept["callout"],
              "T1 is still called out, waiting on the person (%s)" % t1(s).get("replay_broke"))
        # A tester that runs it anyway: Flow keeps none of it.
        stopped_partway()
        with machine_settings({"autopilot": False}):
            e.flow("run", expect=None, env={"FAKE_IGNORE_LEAVE": "1"})
        s = status()
        check(ran().get("T1") == kept["ran"] and t1(s).get("replay_broke") == kept["callout"]
              and open(recording).read() == kept["recording"],
              "a tester that runs the left-out test anyway: Flow drops its result, and the call-out stays")
        # The person's own runs include it: Test again on it clears the call-out; so does a full pass by hand.
        e.flow("test", "--only", "T1")
        check(not t1(status()).get("replay_broke") and ran().get("T1") != kept["ran"],
              "the person's Test again on T1 runs it and clears the call-out")
        json.dump(rec, open(recording, "w"))
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:1"}, expect=1)
        check(t1(status()).get("replay_broke", {}).get("step") == 1, "(broke again, at step 1)")
        e.flow("test")
        check(not t1(status()).get("replay_broke"), "a full test pass the person starts by hand includes it too")
        # A run after the code changed tests nothing: the out-of-date tests wait for Test again or `flow finish`.
        json.dump(rec, open(recording, "w"))
        e.flow("replay", task, "T1", env={"FAKE_PLAYER": "break:2"}, expect=1)
        was, tests = ran().get("T1"), int(count("test"))
        open(e.repo + "/calc.js", "a").write("more\n")
        e.commit("more")
        with machine_settings({"autopilot": False}):
            e.flow("run", expect=None)
        check(int(count("test")) == tests and ran().get("T1") == was and t1(status()).get("replay_broke")
              and os.path.exists(recording),
              "a run after the code changed starts no test pass: T1 stays called out, its recording kept "
              "(%d passes, T1 %s -> %s)" % (int(count("test")) - tests, was, ran().get("T1")))
    finally:
        os.unlink(login)
        stand.close()


def no_auto_test_test():
    print("== nothing tests by itself: the home service, a run after new commits and Fix it's resume start no pass; "
          "the build's own pass and the person's Test again do (design.md section 18)")
    e = Env("no-auto-test")
    e.env["FAKE_AUTOFIX"] = "none"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "TEST-95")
    e.flow("plan", "TEST-95", env={"FAKE_PLAN_ANSWER": "yes"})
    task = "TEST-95"
    folder = os.path.join(e.work, task)
    with machine_settings({"autopilot": False}):
        e.flow("approve")
        e.flow("run")
    check(e.n("test") == 1, "the build's own pass runs in its run")

    def status():
        return json.loads(e.flow("status", "--json"))
    open(e.repo + "/calc.js", "a").write("more\n")
    e.commit("more")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env=e.env)
    os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
    try:
        for _ in range(2):
            api._cache.clear()
            s = api.status(task, max_age=0)
        deadline = time.time() + 60
        while time.time() < deadline and api.lock_holders(flowapi.Path(folder)):
            time.sleep(0.2)
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
    check(e.n("test") == 1 and s["test"]["full"] and not s["test"]["full"]["fresh"] and "auto" not in s["test"],
          "the code moved on: its tests are out of date, and the home service's reads start no pass")
    with machine_settings({"autopilot": False}):
        out = e.flow("run", expect=None)
    s = status()
    check(e.n("test") == 1 and "Test again reruns them" in out and s["next"]["action"] == "finish"
          and s["phase"] == "ready_to_test",
          "flow run after new commits reviews them and tests nothing: it says the tests are out of date, and the card "
          "waits to be finished, not building (%s, %s)" % (s["next"], s["phase"]))
    out = e.flow("next", "--resume", expect=None)
    check(e.n("test") == 1 and out.startswith("finish:"), "Fix it's resume carries on only an unfinished build: "
          "nothing starts (%s)" % out.strip().splitlines()[0])
    e.flow("test", "--only", "T1")
    check(e.n("test") == 2, "the person's Test again runs one")
    e2 = Env("no-auto-test-new")
    e2.env["FAKE_AUTOFIX"] = "none"
    e2.git("init", "-q", "-b", "main")
    open(e2.repo + "/calc.js", "w").write("orig\n")
    open(e2.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e2.git("add", ".")
    e2.commit("init")
    e2.git("checkout", "-qb", "TEST-96")
    e2.flow("plan", "TEST-96", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": False}):
        e2.flow("approve")
        e2.flow("run", env={"FAKE_TEST_STOP": "1"}, expect=None)
        stopped = e2.n("test")
        out = e2.flow("next", "--resume", expect=None)
    check(stopped == 1 and e2.n("test") == 2 and out.startswith("run:"),
          "a build whose own pass stopped partway: Fix it's resume runs it again")


def doc_incremental_test():
    print("== a walkthrough update rewrites only the parts whose files changed, refreshes the overview and risks, and "
          "Update now writes everything")
    e = Env("doc-incremental")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_DOC_GROUPS="file")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/cart.js", "w").write("a\nb\n")
    open(e.repo + "/orders.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/cart.js", "w").write("a\nB\n")
    open(e.repo + "/orders.js", "w").write("a\nB\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    chapters = lambda: {g["title"]: g["files"] for g in json.loads(re.findall(  # noqa: E731
        r"```json\n(.*?)\n```", open(latest(task + "/walk-outline", ".md")).read(), re.S)[-1])["groups"]}
    first = latest(task + "/doc-chapters")
    by_file = {files[0]: gid for gid, files in
               ((g["id"], g["files"]) for g in json.loads(re.findall(r"```json\n(.*?)\n```", open(
                   latest(task + "/walk-outline", ".md")).read(), re.S)[-1])["groups"])}
    check(sorted(chapters()) == ["About cart.js", "About orders.js"] and os.path.exists(first + "/basis.json"),
          "(two chapters, one per file; the version keeps what each part was written on)")
    n = {k: e.n(k) for k in ("doc-outline", "doc-chapter", "doc-overview", "doc-risk", "doc-surface", "doc-refresh",
                             "doc-check")}
    checks = len(open(e.count + "/doc-check-keys").read().splitlines())
    time.sleep(1.1)
    open(e.repo + "/orders.js", "w").write("a\nB\nc\n")
    e.commit("orders only")
    out = e.flow("doc")
    second = latest(task + "/doc-chapters")
    keys = open(e.count + "/doc-check-keys").read().splitlines()[checks:]
    check(second != first and e.n("doc-outline") == n["doc-outline"] and e.n("doc-chapter") == n["doc-chapter"] + 1
          and e.n("doc-overview") == n["doc-overview"] and e.n("doc-risk") == n["doc-risk"]
          and e.n("doc-surface") == n["doc-surface"],
          "one file changed: only its chapter is written again; the outline and every other part are kept (%s)"
          % {k: e.n(k) - v for k, v in n.items()})
    cart = by_file["cart.js"]
    check(open("%s/%s.md" % (second, cart)).read() == open("%s/%s.md" % (first, cart)).read()
          and open(second + "/surface.md").read() == open(first + "/surface.md").read(),
          "the other chapter and the sections read word for word as before")
    check(e.n("doc-refresh") == n["doc-refresh"] + 2
          and open(e.count + "/doc-refresh-keys").read().split() == ["overview", "risk"]
          and "Refreshed for the new commit." in open(second + "/overview.md").read()
          and "Refreshed for the new commit." in open(second + "/risk.md").read(),
          "the overview and risks get a light refresh for what changed")
    check(sorted(keys) == sorted([by_file["orders.js"], "overview scoped", "risk scoped"]),
          "Codex checks only what was written or refreshed, the refreshed parts only where they changed (%s)" % keys)
    page = json.load(open(task + "/walkthrough.json"))
    check(len(page["chapters"]) == 2 and json.loads(e.flow("status", "--json"))["walkthrough"]["fresh"]
          and "Walkthrough:" in out, "the page is whole and describes the code as it is")
    time.sleep(1.1)
    open(e.repo + "/payments.js", "w").write("new\n")
    e.git("add", ".")
    e.commit("a new file")
    e.flow("doc")
    check(sorted(chapters()) == ["About cart.js", "About orders.js", "Also changed"]
          and chapters()["Also changed"] == ["payments.js"] and e.n("doc-outline") == n["doc-outline"]
          and e.n("doc-chapter") == n["doc-chapter"] + 2,
          "a new file no chapter covers gets a chapter of its own, Also changed, and only it is written")
    time.sleep(1.1)
    open(e.repo + "/cart.js", "w").write("a\nB\nd\n")
    e.commit("cart again")
    chap = e.n("doc-chapter")
    e.flow("doc", "--force")
    check(e.n("doc-outline") == n["doc-outline"] + 1 and e.n("doc-chapter") == chap + 3
          and e.n("doc-overview") == n["doc-overview"] + 1,
          "Update now (--force) plans the chapters again and writes every part")
    # A build card, whose new files stay untracked until the PR: a file that is still the same is not a change (git
    # diff against the last version's tree lists it as deleted; bin/flow files_changed_since).
    b = Env("doc-incremental-build")
    b.env.update(FAKE_DOC_GROUPS="file", FAKE_AUTOFIX="none")
    b.git("init", "-q", "-b", "main")
    open(b.repo + "/cart.js", "w").write("a\nb\n")
    open(b.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    b.git("add", ".")
    b.commit("init")
    b.git("checkout", "-qb", "ABC-123")
    b.flow("plan", "ABC-123", env={"FAKE_PLAN_ANSWER": "yes"})
    with machine_settings({"autopilot": False}):
        b.flow("approve")
        b.flow("run")
    open(b.repo + "/cart.js", "w").write("a\nB\n")
    b.flow("doc")
    untracked = b.git("status", "--porcelain")
    chapters = b.n("doc-chapter")
    time.sleep(1.1)
    open(b.repo + "/cart.js", "w").write("a\nB\nc\n")
    b.flow("doc")
    check("??" in untracked and b.n("doc-chapter") == chapters + 1,
          "on a build card with untracked new files, one file's edit rewrites only its chapter (%d written)"
          % (b.n("doc-chapter") - chapters))


def doc_yield_test():
    print("== Flow's own walkthrough run gives way within seconds once the person starts a discussion; the person's "
          "own keeps going")
    e = Env("doc-yield")
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\n")
    e.commit("change")
    task = e.work + "/review-feature"
    e.flow("review", "--no-triage", "--no-test")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\n")
    e.commit("more")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowautodoc
    slow = os.path.join(e.count, "doc-slow-started")
    holder = subprocess.Popen(["sleep", "120"])
    try:
        proc = subprocess.Popen([FLOW, "doc"], cwd=e.repo, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                env=dict(e.env, FAKE_DOC_SLOW="chapter", FAKE_SLOW_SECS="120",
                                         **{flowautodoc.AUTO_ENV: "1"}))
        deadline = time.time() + 120
        while time.time() < deadline and not os.path.exists(slow):
            time.sleep(0.1)
        writer = int(open(slow).read())
        open(task + "/.lock-discuss", "w").write("%d discuss" % holder.pid)
        held = time.time()
        out = proc.communicate(timeout=60)[0]
        took = time.time() - held
        tried = flowautodoc.load_tried(task) or {}
        outcome = latest(task + "/doc-chapters") + "/build.json"
        check(proc.returncode == 0 and took < 10 and "doesn't run beside your work" in out,
              "it stops a few seconds after the discussion starts (%.1f s), and says why" % took)
        check(not pid_alive(writer), "its writer is stopped too")
        check(tried.get("by") == ".lock-discuss" and isinstance(tried.get("yielded_at"), (int, float))
              and not (os.path.exists(outcome) and json.load(open(outcome)).get("stopped")),
              "the card keeps that it gave way, and the page never says it stopped")
        os.remove(slow)
        out = e.flow("doc", env={"FAKE_DOC_SLOW": "chapter", "FAKE_SLOW_SECS": "3"})
        check("Walkthrough:" in out and os.path.exists(slow) and json.loads(e.flow("status", "--json"))["walkthrough"]
              ["fresh"], "the person's own `flow doc` keeps going beside the discussion")
    finally:
        holder.kill()
        holder.wait()


# ------------------------------------------------------------------------- push and reads inside the service

@contextlib.contextmanager
def flow_in_process(e, name):
    """bin/flow loaded into this process with the Env's settings, as `flow home` runs it (its EngineReads), and that
    environment kept for as long as the block runs (the service's commands and reads see the service's own)."""
    import importlib.machinery
    import importlib.util
    saved = dict(os.environ)
    os.environ.update(e.env)
    try:
        loader = importlib.machinery.SourceFileLoader(name, FLOW)
        mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(name, loader))
        loader.exec_module(mod)
        yield mod
    finally:
        os.environ.clear()
        os.environ.update(saved)


def status_diff(a, b, path=""):
    """Where two statuses differ, as paths (the first 12)."""
    out = []
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            out += status_diff(a.get(k, "<absent>"), b.get(k, "<absent>"), "%s.%s" % (path, k))
    elif isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        for i, (x, y) in enumerate(zip(a, b)):
            out += status_diff(x, y, "%s[%d]" % (path, i))
    elif a != b:
        out.append("%s: %r != %r" % (path, str(a)[:120], str(b)[:120]))
    return out[:12]


# Moves on its own between two reads a moment apart: a running command's progress, read live.
LIVE_KEYS = ("working", "drafting")


def comparable(s):
    return {k: v for k, v in s.items() if k not in LIVE_KEYS}


def tree_mtimes(*roots):
    """{path: mtime_ns} of every file under the roots, outside .git and the status's own cache (.cache)."""
    out = {}
    for root in roots:
        for dirpath, dirnames, files in os.walk(root):
            dirnames[:] = [x for x in dirnames if x not in (".git", ".cache")]
            for f in files:
                p = os.path.join(dirpath, f)
                try:
                    out[p] = os.stat(p).st_mtime_ns
                except OSError:
                    pass
    return out


def flowapi_mod():
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    return flowapi


def in_process_status_test():
    print("== a card's status read inside flow home (EngineReads) is what `flow status --json` prints, and the read "
          "leaves the process and the card as they were")
    e = Env("in-process")
    e.env["FAKE_PR_BRANCH"] = "review-me"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("".join("line %d\n" % i for i in range(1, 21)))
    e.git("add", ".")
    e.commit("init")
    # A review card: someone else's PR, reviewed.
    e.git("checkout", "-qb", "review-me")
    open(e.repo + "/orders.js", "a").write("export total\n")
    e.commit("their change")
    e.flow("review", "--no-triage", "--no-test")
    review = os.path.join(e.work, "review-review-me")
    background_done(review)
    elsewhere = os.path.realpath(TMP)
    with flow_in_process(e, "flow_in_process_status") as flow:
        reads = flow.EngineReads()

        def compare(label, folder, cwd):
            name = os.path.basename(folder)
            first = tree_mtimes(folder, cwd)
            here, out = os.getcwd(), sys.stdout
            os.chdir(elsewhere)
            try:
                reads.status(folder)
                before_files = tree_mtimes(folder, cwd)
                filled = sorted(p for p in set(first) | set(before_files) if first.get(p) != before_files.get(p))
                # state.json can be written meanwhile by what the last command left running (its plan review); a read
                # itself never saves it (checked below).
                check(all(os.path.basename(p) in flowapi_mod().STATUS_CACHES + ("state.json", ".state.lock")
                          for p in filled), "%s: a first read writes only the status's own caches (%s)"
                      % (label, filled[:5]))
                mine = reads.status(folder)
            finally:
                moved = os.getcwd() != elsewhere
                os.chdir(here)
            after = tree_mtimes(folder, cwd)
            theirs = json.loads(subprocess.run([FLOW, "status", "--json"], cwd=cwd, capture_output=True, text=True,
                                               env=dict(e.env, FLOW_APP_TASK=name, FLOW_RUN_DOC="1",
                                                        FLOW_OWNER_CALL="1")).stdout)
            diff = status_diff(comparable(mine), comparable(theirs))
            check(not diff, "%s: the status read in-process is the command's (%s)" % (label, "; ".join(diff)))
            check(not moved and sys.stdout is out, "%s: the read left the working directory and stdout as they were"
                  % label)
            changed = sorted(p for p in set(before_files) | set(after) if before_files.get(p) != after.get(p))
            check(not [p for p in changed if not os.path.realpath(p).startswith(os.path.realpath(folder))],
                  "%s: the read wrote nothing in the worktree (%s)" % (label, changed[:5]))
            return mine, changed

        mine, changed = compare("a review card", review, e.repo)
        check(mine["task"]["kind"] == "review" and not changed,
              "the review card reads as a review, and its second read wrote nothing (%s)" % changed[:5])
        # A build card, planned with an open question first (planning), then built.
        e.git("checkout", "-q", "main")
        e.git("checkout", "-qb", "ABC-123")
        e.flow("plan", "ABC-123")
        planning = os.path.join(e.work, "ABC-123")
        mine, changed = compare("a card being planned", planning, e.repo)
        check(mine["phase"] == "planning" and not changed,
              "a card being planned: read as planning, and its second read wrote nothing (%s)" % changed[:5])
        e.flow("plan", env={"FAKE_PLAN_ANSWER": "yes"})
        e.flow("approve", "--no-run")
        e.flow("run", env={"FAKE_AUTOFIX": "none"})
        background_done(planning)
        mine, changed = compare("a built card", planning, e.repo)
        check(mine["stages"] and not changed, "a built card: its second read wrote nothing (%s)" % changed[:5])
        # Four threads at once read the same status: reads inside the service run side by side.
        results = [None] * 4

        def one(i):
            results[i] = comparable(reads.status(planning))
        threads = [threading.Thread(target=one, args=(i,)) for i in range(4)]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        check(all(r == results[0] for r in results) and results[0] == comparable(mine),
              "four reads at once in four threads give the same status")
        # A read whose git hangs gives up (its git calls have a time limit) rather than holding the service; one that
        # would save the card's state, or run git in the service's own folder, fails (the service then reads through
        # the command) rather than write or read the wrong place.
        check(flow.READ_GIT_TIMEOUT_S <= 20, "git calls in a read have a time limit")
        refused = []
        for attempt in (lambda: flow.Task.at(planning).save(), lambda: flow.sh(["git", "status"])):
            try:
                with flow.reading():
                    attempt()
            except flow.ReadOutsideCard:
                refused.append(True)
        check(refused == [True, True], "inside a read, saving a card's state or running git outside a card fails")


@contextlib.contextmanager
def started_processes():
    """The argv of every process this process starts while the block runs (subprocess.run goes through Popen)."""
    started = []
    real = subprocess.Popen

    class Counting(real):
        def __init__(self, args, *a, **kw):
            started.append([str(x) for x in (args if isinstance(args, (list, tuple)) else [args])])
            real.__init__(self, args, *a, **kw)
    subprocess.Popen = Counting
    try:
        yield started
    finally:
        subprocess.Popen = real


def card_with_slot(name):
    """A built card (ABC-123) whose worktree holds slot 1 of its repository's stack (the fixture profile), with no
    stand-in `flow stack`: its status reads the slot itself. A stand-in docker says the slot's app runs."""
    e = built_card(name, "ABC-123")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    state = os.path.join(HOME, ".local", "state", "flow", "stack", "repo")
    os.makedirs(state, exist_ok=True)
    open(os.path.join(state, "slots"), "w").write("1\t%s\n" % e.state("ABC-123")["worktree"])
    docker = os.path.join(TMP, name, "docker-bin")
    os.makedirs(docker)
    open(os.path.join(docker, "docker"), "w").write("#!/bin/sh\necho 0123456789ab\n")
    os.chmod(os.path.join(docker, "docker"), 0o755)
    e.env.pop("FLOW_STACK_BIN")
    e.env["PATH"] = docker + ":" + e.env["PATH"]
    return e


def status_build_cost_test():
    print("== a card's status build in flow home starts no flow of its own, and builds again asking git only what a "
          "change could move: nothing changed, one git status; what they show is what `flow status --json` prints")
    e = card_with_slot("build-cost")
    flowapi = flowapi_mod()
    folder = os.path.join(e.work, "ABC-123")
    with flow_in_process(e, "flow_build_cost") as flow:
        api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=flow.EngineReads())
        d = flowapi.Path(folder)
        wt = api.worktree(d)

        def build():
            with started_processes() as started:
                s = api.status_now(d, wt, "ABC-123")
            return s, started

        def own(s):
            # What the service adds to the command's status (Api._status_now): the card's cleanup, its repositories.
            return comparable({k: v for k, v in s.items() if k not in ("done", "repos", "seams")})

        def command():
            return json.loads(subprocess.run([FLOW, "status", "--json"], cwd=e.repo, capture_output=True, text=True,
                                             env=dict(e.env, FLOW_APP_TASK="ABC-123", FLOW_RUN_DOC="1",
                                                      FLOW_OWNER_CALL="1")).stdout)

        try:
            s, started = build()
            flows = [a for a in started if FLOW in a or any(x.endswith(("bin/flow", "flowboot.py")) for x in a)
                     or os.path.basename(a[0]).startswith("python")]
            check(not flows and started, "a status build starts no flow (nor any Python) of its own (%s)" % flows[:3])
            check((s.get("slot") or {}).get("number") == "1" and s["slot"].get("running") is True
                  and s["slot"].get("url"), "it still says the card's slot and that its app runs (%r)" % s.get("slot"))
            again, started = build()
            gits = [a for a in started if a[0] == "git"]
            check(len(gits) <= 1, "built again with nothing changed, it asks git one question at most (%s)"
                  % [" ".join(a[:3]) for a in gits])
            check(comparable(again) == comparable(s), "and its status is the same")
            # A file changed: no question about the refs is asked again, and the status is the command's.
            with open(e.repo + "/orders.js", "a") as f:
                f.write("export const total = 1;\n")
            edited, started = build()
            refs = [a for a in started if a[0] == "git" and a[1] in ("rev-list", "merge-base", "rev-parse", "remote",
                                                                     "config")]
            check(not refs, "after a file changed, git is asked nothing about the refs (%s)"
                  % [" ".join(a[:3]) for a in refs])
            diff = status_diff(own(edited), comparable(command()))
            check(not diff, "after a file changed, the status is the command's (%s)" % "; ".join(diff))
            # A commit, and the base branch moving on: the answers kept for the refs as they were are not used.
            e.git("add", "orders.js")
            e.commit("a total")
            committed, _ = build()
            diff = status_diff(own(committed), comparable(command()))
            check(not diff, "after a commit, the status is the command's (%s)" % "; ".join(diff))
            e.git("checkout", "-q", "main")
            open(e.repo + "/notes.txt", "w").write("on main\n")
            e.git("add", "notes.txt")
            e.commit("main moves on")
            e.git("checkout", "-q", "ABC-123")
            moved, _ = build()
            behind = [r.get("behind") for r in (moved.get("base") or {}).get("repos") or []]
            diff = status_diff(own(moved), comparable(command()))
            check(not diff and behind == [1], "after the base moved on, the status is the command's and says the "
                                              "branch is 1 behind (%r; %s)" % (behind, "; ".join(diff)))
        finally:
            api.owner.close()


# A command holding the card (as writing the walkthrough does) until its stdin says "done", writing nothing else.
KEEP_HOLDER = r"""
import sys
sys.path.insert(0, %r)
import flowres
with flowres.phase(sys.argv[1], {"walkthrough": "x"}, {"code": "running.doc"}, label="doc", command="doc"):
    print("held", flush=True)
    sys.stdin.readline()
"""


def kept_status_test():
    print("== the first read after flow home starts answers at once with the status it saved, marked stale, and the "
          "fresh build replaces it; a saved status from before a command started or ended is never served")
    import queue
    e = built_card("kept-status", "ABC-123")
    flowapi = flowapi_mod()
    folder = os.path.join(e.work, "ABC-123")
    with flow_in_process(e, "flow_kept_status") as flow:
        reads = flow.EngineReads()
        first = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=reads)
        try:
            first.status("ABC-123")
            # The card's PR and ticket looked up in the background write their caches: the last status built after
            # them is the one saved, as the owner builds it again on any change.
            deadline = time.time() + 60
            while first._looking and time.time() < deadline:
                time.sleep(0.05)
            built = first.status("ABC-123", max_age=0)
        finally:
            first.owner.close()
        check(not built["stale"] and os.path.exists(os.path.join(folder, flowapi.KEPT_STATUS)),
              "a status built is saved in the card's folder")
        release = threading.Event()

        class Held:
            """The engine's reads, with every build held until the test lets it go."""
            def status(self, f):
                release.wait(60)
                return reads.status(f)

            def address(self, f):
                return reads.address(f)
        later = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=Held())
        # Its PR and ticket were just looked up (by the service before): none is looked up again on this first read.
        later._looked.update({("pr-lookup", "ABC-123"): time.time(), ("ticket-lookup", "ABC-123"): time.time()})
        try:
            q = later.owner.subscribe(["ABC-123"])
            s = later.status("ABC-123")
            check(s["stale"] is True and comparable(dict(s, stale=None, rev=None)) ==
                  comparable(dict(built, stale=None, rev=None)),
                  "after a restart, the first read answers with the saved status, marked stale, before any build")
            release.set()
            seen, deadline = [], time.time() + 60
            while time.time() < deadline and not any(l.get("type") == "stale" and "status" in l.get("what", [])
                                                      for l in seen):
                try:
                    seen.append(q.get(timeout=1))
                except queue.Empty:
                    pass
            check(any(l.get("type") == "stale" and "status" in l["what"] for l in seen),
                  "the fresh build follows and is pushed")
            check(settled(later, "ABC-123", 10).get("stale") is False, "the reads after it are the fresh one")
        finally:
            later.owner.close()
        # Saved while a command ran on the card, which has ended since: never shown as running.
        holder = subprocess.Popen([sys.executable, "-c", KEEP_HOLDER % os.path.join(os.path.dirname(HERE), "lib"),
                                   folder], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        try:
            check(holder.stdout.readline().strip() == "held", "a command holds the card")
            busy = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=reads)
            try:
                running = busy.status("ABC-123", max_age=0)
            finally:
                busy.owner.close()
            check(running.get("running"), "a status built meanwhile says it runs (%r)" % running.get("running"))
        finally:
            holder.stdin.write("done\n")
            holder.stdin.flush()
            holder.wait(timeout=30)
        saved = json.load(open(os.path.join(folder, flowapi.KEPT_STATUS)))["status"]
        check(saved.get("running"), "the status saved last says it runs")
        after = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=reads)
        after._looked.update({("pr-lookup", "ABC-123"): time.time(), ("ticket-lookup", "ABC-123"): time.time()})
        try:
            s = after.status("ABC-123")
            check(s["stale"] is False and not s.get("running"),
                  "once it ended, the first read after a restart builds the status: nothing shows as running (%r)"
                  % s.get("running"))
        finally:
            after.owner.close()


def background_done(folder, limit=120):
    """Wait until the background pass a command left on the card (`flow record --plain`, started once the walkthrough
    is written or a test pass ends) has finished, so a check that a read writes or starts nothing measures the read,
    not that pass. Its log gets its last line only as it exits."""
    logs, deadline = os.path.join(folder, "logs"), time.time() + limit

    def running():
        try:
            names = [n for n in os.listdir(logs) if n.startswith("record-plain-")]
        except OSError:
            return []
        out = []
        for n in names:
            text = open(os.path.join(logs, n), errors="replace").read()
            if not any(mark in text for mark in ("Put ", "Traceback", "\nflow: ")):
                out.append(n)
        return out
    while running() and time.time() < deadline:
        time.sleep(0.1)
    check(not running(), "the card's background pass finished (%s)" % running())


def built_card(name, ticket):
    """An Env with a build card planned, approved and built by the stand-in agents, the background pass its run left
    finished."""
    e = Env(name)
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("".join("line %d\n" % i for i in range(1, 21)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", ticket)
    e.flow("plan", ticket, env={"FAKE_PLAN_ANSWER": "yes"})
    e.flow("approve", "--no-run")
    e.flow("run", env={"FAKE_AUTOFIX": "none"})
    background_done(os.path.join(e.work, ticket))
    return e


# A command on the card holding what writing the walkthrough holds, under the old name `doc`, until its stdin says
# "done": then, as `flow doc` does, it writes what it made (here: the card's title) and only then lets go.
DOC_HOLDER = r"""
import json, sys
sys.path.insert(0, %r)
import flowres
folder = sys.argv[1]
with flowres.phase(folder, {"walkthrough": "x"}, {"code": "running.doc"}, label="doc", command="doc"):
    print("held", flush=True)
    sys.stdin.readline()
    state = json.load(open(folder + "/state.json"))
    state["title"] = "Written"
    open(folder + "/state.json", "w").write(json.dumps(state))
"""


def settled(api, name, limit=60):
    """The card's status once a read of it is no longer stale (its background rebuilds done), within `limit` s."""
    deadline = time.time() + limit
    s = api.status(name)
    while s.get("stale") and time.time() < deadline:
        time.sleep(0.05)
        s = api.status(name)
    return s


def owner_status_speed_test():
    print("== a card's status comes from its owner at once: warm reads are fast, a change is read as stale and "
          "rebuilt in the background, and a status built before a command ended never reads as it having failed")
    import queue
    e = built_card("owner-speed", "ABC-123")
    flowapi = flowapi_mod()
    import flowautodoc
    folder = os.path.join(e.work, "ABC-123")
    with flow_in_process(e, "flow_owner_speed") as flow:
        api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=flow.EngineReads())
        try:
            began = time.time()
            first = api.status("ABC-123")
            cold = time.time() - began
            # What the first read starts in the background (the PR lookup, the caches it writes) settles first.
            first = settled(api, "ABC-123")
            took = []
            for _ in range(20):
                began = time.time()
                s = api.status("ABC-123")
                took.append(time.time() - began)
            took.sort()
            print("  cold read %.0f ms; warm reads: median %.1f ms, slowest %.1f ms"
                  % (cold * 1000, took[10] * 1000, took[-1] * 1000))
            check(first.get("task") and s["stale"] is False and took[10] < 0.05,
                  "a warm read answers from the owner's cache in under 50 ms (median %.1f ms)" % (took[10] * 1000))
            check(comparable(dict(s, stale=None, rev=None)) == comparable(dict(first, stale=None, rev=None)),
                  "the warm read is the status built cold")
            q = api.owner.subscribe(["ABC-123"])
            open(folder + "/scratch.txt", "w").write("a change the status is built from\n")
            began = time.time()
            s = api.status("ABC-123")
            quick = time.time() - began
            check(s["stale"] is True and quick < 0.05,
                  "a read after a change answers at once with the status it had, marked stale (%.1f ms)"
                  % (quick * 1000))
            seen, deadline = [], time.time() + 60
            while time.time() < deadline and not any(l.get("type") == "stale" and "status" in l.get("what", [])
                                                      for l in seen):
                try:
                    seen.append(q.get(timeout=1))
                except queue.Empty:
                    pass
            check(any(l.get("type") == "stale" and "status" in l["what"] for l in seen)
                  and any(l.get("type") == "card" and "open" in l["sections"] for l in seen),
                  "once built again, the status is pushed: a stale line and the card's open list")
            check(settled(api, "ABC-123", 10).get("stale") is False, "the reads after that are the new one, not stale")
            api.owner.unsubscribe(["ABC-123"], q)

            # The walkthrough Flow writes by itself: a status built while it was being written, read after it ended.
            saved = (flowautodoc.eligible, flowautodoc.last_change, flowautodoc.load_tried, flowautodoc.settle_seconds,
                     api.start)
            flowautodoc.eligible = lambda st: (st.get("task") or {}).get("title") != "Written"
            flowautodoc.last_change = lambda st, trees, **kw: 1000.0
            flowautodoc.load_tried = lambda d: {"change": 1000.0, "at": 1000.0, "pid": 1}
            flowautodoc.settle_seconds = lambda *a, **kw: 0
            started = []
            api.start = lambda *a, **kw: started.append(a) or {"pid": 0}
            doc = subprocess.Popen([sys.executable, "-c", DOC_HOLDER % os.path.join(os.path.dirname(HERE), "lib"),
                                    folder], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
            try:
                check(doc.stdout.readline().strip() == "held", "the walkthrough is being written")
                s = api.status("ABC-123", max_age=0)
                check(isinstance(s.get("walkthrough"), dict) and s["walkthrough"].get("auto", {}).get("state")
                      == "writing", "while it is written, the card says so (%r)"
                      % (s.get("walkthrough") or {}).get("auto"))
                doc.stdin.write("done\n")
                doc.stdin.flush()
                doc.wait(timeout=30)
                states, deadline = [], time.time() + 60
                while time.time() < deadline:
                    s = api.status("ABC-123")
                    states.append(((s.get("walkthrough") or {}).get("auto") or {}).get("state"))
                    if not s["stale"] and s["task"]["title"] == "Written":
                        break
                check(states and "failed" not in states and states[-1] is None and not started,
                      "once it ended, no read in between says it failed, and the walkthrough is then current (%r)"
                      % sorted(set(map(str, states))))
            finally:
                if doc.poll() is None:
                    doc.kill()
                (flowautodoc.eligible, flowautodoc.last_change, flowautodoc.load_tried, flowautodoc.settle_seconds,
                 api.start) = saved
        finally:
            api.owner.close()


def board_never_waits_test():
    print("== the board never waits on a card's first status: it answers at once, and the card comes in a push once "
          "built")
    import queue
    e = Env("board-waits")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("line\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-123")
    e.flow("plan", "ABC-123")
    flowapi = flowapi_mod()
    release, building = threading.Event(), threading.Event()

    with flow_in_process(e, "flow_board_waits") as flow:
        real = flow.EngineReads()

        class Slow:
            """The engine's reads, with the card's first build held until the test lets it go (a card just made
            while the machine is busy: its first build takes seconds)."""
            def status(self, folder):
                building.set()
                release.wait(60)
                return real.status(folder)

            def address(self, folder):
                return real.address(folder)
        api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", engine=Slow())
        try:
            q = api.owner.subscribe([], board=True)
            began = time.time()
            tiles = api.tasks()
            took = time.time() - began
            tile = next((x for x in tiles if x["name"] == "ABC-123"), {})
            check(tile.get("building") is True and building.wait(5) and took < 0.5,
                  "the board answers in %.0f ms while the card's first status is still being built (at most 500)"
                  % (took * 1000))
            check(tile.get("kind") == "build" and tile.get("title") and "phase" not in tile,
                  "the tile says what the listing knows, and no phase it does not know yet")
            release.set()
            pushed, deadline = False, time.time() + 60
            while not pushed and time.time() < deadline:
                try:
                    pushed = q.get(timeout=1).get("type") == "board"
                except queue.Empty:
                    pass
            tile = next((x for x in api.tasks() if x["name"] == "ABC-123"), {})
            check(pushed and not tile.get("building") and tile.get("phase"),
                  "once built, the board hears of it, and the tile has its phase (%r)" % tile.get("phase"))
            api.owner.unsubscribe([], q, board=True)
        finally:
            release.set()
            api.owner.close()


def open_review_test():
    print("== one list of what needs you: a review card's open list counts its findings to decide; a build card's "
          "counts the review comments on its PR that wait on you")
    e = Env("open-review")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "open-threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("".join("%d\n" % i for i in range(1, 31)))
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    lines = open(e.repo + "/orders.js").read().splitlines()
    lines[1], lines[24] = "two", "twenty-five"
    open(e.repo + "/orders.js", "w").write("\n".join(lines) + "\n")
    e.commit("change")

    # A review card: every finding checked and not decided needs the person, on Findings (`decisions`), and nothing else.
    e.flow("review", "--no-triage", "--no-test")
    d = json.loads(e.flow("status", "--json"))
    o = d.get("open") or {}
    found = [i for i in o.get("items") or [] if i["kind"] == "finding"]
    check(d["task"]["kind"] == "review" and found and sorted(i["key"] for i in found) == sorted(d["triage"]["undecided"])
          and all(i["needs"] and i["tab"] == "decisions" and not i["blocks"] and i["title"] for i in found),
          "a review card has an open list: each finding to decide, on Findings, holding nothing")
    check(o["counts"]["needs"] == len(d["triage"]["undecided"]) == o["counts"]["tabs"]["decisions"]
          and o["counts"]["kinds"]["finding"]["needs"] == len(found),
          "its counts are the findings left to decide, every place the same number")
    e.flow("triage", env={"FAKE_TRIAGE_RAISE": "2,12,0"})
    d = json.loads(e.flow("status", "--json"))
    left = [i for i in d["open"]["items"] if i["kind"] == "finding"]
    check(sorted(i["key"] for i in left) == sorted(d["triage"]["undecided"]) and len(left) < len(found),
          "a finding decided in triage leaves the list (%d of %d left)" % (len(left), len(found)))

    # The person's own PR on a build card, with three review comments from the last read of GitHub.
    e.git("checkout", "-q", "feature")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})

    def thread(n, body):
        return {"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "orders.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100, "author": {"login": "lead"}, "body": body,
                     "url": "https://github.com/acme/shop/pull/7#discussion_r%d" % (n * 100),
                     "createdAt": "2026-12-01T00:00:00Z", "diffHunk": "@@ -1 +1 @@\n-b\n+B"}]}}
    json.dump([thread(1, "an empty order list breaks this"), thread(4, "why not keep the old export?"),
               thread(6, "same here")], open(e.env["FAKE_THREADS"], "w"))
    e.flow("address", "--threads", "--json")
    comments = lambda d: [i for i in d["open"]["items"] if i["kind"] == "comment"]  # noqa: E731
    d = json.loads(e.flow("status", "--json"))
    check(d["task"]["kind"] == "build" and [i["key"] for i in comments(d)] == ["PRRT_1-100", "PRRT_4-400", "PRRT_6-600"]
          and all(i["needs"] and i["tab"] == "decisions" and not i["blocks"] for i in comments(d))
          and comments(d)[0]["title"] == "an empty order list breaks this"
          and d["open"]["counts"]["kinds"]["comment"]["needs"] == 3,
          "a build card lists each review comment on its PR not decided yet: 3 need you, on Decisions")
    e.flow("address", "--prepare")
    d = json.loads(e.flow("status", "--json"))
    check([(i["key"], i.get("threads")) for i in comments(d)] == [("PRRT_1-100", ["PRRT_1-100", "PRRT_6-600"]),
                                                                ("PRRT_4-400", None)],
          "threads asking the same thing are one item, as the comments view groups them")
    # One decided with its reply written (Flow's to post), one decided to fix with no reply written (still yours).
    reply = os.path.join(TMP, "open-reply.txt")
    open(reply, "w").write("Kept it as is: the old export stays for the API's clients.")
    e.flow("address", "--decide", "PRRT_4-400", "--action", "reply", "--reply-file", reply, "--saved", "--json")
    notes = os.path.join(e.work, "address-feature", "address-notes.md")
    data = json.loads(re.findall(r"```json\n(.*?)\n```", open(notes).read(), re.S)[-1])
    data["decisions"].append({"key": "PRRT_1-100", "decision": "fix", "note": "decided in the app"})
    data["decisions"].append({"key": "PRRT_6-600", "decision": "fix", "note": "decided in the app"})
    open(notes, "w").write("# Address notes\n\n```json\n%s\n```\n" % json.dumps(data))
    d = json.loads(e.flow("status", "--json"))
    by = {i["key"]: i for i in comments(d)}
    view = json.loads(e.flow("address", "--threads", "--saved", "--json").splitlines()[0])
    shown = {th["key"]: th for th in view["threads"]}
    check(by["PRRT_4-400"]["needs"] is False and by["PRRT_1-100"]["needs"] is True
          and by["PRRT_1-100"].get("reply_missing") is True and d["open"]["counts"]["kinds"]["comment"]["needs"] == 1,
          "a reply written waits to be posted and needs nothing; a fix with no reply written still needs you")
    check(shown["PRRT_1-100"]["reply_missing"] and not shown["PRRT_4-400"]["needs_you"]
          and d["open"]["counts"]["kinds"]["comment"]["needs"]
          == len({k for k in shown if (shown[k]["needs_you"] or not shown[k]["decision"])} - {"PRRT_6-600"}),
          "the open list and the comments view agree on what needs you")


# What two writes of the same record may differ in and still be the same: when, and which process.
PARITY_MASKS = [(re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:?\d\d)?"), "<time>"),
                (re.compile(r"\b1[6-9]\d{8}(\.\d+)?\b"), "<epoch>"), (re.compile(r'"pid": \d+'), '"pid": <pid>')]
# What only the service keeps (its queue, its registry, its logs) or rebuilds by itself (status caches).
PARITY_SKIP = ("intents.json", ".intents.lock", ".res", ".app-logs", ".cache", "progress", ".answers.json",
               ".base.json", ".rests-on.json", ".status-kept.json", ".pr.json", ".pr-rounds.json")


def parity_files(*folders):
    """{relative path: text with PARITY_MASKS applied} of every file in `folders` but PARITY_SKIP and lock files."""
    out = {}
    for folder in folders:
        for root, dirs, files in os.walk(folder):
            dirs[:] = [x for x in dirs if x not in PARITY_SKIP]
            for f in files:
                if f in PARITY_SKIP or f.endswith(".lock") or f.endswith(".tmp"):
                    continue
                path = os.path.join(root, f)
                try:
                    text = open(path, encoding="utf-8").read()
                except (OSError, UnicodeDecodeError):
                    text = "<binary %d>" % os.path.getsize(path)
                for pattern, mask in PARITY_MASKS:
                    text = pattern.sub(mask, text)
                out[os.path.relpath(path, os.path.dirname(folder)) if folder else path] = text
    return out


def cli_parity_test():
    print("== a record written through the card's owner (flow home) is the record a terminal command writes alone")
    import difflib
    e = Env("cli-parity")
    e.env.update(FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(TMP, "parity-threads.json"))
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("a\nb\nc\nd\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/orders.js", "w").write("a\nB\nc\nd\n")
    e.commit("change")
    e.flow("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"})
    json.dump([{"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "orders.js", "line": n,
                "originalLine": n, "comments": {"nodes": [
                    {"databaseId": n * 100, "author": {"login": "lead"}, "body": body,
                     "url": "https://github.com/acme/shop/pull/7#discussion_r%d" % (n * 100),
                     "createdAt": "2026-12-01T00:00:00Z", "diffHunk": "@@ -1 +1 @@\n-b\n+B"}]}}
               for n, body in ((1, "an empty order list breaks this"), (2, "why not keep the old export?"))],
              open(e.env["FAKE_THREADS"], "w"))
    e.flow("address", "--threads", "--json")
    card, address = os.path.join(e.work, "feature"), os.path.join(e.work, "address-feature")
    kept = os.path.join(TMP, "parity-kept")
    for f in (card, address):
        shutil.copytree(f, os.path.join(kept, os.path.basename(f)), symlinks=True)

    def restore():
        for f in (card, address):
            shutil.rmtree(f)
            shutil.copytree(os.path.join(kept, os.path.basename(f)), f, symlinks=True)
    reply = os.path.join(TMP, "parity-reply.txt")
    open(reply, "w").write("Kept it as is: the old export stays for the API's clients.")
    addition = os.path.join(TMP, "parity-addition.md")
    open(addition, "w").write("Tested with an empty order list.")
    empty = os.path.join(TMP, "parity-empty.txt")
    open(empty, "w").write("")
    evidence = os.path.join(TMP, "parity-evidence.json")
    json.dump({"proves": ["A1"], "observed": "An empty order list exports an empty file.", "result": "holds"},
              open(evidence, "w"))
    # Each terminal command that writes a record of the person's, and the records-only kind it is (lib/flowintent.py):
    # run once with no flow home (the command writes alone), once with it (the card's owner writes it).
    steps = [("card.title", ["title", "feature", "Shop export"]),
             ("stop.dismiss", ["dismiss", "feature", "no_stack"]),
             ("pr.addition", ["pr", "--add-file", addition, "--as", "comment", "--json"]),
             ("pr.addition", ["pr", "--add-file", addition, "--as", "description"]),
             ("pr.addition.drop", ["pr", "--drop", "N1"]),
             ("address.decide",
              ["address", "--decide", "PRRT_1-100", "--action", "skip", "--reply-file", empty, "--saved", "--json"]),
             ("address.decide",
              ["address", "--decide", "PRRT_2-200", "--action", "reply", "--reply-file", reply, "--saved"]),
             ("record.evidence", ["record", "--add-evidence", evidence, "--json"])]
    # A write the owner refuses is refused the same way, in the same words.
    refused = ("pr.addition.drop", ["pr", "--drop", "N9"])

    def said(out):
        for pattern, mask in PARITY_MASKS:
            out = pattern.sub(mask, out)
        return out.replace(e.work, "<work>")

    def run_all():
        out = [said(e.flow(*argv)) for _, argv in steps]
        return out + [said(e.flow(*refused[1], expect=1))]
    said_alone = run_all()
    alone = parity_files(card, address)
    restore()
    port = free_port()
    with machine_settings({"home_port": port}):
        e.flow("home", "start", "--json")
        try:
            said_owner = run_all()
            through = parity_files(card, address)
        finally:
            e.flow("home", "stop")
    try:
        asked = json.load(open(os.path.join(card, "intents.json")))["intents"]
    except (OSError, ValueError, KeyError):
        asked = []
    check([(i.get("kind"), i.get("from"), i.get("state")) for i in asked]
          == [(kind, "terminal", "done") for kind, _ in steps] + [(refused[0], "terminal", "failed")],
          "with flow home running, the card's owner wrote each command's record, asked from the terminal (%r)"
          % [(i.get("kind"), i.get("from"), i.get("state")) for i in asked])
    check(said_alone == said_owner and "Renamed: Shop export" in said_owner[0] and "Dropped N1." in said_owner[4]
          and "there is no addition N9" in said_owner[-1],
          "each command prints the same either way, its JSON or its words, and a refusal in the same words (%s)"
          % [(a[:160], b[:160]) for a, b in zip(said_alone, said_owner) if a != b][:2])
    differ = sorted(k for k in set(alone) | set(through) if alone.get(k) != through.get(k))
    for k in differ[:3]:
        print("".join(difflib.unified_diff((alone.get(k) or "").splitlines(True), (through.get(k) or "").splitlines(True),
                                           "alone/" + k, "owner/" + k, n=1))[:1500])
    check(not differ and len(alone) > 5,
          "every file is the same either way, but for when and which process (%s)" % (differ or "none differ"))


def feed_events(resp, into, stop):
    """Reads GET /api/feed's lines into `into` as (time it came, line), until `stop` is set or the stream ends."""
    for raw in iter(resp.readline, b""):
        into.append((time.time(), json.loads(raw)))
        if stop.is_set():
            return


def feed_latency_test():
    print("== GET /api/feed: a change on a card reaches the app at once, reported or not, and the stream beats")
    import http.client
    e = Env("feed-latency")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/orders.js", "w").write("line\n")
    e.git("add", ".")
    e.commit("init")
    e.git("checkout", "-qb", "ABC-123")
    e.flow("plan", "ABC-123")
    folder = os.path.join(e.work, "ABC-123")
    port = free_port()
    with machine_settings({"home_port": port}):
        started = json.loads(e.flow("home", "start", "--json").strip().splitlines()[-1])
        conn = None
        try:
            token = started["token"]
            base = "http://127.0.0.1:%d" % port
            code, s = api_call(base, token, "/api/tasks/ABC-123")
            check(code == 200 and s.get("rev") is not None and s.get("stale") is False,
                  "a status says its rev and whether it is stale (%r)" % [s.get("rev"), s.get("stale")])
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
            conn.request("GET", "/api/feed?cards=ABC-123,no-such-card&board=1",
                         headers={"Authorization": "Bearer " + token, "Host": "127.0.0.1:%d" % port})
            resp = conn.getresponse()
            lines, stop = [], threading.Event()
            reader = threading.Thread(target=feed_events, args=(resp, lines, stop), daemon=True)
            reader.start()

            def wait_for(pred, after, limit):
                deadline = time.time() + limit
                while time.time() < deadline:
                    for at, line in list(lines):
                        if at >= after and pred(line):
                            return at
                    time.sleep(0.005)
                return None
            hello = wait_for(lambda l: l["type"] == "hello", 0, 10)
            check(resp.status == 200 and hello and lines[0][1]["api"] >= 22 and "ABC-123" in lines[0][1]["revs"]
                  and "no-such-card" not in lines[0][1]["revs"] and "board" in lines[0][1],
                  "the feed starts with hello: each card's rev (a card that is not there left out) and the API level")
            # A command's report (lib/flowclient.py, as emit sends it): the card line comes within 150 ms.
            sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
            import flowclient
            client = flowclient.Client(port, token)
            with open(folder + "/events.jsonl", "a") as f:
                f.write(json.dumps({"seq": 99, "at": "2026-12-19T09:00:00", "type": "notice", "message": "x"}) + "\n")
            sent = time.time()
            client.report("ABC-123", {"type": "event", "seq": 99})
            got = wait_for(lambda l: l["type"] == "card" and l["card"] == "ABC-123", sent, 5)
            check(got is not None and got - sent <= 0.15 and wait_for(
                lambda l: l["type"] == "stale" and "events" in l["what"], sent, 5),
                "a command's report reaches the feed in %s ms (at most 150), with the events named stale"
                % ("%.0f" % ((got - sent) * 1000) if got else "never"))
            # A file written with no report (an older flow, an agent): the watcher sees it within 300 ms.
            time.sleep(0.5)
            wrote = time.time()
            open(folder + "/walkthrough.json", "w").write("{}")
            got = wait_for(lambda l: l["type"] == "stale" and "walkthrough" in l["what"], wrote, 5)
            check(got is not None and got - wrote <= 0.3,
                  "a file written with no report reaches the feed in %s ms (at most 300)"
                  % ("%.0f" % ((got - wrote) * 1000) if got else "never"))
            status = wait_for(lambda l: l["type"] == "stale" and "status" in l["what"], wrote, 60)
            check(status is not None, "the status built again is announced once built (%s ms)"
                  % ("%.0f" % ((status - wrote) * 1000) if status else "never"))
            check(wait_for(lambda l: l["type"] == "board", wrote, 5) is not None,
                  "the board hears that a tile may have changed")
            # A real command that writes an event (renaming the card) is heard while it runs, not after a poll; the new
            # title itself rides the card line (its head), so it is on the feed before the command has even ended.
            time.sleep(1)
            before = time.time()
            e.flow("title", "ABC-123", "Shop export")
            ended = time.time()
            got = wait_for(lambda l: l["type"] == "stale" and "events" in l["what"], before, 5)
            check(got is not None and got <= ended + 0.15,
                  "`flow title` reports its event: the feed has it %s ms after the command ended"
                  % ("%.0f" % ((got - ended) * 1000) if got else "never"))
            named = wait_for(lambda l: l["type"] == "card" and (l["sections"].get("head") or {}).get("title")
                             == "Shop export", before, 5)
            check(named is not None and named <= ended,
                  "`flow title`'s new title is on the feed's card line before the command ended (%s ms after it)"
                  % ("%.0f" % ((named - ended) * 1000) if named else "never"))
            code, s = api_call(base, token, "/api/tasks/ABC-123")
            check(s["task"]["title"] == "Shop export", "a status read meanwhile has the new title too, stale or not")
            # The status is built once per change, with an app reading it on every line and polling it while it is
            # built (the double build: a read landing as a build starts must join it, never start another).
            wait_for(lambda l: l["type"] == "stale" and "status" in l["what"], before, 30)
            time.sleep(1.5)
            stop_reads, counts = threading.Event(), []

            def app_reads():
                seen = len(lines)
                while not stop_reads.is_set():
                    if len(lines) > seen and any(l["type"] == "card" for _, l in lines[seen:]):
                        seen = len(lines)
                    api_call(base, token, "/api/tasks/ABC-123")
                    time.sleep(0.01)
            reader_app = threading.Thread(target=app_reads, daemon=True)
            reader_app.start()
            for i in range(3):
                wrote = time.time()
                open(folder + "/notes.md", "w").write("the orders export, take %d\n" % i)
                wait_for(lambda l: l["type"] == "stale" and "status" in l["what"], wrote, 30)
                time.sleep(1.5)
                counts.append(sum(1 for at, l in list(lines)
                                  if at >= wrote and l["type"] == "stale" and "status" in l["what"]))
            stop_reads.set()
            reader_app.join(10)
            check(counts == [1, 1, 1], "each change is built once while the app reads all along (builds: %r)" % counts)
            beat = wait_for(lambda l: l["type"] == "beat", 0, 12)
            check(beat is not None and beat - lines[0][0] <= 11, "a beat comes within 11 s of nothing to say")
            stop.set()
        finally:
            if conn is not None:
                conn.close()
            e.flow("home", "stop")


def latest(folder, suffix=""):
    """The newest entry of a folder (ending in `suffix`), by when it was written."""
    found = [os.path.join(folder, f) for f in os.listdir(folder) if f.endswith(suffix)]
    return max(found, key=os.path.getmtime)


def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


suites = (in_process_status_test, status_build_cost_test, kept_status_test, owner_status_speed_test, feed_latency_test, board_never_waits_test, open_review_test, cli_parity_test, day_journey_test, test_reporting_test, test_replay_record_test, replay_play_test, replay_broke_test, replay_broke_narrow_test, no_auto_test_test, doc_incremental_test, doc_yield_test,answered_once_lib_test,answered_once_test, chat_speed_test, chat_browser_need_test, same_item_test, thread_match_test,carry_match_test, fold_sources_test, engine_review_test, open_parity_test, cross_review_test, raise_keys_test, choice_repair_test, restated_match_test, step_fold_test, rests_on_test, carry_decisions_test, agents_test,stages_forward_test, pr_now_test, lifecycle_review_test, review_failed_test, read_marks_test, show_queue_test, retest_test, test_again_test, renumber_test, lanes_run_test, signin_test, activity_stream_test, chat_test, screen_comment_test, home_port_test, home_impostor_test, home_one_service_test, repos_api_test, stack_setup_test, card_repair_test, tickets_test, bundled_test, review_actions_test, review_slot_test, run_code_test, review_status_test, browser_test, api_sessions_test, plan_edit_built_test, change_after_build_test, thread_decide_test, choose_line_test,planning_findings_test, unchecked_findings_test, chat_count_test, decide_queue_test, discuss_turn_test, review_chat_test, plan_turn_test, api_test, doc_test, doc_answered_test, risk_keys_test, build_tests, autopilot_test, events_test, status_json_test, plan_review_test, plan_answer_test, plan_match_test, plan_sync_test, approve_once_test, repo_settings_test, linked_repo_settings_test, autofix_test, converge_test, review_tests, staging_test, confirmation_test, fold_test, earlier_rounds_test, kind_test, force_review_test, outside_tools_test, since_test, concurrent_walk_test, coverage_test, review_hooks_test,
          writing_review_test, only_test, integration_and_blind_test, walk_briefs_test, display_test, ui_test, address_test,
          address_app_test, address_auto_test, address_progress_test, fix_check_owed_test, address_own_review_test, address_findings_test, fix_check_test, review_edit_test, comments_test, comments_dedup_test, comments_redraft_test, comments_conversation_test, comments_note_test, comments_while_testing_test, comments_later_batch_test, comments_one_test, cross_repo_test, cross_build_test, cross_delta_test, shared_branch_test, merge_check_test, merge_verified_test, verified_items_test, plan_confirm_test, update_base_test, update_base_multi_test, suite_pass_test, rec_test, untestable_step_test, retest_scope_test, e2e_test, show_test, show_plan_test, show_stop_test)
selected = set(sys.argv[1:])
unknown = selected - {s.__name__ for s in suites}
if unknown:
    sys.exit("Unknown test suites: %s" % ", ".join(sorted(unknown)))
try:
    for suite in suites:
        if not selected or suite.__name__ in selected:
            suite()
finally:
    shutil.rmtree(TMP, ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
