#!/usr/bin/python3
"""Nothing the person asks for is refused because unrelated work runs on the card (design.md section 43):
python3 tests/norefuse_test.py [matrix|guard|stop|proof]

matrix  what runs together and what waits, from the resources each piece of work holds (lib/flowres.py), and the
        person's records (a decision, a mark) written at once whatever runs
guard   the code has no way left to refuse for being busy: no named card lock, no "once it ends" refusal, no busy 409
proof   the real engine with the stand-in agents (tests/fake_agent.py) and a throwaway HOME, as tests/record_test.py
        runs it: a test beside a review that is writing up, a test waiting on a review's test pass (and starting by
        itself when it ends), deciding while a discussion turn runs, and Go ahead while a review writes up
stop    Stop ends what it asks to stop: a process deaf to Ctrl+C (and to SIGTERM) is stopped without the caller
        waiting, and a flow command started with Ctrl+C ignored still stops on Ctrl+C
"""
import json
import os
import re
import signal
import subprocess
import sys
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowintent  # noqa: E402
import flowres  # noqa: E402

check = rt.check

TEST = flowintent.TEST
READ, WRITE = {"code": "read"}, {"code": "write"}


def conv(cid):
    return {"conversation:" + cid: "turn"}


# (what runs, what it holds, what the person asks for, what that takes, whether they run together)
MATRIX = [
    ("a review's reviews", dict(READ, **conv("review")), "a test pass", TEST, True),
    ("a review writing up", dict(conv("review"), walkthrough="x"), "a test pass", TEST, True),
    ("a chat answering", conv("chat-c1"), "a test pass", TEST, True),
    ("the walkthrough being written", {"walkthrough": "x"}, "a test pass", TEST, True),
    ("a review writing up", dict(conv("review"), walkthrough="x"), "Go ahead on a test",
     dict(conv("thread-step-T2"), app="restart"), True),
    ("a discussion turn", dict(WRITE, **conv("discuss")), "a test's chat", conv("thread-step-T2"), True),
    ("a test pass", TEST, "posting the review's comments", conv("comments"), True),
    ("a build writing code", dict(WRITE, **conv("build")), "a merge check", {"merge-check": "x"}, True),
    ("a build writing code", dict(WRITE, **conv("build")), "the walkthrough", {"walkthrough": "x"}, True),
    ("a review's test pass", TEST, "a test pass", TEST, False),
    ("a test pass", TEST, "Go ahead on a test", dict(conv("thread-step-T2"), app="restart"), False),
    ("a build writing code", dict(WRITE, **conv("build")), "a test pass", TEST, False),
    ("a review's reviews", dict(READ, **conv("review")), "bringing in the base branch", WRITE, False),
    ("a chat answering", conv("chat-c1"), "another message to the same chat", conv("chat-c1"), False),
]


def matrix_test():
    print("== matrix: two separate things run side by side; only what shares a resource waits")
    for running, holds, asked, wants, together in MATRIX:
        clash = flowres.conflicting(holds, wants)
        check(bool(clash) != together, "%s beside %s: %s%s" % (
            asked, running, "runs at once" if together else "waits", " (for %s)" % ", ".join(clash) if clash else ""))
    for kind in ("decide", "step.mark", "address.decide", "plan.answer", "record.decision", "card.title"):
        check(flowintent.KINDS[kind].records_only, "%s is written at once, whatever runs" % kind)
    for action, wants in sorted(flowintent.ACTION_WANTS.items()):
        check(isinstance(wants, dict) and all(flowres.kind_of(r) in flowres.MODES for r in wants),
              "Next-panel %s takes only resources the registry knows (%s)" % (action, sorted(wants)))


# What no part of the engine may do again: refuse the person because something else runs.
FORBIDDEN = [
    (re.compile(r"\block_holder\("), "a named card lock looked up"),
    (re.compile(r"\bacquire_lock\("), "a named card lock taken"),
    (re.compile(r"\bcard_busy\("), "a busy card checked"),
    (re.compile(r"glob\(\"\.lock"), "old lock files read"),
    (re.compile(r"ApiError\(409, [^)]*(already running|is running for|Flow is busy|once it ends|try again when)"),
     "a busy 409"),
    (re.compile(r"FlowError\([^)]*(once it ends|once it finishes|is running for this|already running for)"),
     "a refusal for being busy"),
    (re.compile(r"decisions-queue\.json\"\)\s*$"), "decisions held back in a queue"),
    # The last blocks that were not about being busy (0.4.3): each now just works, or asks once.
    (re.compile(r"\brefuse_while_replanning\("), "a refusal while the plan is open to change"),
    (re.compile(r"this chat is closed; reopen it"), "a closed chat refusing a message"),
    (re.compile(r"FlowError\([^)]*waiting for you: push it or undo it first"), "an update waiting refusing in words"),
]
# Files that may say these words for another reason (none today).
ALLOWED = {}


