#!/usr/bin/python3
"""Tests that `flow home` answers reads from what it saved and asks GitHub in the background (lib/flowapi.py
Api.address, Api.lookups_later; lib/flowpreview.py Preview.listing): python3 tests/address_cache_test.py

`flow` is a stand-in script: `address --threads` stands for a read of GitHub (it takes STUB_NET_SECONDS, saves the
threads in the address task's threads.json and says so in a log), `--saved` reads them back, and `status --json`
gives a fixed status. `gh` is a stand-in that takes GH_SECONDS to answer. Task folders are written by hand. HOME is a
throwaway folder from the first line on. Nothing reaches GitHub.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-address-cache-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_CONFIG_DIR", "FLOW_WORK_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_APP_TASK"):
    os.environ.pop(var, None)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1", FLOW_SETUP="0")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowpreview  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


WORK = TMP / "work"
WORK.mkdir()
LOG = TMP / "ran.log"
FAIL = TMP / "github-down"
# The stand-in `flow`. Every run says what it was asked in LOG, one line: "net", "saved", "decide saved", "status"...
STUB = TMP / "flow-stub.py"
STUB.write_text("""import json, os, sys, time
from pathlib import Path
args = sys.argv[1:]
card = os.environ["FLOW_APP_TASK"]
work = Path(os.environ["STUB_WORK"])
folder = work / ("address-" + card)
def said(what):
    with open(os.environ["STUB_LOG"], "a") as f:
        f.write(what + "\\n")
def view(saved):
    return {"threads": saved["threads"], "fetched_at": saved["fetched_at"], "folder": folder.name, "preparing": False,
            "waiting": [], "posted": [], "answered": []}
if args[:1] == ["status"]:
    said("status")
    print(json.dumps({"task": {"name": card, "kind": "build", "title": "Cart total"}, "phase": "planning",
                      "stages": [], "pr": None, "done": None}))
    sys.exit(0)
if args[:1] != ["address"]:
    sys.exit(0)
if "--saved" in args:
    said(("decide " if "--decide" in args else "") + "saved")
    f = folder / "threads.json"
    saved = json.loads(f.read_text()) if f.exists() else {"threads": [], "fetched_at": None}
    print(json.dumps(view(saved)))
    sys.exit(0)
said("net")
time.sleep(float(os.environ.get("STUB_NET_SECONDS", "1")))
if Path(os.environ["STUB_FAIL"]).exists():
    sys.stderr.write("gh: error connecting to api.github.com\\n")
    sys.exit(1)
folder.mkdir(exist_ok=True)
(folder / "state.json").write_text(json.dumps({"kind": "address", "worktree": os.getcwd(), "branch": card}))
n = len((folder / "threads.json").read_text()) if (folder / "threads.json").exists() else 0
threads = [{"key": "PRRT_1-100", "path": "cart.js", "line": 2, "proposal": {"action": "reply"}, "decision": None,
            "comments": [{"author": "lead", "body": "an empty cart breaks this"}]}]
