#!/usr/bin/python3
"""A card's work ends before its cleanup (app/docs/design.md section 23): Mark done, a merge and a delete stop what runs
on the card and touch its worktree only once that has gone: python3 tests/ended_test.py [stop|real]

stop      the one shared stop (lib/flowres.py ended) with stand-in processes that hold resources as flow's commands do:
          what is stopped, what finishes, what nothing may start meanwhile, and what blocks the cleanup
real      `flow review` with the stand-in agents (tests/fake_agent.py), ended mid-review by Mark done and mid-test by a
          merge seen on GitHub; and a PR closed without merging, which ends nothing until Mark done

What was asked of the card before it ended, and never starts after it: tests/owner_test.py (ended_card_test).
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

LIB = os.path.join(rt.ROOT, "lib")
sys.path.insert(0, LIB)
import flowdone  # noqa: E402
import flowpid  # noqa: E402
import flowreasons  # noqa: E402
import flowres  # noqa: E402

check = rt.check
WORK = Path(rt.TMP) / "ended"
# Short waits: what is tested is the order of the signals, not how long each has.
QUICK = (1.0, 1.0, 2.0)

# A command of the card's: it holds what a real one does, says it is there, and ends when `until` exists (or a signal
# it listens to comes). `deaf` ignores Ctrl+C and SIGTERM; `child` starts an agent of its own first, deaf too.
WORKER = r"""
import json, os, signal, subprocess, sys, time
sys.path.insert(0, %r)
import flowres
folder, wants, code, until, how = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3], sys.argv[4], sys.argv[5]
if "deaf" in how:
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
if "child" in how:
    agent = subprocess.Popen([sys.executable, "-c", "import signal, time\n"
                              "signal.signal(signal.SIGINT, signal.SIG_IGN)\n"
                              "signal.signal(signal.SIGTERM, signal.SIG_IGN)\ntime.sleep(120)"])
    open(until + ".agent", "w").write(str(agent.pid))
try:
    with flowres.phase(folder, wants, {"code": code}):
        open(until + ".holds", "w").write("yes")
        while not os.path.exists(until):
            time.sleep(0.05)
        open(until + ".finished", "w").write("yes")
except KeyboardInterrupt:
    sys.exit(130)
