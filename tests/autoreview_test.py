#!/usr/bin/python3
"""Tests that `flow home` keeps a review card up to date by itself (lib/flowautoreview.py, lib/flowautodoc.py on a
review card, lib/flowapi.py Api.review_later and Api.status): python3 tests/autoreview_test.py

A stale review walkthrough is written again once the code has been quiet; once the PR's author pushed and the push
has been quiet, Flow runs `flow followup` when you posted comments on the PR and `flow review` otherwise. It never
posts to GitHub. The settle window is FLOW_DOC_SETTLE_SECONDS, so nothing waits 30 real minutes. `flow` is a stand-in
that prints a card's status from a file, and for anything else notes its arguments and holds the card's lock for a
moment. `gh` is a stand-in that notes every call and answers only reads. HOME is a throwaway folder from the first
line on.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-autoreview-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_CONFIG_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_DOC_SETTLE_SECONDS"):
    os.environ.pop(var, None)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowautoreview  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None, env=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True, env=dict(os.environ, **(env or {}))).stdout.strip()


WORK = TMP / "work"
WORK.mkdir()
RAN = TMP / "ran"
RAN.mkdir()
STATUS = TMP / "status"
STATUS.mkdir()
# The stand-in `flow`: `status --json` prints the card's status from STATUS; anything else notes its arguments and
# holds the lock the real command takes (`review` the card's lock, `followup` and `doc` the doc lock) for a moment.
STUB = TMP / "flow-stub.py"
STUB.write_text("""import os, sys, time
from pathlib import Path
name = os.environ["FLOW_APP_TASK"]
if sys.argv[1:3] == ["status", "--json"]:
    print((Path(os.environ["STUB_STATUS"]) / (name + ".json")).read_text())
    sys.exit(0)
