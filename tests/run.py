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
        r = subprocess.run([FLOW] + list(a), cwd=self.repo, env=dict(self.env, **(env or {})), capture_output=True,
                           text=True, input=stdin)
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
    open(plan, "a").write("\n")
    check("not approved" in e.flow("run", expect=1), "editing the plan clears approval")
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
    check("2 need your decision" in out and "Needs your decision (2)" in out and "Decide:" in out
          and "## Needs your decision" in open(task + "/findings.md").read(),
          "the findings the loop deferred lead the summary, with what to decide")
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
    bugs = [open(os.path.join(logs, f)).readline() for f in os.listdir(logs) if f.split("-2")[0] == "review-bugs"]
    check(bugs and all("--dangerously-skip-permissions" in h and "dontAsk" not in h and "--allowedTools" not in h
                       and "--strict-mcp-config" in h and "--setting-sources user" in h
                       and "claude-guard-review-settings.json" in h for h in bugs),
          "Claude's review of a member's PR keeps every tool it uses (the repository's tests, git), with no MCP server "
          "and the review guard's credential rules (%r)" % bugs[:1])
    checks = [open(os.path.join(logs, f)).readline() for f in os.listdir(logs) if f.startswith("confirm-findings")]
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
    check("another `flow review`" in e.flow("review", expect=1), "a second flow review is refused while one runs")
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
    check(not any("--search" in open(os.path.join(logs, f)).readline() for f in os.listdir(logs) if f.startswith("review-security-")),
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
    out = e.flow("replies", "--only-file", confirmed, "--push", "--json")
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
            code, out = api_call(base, token, "/api/tasks/feature/address")
            check(code == 200 and [th["key"] for th in out["threads"]] == ["PRRT_4-400", "PRRT_6-600"]
                  and out["threads"][0]["decision"]["decision"] == "reply" and out["threads"][1]["decision"] is None
                  and out["waiting"] == ["PRRT_4-400"] and out["problems"] == []
                  and [a["key"] for a in out["answered"]] == ["PRRT_1-100"],
                  "GET /api/tasks/<task>/address lists the threads with their decisions and the replies waiting")
            check(out["preparing"] and out["threads"][1]["proposal"] is None,
                  "after a push the threads not decided are prepared again for the new code, in the background")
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
            code, out = api_call(base, token, "/api/tasks/feature/address")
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
              and "T2 is not waiting on a step from you" in refused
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
          and "T2 is not waiting on a step from you" in e.flow("test", "--mark", "T2", "pass", expect=1),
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
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowautoshow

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
    check(flowautoshow.targets(d) == ["J1", "C1", "FC1"], "J1, C1 and the words on the page are only read in the code")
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
    check(flowautoshow.targets(d) == ["C1"] and "C1: not about the running app" in out,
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


def auto_show_test():
    print("== Flow showing rows by itself: started for a follow-up card, it runs as the PR's; Stop ends it, the agent too,"
          " with its exit event; its containers go; its tests are Flow's")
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
    import flowautoshow
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test",
                      env=dict(e.env, PATH=docker_dir + ":" + e.env["PATH"], FAKE_SLOW="test", FAKE_SLOW_UNTIL=held,
                               FAKE_SLOW_SECS="120"))
    tests = e.n("test")
    started = api.start(since, "test", flowautoshow.command_args({"behaviours": ["J1"]}),
                        env={flowautoshow.AUTO_ENV: "1"})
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
    e.flow("test", "--show", "J1", env={flowautoshow.AUTO_ENV: "1"})
    prompt = open(e.count + "/test-last-prompt").read()
    check("named flow-test-review-feature-<what it is>" in prompt and "Flow started this run by itself" in prompt,
          "the pass names what it starts, and, started by Flow itself, leaves the person's slot as it runs")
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
    check(d["test"]["status"] == "done" and rows["T2"]["fresh"] is True and rows["T1"]["fresh"] is False
          and rows["T1"].get("kept") == {"why": "the changed file is not on its path", "commit": first[:12]}
          and "kept" not in rows["T2"] and rows["T1"]["result"] == "pass",
          "the kept result stands, not fresh, with why and the commit it ran on; the rerun one is fresh (%r)" % rows.get("T1"))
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

    # A test pass that starts while the card's stack setup is still running waits for it, within a bound.
    lock = os.path.join(b.work, "TEST-1", ".lock-stack-init")
    # The stand-in setup ends a second after the pass says it is waiting, however long a loaded Mac takes to get there.
    setup = subprocess.Popen([sys.executable, "-c", "import sys, time\nend = time.time() + 120\nwhile time.time() < end "
                              "and sys.argv[2] not in open(sys.argv[1]).read():\n    time.sleep(0.2)\ntime.sleep(1)",
                              os.path.join(b.work, "TEST-1", "events.jsonl"), '"what": "stack_setup"'])
    threading.Thread(target=setup.wait, daemon=True).start()  # reaped on exit, as a real flow stack-init is
    open(lock, "w").write("%d stack-init" % setup.pid)
    tests = b.n("test")
    out = b.flow("test")
    waits = [x for x in events(b, "TEST-1") if x["type"] == "waiting"]
    check(b.n("test") == tests + 1 and "still going; waiting" in out and waits[-1]["waited"] >= 1
          and [x["state"] for x in waits] == ["started", "done"] and waits[0]["what"] == "stack_setup",
          "a test pass waits for a running stack setup, with waiting events, and then runs")
    setup = subprocess.Popen(["sleep", "60"])
    open(lock, "w").write("%d stack-init" % setup.pid)
    try:
        with machine_settings({"stack_setup_wait": 1}):
            started = time.time()
            b.flow("test")
        waits = [x for x in events(b, "TEST-1") if x["type"] == "waiting"]
        check(time.time() - started < 30 and waits[-1]["state"] == "gave_up" and b.n("test") == tests + 2,
              "the wait is bounded: past stack_setup_wait the pass goes ahead and says it gave up waiting")
    finally:
        setup.kill()
        setup.wait()
        os.remove(lock)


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
    out = e.flow("comments", stdin="2\n")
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
    out = e.flow("followup", "--post-replies", replies, "--json")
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
    other = subprocess.Popen(["sleep", "30"])
    open(task + "/.lock-doc", "w").write("%d review" % other.pid)
    out = e.flow("doc", expect=1)
    other.kill(); other.wait(); os.remove(task + "/.lock-doc")
    check("`flow review` (pid %d) is already writing this walkthrough" % other.pid in out and e.n("doc-outline") == 1,
          "flow doc refuses while another flow is writing the same walkthrough, instead of racing it")
    # A holder no test process waits on, so it is gone (not a zombie) once it ends.
    holder = int(subprocess.run(["sh", "-c", "sleep 3 >/dev/null 2>&1 & echo $!"], capture_output=True, text=True).stdout)
    open(task + "/.lock-doc", "w").write("%d doc" % holder)
    os.remove(task + "/walkthrough.html")
    out = e.flow("review", "--no-triage", "--no-test")
    check("`flow doc` (pid %d) is writing the walkthrough; this finishes it once that one ends" % holder in out
          and os.path.exists(task + "/walkthrough.html"),
          "a review that finds another flow writing its walkthrough waits for it, then builds the page itself")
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
    check(e.n("doc-outline") == 2 and "Chapter G1" in open(page).read(), "the next flow doc writes only what is missing")
    check(e.n("doc-on-claude") >= 7, "the walkthrough page's parts are written by Claude, not Codex")
    e.commit("more")
    e.flow("review", "--no-triage", "--no-test", "--no-doc")
    check(e.n("doc-outline") == 2, "--no-doc skips the page")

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
    out = b.flow("pr", stdin="n\n", expect=1)
    check("Also sdk: feat(sdk): the client side" in out and "Push and open all 2 PRs?" in out and "Not opened." in out,
          "flow pr offers to open the PR in each repository together")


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
        out = e.flow("approve", "--no-run", expect=1)
        check("another `flow approve` (pid %d) is running for this task" % p.pid in out,
              "a second approve exits at once, saying another is running (%r)" % out[-300:])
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
    check(not os.path.exists(os.path.join(task, ".lock")), "approve lets go of the card when it ends")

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
    check(progress().get("state") == "stopped" and not pending() and not os.path.exists(os.path.join(task, ".lock")),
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
    open(os.path.join(task, ".lock-merge-check"), "w").write("%d merge-check" % os.getpid())
    try:
        api.route("POST", "/api/tasks/TEST-9/actions/merge-check", {}, {})
        busy = None
    except flowapi.ApiError as x:
        busy = x.code
    os.unlink(os.path.join(task, ".lock-merge-check"))
    check(busy == 409, "Check the merge is refused while a merge check runs")
    code, started = api.route("POST", "/api/tasks/TEST-9/actions/merge-check", {}, {"args": ["--force"]})
    for _ in range(300):
        if not api.lock_holders(flowapi.Path(task)) and "Reports:" in open(started["log"]).read():
            break
        time.sleep(0.2)
    out = open(started["log"]).read()
    snap = json.loads(e.flow("status", "--json"))
    check(code == 202 and started["started"] == "merge-check"
          and not [x for x in snap["needs_you"] if x["code"] == "merges_unchecked"]
          and any(f["key"].startswith("merge:MRG-1@") and f["review"] == "review-merge@" + merge[:12]
                  for f in snap["findings"]["open"]),
          "POST .../actions/merge-check checks the merge: the stop goes, and its findings are open with merge: keys")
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
    key = [l for l in e.flow("finish", expect=1).splitlines() if "MRG-1" in l]
    check(bool(key) and "merge:MRG-1@" in key[0], "flow finish waits for a decision on a high-severity merge finding")
    check("Every merge from the base branch is checked" in e.flow("merge-check") and e.n("review-merge") == 1,
          "a checked merge is not checked again")
    k = re.search(r"merge:MRG-1@\w+", key[0]).group(0)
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


def events(e, task):
    path = os.path.join(e.work, task, "events.jsonl")
    return [json.loads(line) for line in open(path)] if os.path.exists(path) else []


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
    check(c["level"] == "ok" and c["signin"] == {"state": "ends_soon", "from": "2026-12-14", "ends": "2026-12-17",
                                                    "source": "run"}
          and "ends between 2026-12-14 and 2026-12-17" in c["message"] and "claude setup-token" in c["message"],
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
                    "options": ["round half up", "truncate"], "answer": None}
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
            code, data = api_call(base, token, "/api/tasks")
            card = next((x for x in data.get("tasks", []) if x["name"] == "TEST-50"), {}) if code == 200 else {}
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
            code, snap = api_call(base, token, "/api/tasks/TEST-50")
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
    folder = os.path.join(e.work, task)
    open(os.path.join(folder, ".lock-discuss"), "w").write("%d discuss" % os.getpid())
    code, _ = api_call(base, token, "/api/tasks/%s/fix" % task, "POST", {})
    os.remove(os.path.join(folder, ".lock-discuss"))
    code2, err = api_call(base, token, "/api/tasks/%s/fix" % task, "POST", {"key": "NOPE-1@abc"})
    check(code == 409 and code2 == 409 and "no finding" in err["error"] and not os.path.exists(
          os.path.join(folder, ".lock-discuss")), "Fix it waits while a discussion turn runs, and refuses a key that "
          "names no finding before it starts anything")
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
          "the review Flow runs by itself after the author pushes still reads the code without running it")
    out = e.flow("review", "--run-code", "--yes", "--no-triage")
    d = json.loads(e.flow("status", "--json"))
    check(e.n("test") == 1 and "as you allowed" in out and d["run_code"]["allowed"] and d["run_code"]["by"] == "you"
          and not stops(d) and d["test"]["skipped_code"] is None,
          "Run their code allows it for this PR and runs the test pass, with the reviews kept")
    check(e.n("review-bugs") == 2, "the reviews already current are not run again")
    push(e, "four")
    e.flow("review", "--yes", "--no-triage")
    check(e.n("test") == 2, "after that, the review Flow runs by itself on the author's next push tests it too")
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
    heads = [open(os.path.join(logs, f)).readline() for f in sorted(os.listdir(logs)) if f.startswith("test-")]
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
            code, data = api_call(base, token, "/api/tasks")
            card = next((x for x in data.get("tasks", []) if x["name"] == "review-feature"), {})
            check(card.get("kind") == "review" and card.get("phase") == "waiting_on_author"
                  and card["pr"]["number"] == 7 and card["title"] == "Fix average",
                  "the board lists the review with its phase, PR and title")
            cache = json.load(open(os.path.join(e.work, "review-feature", ".pr.json")))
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
    check("plan-review.md" in prompts[-1]["prompt"] and prompts[-1]["resume"] and any(x.get("type") == "assistant" for x in lines),
          "on revise the same conversation picks up Fable's findings right away")
    check(any(x["type"] == "needs_you" and x["code"] == "plan_revise" for x in events(e, "TEST-60")),
          "Fable's revise is a needs_you event")
    out = e.flow("plan", "--done", env={"FAKE_PLAN_REVIEW": "revise_once"})
    done = flow_events(ndjson(out), "done")
    check(e.n("plan-review") == 2 and done[-1]["outcome"] == "ready",
          "Done after the revision has Fable review it again, and it approves")
    check(json.loads(e.flow("status", "--json"))["next"]["action"] == "approve", "the plan then waits for approval")
    check(e.n("plan") == 0, "no terminal session was started")
    out = e.flow("plan", "--done")
    check(flow_events(ndjson(out), "done")[-1]["outcome"] == "ready" and e.n("plan-review") == 2,
          "Done again on the approved plan does not review it again")

    print("== sessions: Go through them walks the plan review's findings when the review ran from Send plan for review")
    # `flow approve` runs the review and tells the conversation nothing: the next turn carries the walk-through, once
    # per round, and the person's words stay theirs.
    plan_md = os.path.join(e.work, "TEST-60", "plan.md")
    open(plan_md, "a").write("\nhand edit\n")
    e.flow("approve", env={"FAKE_PLAN_REVIEW": "revise"}, expect=1)
    reviewed = open(plan_md).read()
    words = "Let's go through the plan review's findings."
    r = subprocess.run([FLOW, "plan", "--turn", "--message", words], cwd=e.repo, env=dict(e.env, FAKE_PLAN_NOEDIT="1"),
                       capture_output=True, text=True)
    told = [json.loads(l) for l in open(e.count + "/plan-turn-prompts")][-1]
    start = flow_events(ndjson(r.stdout), "turn_start")
    check(r.returncode == 0 and told["resume"] and told["prompt"].startswith(words)
          and "plan-review.md (round 3)" in told["prompt"] and "one at a time" in told["prompt"]
          and "wait for my answer" in told["prompt"] and '"round": 3' in told["prompt"]
          and "in words, never by its id" in told["prompt"] and start and start[0]["text"] == words,
          "the turn tells the conversation to walk the open findings one at a time, recording each with its round")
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
    check("discuss-change/SKILL.md" in prompts[0]["prompt"] and "Findings that still need a decision" in prompts[0]["prompt"]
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
    check(flow_events(ndjson(r.stdout), "warning"), "an edit made during a thread turn is called out")
    open(e.repo + "/calc.js", "w").write(saved)
    out = e.flow("decide", "NOPE-1@abc", "fix", expect=1)
    check("no finding with key NOPE-1@abc" in out, "deciding a finding that does not exist is refused")
    sleeper = subprocess.Popen(["sleep", "30"])
    open(os.path.join(folder, ".lock-discuss"), "w").write("%d discuss" % sleeper.pid)
    queued = json.loads(e.flow("decide", key, "fix", "--json"))
    check(queued.get("queued") and queued["finding"] == key and not queued["fixes_due"]
          and json.loads(e.flow("status", "--json"))["findings"]["queued"] == [key],
          "a decision made while a discussion turn writes the notes is saved, not refused")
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
          and "read the notes file again" in prompts[0]["prompt"],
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


def notes_points(folder):
    notes = open(os.path.join(folder, "discuss-notes.md")).read()
    return json.loads(re.findall(r"```json\n(.*?)\n```", notes, re.S)[-1])["points"]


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
          "while Flow is busy is saved and applied when that work ends")
    e = Env("decide-queue")
    # Two serious findings for the person, the one the review-fix loop deferred and a failing test, and medium ones.
    e.env["FAKE_T2"] = "fail"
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
    # Flow busy on a turn that may edit, or the check of fixes (another process holds the discussion's lock): the
    # decision is saved, and applied when that work ends; the newest on a finding replaces one saved before it.
    release = hold_lock(folder, "discuss")
    try:
        a = json.loads(e.flow("decide", second, "drop", "--reason", "not worth it", "--json"))
        b = json.loads(e.flow("decide", second, "defer", "--reason", "next sprint", "--json"))
        queue = json.load(open(os.path.join(folder, "decisions-queue.json")))
        status = json.loads(e.flow("status", "--json"))
        check(a.get("queued") and b.get("queued") and [q["choice"] for q in queue] == ["defer"]
              and [f.get("queued") for f in status["findings"]["open"] if f["key"] == second] == ["defer"]
              and status["findings"]["queued"] == [second] and not status["findings"]["fixes_due"],
              "a decision while Flow is busy is saved, a later one on the same finding replaces it, and the row shows it")
        check(not [p for p in notes_points(folder) if p.get("finding") == second],
              "nothing is written into the notes while Flow is busy")
        # One saved on a finding the busy turn fixes meanwhile is dropped when it would be applied.
        e.flow("decide", first, "drop", "--reason", "never mind", "--json")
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
          and "next sprint" in mine[second]["note"] and not os.path.exists(os.path.join(folder, "decisions-queue.json")),
          "once the work ends, the saved decision is written into the notes")
    check(mine[first]["decision"] == "change" and mine[first]["status"] == "applied",
          "a saved decision on a finding fixed meanwhile is dropped")
    check(done and done[-1].get("fixes_due") is False, "the check's done line says no fixes are due")
    # A main-chat turn that only reads while the build holds the card holds no lock a decision waits for.
    release_run = hold_lock(folder, "run", "run")
    try:
        turn = subprocess.Popen([FLOW, "discuss", "--turn", "--message", "what is left?"], cwd=e.repo,
                                env=dict(e.env, FAKE_TURN_SLEEP="20"), stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL)
        deadline = time.time() + 30
        while time.time() < deadline and not os.path.exists(os.path.join(folder, ".lock-main-chat")):
            time.sleep(0.1)
        check(os.path.exists(os.path.join(folder, ".lock-main-chat"))
              and not os.path.exists(os.path.join(folder, ".lock-discuss")),
              "a reading turn of the main chat takes its own lock, not the discussion's")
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
    # Fixes due with a decision on them still saved wait for it.
    release = hold_lock(folder, "discuss")
    try:
        e.flow("decide", second, "drop", "--reason", "changed my mind")
        check(not json.loads(e.flow("status", "--json"))["findings"]["fixes_due"],
              "fixes wait while a decision on them is still saved for later")
    finally:
        release()
    out = json.loads(e.flow("decide", second, "fix", "--reason", "guard it", "--json"))
    check(not out.get("queued") and out["fixes_due"] and not os.path.exists(os.path.join(folder, "decisions-queue.json")),
          "the next decision, with the lock free, applies what was saved first")
    # A fix saved while the check ran is due once it ends: Fix it's stream (lib/flowapi.py fix) makes it in one more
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
          "a fix saved while the check ran is applied when it ends, and its done line says the fixes are due")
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
            check(not os.path.exists(os.path.join(task_dir, ".lock")), "the stopped turn's lock is released")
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
    print("== show it working while the card is busy: the behaviours wait in the card's queue, never refused")
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    root = os.path.join(TMP, "show-queue")
    work, wt = os.path.join(root, "work"), os.path.join(root, "wt")
    task = os.path.join(work, "R-1")
    os.makedirs(task)
    os.makedirs(wt)
    json.dump({"worktree": wt}, open(os.path.join(task, "state.json"), "w"))
    runs, release = os.path.join(root, "runs"), os.path.join(root, "release")
    # A stand-in flow: holds the card's lock (a moment after it starts, as flow does) until `release` exists.
    stand_in = os.path.join(root, "stand-in-flow")
    open(stand_in, "w").write(
        "import os, sys, time\n"
        "runs, task, release = sys.argv[1:4]\n"
        "time.sleep(0.3)\n"
        "open(os.path.join(task, '.lock'), 'w').write('%d test' % os.getpid())\n"
        "open(runs, 'a').write(' '.join(sys.argv[4:]) + '\\n')\n"
        "while not os.path.exists(release):\n    time.sleep(0.05)\n"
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

    def free():
        wait(lambda: not api.show_busy("R-1", flowapi.Path(task)), "the run to end")

    code, first = ask(["J1"])
    check(code == 202 and first.get("started") == "test", "with nothing running, Show it working starts at once")
    code, second = ask(["J2"])
    check(code == 202 and second == {"queued": ["J2"]},
          "a second click right away, before the first run's lock is there, waits in the queue instead of starting twice")
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the first run's lock")
    check(ask(["J2", "J3"])[1] == {"queued": ["J2", "J3"]}, "more clicks join the queue once each, in the order asked")
    check(api.queue_next("R-1", flowapi.Path(task)) == ({"show": ["J2", "J3"], "retest": [], "all": False}, False),
          "nothing starts while the card is held")
    open(release, "w").close()
    free()
    os.remove(release)
    check(api.queue_next("R-1", flowapi.Path(task)) == ({"show": [], "retest": [], "all": False}, True)
          and not os.path.exists(os.path.join(task, "show-queue.json")),
          "once the card is free, everything waiting starts as one run and the queue empties")
    wait(lambda: len(open(runs).read().splitlines()) == 2, "the second run")
    check(open(runs).read().splitlines() == ["test --show J1", "test --show J2,J3"],
          "the first run showed J1; the second shows what waited, together")
    check(ask(["J4"])[1] == {"queued": ["J4"]}, "a click while that run goes on waits again")
    check(api.route("POST", "/api/tasks/R-1/actions/stop", {}, {})[0] == 200
          and api.show_queued(flowapi.Path(task)) == [],
          "Stop ends what runs and what waits: nothing starts after it")
    free()
    check(api.queue_next("R-1", flowapi.Path(task))[1] is False and len(open(runs).read().splitlines()) == 2,
          "and nothing starts once the card is free")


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
    # what it reruns as flow test does (the test stage running, with `only`).
    stand_in = os.path.join(root, "stand-in-flow")
    open(stand_in, "w").write(
        "import json, os, sys, time\n"
        "runs, task, release = sys.argv[1:4]\n"
        "args = sys.argv[4:]\n"
        "time.sleep(0.3)\n"
        "only = args[args.index('--only') + 1].split(',') if '--only' in args else None\n"
        "state = os.path.join(task, 'state.json')\n"
        "s = json.load(open(state))\n"
        "s['stages'] = {'test': {'status': 'running', 'only': only}}\n"
        "json.dump(s, open(state, 'w'))\n"
        "open(os.path.join(task, '.lock'), 'w').write('%d ' % os.getpid() + args[0])\n"
        "open(runs, 'a').write(' '.join(args) + '\\n')\n"
        "while not os.path.exists(release):\n    time.sleep(0.05)\n"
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

    def finish():
        open(release, "w").close()
        wait(lambda: not api.show_busy("B-1", path), "the run to end")
        os.remove(release)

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
          "a second Test again on the same test, before its lock is even there, does not start or queue another")
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the first run's lock")
    check(lines() == ["test --only T2"], "it reruns just that test")
    check(retest(["T1", "T3"])[1] == {"queued": {"all": False, "scenarios": ["T1", "T3"]}},
          "Test again on other tests while the card is busy waits in the card's queue")
    check(retest(["T3"])[1] == {"queued": {"all": False, "scenarios": ["T1", "T3"]}},
          "one already waiting is not added twice")
    check(api.queue_view(api.queue_load(path)) == {"all": False, "scenarios": ["T1", "T3"]},
          "what waits is kept in the card's folder, as its status says it (test.retest_queue)")
    check(cancel(["T1"])[1] == {"queued": {"all": False, "scenarios": ["T3"]}}, "a waiting test can be cancelled")
    check(retest()[1] == {"queued": {"all": True, "scenarios": []}},
          "Test everything again while the card is busy waits too, and takes in the single ones waiting")
    check(retest(["T4"])[1] == {"queued": {"all": True, "scenarios": []}},
          "with everything waiting to run again, a single Test again adds nothing")
    check(api.queue_next("B-1", path)[1] is False and len(lines()) == 1, "nothing starts while the card is held")
    finish()
    waiting, started = api.queue_next("B-1", path)
    check(started and waiting == {"show": [], "retest": [], "all": False}
          and not os.path.exists(os.path.join(task, "show-queue.json")),
          "once the card is free, what waited starts by itself and the queue empties")
    wait(lambda: len(lines()) == 2, "the full pass")
    check(lines()[1] == "test --again", "Test everything again is one fresh pass of every scenario")
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the full pass's lock")
    check(retest(["T2"])[1] == {"running": ["T2"]}, "while every test runs again, a single one is already covered")
    finish()

    # Show it working and single retests waiting go together, as one run.
    retest(["T5"])
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the T5 run's lock")
    api.route("POST", "/api/tasks/B-1/actions/test", {}, {"show": ["J1"]})
    retest(["T6"])
    finish()
    check(api.queue_next("B-1", path)[1], "once free, what waited starts")
    wait(lambda: len(lines()) == 4, "the combined run")
    check(lines()[3] == "test --show J1 --only T6",
          "the behaviours waiting to be shown working and the tests waiting to run again go as one run")
    finish()

    # Everything again waiting runs before what waits to be shown working, which goes after it.
    retest(["T7"])
    wait(lambda: os.path.exists(os.path.join(task, ".lock")), "the T7 run's lock")
    api.route("POST", "/api/tasks/B-1/actions/test", {}, {"show": ["J2"]})
    retest()
    finish()
    waiting, started = api.queue_next("B-1", path)
    check(started and waiting["show"] == ["J2"] and not waiting["all"], "the full pass starts first; J2 keeps waiting")
    wait(lambda: len(lines()) == 6, "the full pass")
    check(lines()[5] == "test --again", "and it is the fresh full pass")
    check(cancel()[1] == {"queued": {"all": False, "scenarios": []}} and api.show_queued(path) == ["J2"],
          "cancelling the retests leaves what waits to be shown working")
    retest(["T8"])
    check(api.route("POST", "/api/tasks/B-1/actions/stop", {}, {})[0] == 200
          and not os.path.exists(os.path.join(task, "show-queue.json")),
          "Stop ends what runs and everything waiting: nothing starts after it")
    wait(lambda: not api.show_busy("B-1", path), "the stopped run to end")
    check(api.queue_next("B-1", path)[1] is False and len(lines()) == 6, "and nothing starts once the card is free")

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
        check(code == 200 and list(rows) == ["default", "build", "plan_review", "code_review", "writeups"]
              and rows["code_review"]["mixed"] == ["claude", "codex"] and rows["build"]["set"] is None
              and rows["plan_review"]["effective"]["model"] == "fable" and tools["claude"]["signed_in"]
              and tools["gemini"]["installed"] and not tools["gemini"]["signed_in"] and view["used"] == ["claude", "codex"],
              "GET /api/machine/models: five roles as Flow runs them today, Flow's mix for code review, and each tool's state")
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
    open(task + "/.lock-discuss", "w").write("%d discuss" % os.getpid())
    out = e.flow("update-base", expect=1)
    os.remove(task + "/.lock-discuss")
    check("Flow is busy with this change (flow discuss" in out, "a card mid-run (a chat turn included) is refused")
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
    check("waiting for you" in e.flow("update-base", expect=1), "a second update waits until this one is pushed or undone")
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

    # The API: Update, Push and Undo are the card's actions, refused while Flow works on the card.
    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowapi
    api = flowapi.Api([sys.executable, FLOW], e.work, "t", "test", env={k: e.env[k] for k in e.env if k.startswith(("FLOW_", "FAKE_"))})
    open(task + "/.lock-discuss", "w").write("%d discuss" % os.getpid())
    try:
        api.route("POST", "/api/tasks/TEST-7/actions/update-base", {}, {})
        busy = None
    except flowapi.ApiError as x:
        busy = (x.code, str(x))
    os.remove(task + "/.lock-discuss")
    check(busy and busy[0] == 409 and "Update it once that is done" in busy[1], "POST .../actions/update-base waits for a chat turn")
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


suites = (agents_test, review_failed_test, read_marks_test, show_queue_test, retest_test, test_again_test, lanes_run_test, signin_test, chat_test, screen_comment_test, home_port_test, home_impostor_test, home_one_service_test, repos_api_test, stack_setup_test, tickets_test, bundled_test, review_actions_test, review_slot_test, run_code_test, review_status_test, browser_test, api_sessions_test, thread_decide_test, unchecked_findings_test, decide_queue_test, discuss_turn_test, review_chat_test, plan_turn_test, api_test, doc_test, build_tests, autopilot_test, events_test, status_json_test, plan_review_test, approve_once_test, repo_settings_test, linked_repo_settings_test, autofix_test, converge_test, review_tests, staging_test, confirmation_test, fold_test, earlier_rounds_test, kind_test, force_review_test, outside_tools_test, since_test, concurrent_walk_test, coverage_test, review_hooks_test,
          writing_review_test, only_test, integration_and_blind_test, walk_briefs_test, display_test, ui_test, address_test,
          address_app_test, address_auto_test, address_own_review_test, address_findings_test, fix_check_test, review_edit_test, comments_test, comments_dedup_test, comments_redraft_test, comments_conversation_test, comments_note_test, comments_while_testing_test, comments_later_batch_test, cross_repo_test, cross_build_test, cross_delta_test, shared_branch_test, merge_check_test, update_base_test, update_base_multi_test, suite_pass_test, untestable_step_test, retest_scope_test, e2e_test, show_test, show_plan_test, auto_show_test)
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