""" % LIB
_n = [0]


def card(name, **state):
    d = WORK / name
    d.mkdir(parents=True)
    (d / "state.json").write_text(json.dumps(dict({"kind": "build", "stages": {}}, **state)))
    return d


def worker(d, wants, code, how="", wait=True):
    """Starts one, as flow home starts a command (a session of its own, reaped when it ends): (process, until)."""
    _n[0] += 1
    until = str(WORK / ("until-%d" % _n[0]))
    p = subprocess.Popen([sys.executable, "-c", WORKER, str(d), json.dumps(wants), code, until, how or "-"],
                         start_new_session=True)
    threading.Thread(target=p.wait, daemon=True).start()
    if wait and not rt.wait_for(lambda: os.path.exists(until + ".holds"), 20):
        print("  (a stand-in command never started)")
    return p, until


def ended(d, said=None, **kw):
    return flowres.ended(d, {"code": "running.other"}, command="done",
                         said=(lambda codes, posting: said.append(flowreasons.stopping(codes, posting)))
                         if said is not None else None, **dict({"grace": QUICK}, **kw))


def gone(pid):
    return not flowpid.alive(pid)


# ------------------------------------------------------------------------------------------------ the shared stop

def stop_test():
    print("== everything on the card stops before the block runs, and nothing starts until it is over")
    d = card("all")
    review, _ = worker(d, {"code": "read"}, "running.review")
    tests, _ = worker(d, {"app": "restart"}, "running.review.test")
    said = []
    with ended(d, said):
        check(gone(review.pid) and gone(tests.pid), "a review and its test pass have gone when the cleanup starts")
        check(said and said[0] in ("Stopping the review and the review's test pass",
                                   "Stopping the review's test pass and the review"),
              "and it says what it stops, in plain words (%r)" % said)
        late, until = worker(d, {"code": "read"}, "running.review", wait=False)
        # In line, seen by the registry: from then on only the block keeps it from starting.
        rt.wait_for(lambda: [c for c in flowres.holders(d) if c.get("pid") == late.pid], 60)
        time.sleep(0.5)
        check(late.poll() is None and not os.path.exists(until + ".holds"),
              "a command started meanwhile waits: nothing runs on the card while it is cleaned up")
    check(rt.wait_for(lambda: os.path.exists(until + ".holds"), 20), "and goes on once the cleanup is over")
    open(until, "w").close()
    late.wait(20)

    print("== a command deaf to Ctrl+C and SIGTERM is killed, with the agent it left behind; another card's is not")
    d, other = card("deaf"), card("beside")
    p, until = worker(d, {"code": "write"}, "running.run", "deaf child")
    agent = int(open(until + ".agent").read())
    bystander, done = worker(other, {"code": "write"}, "running.run")
    began = time.time()
    with ended(d):
        check(gone(p.pid) and gone(agent), "both are gone when the cleanup starts (%.1f s)" % (time.time() - began))
    check(bystander.poll() is None, "another card's work goes on")
    open(done, "w").close()

    print("== what is going up to GitHub finishes; everything else stops at once")
    d = card("posting")
    post, until = worker(d, {"post": "x"}, "running.post")
    chat, _ = worker(d, {"conversation:c1": "turn"}, "running.chat")
    said = []
    # The post ends once it is all that is left, however long the chat takes to go.
    threading.Thread(target=lambda: (rt.wait_for(lambda: len(said) > 1, 60), open(until, "w").close()),
                     daemon=True).start()
    with ended(d, said):
        check(gone(post.pid) and os.path.exists(until + ".finished"), "the post was finished, never cut off")
        check(gone(chat.pid), "the chat stopped")
    check(said == ["Stopping Flow's reply", "Finishing what is being posted to GitHub"],
          "and it says so while only that is left (%r)" % said)
    d = card("post-stuck")
    post, until = worker(d, {"post": "x"}, "running.post")
    with ended(d, post_grace=1.0):
        check(gone(post.pid) and not os.path.exists(until + ".finished"), "one stuck for longer than that is stopped")

    print("== work that will not exit: the block never runs")
    d = card("stuck")
    # A request the service carries out itself, which no signal reaches: as good as a process that will not die.
    claim = flowres.Claim(flowres.card_of(d), d, {"code": "read"}, {"code": "running.review"}, pid=os.getppid(),
                          intent="i-1", reserve=True)
    claim.try_take()
    ran = []
    try:
        with ended(d, grace=(0.3, 0.3, 0.3)):
            ran.append(1)
        why = None
    except flowres.StillRunning as e:
        why = flowreasons.would_not_stop(e.codes)
    check(not ran and why == "Flow couldn't stop the review, so nothing was removed. Try again in a moment.",
          "it is said in plain words (%r)" % why)
    check(flowres.ending(d) is None, "and the card is not held afterwards")
    claim.release()

    print("== an old lock file whose number another process has by now is never stopped")
    d = card("recycled")
    p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"], start_new_session=True)
    (d / ".lock").write_text("%d run\n" % p.pid)
    long_ago = time.time() - 3600
    os.utime(str(d / ".lock"), (long_ago, long_ago))
    with ended(d):
        check(p.poll() is None, "the process that has the number now is left alone")
    p.kill()
    p.wait()

    print("== started from the card's own chat: refused in plain words, never ending itself")
    d = card("inside")
    mark = ("import sys\nsys.path.insert(0, %r)\nimport flowdone\ntry:\n    with flowdone.card_ended(%r, None):\n"
            "        print('ran')\nexcept flowdone.DoneError as e:\n    print(e.reason)\n" % (LIB, str(d)))
    code = ("import subprocess, sys\nsys.path.insert(0, %r)\nimport flowres\n"
            "with flowres.phase(%r, {'conversation:c1': 'turn'}, {'code': 'running.chat'}):\n"
            "    subprocess.run([sys.executable, '-c', %r])\n" % (LIB, str(d), mark))
    r = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    check(r.stdout.strip() == "inside", "it says where to mark it done from (%r)" % (r.stdout + r.stderr[-300:]))

    print("== what the service runs beside the card (Try it, a chat's agent) goes with it")
    d = card("beside-it")
    p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"], start_new_session=True)
    threading.Thread(target=p.wait, daemon=True).start()
    claim = flowres.beside(d, p.pid)
    threading.Thread(target=lambda: (p.wait(), claim.release()), daemon=True).start()
    check(flowres.holders(d) == [], "the card never shows it as Flow working")
    said = []
    with ended(d, said):
        check(gone(p.pid), "and it has gone when the cleanup starts")
    check(said == ["Stopping everything Flow runs on it"], "said without naming it as work (%r)" % said)

    print("== a terminal that is the person's shell by now (a replay's they took over) goes as if it was closed, at once")
    d = card("their-shell")
    # As an interactive shell does: Ctrl+C and SIGTERM change nothing, its terminal closing ends it.
    p = subprocess.Popen([sys.executable, "-c", "import signal, time\nfor s in (signal.SIGINT, signal.SIGTERM):\n"
                          "    signal.signal(s, signal.SIG_IGN)\nprint('ready', flush=True)\ntime.sleep(120)"],
                         start_new_session=True, stdout=subprocess.PIPE)
    p.stdout.readline()
    threading.Thread(target=p.wait, daemon=True).start()
    claim = flowres.beside(d, p.pid, terminal=True)
    began = time.time()
    with ended(d):
        check(gone(p.pid) and time.time() - began < 0.9, "it has gone, with no signal waited out (%.1f s)"
              % (time.time() - began))
    claim.release()
    # Something it left running still holds the claim's lock, and its number is another process's by now.
    d = card("their-shell-gone")
    p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"], start_new_session=True)
    claim = flowres.beside(d, p.pid, terminal=True)
    claim.update(created=time.time_ns() - 3600 * 10 ** 9)
    with ended(d):
        check(p.poll() is None, "the process that has its number now is left alone")
    claim.release()
    p.kill()
    p.wait()


# ------------------------------------------------------------------------------------------------ real commands

def review_env(name, state):
    """A review of someone's PR, held in its reviews or its test pass (`state`)."""
    import norefuse_test as nt
    e = nt.review_env(name)
    folder = Path(e.work) / "review-feature"
    # In a worktree where Flow puts the ones it makes, so the cleanup removes it; by the repository's own name, which
    # its stack goes by.
    remote = e.repo + ".git"
    e.git("clone", "-q", "--bare", e.repo, remote)
    e.git("remote", "add", "origin", remote)
    e.git("fetch", "-q", "origin")
    wt = e.repo + "-worktrees/repo"
    e.git("worktree", "add", "-q", "--detach", wt)
    main, e.repo = e.repo, wt
    until = os.path.join(e.count, "never")
    p = nt.start(e, ["review", "https://github.com/acme/app/pull/7", "--yes", "--no-triage"],
                 env={"FAKE_SLOW": state, "FAKE_SLOW_UNTIL": until, "FAKE_SLOW_SECS": "600"},
                 log=os.path.join(e.count, "review.log"))
    threading.Thread(target=p.wait, daemon=True).start()
    code = "running.review.test" if state == "test" else "running.review.reviews"
    ok = rt.wait_for(lambda: p.poll() is not None or nt.entry_doing(folder, code)
                     and (state == "test" or e_n(e, state)), 180) and p.poll() is None
    if not ok:
        print("  (the review never got there: %s)" % open(os.path.join(e.count, "review.log")).read()[-600:])
    e.repo = main
    return e, folder, p, ok