task = Path(os.environ["STUB_WORK"]) / name
lock = task / (".lock" if sys.argv[1] == "review" else ".lock-doc")
lock.write_text("%d %s" % (os.getpid(), sys.argv[1]))
with open(os.path.join(os.environ["STUB_RAN"], name), "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
time.sleep(float(os.environ.get("STUB_SECONDS", "1")))
lock.unlink()
""")
API = flowapi.Api([sys.executable, str(STUB)], WORK, "token", "test",
                  env={"STUB_WORK": str(WORK), "STUB_RAN": str(RAN), "STUB_STATUS": str(STATUS), "STUB_SECONDS": "1.5"})

# The stand-in `gh`: notes every call; answers `pr view` and the read-only GraphQL query for the PR's commits; refuses
# anything else (and notes that it was asked).
BIN = TMP / "bin"
BIN.mkdir()
GH_LOG = TMP / "gh-calls.log"
GH_DATA = TMP / "gh.json"
(BIN / "gh").write_text('''#!/usr/bin/python3
import json, sys
args = sys.argv[1:]
open(%(log)r, "a").write(json.dumps(args) + "\\n")
data = json.load(open(%(data)r))
if args[:2] == ["pr", "view"]:
    print(json.dumps({"number": 7, "title": "Fix average", "url": "https://github.com/acme/app/pull/7", "state": "OPEN",
                      "isDraft": False, "body": "", "author": {"login": "teammate"}, "headRefName": "fix",
                      "headRefOid": data["head"], "baseRefName": "main"}))
    sys.exit(0)
if args[:2] == ["api", "graphql"] and not any("mutation" in a for a in args):
    print(json.dumps({"data": {"repository": {"pullRequest": {
        "commits": {"nodes": [{"commit": {"oid": c, "messageHeadline": c, "committedDate": data["date"]}}
                              for c in data["commits"]]},
        "reviewThreads": {"nodes": []}}}}}))
    sys.exit(0)
print("stand-in gh: unexpected %%r" %% args, file=sys.stderr)
sys.exit(2)
''' % {"log": str(GH_LOG), "data": str(GH_DATA)})
os.chmod(str(BIN / "gh"), 0o755)
os.environ["PATH"] = "%s:%s" % (BIN, os.environ["PATH"])


def gh_calls():
    return [json.loads(line) for line in GH_LOG.read_text().splitlines()] if GH_LOG.exists() else []


def gh_iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


OLD = time.time() - 2 * 3600  # two hours ago: long quiet


def task(name, review=None):
    """A review card whose worktree is a real git worktree, its one commit made two hours ago."""
    main = TMP / "repos" / name
    main.mkdir(parents=True)
    git("init", "-q", "-b", "main", cwd=main)
    (main / "calc.js").write_text("a\n")
    git("add", ".", cwd=main)
    stamp = "@%d +0000" % int(OLD)
    git("commit", "-qm", "init", cwd=main, env={"GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp})
    wt = TMP / "repos" / (name + "-worktree")
    git("worktree", "add", "-q", "-b", name, str(wt), cwd=main)
    d = WORK / name
    d.mkdir()
    rv = {"pr": {"url": "https://github.com/acme/app/pull/7", "owner": "acme", "repo": "app", "number": 7},
          "head": "h1"}
    rv.update(review or {})
    (d / "state.json").write_text(json.dumps({"kind": "review", "worktree": str(wt), "branch": name, "stages": {},
                                              "review": rv}))
    return d, wt


def status(name, posted=False, pushed=None, head="h2", **over):
    """A review card's status as `flow status --json` gives it: reviewed at h1, the PR now at `head`, the author's
    newest commit made at `pushed` (epoch; None: no dates known)."""
    commits = [dict({"sha": head, "subject": "Guard"}, **({"date": gh_iso(pushed)} if pushed else {}))]
    s = {"task": {"name": name, "kind": "review"}, "phase": "waiting_on_author" if posted else "ready_to_read",
         "stages": [{"name": "review-bugs", "status": "done", "finished": "2026-12-01T09:00:00"}],
         "walkthrough": {"fresh": True, "generated": "2026-12-01 09:30"},
         "pr": {"state": "open", "url": "https://github.com/acme/app/pull/7", "head_sha": head}, "done": None,
         "comments": {"posted": [{"ids": ["F1"], "body": "Divide by zero"}] if posted else []},
         "followup": {"new_commits": head != "h1", "author_pushed": posted and head != "h1", "head": head, "seen": "h1",
                      "since": {"from": "h1", "round": 0, "commits": commits}},
         "running": []}
    s.update(over)
    return s


def ran(name, count=0):
    """What the stand-in flow was started with for the card, after waiting up to 5 s for `count` runs to say so."""
    p = RAN / name
    lines = lambda: p.read_text().splitlines() if p.exists() else []
    for _ in range(100):
        if len(lines()) >= count:
            break
        time.sleep(0.05)
    return lines()


def wait_gone(d, seconds=10):
    """Until the stand-in let go of the card and its process ended (it lets go a moment before it exits, and a
    process just started counts as running: lib/flowautoreview.py is_running)."""
    for _ in range(int(seconds / 0.05)):
        if not API.lock_holders(d) and not any(flowapi.pid_alive(p) for p in list(API._procs)):
            return True
        time.sleep(0.05)
    return False


def wait_held(d):
    for _ in range(100):
        if API.lock_holders(d):
            return True
        time.sleep(0.05)
    return False


def decide_test():
    print("== what a review card shows of Flow checking the author's push, and when it starts")
    now = time.time()
    s = status("X", pushed=now - 60)
    last = flowautoreview.pushed_at(s, now)
    decide = lambda st=s, locks=(), at=now, tried=None, live=None, pinned=False, settle=1800: \
        flowautoreview.decide(st, list(locks), flowautoreview.pushed_at(st, now), settle, at, tried, live=live,
                              pinned=pinned)
    check(abs(last - (now - 60)) < 1.5, "the author last pushed when their newest commit was made")
    check(flowautoreview.pushed_at(status("X", pushed=now + 999), now) == now,
          "a commit dated after Flow first saw it counts from when Flow saw it")
    check(flowautoreview.pushed_at(status("X"), now - 5) == now - 5, "no commit dates: when Flow first saw the new head")
    v = decide()
    check(v and v["state"] == "waiting" and v["command"] == "review" and v["head"] == "h2" and v["settle"] == 1800,
          "pushed a minute ago, no comments posted: waiting, then a fresh review")
    check(decide(at=now + 1800)["state"] == "due", "quiet for the whole window, nothing running: due")
    check(decide(st=status("X", posted=True, pushed=now - 60))["command"] == "followup",
          "comments posted on the PR: a follow-up round checks the new commits against them")
    forced = status("X", posted=True, pushed=now - 60)
    forced["followup"]["since"]["commits"] = None
    check(decide(st=forced, live={"commits": [{"sha": "h2"}]})["command"] == "review",
          "force-pushed past the commit you went through: a fresh review instead (a follow-up would refuse)")
    check(decide(st=forced, live=None)["command"] == "followup", "no lookup of the commits yet: still a follow-up")
    check(decide(at=now + 1800, locks=[{"lock": ".lock-discuss", "pid": 1}])["state"] == "held", "a chat turn holds it")
    check(decide(at=now + 1800, locks=[{"lock": ".lock", "pid": 1}])["state"] == "held",
          "a review or test run holds it")
    check(decide(at=now + 1800, tried={"head": "h2", "pid": 1, "at": now})["state"] == "tried",
          "tried for this head already: not tried again")
    check(decide(at=now + 1800, tried={"head": "h1", "pid": 1, "at": now})["state"] == "due",
          "a try for an older push does not hold it")
    me = os.getpid()
    check(flowautoreview.decide(s, [{"lock": ".lock", "pid": me}], last, 1800, now, {"head": "h2", "pid": me,
                                                                                     "at": now},
                                alive=lambda pid: True)["state"] == "reviewing",
          "its own run holds the card: reviewing")
    check(decide(st=status("X", head="h1")) is None, "no new commits: nothing")
    check(decide(st=dict(s, followup=dict(s["followup"], seen=None))) is None,
          "never reviewed (nothing gone through yet): nothing")
    check(decide(st=dict(s, task={"kind": "build"})) is None, "a build card: nothing")
    check(decide(st=dict(s, done={"state": "running"})) is None, "a card being cleaned up: nothing")
    check(decide(st=dict(s, worktree_gone=True)) is None, "a card its cleanup took the worktree from: nothing")
    check(decide(st=dict(s, pr={"state": "merged"})) is None, "a merged PR: nothing")
    check(decide(st=dict(s, pr={"state": "CLOSED"})) is None, "a closed PR: nothing")
    check(decide(pinned=True) is None, "a review pinned to an earlier commit: nothing")


def walkthrough_test():
    print("== a review card's stale walkthrough is written again once its code has been quiet")
    d, wt = task("DOC-1")
    try:
        stale = status(d.name, head="h1", walkthrough={"fresh": False, "generated": "2026-12-01 09:30"},
                       stages=[{"name": "test", "status": "done", "finished": "2026-12-01T10:00:00"}])
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = str(3 * 3600)
        v = API.doc_later(d.name, d, stale)
        check(v and v["state"] == "waiting" and not ran(d.name), "quiet for less than the window: waiting")
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "3600"
        v = API.doc_later(d.name, d, stale)
        check(v and v["state"] == "writing" and ran(d.name, 1) == ["doc"],
              "quiet for the window (the test pass and the PR's last commit two hours ago): flow doc starts by itself")
        check(wait_gone(d), "the stand-in flow doc ends")
        API._cache.clear()
        check(API.doc_later(d.name, d, dict(stale, pr={"state": "merged"})) is None and ran(d.name) == ["doc"],
              "a merged review's walkthrough is left as it is")
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        wait_gone(d)


def review_later_test():
    print("== flow home checks the author's push by itself: review or follow-up, once per push, one at a time")
    a, _ = task("REV-1")
    b, _ = task("REV-2")
    c, _ = task("REV-3")
    try:
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "1800"
        v = API.review_later(a.name, a, status(a.name, pushed=time.time() - 60))
        check(v and v["state"] == "waiting" and not ran(a.name), "pushed a minute ago: waiting, nothing started")
        v = API.review_later(a.name, a, status(a.name, pushed=OLD))
        check(v and v["state"] == "reviewing" and v["command"] == "review" and ran(a.name, 1) == ["review --yes --no-triage --no-test"],
              "pushed two hours ago, no comments posted (Flow just opened): a fresh review starts right away, with no "
              "test pass (only the person's Test again runs one)")
        rec = flowautoreview.load(a)
        check((rec.get("tried") or {}).get("head") == "h2" and rec["tried"]["command"] == "review",
              "the card remembers which push it tried")
        check(wait_held(a), "the stand-in review holds the card")
        v = API.review_later(a.name, a, status(a.name, pushed=OLD))
        check(v["state"] == "reviewing" and ran(a.name) == ["review --yes --no-triage --no-test"], "while it runs, not again")
        v = API.review_later(b.name, b, status(b.name, posted=True, pushed=OLD))
        check(v["state"] == "held" and not ran(b.name), "another card waits: one at a time on this machine")
        check(wait_gone(a), "the stand-in review ends")
        v = API.review_later(a.name, a, status(a.name, pushed=OLD))
        check(v["state"] == "tried" and ran(a.name) == ["review --yes --no-triage --no-test"],
              "it ended with the push still unread: not tried again for that push (%r)" % v)
        v = API.review_later(b.name, b, status(b.name, posted=True, pushed=OLD))
        check(v["state"] == "reviewing" and v["command"] == "followup" and ran(b.name, 1) == ["followup --no-test"],
              "the waiting card's turn comes: comments were posted, so a follow-up round, nothing posted, no test pass")
        wait_gone(b)
        v = API.review_later(a.name, a, status(a.name, pushed=OLD, head="h3"))
        check(v["state"] == "reviewing" and ran(a.name, 2) == ["review --yes --no-triage --no-test"] * 2,
              "the author pushes again: tried again once that push has settled")
        wait_gone(a)
        mine = c / ".lock-discuss"
        mine.write_text("%d discuss" % os.getpid())
        v = API.review_later(c.name, c, status(c.name, pushed=OLD))
        check(v["state"] == "held" and not ran(c.name), "a chat turn holds the card: nothing starts")
        mine.unlink()
        for label, s in (("marked done", status(c.name, pushed=OLD, done={"state": "done"})),
                         ("merged", status(c.name, pushed=OLD, pr={"state": "merged"})),
                         ("closed", status(c.name, pushed=OLD, pr={"state": "closed"})),
                         ("not reviewed yet", status(c.name, pushed=OLD, followup={"new_commits": True, "head": "h2",
                                                                                   "seen": None}))):
            check(API.review_later(c.name, c, s) is None and not ran(c.name), "nothing on a card %s" % label)
        state = json.loads((c / "state.json").read_text())
        state["review"]["at"] = "abc123"
        (c / "state.json").write_text(json.dumps(state))
        check(API.review_later(c.name, c, status(c.name, pushed=OLD)) is None and not ran(c.name),
              "nothing on a review pinned to an earlier commit")
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        for d in (a, b, c):
            wait_gone(d)


def upkept(name):
    """The card's status once its owner's upkeep has decided what Flow does by itself from the build just made."""
    deadline = time.time() + 10
    while time.time() < deadline and name not in API._auto_views:
        time.sleep(0.05)
    return API.status(name)


def status_test():
    print("== the card's status: what Flow does by itself, the walkthrough waiting for the review, GitHub only read")
    d, wt = task("ST-1")
    try:
        GH_DATA.write_text(json.dumps({"head": "h2", "commits": ["h1", "h2"], "date": gh_iso(time.time() - 60)}))
        GH_LOG.unlink() if GH_LOG.exists() else None
        stale = dict(status(d.name, pushed=time.time() - 60), walkthrough={"fresh": False, "generated": "2026-12-01 09:30"})
        (STATUS / (d.name + ".json")).write_text(json.dumps(stale))
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "1800"
        API.status(d.name, max_age=0)
        # Decided by the card's owner after its build, on its own thread (Api.upkeep), never by the read.
        s = upkept(d.name)
        auto = (s.get("followup") or {}).get("auto") or {}
        check(auto.get("state") == "waiting" and auto.get("command") == "review" and auto.get("due"),
              "status says Flow waits for the push to settle, then reviews (followup.auto)")
        check((s["walkthrough"].get("auto") or {}).get("state") == "held" and not ran(d.name),
              "the stale walkthrough, quiet long enough, waits for the review that will rewrite it")
        # The read started the PR's lookup in the background (lookups_later): this one joins it, or reads what it wrote.
        cache = API.pr_lookup(d.name)
        dates = [c.get("date") for c in (cache.get("rounds") or {}).get("commits") or []]
        check(dates[-1:] == [json.loads(GH_DATA.read_text())["date"]],
              "the PR moved past what was reviewed, so its commits are looked up, with when each was made")
        os.environ["FLOW_DOC_SETTLE_SECONDS"] = "0"
        API._cache.clear()
        API._auto_views.pop(d.name, None)
        API.status(d.name, max_age=0)
        s = upkept(d.name)
        check(((s.get("followup") or {}).get("auto") or {}).get("state") == "reviewing"
              and ran(d.name, 1) == ["review --yes --no-triage --no-test"],
              "once settled, the review starts by itself, with no test pass")
        wait_gone(d)
        calls = gh_calls()
        check(calls and all(c[:2] in (["pr", "view"], ["api", "graphql"]) for c in calls)
              and not any("mutation" in a or a in ("--input", "-X", "--method", "comment", "review", "merge")
                          for c in calls for a in c[2:]),
              "GitHub is only read: a PR view and the read-only commits query, nothing posted (%d calls)" % len(calls))
    finally:
        os.environ.pop("FLOW_DOC_SETTLE_SECONDS", None)
        wait_gone(d)


try:
    decide_test()
    walkthrough_test()
    review_later_test()
    status_test()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
