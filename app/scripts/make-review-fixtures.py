#!/usr/bin/python3
"""Regenerates app/fixtures/review/ from a real flow review run with the stand-in agents (tests/fake_agent.py).

It runs a stand-in review through every phase (review, triage, comments, posting, an author push, a follow-up round)
and keeps what `flow status --json` prints at each (status/<n>.json, after the service's PR lookup) and the files the
review writes (task/), as the app reads them.

Run from anywhere: python3 app/scripts/make-review-fixtures.py
"""
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(APP)
FLOW = os.path.join(ROOT, "bin", "flow")
FAKE = os.path.join(ROOT, "tests", "fake_agent.py")
OUT = os.path.join(APP, "fixtures", "review")
PR_URL = "https://github.com/acme/app/pull/7"

# The same stand-in machine as make-fixtures.py: a temp HOME, fake claude/codex/gh, the test suite's config.
tmp = os.path.realpath(tempfile.mkdtemp(prefix="flow-app-review-fixtures-"))
home, bins, count, repo, work = (os.path.join(tmp, d) for d in ("home", "bin", "count", "repo", "work"))
for d in (home, bins, count, repo, os.path.join(home, ".config", "flow")):
    os.makedirs(d, exist_ok=True)
shutil.copy(os.path.join(ROOT, "tests", "fixtures", "config.json"), os.path.join(home, ".config", "flow", "config.json"))
profile = os.path.join(home, ".config", "flow", "repos", "repo")
os.makedirs(os.path.join(profile, "stack"))
open(os.path.join(profile, "repo.json"), "w").write("{}\n")
json.dump({"web_port_base": 8200, "database": {}, "checkout_markers": ["docker-compose.dev.yml"]},
          open(os.path.join(profile, "stack", "stack.json"), "w"))
open(os.path.join(home, ".gitconfig"), "w").write("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
STANDIN = os.path.join(APP, "scripts", "review_standin.py")
for name in ("claude", "codex", "gh", "flow-stack", "curl", "pbcopy", "chrome"):
    path = os.path.join(bins, name)
    agent = STANDIN if name in ("claude", "codex") else FAKE
    open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (agent, name))
    os.chmod(path, 0o755)
threads_file = os.path.join(tmp, "threads.json")
env = dict(os.environ, HOME=home, GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1", FLOW_CLAUDE_BIN=bins + "/claude",
           FLOW_CODEX_BIN=bins + "/codex", FLOW_WORK_DIR=work, FLOW_STACK_BIN=bins + "/flow-stack",
           FAKE_COUNTER_DIR=count, FLOW_NO_NOTIFY="1", FLOW_SETUP="0", PATH=bins + ":" + os.environ["PATH"],
           FAKE_PR_BRANCH="feature", FAKE_PR_AUTHOR="teammate", FLOW_APP_FAKE_AGENT=FAKE, FAKE_THREADS=threads_file,
           FAKE_REAL_MEDIA="1",
           # How the confirmation labels each finding: what triage groups them by.
           FAKE_CONFIRM_KIND=json.dumps({"BUG-1": "judgment", "CDX-1": "judgment", "SEC-1": "defect", "IMP-1": "defect",
                                         "ROB-1": "defect", "CON-1": "cleanup", "QUA-1": "cleanup", "UX-1": "judgment"}),
           FAKE_CONFIRM_VERDICTS=json.dumps({"UX-1": "unsure"}),
           FAKE_CONFIRM_FOLD=json.dumps({
               "BUG-1": {"reach": "everyday", "reach_why": "any account without orders opens the dashboard",
                         "impact": "moderate", "impact_why": "a NaN on the main dashboard, no data lost"},
               "CDX-1": {"reach": "everyday", "reach_why": "every report with a .5 average",
                         "impact": "moderate", "impact_why": "numbers change by a cent; finance may notice"},
               "SEC-1": {"reach": "realistic", "reach_why": "names are user-editable and reports are shared",
                         "impact": "serious", "impact_why": "script runs for everyone who opens the report"},
               "IMP-1": {"reach": "everyday", "reach_why": "the monthly export runs nightly",
                         "impact": "moderate", "impact_why": "exports gain two extra decimals"},
               "ROB-1": {"reach": "contrived", "reach_why": "needs millions of rows; reports cap at 10,000",
                         "impact": "minor", "impact_why": "a rounding difference in the last digit"}}))
env.pop("XDG_CONFIG_HOME", None)


def run(*args, extra=None, check=False, stdin=""):
    r = subprocess.run(list(args), cwd=repo, env=dict(env, **(extra or {})), capture_output=True, text=True, input=stdin)
    if check and r.returncode:
        sys.exit("%s failed:\n%s%s" % (" ".join(args), r.stdout, r.stderr))
    return r


def scrub(text):
    return text.replace(tmp, "/fixture").replace(ROOT, "/flow")


def git(*args):
    return run("git", *args, check=True).stdout.strip()


def raw_status():
    return json.loads(run(FLOW, "status", "--json", check=True).stdout)


# ------------------------------------------------------------------------------------------------ the run