saved = {"pr": {"url": "https://github.com/acme/shop/pull/42"}, "threads": threads, "fetched_at": time.time()}
(folder / "threads.json").write_text(json.dumps(saved))
print(json.dumps(view(saved)))
""")
ENV = {"STUB_WORK": str(WORK), "STUB_LOG": str(LOG), "STUB_FAIL": str(FAIL), "STUB_NET_SECONDS": "1"}


def api():
    return flowapi.Api([sys.executable, str(STUB)], WORK, "token", "test", env=ENV)


def card(name):
    """A build card whose worktree is a real git worktree with one commit."""
    main = TMP / "repos" / name
    main.mkdir(parents=True)
    git("init", "-q", "-b", "main", cwd=main)
    (main / "cart.js").write_text("a\n")
    git("add", ".", cwd=main)
    git("commit", "-qm", "init", cwd=main)
    wt = TMP / "repos" / (name + "-worktree")
    git("worktree", "add", "-q", "-b", name, str(wt), cwd=main)
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(wt), "branch": name, "stages": {}}))
    return d, wt


def ran():
    return LOG.read_text().splitlines() if LOG.exists() else []


def wait(cond, seconds=10):
    """Waits up to `seconds` for a background read to have happened (polling its effect, never a fixed sleep)."""
    end = time.time() + seconds
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.02)
    return cond()


def timed(fn):
    t0 = time.perf_counter()
    out = fn()
    return out, time.perf_counter() - t0


def address_test():
    print("== the comments on your PR: served from what was saved, GitHub read in the background")
    card("orders-42")
    a = api()
    out, took = timed(lambda: a.address("orders-42"))
    check(ran() == ["net"] and took >= 1 and [t["key"] for t in out["threads"]] == ["PRRT_1-100"]
          and (WORK / "address-orders-42" / "threads.json").is_file() and out["refreshing"] is False
          and out["refresh_error"] is None,
          "the first read of a card asks GitHub now and saves the threads (%r, %.2fs)" % (ran(), took))

    out, took = timed(lambda: a.address("orders-42"))
    check(took < 0.5 and ran() == ["net", "saved"] and [t["key"] for t in out["threads"]] == ["PRRT_1-100"]
          and out["fetched_at"] is not None,
          "the next read is served from the saved threads, with no GitHub call (%r, %.2fs)" % (ran(), took))
    out, took = timed(lambda: a.address("orders-42"))
    check(took < 0.2 and ran() == ["net", "saved"],
          "and while nothing local changed, from the service's own copy (%r, %.3fs)" % (ran(), took))

    (WORK / "address-orders-42" / "address-notes.md").write_text("decided\n")
    a.address("orders-42")
    check(ran() == ["net", "saved", "saved"],
          "a decision written in the address task builds the saved read again, still without GitHub (%r)" % ran())

    print("== GitHub read again once the saved threads are a minute old, in the background, once at a time")
    flowapi.ADDRESS_NET_EVERY = 0
    LOG.unlink(missing_ok=True)
    ENV["STUB_NET_SECONDS"] = "1"
    out, took = timed(lambda: a.address("orders-42"))
    out2 = a.address("orders-42")
    check(took < 0.5 and out["refreshing"] is True and [t["key"] for t in out["threads"]] == ["PRRT_1-100"]
          and out2["refreshing"] is True,
          "a read answers the saved threads at once and says a read of GitHub runs (%.2fs, %r)" % (took, ran()))
    check(wait(lambda: not a.address("orders-42", cached=True)["refreshing"]) and ran().count("net") == 1,
          "two reads while it runs start one read of GitHub (%r)" % ran())

    FAIL.write_text("down")
    LOG.unlink(missing_ok=True)
    a.address("orders-42")
    check(wait(lambda: a.address("orders-42", cached=True)["refresh_error"] is not None),
          "GitHub not answering is kept for the view")
    out = a.address("orders-42", cached=True)
    check([t["key"] for t in out["threads"]] == ["PRRT_1-100"]
          and out["refresh_error"] == flowapi.ADDRESS_REFRESH_FAILED
          and "gh:" not in out["refresh_error"] and "api.github.com" not in out["refresh_error"],
          "and the saved threads still come, with the failure in plain words and no exception (%r)"
          % out["refresh_error"])
    FAIL.unlink()
    flowapi.ADDRESS_NET_EVERY = 60

    print("== cached: what is saved and nothing more")
    LOG.unlink(missing_ok=True)
    out = a.address("orders-42", cached=True)
    check("net" not in ran() and not out.get("preparing"), "?cached=1 never asks GitHub (%r)" % ran())

    print("== a restart serves the saved threads at once")
    LOG.unlink(missing_ok=True)
    b = api()
    out, took = timed(lambda: b.address("orders-42"))
    check(took < 0.5 and ran() == ["saved"] and [t["key"] for t in out["threads"]] == ["PRRT_1-100"],
          "a new service finds the card's address task on disk and answers from it (%r, %.2fs)" % (ran(), took))

    print("== a decision works on the saved threads")
    LOG.unlink(missing_ok=True)
    out = b.address_decide("orders-42", "PRRT_1-100", {"action": "reply", "reply": "Fixed."})
    check(ran() == ["decide saved"] and "refreshing" in out,
          "Accept or Skip runs on the saved threads, with no GitHub call (%r)" % ran())

    print("== fresh: after posting, GitHub is asked now")
    LOG.unlink(missing_ok=True)
    out, took = timed(lambda: b.address("orders-42", fresh=True))
    check(ran() == ["net"] and took >= 1, "?fresh=1 reads GitHub before answering (%r)" % ran())

    print("== a card with nothing saved, read cached")
    card("orders-43")
    LOG.unlink(missing_ok=True)
    out = b.address("orders-43", cached=True)
    check("net" not in ran(), "a cached read of a card never read never asks GitHub (%r)" % ran())


def status_test():
    print("== a card's status never waits for GitHub")
    d, wt = card("orders-44")
    gh_bin = TMP / "gh-bin"
    gh_bin.mkdir()
    gh_log = TMP / "gh.log"
    (gh_bin / "gh").write_text("#!/bin/sh\necho \"$@\" >> %s\nsleep 3\necho '{}'\n" % gh_log)
    (gh_bin / "gh").chmod(0o755)
    path = os.environ["PATH"]
    os.environ["PATH"] = str(gh_bin) + os.pathsep + path
    try:
        # A PR looked up just now: the status is built once, with nothing to look up.
        at = time.time()
        (d / flowapi.PR_CACHE).write_text(json.dumps({"at": at, "target": "orders-44", "pr_at": None, "pr": None,
                                                      "details": None, "error": None}))
        a = api()
        a.status("orders-44")
        check(wait(lambda: not a._looking) and not gh_log.exists(), "a PR looked up just now is not looked up again")
        # Then it is due (its time is up), and gh takes 3 s.
        flowapi.PR_MAX_AGE = 0
        a._looked.clear()
        out, took = timed(lambda: a.status("orders-44"))
        check(took < 0.5 and out.get("task", {}).get("name") == "orders-44",
              "with its PR due a lookup and gh taking 3 s, the status answers at once (%.2fs)" % took)
        # The lookup is the card's owner's upkeep after a build (lib/flowowner.py check_due), never a read's.
        a.owner.forget_status("orders-44")
        check(wait(lambda: json.loads((d / flowapi.PR_CACHE).read_text()).get("at", 0) > at, 15),
              "and the lookup runs in the background, writing the PR's cache afterwards")
        flowapi.PR_MAX_AGE = 300
        calls = len(gh_log.read_text().splitlines())
        a.status("orders-44")
        a.status("orders-44")
        time.sleep(0.2)
        check(len(gh_log.read_text().splitlines()) == calls,
              "reads right after it start no other lookup (%d calls)" % calls)
    finally:
        os.environ["PATH"] = path


def listing_test():
    print("== the app's state: the stack listed in the background")
    stub = TMP / "stack-stub.py"
    count = TMP / "stack.log"
    stub.write_text("""import json, os, sys, time