def e_n(e, name):
    return os.path.exists(os.path.join(e.count, name))


def pr_is(folder, state):
    """The service's lookup of the card's PR says it is `state` now, whoever did it on GitHub."""
    s = json.loads((folder / "state.json").read_text())
    url = s["review"]["pr"]["url"]
    pr = {"url": url, "number": 7, "title": "Change", "state": state, "head_sha": None}
    (folder / ".pr.json").write_text(json.dumps({"at": time.time(), "target": url, "pr_at": None, "error": None,
                                                 "pr": dict(pr, state=state.upper(), isDraft=False), "details": pr}))
    return s


def api_of(e):
    import flowapi
    return flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test", env=e.env)


def real_test():
    print("== a PR closed without merging ends nothing; Mark done stops the running review, then cleans up")
    e, folder, p, ok = review_env("closed", "review-impact")
    check(ok, "the review is running")
    state = pr_is(folder, "closed")
    wt = Path(state["worktree"])
    api = api_of(e)
    check(not api.done_later(folder.name) and not (folder / flowdone.FILE).exists(),
          "closed: no stop and no cleanup by itself")
    time.sleep(1.0)
    check(p.poll() is None and wt.is_dir(), "the review runs on, and its worktree stays")
    r = e.run("done", folder.name, "--json")
    lines = [json.loads(x) for x in r.stdout.splitlines() if x.startswith("{")]
    kinds = [x.get("event") for x in lines]
    check(kinds[:1] == ["stopping"] and lines[0]["label"].startswith("Stopping ") and "review" in lines[0]["label"],
          "Mark done says first what it stops (%r)" % lines[:1])
    check(p.poll() is not None, "the review has stopped (%r)" % p.poll())
    check(kinds[-1] == "done" and not wt.exists(), "and then its worktree went (%s, %s)" % (wt, r.stderr[-300:]))
    after(e, folder, "Mark done")

    print("== a PR merged on GitHub during a test pass: the pass stops and the card is cleaned up, with no click")
    e, folder, p, ok = review_env("merged", "test")
    check(ok, "the review is in its test pass")
    wt = Path(pr_is(folder, "merged")["worktree"])
    api = api_of(e)
    check(api.done_later(folder.name), "the service sees the merge and starts by itself")
    seen = []

    def finished():
        v = flowdone.view(folder) or {}
        label = (v.get("step") or {}).get("label")
        if label and label not in seen:
            seen.append(label)
        if not wt.exists() and p.poll() is None:
            seen.append("REMOVED UNDER IT")
        return v.get("state") in ("done", "failed")
    check(rt.wait_for(finished, 120) and flowdone.view(folder)["state"] == "done" and not wt.exists(),
          "the card is cleaned up (%r)" % flowdone.view(folder))
    check(p.poll() is not None and "REMOVED UNDER IT" not in seen, "its worktree went only once the pass had stopped")
    check(any("test pass" in s for s in seen), "the card said it was stopping the test pass (%r)" % seen)
    after(e, folder, "the merge")


def after(e, folder, what):
    """The card once it was cleaned up: in Done, with no stop, error or question left from what was stopped."""
    try:
        s = json.loads((folder / "status-final.json").read_text())
    except (OSError, ValueError):
        s = {}
    stops = [x.get("code") for x in s.get("needs_you") or [] if x.get("blocks") is not False]
    check(s and (s.get("next") or {}).get("state") not in ("stopped", "failed") and "interrupted" not in stops,
          "after %s the card shows no stop and no failure (%r, %r)" % (what, (s.get("next") or {}).get("state"), stops))
    check(not flowres.holders(folder), "and nothing runs on it")


def main():
    which = sys.argv[1:] or ["stop", "real"]
    try:
        WORK.mkdir(parents=True, exist_ok=True)
        if "stop" in which:
            stop_test()
        if "real" in which:
            rt.setup_home()
            os.environ["FLOW_AGENT_CHROME"] = os.path.join(rt.BIN, "chrome")
            real_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
