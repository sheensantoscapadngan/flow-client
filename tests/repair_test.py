#!/usr/bin/python3
"""Tests Repair with Claude, the app's `flow fix` (lib/flowapi.py /api/machine/repair, bin/flow repair_app): a
conversation that starts from `flow doctor`, backs the private folder up first, undoes only its own backup, and checks
again when it ends. python3 tests/repair_test.py

Everything runs in a throwaway HOME with its own private folder and work folder; Claude is the stand-in
(tests/fake_agent.py), so nothing signs in or leaves the machine.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
TMP = Path(tempfile.mkdtemp(prefix="flow-repair-tests-"))
HOME = TMP / "home"
CONFIG = HOME / ".config" / "flow"
WORK = TMP / "work"
BIN = TMP / "bin"
COUNT = TMP / "count"
for d in (CONFIG, WORK, BIN, COUNT):
    d.mkdir(parents=True)
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n")
shutil.copy(str(ROOT / "tests" / "fixtures" / "config.json"), str(CONFIG / "config.json"))
for name in ("claude", "codex", "gh"):
    (BIN / name).write_text('#!/bin/sh\nexec /usr/bin/python3 %s %s "$@"\n' % (ROOT / "tests" / "fake_agent.py", name))
    (BIN / name).chmod(0o755)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1")
ENV = {"FLOW_CONFIG_DIR": str(CONFIG), "FLOW_WORK_DIR": str(WORK), "FLOW_CLAUDE_BIN": str(BIN / "claude"),
       "FLOW_CODEX_BIN": str(BIN / "codex"), "FAKE_COUNTER_DIR": str(COUNT), "FLOW_NO_NOTIFY": "1", "FLOW_SETUP": "0",
       "PATH": "%s:%s" % (BIN, os.environ["PATH"])}
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


api = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "token", "test", env=ENV)


def post(path, body=None):
    try:
        code, out = api.route("POST", "/api/machine/repair" + path, {}, body or {})
    except flowapi.ApiError as e:
        return e.code, str(e)
    return code, list(out) if path in ("/turn", "/done") else out


def flow_lines(lines, event):
    return [l for l in lines if l.get("type") == "flow" and l.get("event") == event]


def backups():
    folder = CONFIG / ".fix-backups"
    return sorted(p.name for p in folder.iterdir()) if folder.is_dir() else []


try:
    code, first = api.route("GET", "/api/machine/repair", {}, None)
    check(code == 200 and first["session"] is None and first["lines"] == [] and first["backup"] is None,
          "before a repair there is no conversation and nothing to undo")
    code, why = post("/undo")
    check(code == 409 and "has not changed anything" in why, "Undo before a repair changed anything is refused")

    before = (CONFIG / "config.json").read_text()
    code, lines = post("/turn", {"message": "gh says I am signed out"})
    state = json.loads((WORK / ".repair" / "repair.json").read_text())
    prompt = json.loads((COUNT / "other-turn-prompts").read_text().splitlines()[-1])["prompt"]
    check(code == 200 and flow_lines(lines, "turn_start") and flow_lines(lines, "turn_end")[-1]["code"] == 0
          and any(l.get("type") == "assistant" for l in lines) and state["session_id"]
          and backups() == [state["backup"]] and state["backup"].endswith("-fix")
          and flow_lines(lines, "backup")[0]["backup"] == state["backup"],
          "the first turn backs the private folder up, then streams Claude's turn as a card's does")
    check("skills/flow-repair/SKILL.md" in prompt and "`flow doctor` found:" in prompt
          and "The user says: gh says I am signed out" in prompt and "never run a sign-in yourself" in prompt
          and "no `flow sync push`" in prompt and "click Done" in prompt,
          "it runs the flow-repair skill from doctor's findings and the user's words, told never to sign in for "
          "them and to stay on this machine")
    args = (COUNT / "other-turn-args").read_text()
    check("--settings" in args and "--dangerously-skip-permissions" in args,
          "the turn runs under the guard, which blocks sign-ins (tests/unit_test.py guard_test)")

    # What the agent would change: a setting in the private folder.
    (CONFIG / "config.json").write_text(before.replace("{", '{"broken_by_test": true, ', 1))
    code, lines = post("/turn", {"message": "and codex too"})
    prompt = json.loads((COUNT / "other-turn-prompts").read_text().splitlines()[-1])
    check(code == 200 and prompt == {"resume": True, "prompt": "and codex too"} and backups() == [state["backup"]],
          "a later turn resumes the session with only the message, and backs nothing up again")
    code, got = api.route("GET", "/api/machine/repair", {}, None)
    check(len(flow_lines(got["lines"], "turn_start")) == 2 and got["backup"] == state["backup"],
          "GET /api/machine/repair gives the conversation so far and its backup")

    lock = WORK / ".repair" / ".lock-repair"
    lock.write_text("%d fix" % os.getpid())
    code, why = post("/turn", {"message": "again"})
    code2, _ = post("/done")
    lock.unlink()
    check(code == 409 and code2 == 409, "a turn or Done waits while a turn of the repair runs")
    check(post("/stop") == (200, {"stopped": False}), "Stop with no turn running stops nothing")

    r = subprocess.run([sys.executable, str(ROOT / "bin" / "flow"), "fix", "--undo", "--if-latest", "19990101-000000-fix"],
                       env=dict(os.environ, **ENV), capture_output=True, text=True)
    check(r.returncode == 1 and "not the one this repair made" in r.stderr and "broken_by_test" in
          (CONFIG / "config.json").read_text(), "flow fix --undo --if-latest refuses a backup that is not the newest")
    code, out = post("/undo")
    got = api.route("GET", "/api/machine/repair", {}, None)[1]
    check(code == 200 and out == {"restored": state["backup"]} and (CONFIG / "config.json").read_text() == before
          and got["undone"] and flow_lines(got["lines"], "undone"),
          "Undo puts the private folder back from this repair's backup, and the conversation says so")
    code, why = post("/undo")
    check(code == 409, "a second Undo is refused rather than putting back an older backup")

    code, lines = post("/done")
    done = flow_lines(lines, "done")
    check(code == 200 and done and done[0]["outcome"] in ("repaired", "problems")
          and done[0]["message"].startswith("Checked again: ") and isinstance(done[0]["left"], list)
          and done[0]["fails"] == sum(1 for i in done[0]["left"] if i["level"] == "fail"),
          "Done runs flow doctor again and says what is left")
    check(json.loads((WORK / ".repair" / "repair.json").read_text())["status"] == "done"
          and flow_lines(api.route("GET", "/api/machine/repair", {}, None)[1]["lines"], "done"),
          "the repair is marked done, and its end is kept in the conversation")
    code, lines = post("/turn", {"message": "it broke again"})
    again = json.loads((WORK / ".repair" / "repair.json").read_text())
    check(code == 200 and len(backups()) == 2 and again["session_id"] != state["session_id"] and again["backup"] != state["backup"]
          and "The user says: it broke again" in json.loads((COUNT / "other-turn-prompts").read_text().splitlines()[-1])["prompt"],
          "a turn after Done is a new repair: doctor again, a new backup, a new session")
    code, lines = post("/turn", {"message": "start over", "new": True})
    check(code == 200 and len(backups()) == 3 and json.loads((WORK / ".repair" / "repair.json").read_text())["session_id"]
          != again["session_id"], "--new starts a new repair even before Done")
    check(not list(WORK.glob("*/state.json")), "the repair is not a card")
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)

print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