def guard_test():
    print("== guard: no way left to refuse the person for being busy")
    files = [os.path.join(rt.ROOT, "bin", "flow")] + [os.path.join(rt.ROOT, "lib", f)
                                                      for f in sorted(os.listdir(os.path.join(rt.ROOT, "lib")))
                                                      if f.endswith(".py")]
    found = []
    for path in files:
        text = open(path).read()
        for pattern, what in FORBIDDEN:
            for m in pattern.finditer(text):
                line = text.count("\n", 0, m.start()) + 1
                if (os.path.basename(path), line) not in ALLOWED:
                    found.append("%s:%d %s" % (os.path.relpath(path, rt.ROOT), line, what))
    check(not found, "nothing refuses for being busy%s" % (": " + "; ".join(found[:8]) if found else ""))


# ------------------------------------------------------------------------------------------- the real proof

def entries(folder):
    return flowres.holders(folder)


def entry_doing(folder, code, label=False):
    """The running (not waiting) entry doing `code`; with `label`, only the entry under that name."""
    return next((e for e in entries(folder) if (e.get("what") or {}).get("code") == code and not e.get("waits")
                 and (label is False or e.get("label") == label)), None)


def wait_until(test, secs=120, what=""):
    ok = rt.wait_for(test, secs)
    if not ok:
        print("  (gave up waiting for %s)" % what)
    return ok


def review_env(name):
    e = rt.Env(name)
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("a\nb\nc\nd\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/calc.js", "w").write("a\nB\nc\nd\n")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "fix average")
    e.git("checkout", "-q", "main")
    return e


def start(e, args, env=None, log=None):
    out = open(log, "w") if log else subprocess.DEVNULL
    return subprocess.Popen([rt.FLOW] + list(args), cwd=e.repo, env=dict(e.env, **(env or {})),
                            stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, start_new_session=True)


def stop(proc):
    if proc.poll() is None:
        # As the app's Stop (Ctrl+C's equivalent; a background shell may start the test with SIGINT ignored).
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=60)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def lines_of(text):
    out = []
    for raw in (text or "").splitlines():
        try:
            out.append(json.loads(raw))
        except ValueError:
            continue
    return out


def writeup_proof_test():
    print("== proof: Go ahead and a test pass, both while a review writes up")
    e = review_env("writeup")
    folder = os.path.join(e.work, "review-feature")
    review = start(e, ["review", "https://github.com/acme/app/pull/7", "--yes", "--no-triage"],
                   env={"FAKE_T2": "needs-you", "FAKE_DOC_SLOW": "chapter", "FAKE_SLOW_SECS": "600"},
                   log=os.path.join(e.count, "review.log"))
    try:
        # The review's own entry at its write-up (the page's entry has the same code from the start, beside the
        # reviews): its reviews and its test pass are done.
        writing = wait_until(lambda: entry_doing(folder, "running.review.writeup", label="doc"),
                             what="the review's write-up")
        check(writing, "the review reaches its write-up (its reviews and test pass done, the page still being "
                       "written)")
        if not writing:
            return
        # Go ahead on the test waiting on the person: its setup and its rerun run now, beside the write-up.
        go = e.run("thread", "step:T2", "--turn", "--go", "--message", "go ahead", env={"FAKE_SETUP": "ready"})
        said = [x.get("step") or {} for x in lines_of(go.stdout) if x.get("type") == "flow" and x.get("event") == "result"]
        phases = [s.get("phase") for s in said]
        check(go.returncode == 0 and "refused" not in phases and "tested" in phases,
              "Go ahead sets the test up and tests it again while the review writes up, never refused (%s)" % phases)
        check(entry_doing(folder, "running.review.writeup") and review.poll() is None,
              "the review is still writing up all the while")
        # A whole test pass, the person's own, beside the same write-up: it starts at once and ends.
        t0 = time.time()
        test = e.run("test")
        check(test.returncode == 0 and "Waiting for" not in test.stdout + test.stderr,
              "a test pass runs beside the review's write-up without waiting (%.0f s)" % (time.time() - t0))
        check(entry_doing(folder, "running.review.writeup") and review.poll() is None,
              "and the review is still writing up when it ends")
    finally:
        stop(review)


