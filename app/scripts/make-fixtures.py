#!/usr/bin/python3
"""Regenerates app/fixtures/ from a real flow build run with the stand-in agents (tests/fake_agent.py).

Each phase of a build card gets the exact `flow status --json` the engine prints, plus the task's events.jsonl and
the evidence files the app shows (test report JSON, screenshots, videos). Temp paths are replaced with
placeholders, so the fixtures carry no machine's paths. Run from anywhere: python3 app/scripts/make-fixtures.py
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

APP = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT = os.path.dirname(APP)
FLOW = os.path.join(ROOT, "bin", "flow")
FAKE = os.path.join(ROOT, "tests", "fake_agent.py")
OUT = os.path.join(APP, "fixtures")

tmp = os.path.realpath(tempfile.mkdtemp(prefix="flow-app-fixtures-"))
home, bins, count, repo, work = (os.path.join(tmp, d) for d in ("home", "bin", "count", "repo", "work"))
for d in (home, bins, count, repo, os.path.join(home, ".config", "flow")):
    os.makedirs(d, exist_ok=True)
shutil.copy(os.path.join(ROOT, "tests", "fixtures", "config.json"), os.path.join(home, ".config", "flow", "config.json"))
# The fixture repo is named "repo", like the test suite's, so this stack profile is its: the test pass runs in a slot.
profile = os.path.join(home, ".config", "flow", "repos", "repo")
os.makedirs(os.path.join(profile, "stack"))
open(os.path.join(profile, "repo.json"), "w").write("{}\n")
json.dump({"web_port_base": 8200, "database": {}, "checkout_markers": ["docker-compose.dev.yml"]},
          open(os.path.join(profile, "stack", "stack.json"), "w"))
open(os.path.join(home, ".gitconfig"), "w").write("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
for name in ("claude", "codex", "gh", "flow-stack", "curl", "pbcopy"):
    path = os.path.join(bins, name)
    open(path, "w").write('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (FAKE, name))
    os.chmod(path, 0o755)
env = dict(os.environ, HOME=home, GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1", FLOW_CLAUDE_BIN=bins + "/claude",
           FLOW_CODEX_BIN=bins + "/codex", FLOW_WORK_DIR=work, FLOW_STACK_BIN=bins + "/flow-stack",
           FAKE_COUNTER_DIR=count, FLOW_NO_NOTIFY="1", FLOW_SETUP="0", PATH=bins + ":" + os.environ["PATH"],
           FAKE_REAL_MEDIA="1")
env.pop("XDG_CONFIG_HOME", None)


def run(*args, extra=None, check=False):
    r = subprocess.run(list(args), cwd=repo, env=dict(env, **(extra or {})), capture_output=True, text=True)
    if check and r.returncode:
        sys.exit("%s failed:\n%s%s" % (" ".join(args), r.stdout, r.stderr))
    return r


def scrub(text):
    return text.replace(tmp, "/fixture").replace(ROOT, "/flow")


def snapshot(name):
    data = run(FLOW, "status", "--json", check=True).stdout
    json.loads(data)
    open(os.path.join(OUT, "status", name + ".json"), "w").write(scrub(data))
    print("status/%s.json" % name)


# Only this script's own output is replaced: turn.jsonl (captured by hand) and review/ (make-review-fixtures.py) stay.
for old in ("status", "task"):
    shutil.rmtree(os.path.join(OUT, old), ignore_errors=True)
os.makedirs(os.path.join(OUT, "status"))
run("git", "init", "-q", "-b", "main", check=True)
open(os.path.join(repo, "average.js"), "w").write("module.exports = xs => xs.reduce((a, b) => a + b) / xs.length;\n")
open(os.path.join(repo, "docker-compose.dev.yml"), "w").write("services: {}\n")
run("git", "add", ".", check=True)
run("git", "commit", "-qm", "init", check=True)
origin = os.path.join(tmp, "origin.git")
subprocess.run(["git", "init", "-q", "--bare", origin], check=True)
run("git", "remote", "add", "origin", origin, check=True)
run("git", "checkout", "-qb", "average-empty-lists", check=True)
task = os.path.join(work, "average-empty-lists")

run(FLOW, "plan", "make average handle empty lists")
snapshot("1-planning-open-decision")
run(FLOW, "plan", extra={"FAKE_PLAN_ANSWER": "round half up", "FAKE_PLAN_REVIEW": "revise_once"})
snapshot("2-plan-ready")
run(FLOW, "approve", "--no-run")
snapshot("3-approved")
open(os.path.join(task, ".lock"), "w").write("%d run" % os.getpid())
snapshot("4-building")
os.remove(os.path.join(task, ".lock"))
run(FLOW, "run")
snapshot("5-needs-you")
data = json.loads(run(FLOW, "status", "--json", check=True).stdout)
key = data["findings"]["blocking"][0]
open(os.path.join(task, "discuss-notes.md"), "w").write("# Discussion\n\n```json\n%s\n```\n" % json.dumps(
    {"discuss": "notes", "points": [{"id": "D1", "decision": "drop", "finding": key,
                                     "note": "the list is checked for emptiness before this is called"}]}))
snapshot("6-ready-to-test")
# Autopilot (the default outside the tests) makes finish commit, push, and open the PR.
json.dump({"autopilot": True, "run_doc": False}, open(os.path.join(home, ".config", "flow", "machine.json"), "w"))
run(FLOW, "finish")
snapshot("7-finished")

# The task folder's evidence and history, as the app reads them.
evidence = os.path.join(OUT, "task")
os.makedirs(evidence)
for name in ("events.jsonl", "plan.md", "plan-review.md", "test-report.md", "discuss-notes.md", "deviations.md"):
    src = os.path.join(task, name)
    if os.path.exists(src):
        open(os.path.join(evidence, name), "w").write(scrub(open(src).read()))
for folder in ("test-shots", "test-videos"):
    src = os.path.join(task, folder)
    if os.path.isdir(src):
        shutil.copytree(src, os.path.join(evidence, folder))


def png(path, width=640, height=400):
    """A real (if plain) screenshot-sized PNG, standing in for the placeholder bytes the fake agent writes."""
    import struct
    import zlib

    def color(x, y):
        if y < 44:
            return (32, 36, 44)
        if 80 <= y < 96 and 40 <= x < 360:
            return (60, 60, 64)
        if 120 <= y < 132 and 40 <= x < 560:
            return (190, 190, 186)
        if 146 <= y < 158 and 40 <= x < 480:
            return (190, 190, 186)
        if 200 <= y < 280 and 40 <= x < 600:
            return (225, 242, 232) if not (204 <= y < 276 and 44 <= x < 596) else (236, 248, 241)
        return (246, 246, 243)

    raw = b"".join(b"\0" + bytes(c for x in range(width) for c in color(x, y)) for y in range(height))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b""))


shots = os.path.join(evidence, "test-shots")
for name in os.listdir(shots) if os.path.isdir(shots) else []:
    if name.endswith(".png") and os.path.getsize(os.path.join(shots, name)) < 64:
        png(os.path.join(shots, name))
doctor = subprocess.run([FLOW, "doctor", "--json", "--offline"], env=env, capture_output=True, text=True)
open(os.path.join(OUT, "doctor.json"), "w").write(scrub(doctor.stdout or "[]"))
shutil.rmtree(tmp, ignore_errors=True)
print("fixtures written to", OUT)