with open(%r, "a") as f:
    f.write("ls\\n")
time.sleep(float(os.environ.get("STACK_SECONDS", "0")))
if os.path.exists(%r):
    sys.stderr.write("flow stack: Cannot connect to the Docker daemon\\n")
    sys.exit(1)
print(json.dumps({"stack": "shop", "slots": [{"number": 1, "url": "http://localhost:8100", "running": True,
                                             "worktree": "/x"}]}))
""" % (str(count), str(TMP / "docker-down")))
    env = dict(os.environ, STACK_SECONDS="0")
    p = flowpreview.Preview([sys.executable, str(stub)], WORK, env=lambda: env)
    p.stack_argv = lambda *args: [sys.executable, str(stub)] + list(args)
    lines = lambda: len(count.read_text().splitlines()) if count.exists() else 0
    first = p.listing(TMP)
    check(lines() == 1 and first["slots"][0]["number"] == 1, "the first read of a worktree lists it now")
    env["STACK_SECONDS"] = "2"
    p._lists[str(TMP)] = (time.time() - 10, first)
    got, took = timed(lambda: p.listing(TMP))
    check(took < 0.2 and got == first, "an old listing answers at once (%.2fs)" % took)
    p.listing(TMP)
    check(wait(lambda: lines() == 2) and wait(lambda: not p._listing),
          "and is listed again in the background, once (%d)" % lines())
    env["STACK_SECONDS"] = "0"
    (TMP / "docker-down").write_text("down")
    p.list_now(TMP)
    check(p.listing(TMP) == first, "a listing that fails keeps the last good one for a while")
    check("error" in p.listing(TMP, fresh=True), "an action's own check gets the failure as it is")
    p._good[str(TMP)] = (time.time() - flowpreview.LIST_KEEP_GOOD - 1, first)
    p.list_now(TMP)
    check("error" in p.listing(TMP), "after LIST_KEEP_GOOD, the failure shows")


SUITES = [address_test, status_test, listing_test]
try:
    for suite in SUITES:
        if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
            suite()
finally:
    subprocess.run(["pkill", "-f", str(TMP)], capture_output=True)
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