def test_waits_proof_test():
    print("== proof: a test pass asked for during a review's test pass waits for it, says so once, then runs")
    e = review_env("waits")
    folder = os.path.join(e.work, "review-feature")
    until = os.path.join(e.count, "review-test-may-end")
    review = start(e, ["review", "https://github.com/acme/app/pull/7", "--yes", "--no-triage"],
                   env={"FAKE_SLOW": "test", "FAKE_SLOW_UNTIL": until}, log=os.path.join(e.count, "review.log"))
    log = os.path.join(e.count, "test.log")
    test = None
    try:
        testing = wait_until(lambda: entry_doing(folder, "running.review.test"), what="the review's test pass")
        check(testing, "the review is in its test pass")
        if not testing:
            return
        test = start(e, ["test"], log=log)

        def waiting():
            mine = [x for x in entries(folder) if x.get("pid") == test.pid]
            return mine and mine[0].get("waits")
        waits = wait_until(waiting, what="the test's waiting entry")
        mine = next((x for x in entries(folder) if x.get("pid") == test.pid), {})
        check(waits and (mine.get("waits") or {}).get("res") == "app" and test.poll() is None,
              "the test waits for the card's app, on the card's registry, instead of being refused (%r)"
              % mine.get("waits"))
        # The entry is written before the words are: wait for the words, never read the log in between.
        wait_until(lambda: "Ctrl+C" in open(log).read(), what="what the test says it waits for")
        said = open(log).read()
        check(said.count("review's test pass") == 1 and "Ctrl+C" in said,
              "it says once what it waits for and how to cancel (%r)" % said.strip()[-200:])

        def progress():
            path = os.path.join(folder, "events.jsonl")
            rows = [json.loads(line) for line in open(path)] if os.path.exists(path) else []
            return [x for x in rows if x["type"] == "progress" and x["command"] == "test"]
        held = progress()
        check(held and all(x["state"] == "waiting" and not x["step"] and not x["started"] for x in held),
              "while it waits its progress says so, with no step and no clock (%r)"
              % [(x["state"], x["step"], x["started"]) for x in held])
        open(until, "w").write("go")
        test.wait(timeout=300)
        check(test.returncode == 0, "once the review's test pass ends, the test runs and ends well")
        ran = [x for x in progress()[len(held):] if x["step"]]
        check(ran and ran[0]["step"] == 1 and ran[0]["state"] == "running" and ran[0]["started"],
              "and only then its first step and its clock start (%r)" % [(x["state"], x["step"]) for x in ran])
    finally:
        if test is not None:
            stop(test)
        open(until, "w").write("go")
        stop(review)


def decide_proof_test():
    print("== proof: deciding while a discussion turn runs is written at once, and kept when the turn ends")
    e = rt.Env("decide")
    e.env["FAKE_T2"] = "fail"
    rt.new_card(e, "ABC-124")
    folder = os.path.join(e.work, "ABC-124")
    e.run("approve", expect=None)  # it stops on the finding to decide
    status = e.json("status", "--json")
    keys = (status.get("findings") or {}).get("blocking") or []
    check(keys, "the build stops on a finding to decide (%s)" % keys)
    if not keys:
        return
    turn = start(e, ["discuss", "--turn", "--new", "--message", "what is left?"], env={"FAKE_TURN_SLEEP": "600"})
    try:
        # The turn's agent is at work: its entry is in the registry and the stand-in Claude has its prompt.
        talking = wait_until(lambda: entry_doing(folder, "running.discuss")
                             and os.path.exists(os.path.join(e.count, "discuss-turn-prompts")),
                             what="the discussion's turn")
        check(talking, "the discussion's turn is running")
        t0 = time.time()
        point = e.json("decide", keys[0], "fix", "--reason", "guard it", "--json")
        took = time.time() - t0
        notes = os.path.join(folder, "discuss-notes.md")
        written = [p for p in flowrecord_points(notes) if p.get("finding") == keys[0]]
        check(point.get("status") == "pending" and not point.get("queued") and written and took < 30,
              "the decision is recorded and in the notes at once, beside the turn (%.1f s)" % took)
    finally:
        stop(turn)
    kept = [p for p in flowrecord_points(os.path.join(folder, "discuss-notes.md")) if p.get("finding") == keys[0]]
    check(kept and kept[0].get("said") == "guard it", "the turn ending keeps the decision made while it ran")
    left = [f for f in os.listdir(os.path.join(folder, ".pending")) if f.startswith("discuss-notes.")] \
        if os.path.isdir(os.path.join(folder, ".pending")) else []
    check(not left, "and its own copy of the notes is merged and gone (%s)" % left)


