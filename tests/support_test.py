#!/usr/bin/python3
"""Tests `flow support-bundle` and its scrubber (lib/flowsupport.py): python3 tests/support_test.py

A throwaway HOME holds a work folder, flow's private folder, its caches and the app's log, seeded with what is the
person's (a token in a log, a card title, a repository path, an email, an agent's transcript, a plan, saved test
logins, a machine's name) beside Flow's own error lines and tracebacks. The bundle must carry the second and none of
the first.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(tempfile.mkdtemp(prefix="flow-support-tests-"))
HOME = TMP / "zelda"
HOME.mkdir()
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_UPDATE_NOTICE="1")
for k in ("FLOW_CONFIG_DIR", "FLOW_WORK_DIR", "FLOW_STATE_DIR", "FLOW_APP_TASK"):
    os.environ.pop(k, None)
(HOME / ".gitconfig").write_text("[user]\n\temail = zelda.q@privatecorp.example\n\tname = Zelda Quartermaine\n"
                                 "[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
import zipfile  # noqa: E402

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowsupport  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    return path


GHP = "ghp_" + "Q7x" * 12
NOW = time.strftime("%Y-%m-%dT%H:%M:%S")
LONG_AGO = time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(time.time() - 40 * 86400))
STAMP = time.strftime("%Y%m%d-%H%M%S")
FLOW_BIN = "%s/Library/Application Support/Flow/engine/%s/bin/flow" % (HOME, "ab12" * 10)
WORKTREE = HOME / "src" / "nightingale-app"

# What is the person's: none of it may be in the bundle.
SECRETS = [str(HOME), "zelda", "Zelda", "Quartermaine", "privatecorp", "Nightingale", "nightingale", "acme-secret-launch",
           "hunter2", "S3cretPassw0rd", "qa-admin", GHP, "sk-ant-api03", "buildbox", "secret_formula",
           "SecretSauceError", "margin is 42", "costs $99", "envsecretvalue123", "zelda-secret-topic",
           "PLAN-BODY-MARKER", "TRANSCRIPT-MARKER", "FINDING-MARKER", "CHAT-MARKER", "REPORT-MARKER",
           "DECISION-MARKER", "PR-BODY-MARKER", "zelda-corp", "eyJhbGciOiJIUzI1NiJ9", "AKIAZELDA0000EXAMPLE"]


def seed():
    work = HOME / "work"
    card = work / "acme-secret-launch"
    write(card / "state.json", json.dumps({
        "ticket": "Launch Project Nightingale pricing", "title": "Project Nightingale pricing page",
        "branch": "zelda/acme-secret-launch", "worktree": str(WORKTREE), "repo": str(WORKTREE / ".git"),
        "created": NOW, "request": "PLAN-BODY-MARKER build Nightingale",
        "stages": {
            "plan": {"status": "done", "session_id": "7e7d75bb-387d-4d46-b2d3-4d3ef99f99a2", "updated": NOW},
            "implement": {"status": "failed", "started": NOW, "finished": NOW, "attempt": 2,
                          "error": "claude exited 1 in %s/pricing" % WORKTREE},
            "review-lane-nightingale-margins": {"status": "done", "findings": 3, "finished": NOW},
            "review-bugs": {"status": "done", "findings": 2, "skipped": "FINDING-MARKER reason"}}}))
    events = [
        {"type": "command", "command": "run", "status": "start", "pid": 1, "at": NOW},
        {"type": "stage", "stage": "implement", "status": "failed", "was": "running", "at": NOW},
        {"type": "command", "command": "run", "status": "exit", "code": 1, "at": NOW,
         "error": "could not push zelda/acme-secret-launch to https://github.com/zelda-corp/nightingale-app/pull/7 "
                  "with %s for zelda.q@privatecorp.example" % GHP},
        {"type": "decision", "subject": "BUG1", "decision": "fix", "reason": "DECISION-MARKER Nightingale costs $99",
         "at": NOW},
        {"type": "record", "summary": "DECISION-MARKER", "at": NOW},
        {"type": "needs_you", "code": "plan_review", "title": "Project Nightingale pricing page", "detail": "x",
         "at": NOW},
        {"type": "command", "command": "plan", "status": "start", "at": LONG_AGO},
        {"type": "command", "command": "plan", "status": "exit", "code": 0, "at": LONG_AGO},
        # A chat turn's timing (bin/flow turn_timing): its numbers and Flow's step names go in, nothing else.
        {"type": "turn_timing", "conversation": "thread", "brief": "CHAT-MARKER Nightingale", "at": NOW},
        {"type": "turn_timing", "conversation": "discuss", "runner": "claude", "browser": False, "code": 0,
         "steps": {"queued_decisions": 12, "findings": 40, "CHAT-MARKER Nightingale": 5}, "meanwhile": {"manifest": 30},
         "before_spawn": 420, "first_event": 900, "first_text": 1500, "total": 9000,
         "brief": "deviations_unlinked", "message": "CHAT-MARKER the person's words", "at": NOW},
    ]
    write(card / "events.jsonl", "".join(json.dumps(dict(e, seq=i + 1)) + "\n" for i, e in enumerate(events)))
    write(card / "logs" / ("app-run-%s.log" % STAMP), "\n".join([
        "TRANSCRIPT-MARKER Claude: I will edit src/pricing/secret_formula.py; password=hunter2",
        "export ANTHROPIC_API_KEY=sk-ant-api03-zzzzzzzzzzzzzzzzzzzz",
        "Traceback (most recent call last):",
        '  File "%s/app.py", line 3, in <module>' % WORKTREE,
        "    raise SecretSauceError('the margin is 42%')",
        "SecretSauceError: the margin is 42%",
        "Traceback (most recent call last):",
        '  File "%s", line 18001, in main' % FLOW_BIN,
        "    code = handlers[args.command](t, args)",
        '  File "%s", line 4100, in cmd_run' % FLOW_BIN,
        "    title = cards[t.state['title']]",
        "KeyError: 'Project Nightingale pricing page'",
        "flow: the run stopped: tests failed in nightingale-app (exit 1); see %s/test-report.md" % card,
        "CHAT-MARKER zelda says hi",
    ]) + "\n")
    write(card / "logs" / ("plan-turn-%s.log" % STAMP), "TRANSCRIPT-MARKER flow: Nightingale plan\n")
    write(card / "plan.md", "PLAN-BODY-MARKER Nightingale\n")
    write(card / "findings.md", "FINDING-MARKER margin\n")
    write(card / "test-report.md", "REPORT-MARKER\n")
    write(card / "conversations" / "plan.jsonl", json.dumps({"text": "CHAT-MARKER Nightingale"}) + "\n")
    write(card / "decisions.md", "DECISION-MARKER\n")
    write(card / ".pr.json", json.dumps({"pr": {"title": "Nightingale: secret pricing", "body": "PR-BODY-MARKER",
                                                "headRefName": "zelda/acme-secret-launch",
                                                "url": "https://github.com/zelda-corp/nightingale-app/pull/7"}}))
    (card / "screenshots").mkdir()
    (card / "screenshots" / "nightingale.png").write_bytes(b"\x89PNG REPORT-MARKER")
    # A picture the person attached to a finding of their own, and the finding that keeps it.
    (card / "attachments").mkdir()
    (card / "attachments" / ("%s-ab12-what-zelda-saw.png" % STAMP)).write_bytes(b"\x89PNG\r\n\x1a\n PICTURE-MARKER")
    write(card / "discuss-notes.md", "# Discussion notes\n\n```json\n%s\n```\n" % json.dumps({"points": [
        {"id": "D1", "decision": "comment", "source": "own", "note": "FINDING-MARKER the total stays grey",
         "pictures": [{"id": "%s-ab12-what-zelda-saw.png" % STAMP, "name": "what-zelda-saw.png",
                       "file": str(card / "attachments" / ("%s-ab12-what-zelda-saw.png" % STAMP))}]}]}))

    config = HOME / ".config" / "flow"
    write(config / "config.json", json.dumps({"cdp_endpoint": "http://zelda-secret-topic.example:9222", "autopilot": False}))
    write(config / "machine.json", json.dumps({"browser": "chrome-extension"}))
    write(config / "repos" / "nightingale-app" / "repo.json", json.dumps({"github": "zelda-corp/nightingale-app"}))
    write(config / "repos" / "nightingale-app" / "logins.json", json.dumps([
        {"where": "https://staging.nightingale.example/login", "user": "qa-admin@nightingale.example",
         "password": "S3cretPassw0rd!", "note": "hunter2 admin"}]))

    cache = HOME / ".cache" / "flow"
    write(cache / "home.log", "\n".join([
        "flow home: acme-secret-launch's walkthrough is out of date; writing it again (pid 4242)",
        "TRANSCRIPT-MARKER the agent said the Nightingale key is sk-ant-api03-yyyyyyyyyyyyyyyyyyyy",
        "Exception occurred during processing of request from ('127.0.0.1', 64665)",
        "Traceback (most recent call last):",
        '  File "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/Versions/3.9/lib/python3.9/'
        'socketserver.py", line 683, in process_request_thread',
        "    self.finish_request(request, client_address)",
        "BrokenPipeError: [Errno 32] Broken pipe",
    ]) + "\n")
    write(cache / "github-repos.json", json.dumps({"repos": [{"full_name": "zelda-corp/nightingale-app"}]}))
    state = HOME / ".local" / "state" / "flow"
    write(state / "durations.jsonl", json.dumps({"command": "run", "phase": "implement", "repo": str(WORKTREE / ".git"),
                                                 "s": 97, "at": NOW}) + "\n")
    write(state / "machines.json", json.dumps({"hosts": ["zelda@buildbox.privatecorp.example"]}))

    logs = TMP / "app-logs"
    utc = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    old = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(time.time() - 40 * 86400))
    write(logs / "main.log", "\n".join([
        "%s [uncaughtException] OLD-ENTRY-MARKER" % old,
        "%s [uncaughtException] Error: ENOENT: no such file or directory, open '%s/secret_formula.py'" % (utc, WORKTREE),
        "    at Object.openSync (node:fs:573:3)",
        "    at load (/Applications/Flow.app/Contents/Resources/app.asar/out/main/index.js:120:7)",
        "TRANSCRIPT-MARKER output a failed call carried",
        "%s [setup] github failed: gh auth for zelda-corp failed, token %s" % (utc, GHP),
        "%s [setup] machine zelda@buildbox.privatecorp.example tools done" % utc,
        "%s [renderer] Project Nightingale pricing page did not load (flow-file://task/acme-secret-launch/x.png:1)" % utc,
        "%s [call] Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ6ZWxkYSJ9.c2lnbmF0dXJlc2lnbmF0dXJl and AKIAZELDA0000EXAMPLE"
        % utc,
    ]) + "\n")
    return card, logs


def bundle_test():
    print("== flow support-bundle: only Flow's own records, none of the person's")
    card, logs = seed()
    out = TMP / "out" / "flow-logs.zip"
    env = dict(os.environ, NIGHTINGALE_SECRET_ENV="envsecretvalue123")
    r = subprocess.run([sys.executable, str(ROOT / "bin" / "flow"), "support-bundle", "--out", str(out), "--json",
                        "--app-logs", str(logs), "--app-version", "0.1.1"], capture_output=True, text=True, env=env,
                       timeout=300, cwd=str(TMP))
    check(r.returncode == 0, "the command succeeds (%s)" % (r.stderr.strip()[-300:] or "ok"))
    if r.returncode:
        return
    said = json.loads(r.stdout)
    check(said["out"] == str(out) and out.is_file(), "it says where it saved the zip, and the zip is there")
    with zipfile.ZipFile(str(out)) as z:
        files = {n.split("/", 1)[1]: z.read(n).decode() for n in z.namelist()}
    check(sorted(files) == sorted(["README.txt", "summary.json", "cards.json", "runs.jsonl", "service.log", "app.log",
                                   "machines.json"]), "the zip holds exactly the seven files (%s)" % sorted(files))
    check(sorted(f["name"] for f in said["files"]) == sorted(files), "--json lists the same files")
    everything = "\n".join(files.values())
    with zipfile.ZipFile(str(out)) as z:
        raw = b"".join(z.read(n) for n in z.namelist())
    check(b"PICTURE-MARKER" not in raw and "what-zelda-saw" not in everything and "attachments" not in everything,
          "a picture attached to a finding is the person's: neither it nor its name is in the bundle")
    for s in SECRETS:
        check(s not in everything, "nothing of the person's: %r is in no file" % s)
    check("OLD-ENTRY-MARKER" not in everything, "the app's log is cut to the last 7 days")

    summary = json.loads(files["summary.json"])
    check(summary["app"]["version"] == "0.1.1", "summary: the app's version")
    check(summary["flow"]["commit"] == flowsupport_commit(), "summary: Flow's commit")
    check(summary["system"]["os"] and summary["system"]["arch"] and summary["system"]["python"],
          "summary: the system and Python")
    check(isinstance(summary["tools"], dict) and "git" in summary["tools"], "summary: the tools' versions")
    check(summary["doctor"]["items"] and all({"id", "level", "message"} <= set(i) for i in summary["doctor"]["items"]),
          "summary: flow doctor's checks with their ids, levels and messages")
    check(summary["settings"]["config.json"] == {"autopilot": False, "cdp_endpoint": "set"},
          "summary: which settings are set, with values only for on/off ones")
    check(summary["cards"] == {"total": 1, "by_kind": {"build": 1}}, "summary: how many cards")

    cards = json.loads(files["cards.json"])
    stages = cards[0]["stages"]
    check(cards[0]["card"] == "card-1" and stages["implement"]["status"] == "failed"
          and stages["implement"]["attempt"] == 2 and "review-lane" in stages and stages["review-bugs"]["findings"] == 2,
          "cards.json: card-1 with its stage names, statuses and counts; a lane of one's own is review-lane")

    runs = [json.loads(l) for l in files["runs.jsonl"].splitlines()]
    run = next((x for x in runs if x["type"] == "run" and x["command"] == "run"), {})
    check(run.get("code") == 1 and run.get("seconds") is not None and run.get("card") == "card-1",
          "runs.jsonl: the run command with its exit code and length")
    check("could not push card-1" in (run.get("error") or "") and "<token>" in run["error"]
          and "https://github.com" in run["error"], "runs.jsonl: Flow's error, names and token replaced")
    check(any(x["type"] == "stage" and x["stage"] == "implement" and x["status"] == "failed" for x in runs),
          "runs.jsonl: the stage change")
    check(not any(x.get("command") == "plan" for x in runs), "runs.jsonl: runs older than the last 7 days are left out")
    check(not any(x["type"] in ("decision", "record") for x in runs), "runs.jsonl: decisions and the record are left out")
    odd, timing = ([x for x in runs if x["type"] == "turn_timing"] + [{}, {}])[:2]
    check(odd.get("conversation") == "thread" and "brief" not in odd and timing.get("brief") == "deviations_unlinked",
          "runs.jsonl: whether a question opened with its brief, by Flow's own short name only (%s)" % odd)
    check(timing.get("card") == "card-1" and timing.get("conversation") == "discuss" and timing.get("before_spawn") == 420
          and timing.get("first_text") == 1500 and timing.get("total") == 9000
          and timing.get("steps") == {"queued_decisions": 12, "findings": 40} and timing.get("meanwhile") == {"manifest": 30}
          and "message" not in timing, "runs.jsonl: a chat turn's timing, Flow's step names and numbers only (%s)" % timing)
    output = next((x for x in runs if x["type"] == "output"), {})
    lines = output.get("lines") or []
    check('  File "bin/flow", line 4100, in cmd_run' in lines and "KeyError: 'card-1'" in lines,
          "runs.jsonl: Flow's own traceback, its frames as bin/flow:line, the title in its error replaced")
    check(any(l.startswith("flow: the run stopped: tests failed in repo-1 (exit 1)") for l in lines),
          "runs.jsonl: Flow's own error line, the repository as repo-1 (%s)" % lines)
    check(any(x["type"] == "phase" and x["repo"] == "repo-1" and x["seconds"] == 97 for x in runs),
          "runs.jsonl: how long each step took, the repository as repo-1")

    service = files["service.log"]
    check("flow home: card-1's walkthrough is out of date" in service and "BrokenPipeError" in service
          and "<python>/socketserver.py" in service, "service.log: the service's own lines and tracebacks")
    app_log = files["app.log"]
    check("[uncaughtException] Error: ENOENT" in app_log and "out/main/index.js:120:7" in app_log,
          "app.log: the app's own errors with its stack")
    machines = json.loads(files["machines.json"])
    check(machines["machines"] == [{"id": "machine-1", "source": "added"}], "machines.json: the machine as machine-1")
    check({"machine": "this", "step": "github", "result": "failed"}.items() <= machines["setup"][0].items()
          and {"machine": "machine-1", "step": "tools", "result": "done"}.items() <= machines["setup"][1].items(),
          "machines.json: setup steps and their results (%s)" % machines["setup"])
    check("never in it" in files["README.txt"] and "saved test logins" in files["README.txt"],
          "README.txt says what is and isn't in it")

    r = subprocess.run([sys.executable, str(ROOT / "bin" / "flow"), "support-bundle", "--summary"], capture_output=True,
                       text=True, env=env, timeout=300, cwd=str(TMP))
    check(r.returncode == 0 and "Flow diagnostics" in r.stdout and "Checks:" in r.stdout and "Cards: 1" in r.stdout,
          "--summary prints the short diagnostics")
    check(not any(s in r.stdout for s in SECRETS), "--summary holds nothing of the person's")


def flowsupport_commit():
    import flowops
    return flowops.version(ROOT)["commit"] or None


def scrubber_test():
    print("== the scrubber: each kind of secret, address and path")
    s = flowsupport.Scrubber(home="/Users/jane", names={"secret-card": "card-1", "acme/widgets": "repo-1",
                                                        "widgets": "repo-1", "Jane Roe": "<user>"},
                             secrets=["hunter2pass"], keep=["c" * 40])
    cases = [
        ("ghp_" + "a1" * 18, "<token>"), ("gho_" + "b2" * 18, "<token>"),
        ("github_pat_11ABCDEFG0123456789_abcdefghijklmnop", "<token>"),
        ("sk-ant-api03-abcdefghijklmnopqrst", "<token>"), ("sk-proj-abcdefghijklmnopqrstu", "<token>"),
        ("sk-abcdefghijklmnopqrstuvwx", "<token>"), ("xoxb-1234567890-abcdefghij", "<token>"),
        ("AKIAIOSFODNN7EXAMPLE", "<token>"),
        ("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n", "<token>"),
        ("lin_api_" + "x" * 30, "<token>"), ("-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----", "<token>"),
        ("Authorization: Bearer abcdefghijklmnopqrstuvwx", "Authorization: <redacted> <token>"), ("password=letmein99", "password=<redacted>"),
        ('"api_key": "abcd1234"', '"api_key": "<redacted>"'), ("hunter2pass", "<secret>"),
        ("Zx9QmL2pR7tY4wK8sN1vB6cH3jF5gD0aE2", "<secret>"), ("d" * 40, "<hex>"), ("c" * 40, "c" * 40),
        ("7e7d75bb-387d-4d46-b2d3-4d3ef99f99a2", "<id>"),
        ("jane.roe@example.com", "<email>"), ("git@github.com:acme/widgets.git", "<git remote>"),
        ("https://github.com/acme/widgets/pull/3", "https://github.com"), ("https://intranet.acme.io/x", "<url>"),
        ("http://127.0.0.1:8090/api/tasks/x", "http://127.0.0.1:8090"), ("flow-file://task/secret-card/a.png", "<url>"),
        ("/Users/jane/src/widgets/app.py", "<path>"), ("/Users/someone/else.txt", "<path>"), ("/opt/secret/thing", "<path>"),
        ("src/billing/secret_algo.py", "<path>"), ("packages/core/internal/thing", "<path>"),
        ('"/Users/jane/Library/Application Support/Flow/engine/%s/bin/flow", line 12' % ("e" * 40),
         '"bin/flow", line 12'),
        ("/x/flow/lib/flowapi.py:88", "lib/flowapi.py:88"), ("lib/flowapi.py", "lib/flowapi.py"),
        ("/Applications/Flow.app/Contents/Resources/app.asar/out/main/index.js:3:4", "out/main/index.js:3:4"),
        ("/usr/bin/python3 -c x", "python3 -c x"), ("no private folder at /Users/jane/.config/flow", "no private folder at <path>"),
        ("/opt/homebrew/Cellar/python@3.12/3.12.1/lib/python3.12/socketserver.py", "<python>/socketserver.py"),
        ("branch secret-card failed", "branch card-1 failed"), ("acme/widgets", "repo-1"),
        ("git commits as Jane Roe <jane@x.com>", "git commits as <account>"),
        ("Linear: connected as Jane Roe", "Linear: connected as <account>"),
        ("host box.local at 10.1.2.3, 127.0.0.1 ok", "host <host> at <ip>, 127.0.0.1 ok"),
        ("done/failed and/or 1/2, the user decided", "done/failed and/or 1/2, the user decided"),
        ("flow: no flow task yet; start with `flow plan`", "flow: no flow task yet; start with `flow plan`"),
    ]
    for raw, want in cases:
        got = s(raw)
        check(got == want, "%r -> %r (got %r)" % (raw[:50], want, got))
    words = flowsupport.Scrubber(names={"skills": "repo-2", "acme/skills": "repo-2"})
    check(words("install.skills.claude warn: 30 skills not linked; acme/skills")
          == "install.skills.claude warn: 30 skills not linked; repo-2",
          "a repository named like one of Flow's own words leaves Flow's check lines readable")
    data = s.data({"error": "ghp_" + "z9" * 18, "secret-card": ["/Users/jane/x"]})
    check(data == {"error": "<token>", "card-1": ["~/x"]} or data == {"error": "<token>", "card-1": ["<path>"]},
          "data(): every string, keys too (%s)" % data)


def flow_lines_test():
    print("== flow_lines: Flow's tracebacks and error lines only")
    s = flowsupport.Scrubber(home="/Users/jane")
    text = "\n".join([
        "an agent's line", "Traceback (most recent call last):", '  File "/Users/jane/repo/x.py", line 1, in f',
        "    boom()", "ValueError: their data", "Traceback (most recent call last):",
        '  File "/Users/jane/flow/bin/flow", line 9, in main', "    go()", "RuntimeError: flow broke",
        "flow: stopped", "flow stack: slot 1 failed", "  indented agent text"])
    got = flowsupport.flow_lines(text, s)
    check(got == ["Traceback (most recent call last):", '  File "bin/flow", line 9, in main', "    go()",
                  "RuntimeError: flow broke", "flow: stopped", "flow stack: slot 1 failed"],
          "a traceback from the person's code is left out; Flow's is kept (%s)" % got)
    stdlib_only = "Traceback (most recent call last):\n  File \"/usr/lib/python3.9/socketserver.py\", line 1, in f\n" \
                  "BrokenPipeError: x\n"
    check(flowsupport.flow_lines(stdlib_only, s) == [] and flowsupport.flow_lines(stdlib_only, s, service=True)
          == ["Traceback (most recent call last):", '  File "<python>/socketserver.py", line 1, in f',
              "BrokenPipeError: x"], "a traceback of Python's own frames only counts in the service's log")


if __name__ == "__main__":
    scrubber_test()
    flow_lines_test()
    bundle_test()
    for f in failures:
        print("  - " + f)
    # The ending every suite gives, which tests/parallel.py reads as the verdict.
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)