git("init", "-q", "-b", "main")
open(os.path.join(repo, "calc.js"), "w").write("".join("%d\n" % i for i in range(1, 31)))
open(os.path.join(repo, "docker-compose.dev.yml"), "w").write("services: {}\n")
git("add", ".")
git("commit", "-qm", "init")
git("checkout", "-qb", "feature")
lines = open(os.path.join(repo, "calc.js")).read().splitlines()
lines[1], lines[24] = "two", "twenty-five"
open(os.path.join(repo, "calc.js"), "w").write("\n".join(lines) + "\n")
git("commit", "-qam", "Fix average")
git("checkout", "-q", "main")
task = os.path.join(work, "review-feature")


# ------------------------------------------------------------------------------------------------ snapshots
# What the app gets from GET /api/tasks/<t>: the service looks the PR up with gh (cached in the task folder) before it
# runs `flow status --json`, which reads that cache and stays offline. The same lookup runs here, with the stand-in gh.

sys.path.insert(0, os.path.join(ROOT, "lib"))
import flowapi  # noqa: E402


def pr_lookup():
    saved = dict(os.environ)
    os.environ.update(env)
    try:
        flowapi.Api([sys.executable, FLOW], work, "fixture", "fixture").pr_lookup("review-feature", force=True)
    finally:
        os.environ.clear()
        os.environ.update(saved)


def snapshot(name):
    pr_lookup()
    raw = raw_status()
    open(os.path.join(OUT, "status", "%s.json" % name), "w").write(scrub(json.dumps(raw, indent=1)))
    print("review/status/%s.json  phase=%s" % (name, raw["phase"]))


if os.path.exists(OUT):
    shutil.rmtree(OUT)
os.makedirs(os.path.join(OUT, "status"))

# 1. Reviewing: the review runs in the background; one review is slow, so the snapshot catches it mid-way.
proc = subprocess.Popen([FLOW, "review", PR_URL], cwd=repo, env=dict(env, FAKE_SLOW="review-security", FAKE_SLOW_SECS="6"),
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
deadline = time.time() + 60
while time.time() < deadline:
    if os.path.exists(os.path.join(task, "state.json")):
        stages = json.load(open(os.path.join(task, "state.json"))).get("stages", {})
        if any(s.get("status") == "done" for n, s in stages.items() if n.startswith("review-")) and \
                stages.get("review-security", {}).get("status") != "done":
            break
    time.sleep(0.2)
time.sleep(0.5)
snapshot("1-reviewing")
proc.wait()
snapshot("2-ready-to-read")
run(FLOW, "triage", extra={"FAKE_TRIAGE_PARTIAL": "1"})
snapshot("3-triage")
run(FLOW, "triage", extra={"FAKE_TRIAGE_RAISE": "2,25,0"}, check=True)
snapshot("4-to-draft")
run(FLOW, "comments", stdin="")
snapshot("5-comments")
run(FLOW, "comments", stdin="y\n", check=True)
snapshot("6-waiting")
# The author answers on GitHub and pushes a fix.
json.dump([{"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "calc.js", "line": line, "originalLine": line,
            "comments": {"nodes": [{"databaseId": n * 100, "author": {"login": "me"}, "body": body,
                                    "url": "%s#discussion_r%d" % (PR_URL, n * 100), "createdAt": "2026-12-11T10:00:00Z", "diffHunk": ""},
                                   {"databaseId": n * 100 + 1, "author": {"login": "teammate"}, "body": reply,
                                    "url": "%s#discussion_r%d" % (PR_URL, n * 100 + 1), "createdAt": "2026-12-11T12:00:00Z", "diffHunk": ""}]}}
           for n, line, body, reply in ((1, 2, "empty list", "Good catch, fixed."),
                                        (2, 25, "rounding", "Half even is what finance asked for; keeping it."))],
          open(threads_file, "w"))
lines = open(os.path.join(repo, "calc.js")).read().splitlines()
lines[2] = "three (guard empty lists)"
open(os.path.join(repo, "calc.js"), "w").write("\n".join(lines) + "\n")
git("commit", "-qam", "Guard empty lists")
snapshot("7-author-pushed")
run(FLOW, "followup", extra={"FAKE_FU_ISSUES": "1"}, check=True)
snapshot("8-followup")

# The task folder's pages, evidence and history, as the app reads them.
files = os.path.join(OUT, "task")
os.makedirs(files)
for name in ("events.jsonl", "findings.md", "triage-notes.md", "review-comments.md", "test-report.md", "test-report.html",
             "walkthrough.html", "pr-context.md"):
    src = os.path.join(task, name)
    if os.path.exists(src):
        open(os.path.join(files, name), "w").write(scrub(open(src).read()))
for folder in ("test-shots", "test-videos"):
    if os.path.isdir(os.path.join(task, folder)):
        shutil.copytree(os.path.join(task, folder), os.path.join(files, folder))
os.makedirs(os.path.join(files, "followup"))
for src in glob.glob(os.path.join(task, "followup", "*.html")) + glob.glob(os.path.join(task, "followup", "ledger.json")):
    open(os.path.join(files, "followup", os.path.basename(src)), "w").write(scrub(open(src).read()))
open(os.path.join(OUT, "README.md"), "w").write(
    "# Review fixtures\n\nstatus/<n>.json is what `flow status --json` prints for a stand-in review at each phase, after "
    "the service's PR lookup (the stand-in gh). task/ holds the files the review wrote. Rebuild with "
    "`python3 app/scripts/make-review-fixtures.py`.\n")
shutil.rmtree(tmp, ignore_errors=True)
print("review fixtures written to", OUT)