def flowrecord_points(path):
    import flownotes
    try:
        return [p for p in flownotes.split(open(path).read())[1].get("points") or [] if isinstance(p, dict)]
    except OSError:
        return []


def stop_escalates_test():
    print("== stop: Stop ends a process that ignores Ctrl+C, and one that ignores SIGTERM too, without the caller waiting")
    deaf = "import signal, time\nsignal.signal(signal.SIGINT, signal.SIG_IGN)\nwhile True: time.sleep(0.1)\n"
    deafer = deaf.replace("\nwhile", "\nsignal.signal(signal.SIGTERM, signal.SIG_IGN)\nwhile")
    for code, what in ((deaf, "ignores Ctrl+C"), (deafer, "ignores Ctrl+C and SIGTERM")):
        p = subprocess.Popen([sys.executable, "-c", code], start_new_session=True)
        time.sleep(0.5)
        t0 = time.time()
        sent = flowres.stop_pid(p.pid, grace=0.5)
        check(sent and time.time() - t0 < 0.2, "Stop answers at once for a process that %s" % what)
        try:
            p.wait(timeout=10)
            check(True, "a process that %s is stopped" % what)
        except subprocess.TimeoutExpired:
            check(False, "a process that %s is stopped" % what)
            p.kill()
            p.wait()
    check(flowres.stop_pid(p.pid) is False, "Stop on a process already gone says there was nothing to stop")


def sigint_inherited_test():
    print("== stop: a flow command started with Ctrl+C ignored (from a background shell) still stops on Ctrl+C")
    e = review_env("deaf")
    folder = os.path.join(e.work, "review-feature")
    until = os.path.join(e.count, "review-test-may-end")
    review = start(e, ["review", "https://github.com/acme/app/pull/7", "--yes", "--no-triage"],
                   env={"FAKE_SLOW": "test", "FAKE_SLOW_UNTIL": until}, log=os.path.join(e.count, "review.log"))
    test = None
    try:
        if not wait_until(lambda: entry_doing(folder, "running.review.test"), what="the review's test pass"):
            check(False, "the review is in its test pass")
            return
        out = open(os.path.join(e.count, "deaf-test.log"), "w")
        test = subprocess.Popen([rt.FLOW, "test"], cwd=e.repo, env=e.env, stdin=subprocess.DEVNULL, stdout=out,
                                stderr=subprocess.STDOUT, start_new_session=True,
                                preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_IGN))
        waits = wait_until(lambda: any(x.get("pid") == test.pid and x.get("waits") for x in entries(folder)),
                           what="the test's waiting entry")
        check(waits, "the test started with Ctrl+C ignored waits for the app")
        os.kill(test.pid, signal.SIGINT)
        try:
            test.wait(timeout=15)
            check(True, "Ctrl+C alone stops it, though it was started with Ctrl+C ignored")
        except subprocess.TimeoutExpired:
            check(False, "Ctrl+C alone stops it, though it was started with Ctrl+C ignored")
        check(wait_until(lambda: not any(x.get("pid") == test.pid for x in entries(folder)), 30, "its entry to go"),
              "its waiting entry is gone from the card once it stopped")
    finally:
        if test is not None:
            stop(test)
        open(until, "w").write("go")
        stop(review)


def main():
    which = sys.argv[1:] or ["matrix", "guard", "stop", "proof"]
    try:
        if "matrix" in which:
            matrix_test()
        if "guard" in which:
            guard_test()
        if "stop" in which:
            stop_escalates_test()
        if "proof" in which:
            rt.setup_home()
            os.environ["FLOW_AGENT_CHROME"] = os.path.join(rt.BIN, "chrome")
            writeup_proof_test()
            test_waits_proof_test()
            decide_proof_test()
        if "stop" in which:
            if "proof" not in which:
                rt.setup_home()
                os.environ["FLOW_AGENT_CHROME"] = os.path.join(rt.BIN, "chrome")
            sigint_inherited_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
