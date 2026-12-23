#!/usr/bin/python3
"""Tests a card's end (app/docs/design.md section 23): `flow merge` (lib/flowmerge.py) merges its PRs with the person's
own gh, only when GitHub says they can be, and `flow done` (lib/flowdone.py) cleans up after it: python3
tests/done_test.py

gh is a stand-in on PATH that answers the readiness query from files and logs every call; `flow stack` is a stand-in
(FLOW_STACK_BIN) that logs and answers `teardown`. The repositories are real git repositories with a bare remote, and
the task folders are written by hand. HOME is a throwaway folder from the first line on; nothing reaches GitHub.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-done-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_STACK_BIN", "FLOW_CONFIG_DIR", "FLOW_WORK_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_APP_TASK"):
    os.environ.pop(var, None)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1", FLOW_SETUP="0",
                  FLOW_LINEAR_API="http://127.0.0.1:9/graphql")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
HERE = Path(os.path.dirname(os.path.abspath(__file__)))
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowdone  # noqa: E402
import flowmerge  # noqa: E402
import flowres  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


CONFIG = HOME / ".config" / "flow"
CONFIG.mkdir(parents=True)
shutil.copy(str(HERE / "fixtures" / "config.json"), str(CONFIG / "config.json"))
WORK = TMP / "work"
WORK.mkdir()
BIN = TMP / "bin"
BIN.mkdir()
GH_DIR = TMP / "gh"
GH_DIR.mkdir()
STACK = TMP / "stack"
STACK.mkdir()
for name in ("claude", "codex"):
    (BIN / name).write_text('#!/bin/sh\nexec %s %s %s "$@"\n' % (sys.executable, HERE / "fake_agent.py", name))
    os.chmod(str(BIN / name), 0o755)

GH = r'''#!%(python)s
"""Stand-in gh: the readiness query answers from pr-<number>.json ({repository}); `pr merge` merges unless
merge-fail-<number> says why not; every call is logged in calls.log."""
import json, os, re, sys
args = sys.argv[1:]
d = os.environ["FAKE_DONE_GH"]
open(os.path.join(d, "calls.log"), "a").write(json.dumps(args) + "\n")
if args[:2] == ["api", "graphql"]:
    number = next((a.split("=", 1)[1] for a in args if a.startswith("number=")), "")
    path = os.path.join(d, "pr-%%s.json" %% number)
    if not os.path.exists(path):
        sys.stderr.write("gh: Could not resolve to a PullRequest\n")
        sys.exit(1)
    print(json.dumps({"data": {"repository": json.load(open(path))}}))
    sys.exit(0)
if args[:2] == ["pr", "merge"]:
    number = re.search(r"/pull/(\d+)", args[2]).group(1)
    fail = os.path.join(d, "merge-fail-%%s" %% number)
    if os.path.exists(fail):
        sys.stderr.write(open(fail).read() + "\n")
        sys.exit(1)
    print("Merged pull request #%%s" %% number)
    sys.exit(0)
if args[:2] == ["pr", "view"]:
    sys.stderr.write("no pull requests found\n")
    sys.exit(1)
sys.stderr.write("stand-in gh does not know: %%s\n" %% " ".join(args))
sys.exit(1)
''' % {"python": sys.executable}
(BIN / "gh").write_text(GH)
os.chmod(str(BIN / "gh"), 0o755)
STACK_BIN = r'''#!%(python)s
"""Stand-in `flow stack`: `teardown --holder <worktree> --json` gives back slot <n> when holder-<n> names the
worktree, after one progress line."""
import json, os, sys
args = sys.argv[1:]
d = os.environ["FAKE_DONE_STACK"]
open(os.path.join(d, "calls.log"), "a").write(json.dumps({"args": args, "cwd": os.getcwd()}) + "\n")
if args[:1] == ["teardown"]:
    holder = args[args.index("--holder") + 1]
    if os.path.exists(os.path.join(d, "fail")):
        sys.stderr.write("flow stack: Cannot connect to the Docker daemon. Is the docker daemon running?\n")
        sys.exit(1)
    for name in sorted(os.listdir(d)):
        if name.startswith("holder-") and open(os.path.join(d, name)).read().strip() == holder:
            os.unlink(os.path.join(d, name))
            print(json.dumps({"type": "flow", "event": "progress", "command": "stack-teardown", "phase": "containers",
                              "step": 1, "of": 6, "label": "Removing the app's containers",
                              "count": {"done": 1, "of": 2, "unit": "containers"}}), flush=True)
            print(json.dumps({"stack": "app", "slot": int(name.split("-")[1]), "volumes": ["flow-app-slot2_db"],
                              "freed": 2048}))
            sys.exit(0)
    print(json.dumps({"stack": "app", "slot": None, "volumes": [], "freed": 0}))
    sys.exit(0)
if args[:1] == ["ls"] and "--holders" in args:
    rows = [{"number": int(n.split("-")[1]), "worktree": open(os.path.join(d, n)).read().strip()}
            for n in sorted(os.listdir(d)) if n.startswith("holder-")]
    print(json.dumps({"stack": "app", "slots": rows}))
    sys.exit(0)
sys.exit(0)
''' % {"python": sys.executable}
(BIN / "flow-stack").write_text(STACK_BIN)
os.chmod(str(BIN / "flow-stack"), 0o755)
os.environ.update(PATH="%s:%s" % (BIN, os.environ["PATH"]), FAKE_DONE_GH=str(GH_DIR), FAKE_DONE_STACK=str(STACK),
                  FLOW_STACK_BIN=str(BIN / "flow-stack"), FLOW_WORK_DIR=str(WORK), FLOW_CONFIG_DIR=str(CONFIG),
                  FAKE_COUNTER_DIR=str(TMP / "count"))
(TMP / "count").mkdir()
FLOW = [sys.executable, str(ROOT / "bin" / "flow")]
API = flowapi.Api(FLOW, WORK, "token", "test", config_dir=CONFIG)


def git(*args, cwd=None, check_=True):
    r = subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, capture_output=True, text=True)
    if check_ and r.returncode != 0:
        raise SystemExit("git %s: %s" % (" ".join(args), r.stderr))
    return r.stdout.strip()


def flow(*args, cwd=None):
    return subprocess.run(FLOW + list(args), cwd=str(cwd or WORK), capture_output=True, text=True, timeout=300)


def repo(name):
    """A main checkout with a bare remote: (main, remote)."""
    remote = TMP / "remotes" / ("%s.git" % name)
    remote.parent.mkdir(exist_ok=True)
    git("init", "-q", "--bare", str(remote))
    main = TMP / "repos" / name
    main.parent.mkdir(exist_ok=True)
    git("clone", "-q", str(remote), str(main))
    (main / "calc.js").write_text("a\n")
    git("add", ".", cwd=main)
    git("commit", "-qm", "init", cwd=main)
    git("push", "-q", "origin", "HEAD:main", cwd=main)
    return main, remote


def card(name, number, pr_state="merged", kind="build", push=True, where=None, main=None):
    """A build card on branch `name` with one commit, pushed (unless not), its PR `number` cached as `pr_state`."""
    main = main or repo(name)[0]
    wt = where or (main.parent / ("%s-worktrees" % main.name) / name)
    git("worktree", "add", "-q", "-b", name, str(wt), cwd=main)
    (wt / "calc.js").write_text("b\n")
    git("commit", "-qam", "change", cwd=wt)
    if push:
        git("push", "-q", "origin", name, cwd=wt)
    head = git("rev-parse", "HEAD", cwd=wt)
    url = "https://github.com/acme/%s/pull/%d" % (main.name, number)
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": kind, "worktree": str(wt), "branch": name, "repo":
                                              str(main / ".git"), "request": "Change %s" % name,
                                              "stages": {"pr": {"status": "done", "url": url}}}))
    pr_cache(d, url, number, pr_state, head)
    return d, main, wt, url


def pr_cache(d, url, number, pr_state, head):
    (d / ".pr.json").write_text(json.dumps({
        "at": time.time(), "target": url, "pr_at": None, "error": None,
        "pr": {"url": url, "number": number, "title": "Change", "state": pr_state.upper(), "isDraft": False,
               "headRefOid": head},
        "details": {"url": url, "number": number, "title": "Change", "state": pr_state, "head_sha": head}}))


def answer(number, **over):
    """The readiness query's repository for PR `number`: ready to merge unless `over` says otherwise."""
    pr = {"number": number, "url": "https://github.com/acme/app/pull/%d" % number, "title": "Change %d" % number,
          "state": "OPEN", "isDraft": False, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN",
          "reviewDecision": "APPROVED", "headRefOid": "abc%d" % number, "baseRefName": "main",
          "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS"}}}]}}
    repo_ = {"nameWithOwner": "acme/app", "viewerPermission": "WRITE", "squashMergeAllowed": True,
             "mergeCommitAllowed": True, "rebaseMergeAllowed": False, "viewerDefaultMergeMethod": "SQUASH"}
    for k, v in over.items():
        (repo_ if k in repo_ else pr)[k] = v
    return dict(repo_, pullRequest=pr)


def gh_calls():
    try:
        return [json.loads(l) for l in (GH_DIR / "calls.log").read_text().splitlines()]
    except OSError:
        return []


def stack_calls():
    try:
        return [json.loads(l) for l in (STACK / "calls.log").read_text().splitlines()]
    except OSError:
        return []


def branch_exists(main, name):
    return git("rev-parse", "--verify", "-q", "refs/heads/%s" % name, cwd=main, check_=False) != ""


# ------------------------------------------------------------------------------------------------ readiness

def readiness_test():
    print("== whether a PR can be merged now, and what is missing in one line")
    ok = flowmerge.check(answer(1))
    check(ok["ready"] and ok["why"] is None and ok["method"] == "squash" and ok["methods"] == ["squash", "merge"],
          "approved, green, clean and yours: ready, by the repository's own default method (%r)" % ok)
    cases = [
        ({"reviewDecision": "REVIEW_REQUIRED"}, "It is waiting for an approval"),
        ({"reviewDecision": None}, "It is waiting for an approval"),
        ({"reviewDecision": "CHANGES_REQUESTED"}, "A reviewer asked for changes"),
        ({"commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "FAILURE"}}}]}}, "Its checks are failing"),
        ({"commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "PENDING"}}}]}},
         "Its checks are still running"),
        ({"mergeable": "CONFLICTING", "mergeStateStatus": "DIRTY"}, "It has conflicts with main"),
        ({"isDraft": True, "mergeStateStatus": "DRAFT"}, "It is still a draft"),
        ({"mergeStateStatus": "BEHIND"}, "It is behind main; update its branch first"),
        ({"mergeStateStatus": "BLOCKED"}, "A branch rule still blocks it"),
        ({"mergeable": "UNKNOWN", "mergeStateStatus": "UNKNOWN"},
         "GitHub is still working out whether it can merge; try again in a moment"),
        ({"viewerPermission": "READ"}, "You can't merge in acme/app"),
        ({"viewerPermission": "TRIAGE", "mergeStateStatus": "BLOCKED"}, "You can't merge in acme/app"),
    ]
    for over, why in cases:
        got = flowmerge.check(answer(1, **over))
        check(not got["ready"] and got["why"] == why, "%r: %r (%r)" % (over, why, got["why"]))
    # Merging as an admin would bypass the branch rules: an admin's BLOCKED PR is still not ready.
    got = flowmerge.check(answer(1, viewerPermission="ADMIN", mergeStateStatus="BLOCKED"))
    check(not got["ready"] and got["why"] == "A branch rule still blocks it",
          "an admin is still held by the branch rules (never an admin merge)")
    got = flowmerge.check(answer(1, viewerDefaultMergeMethod="REBASE", rebaseMergeAllowed=False))
    check(got["method"] == "squash", "a default the repository no longer allows falls back to one it does")
    got = flowmerge.check(answer(1, squashMergeAllowed=False, viewerDefaultMergeMethod="SQUASH"))
    check(got["method"] == "merge" and got["methods"] == ["merge"], "only the methods the repository allows")

    print("== a card across repositories: the others first, then its own; the first one missing something is named")
    looks = {"https://github.com/acme/app/pull/1": answer(1), "https://github.com/acme/app/pull/2":
             answer(2, reviewDecision="REVIEW_REQUIRED")}
    prs = [{"name": "web", "primary": True, "url": "https://github.com/acme/app/pull/1"},
           {"name": "api", "primary": False, "url": "https://github.com/acme/app/pull/2"}]
    r = flowmerge.readiness(prs, looks.get)
    check(not r["ready"] and r["why"] == "acme/app#2: it is waiting for an approval"
          and [p["number"] for p in r["prs"]] == [2, 1], "not ready, naming the PR (%r)" % r["why"])
    looks["https://github.com/acme/app/pull/2"] = answer(2)
    r = flowmerge.readiness(prs, looks.get)
    check(r["ready"] and r["can_merge"] and r["method"] == "squash", "both ready: ready")
    looks["https://github.com/acme/app/pull/2"] = answer(2, viewerPermission="READ")
    check(flowmerge.readiness(prs, looks.get)["can_merge"] is False, "can_merge says the person can't merge one")
    looks["https://github.com/acme/app/pull/2"] = answer(2, state="MERGED")
    r = flowmerge.readiness(prs, looks.get)
    check(r["ready"] and [p["number"] for p in r["prs"]] == [1], "a PR merged already is left out")


# ------------------------------------------------------------------------------------------------ merge

def merge_test():
    print("== flow merge: the person's own gh, at the head that was checked, then the cleanup")
    d, main, wt, url = card("MRG-1", 11, pr_state="open")
    (GH_DIR / "pr-11.json").write_text(json.dumps(answer(11, url=url, headRefOid="h11")))
    (STACK / "holder-2").write_text(str(wt))
    r = flow("merge", "MRG-1", "--check", "--json")
    check(r.returncode == 0 and json.loads(r.stdout)["ready"], "--check says it can merge (%s)" % r.stderr[-300:])
    r = flow("merge", "MRG-1", "--json")
    check(r.returncode == 1 and "--yes" in r.stderr and not [c for c in gh_calls() if c[:2] == ["pr", "merge"]],
          "without --yes (and no terminal to ask in) nothing is merged")
    r = flow("merge", "MRG-1", "--yes", "--json")
    lines = [json.loads(l) for l in r.stdout.splitlines() if l.strip().startswith("{")]
    merges = [c for c in gh_calls() if c[:2] == ["pr", "merge"]]
    check(r.returncode == 0 and merges == [["pr", "merge", url, "--squash", "--match-head-commit", "h11"]],
          "one merge, squash (the repository's default), pinned to the head checked, never --admin (%r %s)"
          % (merges, r.stderr[-400:]))
    check(not any("--admin" in c or "--auto" in c for c in gh_calls()), "never --admin or --auto")
    check([l["event"] for l in lines if l.get("event") in ("merging", "merged", "done")] ==
          ["merging", "merged", "done"] and [(l.get("step"), (l.get("count") or {}).get("unit"), l.get("state"))
                                             for l in lines if l.get("event") == "progress"]
          == [(1, None, "running"), (2, None, "running"), (2, "containers", "running"), (3, None, "running"),
              (4, None, "running"), (4, None, "done")],
          "the stream: merging, merged, the cleanup's four steps (the stack's own counted inside its step), then "
          "done (%r)" % [(l.get("event"), l.get("step")) for l in lines])
    prog = [l for l in lines if l.get("event") == "progress"]
    check(all(l.get("command") == "done" and l.get("steps") and "eta_s" in l and "took" in l for l in prog),
          "each progress line has the shape every long command's has (lib/flowprogress.py)")
    check(json.loads((d / "progress.json").read_text()).get("state") == "done",
          "and the task's progress.json says the cleanup is done, for the card's header and tile")
    done = lines[-1].get("done") or {}
    check(not wt.exists() and not branch_exists(main, "MRG-1") and done.get("state") == "done"
          and done.get("worktree_removed") and done.get("why") == "merged",
          "then the worktree and its branch are gone (%r)" % done)
    check(done.get("line", "").startswith("Removed the worktree, its branch and its stack and data · ")
          and "freed" in done.get("line", ""), "one line with what was removed and the space freed (%r)" % done.get("line"))
    check(json.loads((d / ".pr.json").read_text())["details"]["state"] == "merged", "the card shows merged at once")
    rel = [c for c in stack_calls() if c["args"][:1] == ["teardown"]]
    check(rel and rel[0]["args"] == ["teardown", "--holder", str(wt), "--json"] and rel[0]["cwd"] == str(main),
          "the app's slot is given back by its holder, from the main checkout (%r)" % rel)
    check(done.get("browser") == [{"stack": "app", "slot": 2, "cleared": None}],
          "the browser pane's profile for that slot is left for the app to clear")
    check((d / flowdone.SNAPSHOT).is_file() and json.loads((d / flowdone.SNAPSHOT).read_text()).get("task"),
          "the status it had is kept for the card once the worktree is gone")
    check(main.is_dir() and (main / ".git").is_dir(), "the main checkout is untouched")

    print("== the service shows the card from what was kept")
    s = API.status("MRG-1")
    check(s.get("worktree_gone") and (s.get("done") or {}).get("state") == "done"
          and (s.get("pr") or {}).get("state") == "merged", "status is the kept one, with its cleanup (%r)"
          % {k: s.get(k) for k in ("worktree_gone", "done")})
    item = next((t for t in API.tasks() if t["name"] == "MRG-1"), {})
    check((item.get("done") or {}).get("state") == "done" and not item.get("error"),
          "the board's card carries it, with no error about the worktree (%r)" % item.get("error"))
    API.done_browser("MRG-1", {"stack": "app", "slot": 2})
    check(flowdone.view(d)["browser"] == [], "once the app cleared the profile, it is not asked again")

    print("== the first failure stops a card across repositories")
    (GH_DIR / "pr-21.json").write_text(json.dumps(answer(21)))
    (GH_DIR / "pr-22.json").write_text(json.dumps(answer(22)))
    (GH_DIR / "merge-fail-22").write_text("GraphQL: Pull request is not mergeable (mergePullRequest)")
    (GH_DIR / "calls.log").unlink()
    prs = [{"name": "web", "primary": True, "url": "https://github.com/acme/app/pull/21"},
           {"name": "api", "primary": False, "url": "https://github.com/acme/app/pull/22"}]
    out = flowmerge.merge(prs)
    merges = [c[2] for c in gh_calls() if c[:2] == ["pr", "merge"]]
    check(out["merged"] == [] and out["failed"]["url"].endswith("/22") and "not mergeable" in out["failed"]["error"]
          and merges == ["https://github.com/acme/app/pull/22"],
          "the other repository's PR goes first; when it fails, the card's own is not merged (%r)" % out)


# ------------------------------------------------------------------------------------------------ cleanup

def cleanup_test():
    print("== work not committed or not pushed keeps the worktree, and says why; the rest still goes")
    d, main, wt, url = card("KEEP-1", 31, pr_state="open", push=True)
    (wt / "calc.js").write_text("c\n")
    git("commit", "-qam", "not pushed", cwd=wt)
    (wt / "notes.txt").write_text("draft\n")
    (d / "logs").mkdir()
    (d / "logs" / "run.log").write_text("x" * 5000)
    (d / "browser-output").mkdir()
    (d / "browser-output" / "page.png").write_bytes(b"x" * 100)
    (d / "test-videos").mkdir()
    (d / "test-videos" / "T1.webm").write_bytes(b"raw" * 100)
    (d / "test-videos" / "T1.jpg").write_bytes(b"still")
    (d / "test-videos" / "T2.webm").write_bytes(b"no still")
    (d / "test-videos" / "trace-T1.zip").write_bytes(b"trace")
    (d / "test-shots").mkdir()
    (d / "test-shots" / "T1.png").write_bytes(b"shot")
    (d / "walkthrough.json").write_text("{}")
    (d / "conversations").mkdir()
    (d / "conversations" / "plan-1.jsonl").write_text("{}\n")
    (d / "given").mkdir(mode=0o700)
    (d / "given" / "T2").write_text("sk_test_given_42\n")
    (d / "unblocked.json").write_text(json.dumps({"T2": {"kind": "login", "at": "x", "file": str(d / "given" / "T2")},
                                                  "T3": {"kind": "stand-in", "at": "x"}}))
    r = flow("done", "KEEP-1", "--json")
    done = json.loads(r.stdout.splitlines()[-1]).get("done") or {} if r.stdout.strip() else {}
    check(r.returncode == 0 and wt.is_dir() and branch_exists(main, "KEEP-1")
          and done.get("kept") == "Kept the worktree: 1 file not committed and 1 commit not pushed"
          and done.get("can_force") and not done.get("worktree_removed"),
          "the worktree and its branch stay, with why in one line (%r %s)" % (done.get("kept"), r.stderr[-300:]))
    check(done.get("why") == "marked", "marked done by the person (its PR is still open)")
    check(not (d / "logs").exists() and not (d / "browser-output").exists()
          and not (d / "test-videos" / "T1.webm").exists() and not (d / "test-videos" / "trace-T1.zip").exists(),
          "logs, the browser's output, a trace and a video with a still are removed")
    check(not (d / "given").exists() and json.loads((d / "unblocked.json").read_text()) == {"T3": {"kind": "stand-in", "at": "x"}},
          "the keys the person gave a test pass go, with their entries; a stand-in they allowed stays")
    check((d / "test-videos" / "T1.jpg").is_file() and (d / "test-videos" / "T2.webm").is_file()
          and (d / "test-shots" / "T1.png").is_file() and (d / "walkthrough.json").is_file()
          and (d / "conversations" / "plan-1.jsonl").is_file() and (d / "state.json").is_file(),
          "the record stays: the still, a video with no still, screenshots, the walkthrough, the chat")
    check(done.get("line", "").startswith("Removed test files"), "the line says what went (%r)" % done.get("line"))
    r = flow("done", "KEEP-1", "--force", "--json")
    done = json.loads(r.stdout.splitlines()[-1]).get("done") or {} if r.stdout.strip() else {}
    check(r.returncode == 0 and not wt.exists() and not branch_exists(main, "KEEP-1") and done.get("kept") is None
          and done.get("worktree_removed"), "Delete anyway (--force) removes them (%s)" % r.stderr[-300:])

    print("== a worktree Flow didn't make is never removed")
    main = repo("OWN")[0]
    mine = TMP / "elsewhere" / "OWN-1"
    mine.parent.mkdir()
    d, main, wt, url = card("OWN-1", 41, where=mine, main=main)
    r = flow("done", "OWN-1", "--force", "--json")
    done = json.loads(r.stdout.splitlines()[-1]).get("done") or {} if r.stdout.strip() else {}
    check(r.returncode == 0 and wt.is_dir() and branch_exists(main, "OWN-1")
          and done.get("kept") == "Kept the worktree: Flow didn't make it, so it stays" and not done.get("can_force"),
          "it stays, even with --force, and the card says why (%r)" % done.get("kept"))
    check("prune" not in json.dumps(gh_calls() + stack_calls()), "nothing is ever pruned")

    print("== idempotent, and a run that stopped halfway picks up where it was")
    d, main, wt, url = card("RES-1", 51)
    (STACK / "holder-3").write_text(str(wt))
    (d / flowdone.FILE).write_text(json.dumps({"why": "merged", "started": "2026-12-13T01:00:00", "pid": 999999,
                                               "steps": ["record", "app"], "repos": [], "app": []}))
    check(flowdone.view(d)["state"] == "failed", "a run whose process is gone reads as stopped, not running")
    before = len([c for c in stack_calls() if c["args"][:1] == ["teardown"]])
    r = flow("done", "RES-1", "--json")
    after = len([c for c in stack_calls() if c["args"][:1] == ["teardown"]])
    check(r.returncode == 0 and after == before and not wt.exists() and flowdone.view(d)["state"] == "done",
          "the steps it finished are not run again; the rest are (%s)" % r.stderr[-300:])
    steps = [json.loads(l)["step"] for l in r.stdout.splitlines() if '"progress"' in l and '"running"' in l]
    check(steps == [3, 4], "only the steps left are shown (%r)" % steps)
    r2 = flow("done", "RES-1", "--json")
    check(r2.returncode == 0 and '"progress"' not in r2.stdout and json.loads(r2.stdout.splitlines()[-1])["done"]["state"]
          == "done", "running it again changes nothing")


def reopen_test():
    print("== Reopen: out of Done; the worktree comes back when work starts")
    d, main, wt, url = card("REO-1", 61, pr_state="closed")
    head = git("rev-parse", "HEAD", cwd=wt)
    check(flowdone.auto_due(d, json.loads((d / "state.json").read_text())) is None and not API.done_later("REO-1")
          and wt.is_dir(), "a PR closed without merging ends nothing by itself: the person marks it done")
    r = flow("done", "REO-1", "--json")
    check(r.returncode == 0 and not wt.exists(), "cleaned up (%s)" % r.stderr[-300:])
    r = flow("reopen", "REO-1", "--later", "--json")
    out = json.loads(r.stdout) if r.returncode == 0 else {}
    check(out.get("reopened") and out.get("restore") == [str(wt)] and not wt.exists() and flowdone.view(d) is None,
          "reopened, and its worktree waits until work starts (%r %s)" % (out, r.stderr[-200:]))
    check(flowdone.auto_due(d, json.loads((d / "state.json").read_text())) is None,
          "the service does not clean it up again for the same close")
    check(API.status("REO-1").get("done") is None and API.status("REO-1").get("worktree_gone"),
          "the card shows from what was kept, out of Done")
    API.restore_if_reopened("REO-1")
    check(wt.is_dir() and git("rev-parse", "HEAD", cwd=wt) == head and git("symbolic-ref", "--short", "HEAD", cwd=wt)
          == "REO-1", "work starting brings it back on its branch at its commit")

    print("== a merged card stays done")
    d, main, wt, url = card("REO-2", 62, pr_state="merged")
    flow("done", "REO-2", "--json")
    r = flow("reopen", "REO-2", "--json")
    check(r.returncode == 1 and "merged" in r.stderr and flowdone.view(d) is not None,
          "reopening it is refused, saying why (%s)" % r.stderr.strip()[-200:])


def auto_test():
    print("== merged on GitHub by anyone: the service cleans up after the card by itself")
    d, main, wt, url = card("AUTO-1", 71, pr_state="merged")
    check(API.done_later("AUTO-1"), "it starts the cleanup")
    deadline = time.time() + 120
    while time.time() < deadline and (flowdone.view(d) or {}).get("state") != "done":
        time.sleep(0.3)
    check((flowdone.view(d) or {}).get("state") == "done" and not wt.exists(), "and it finishes")
    check(not API.done_later("AUTO-1"), "once")
    d, main, wt, url = card("AUTO-2", 72, pr_state="open")
    check(not API.done_later("AUTO-2") and flowdone.view(d) is None, "an open PR's card is left alone")


def working(d, wants, code):
    """A command of the card's at work, as flow's hold their resources (lib/flowres.py), until it is stopped."""
    p = subprocess.Popen([sys.executable, "-c", "import json, sys, time\nsys.path.insert(0, %r)\nimport flowres\n"
                          "try:\n    with flowres.phase(sys.argv[1], json.loads(sys.argv[2]), {'code': sys.argv[3]}):\n"
                          "        print('on', flush=True)\n        time.sleep(300)\nexcept KeyboardInterrupt:\n"
                          "    sys.exit(130)\n" % str(ROOT / "lib"), str(d), json.dumps(wants), code],
                         stdout=subprocess.PIPE, text=True, start_new_session=True)
    p.stdout.readline()
    threading.Thread(target=p.wait, daemon=True).start()
    return p


def events_of(r):
    return [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]


def working_card_test():
    print("== merging from the app: refused by GitHub, the card's work goes on; merged, it stops, then the cleanup")
    d, main, wt, url = card("WRK-1", 91, pr_state="open")
    (GH_DIR / "pr-91.json").write_text(json.dumps(answer(91, url=url, headRefOid="h91")))
    (GH_DIR / "merge-fail-91").write_text("GraphQL: Pull request is not mergeable (mergePullRequest)")
    test = working(d, {"app": "restart"}, "running.test")
    r = flow("merge", "WRK-1", "--yes", "--json")
    check(r.returncode == 1 and test.poll() is None and wt.is_dir() and flowdone.view(d) is None,
          "a merge GitHub refuses stops nothing (%s)" % r.stderr.strip()[-200:])
    (GH_DIR / "merge-fail-91").unlink()
    r = flow("merge", "WRK-1", "--yes", "--json")
    said = [(l.get("event"), l.get("label")) for l in events_of(r) if l.get("event") in ("merged", "stopping", "done")]
    check(r.returncode == 0 and said == [("merged", None), ("stopping", "Stopping the test pass"), ("done", None)],
          "merged first, then it stops the test pass and says so (%r %s)" % (said, r.stderr[-300:]))
    check(test.poll() is not None and not wt.exists(), "and the worktree goes once that has stopped")

    print("== a delete that is refused stops nothing; one that goes through stops the work first")
    d, main, wt, url = card("WRK-2", 92, pr_state="open")
    (wt / "notes.txt").write_text("draft\n")
    chat = working(d, {"conversation:c1": "turn"}, "running.chat")
    r = flow("delete", "WRK-2", "--yes", "--json")
    check(r.returncode == 1 and chat.poll() is None and wt.is_dir(), "work not committed: refused, and the chat goes on")
    r = flow("delete", "WRK-2", "--yes", "--force", "--json")
    check(r.returncode == 0 and chat.poll() is not None and not d.exists() and not wt.exists(),
          "deleted anyway: the chat stopped, then it went (%s)" % r.stderr[-300:])

    print("== what the stopped work left uncommitted keeps the worktree")
    d, main, wt, url = card("WRK-3", 93, pr_state="merged")
    build = working(d, {"code": "write"}, "running.run")
    (wt / "calc.js").write_text("half done\n")
    check(API.done_later("WRK-3"), "merged while the build runs: the service cleans up by itself")
    deadline = time.time() + 60
    while time.time() < deadline and (flowdone.view(d) or {}).get("state") != "done":
        time.sleep(0.2)
    view = flowdone.view(d) or {}
    check(build.poll() is not None and wt.is_dir() and view.get("kept") == "Kept the worktree: 1 file not committed",
          "the build stopped, and its worktree stays with why (%r)" % view)

    print("== work that will not exit blocks the cleanup, is said on the card, and is tried again once it is gone")
    d, main, wt, url = card("WRK-4", 94, pr_state="merged")
    state = json.loads((d / "state.json").read_text())
    build = working(d, {"code": "write"}, "running.run")
    signals, flowres._signal = flowres._signal, lambda *a, **kw: None  # nothing reaches it, as one stuck in the system
    steps = []
    try:
        flowdone.Cleanup(d, FLOW, lambda *a: [str(BIN / "flow-stack")] + list(a), put=steps.append).run(
            ended=lambda *a: flowdone.card_ended(*a, grace=(0.3, 0.3, 0.3)))
        failed = None
    except flowdone.DoneError as e:
        failed = str(e)
    finally:
        flowres._signal = signals
    view = flowdone.view(d)
    check(failed == view.get("error") == "Flow couldn't stop the build, so nothing was removed. Try again in a moment."
          and view["state"] == "failed" and wt.is_dir() and [s.get("event") for s in steps] == ["stopping"],
          "the card says so, and nothing was removed under it (%r, %r)" % (failed, steps))
    check(flowdone.auto_due(d, state) is None, "while it lives, nothing is tried again")
    build.kill()
    build.wait()
    check(flowdone.auto_due(d, state) == "merged" and API.done_later("WRK-4"), "once it is gone, the cleanup goes on by itself")
    deadline = time.time() + 60
    while time.time() < deadline and (flowdone.view(d) or {}).get("state") != "done":
        time.sleep(0.2)
    check(not wt.exists(), "to its end")

    print("== two at once (the service saw the merge as the person clicked): the second joins the first")
    d, main, wt, url = card("WRK-5", 95, pr_state="merged")
    test = working(d, {"app": "restart"}, "running.test")
    both = [subprocess.Popen(FLOW + ["done", "WRK-5", "--json"], cwd=str(WORK), stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True) for _ in range(2)]
    outs = [p.communicate(timeout=120) for p in both]
    ends = [json.loads(o.splitlines()[-1]) for o, _ in outs if o.strip()]
    check([p.returncode for p in both] == [0, 0] and [e.get("event") for e in ends] == ["done", "done"]
          and test.poll() is not None and not wt.exists(), "both end well, and it was cleaned up once (%r)"
          % [e[-200:] for _, e in outs])

    print("== a card across repositories ends by itself only when every PR is merged and no work is left without one")
    d, main, wt, url = card("WRK-6", 96, pr_state="merged")
    state = json.loads((d / "state.json").read_text())
    prs = lambda *rows: [dict({"name": "shop", "worktree": str(wt)}, url=url, state="merged")] + list(rows)  # noqa: E731
    other = repo("WRK-6-api")[0]
    git("remote", "set-head", "origin", "main", cwd=other)
    row = {"name": "api", "worktree": str(other), "url": "https://github.com/acme/api/pull/3"}
    card_prs, rows = flowdone.card_prs, []
    flowdone.card_prs = lambda *a: prs(*rows)
    try:
        due = lambda *r: (rows.clear(), rows.extend(r), flowdone.auto_due(d, state))[-1]  # noqa: E731
        check(due(dict(row, state="merged")) == "merged", "both merged: it does")
        check(due(dict(row, state="closed")) is None, "one merged, the other closed without merging: the person marks it done")
        check(due(dict(row, state="open")) is None, "one still open: it goes on")
        check(due(dict(row, url=None)) == "merged", "one linked only to be read, with no PR and no work: it does")
        (other / "calc.js").write_text("not in any PR\n")
        check(due(dict(row, url=None)) is None, "one with work and no PR yet: the person marks it done")
    finally:
        flowdone.card_prs = card_prs


def planning(name):
    """A build card still planning: a worktree Flow made on a new branch with nothing on it yet, and no PR."""
    main = repo(name)[0]
    wt = main.parent / ("%s-worktrees" % main.name) / name
    git("worktree", "add", "-q", "-b", name, str(wt), cwd=main)
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(wt), "branch": name,
                                              "repo": str(main / ".git"), "ticket": "ABC-1", "phase": "planning",
                                              "stages": {}}))
    (d / "conversations").mkdir()
    (d / "conversations" / "plan-1.jsonl").write_text("{}\n")
    (d / "chats.json").write_text("[]\n")
    return d, main, wt


def deleted_line(r):
    lines = [json.loads(l) for l in r.stdout.splitlines() if l.strip().startswith("{")]
    return next((l.get("deleted") for l in lines if l.get("event") == "deleted"), None), lines


def delete_test():
    print("== Delete a card in Planning: its stack, worktree, branch and folder go; nothing on GitHub")
    d, main, wt = planning("DEL-1")
    (STACK / "holder-4").write_text(str(wt))
    r = flow("delete", "DEL-1", "--check", "--json")
    check_ = json.loads(r.stdout) if r.returncode == 0 else {}
    check(check_.get("pending") is None and [x["made"] for x in check_.get("repos") or []] == [True]
          and check_.get("prs") == [] and check_.get("kept") == [],
          "--check: a worktree Flow made, nothing that would be lost, no PR (%r %s)" % (check_, r.stderr[-200:]))
    check(d.is_dir() and wt.is_dir(), "and --check removes nothing")
    r = flow("delete", "DEL-1", "--json")
    check(r.returncode == 1 and "--yes" in r.stderr and d.is_dir(), "without --yes (and no terminal) nothing is deleted")
    calls = len(gh_calls())
    r = flow("delete", "DEL-1", "--yes", "--json")
    out, lines = deleted_line(r)
    check(r.returncode == 0 and out and out.get("deleted") == "DEL-1", "it is deleted (%s)" % r.stderr[-300:])
    check(not d.exists() and not wt.exists() and not branch_exists(main, "DEL-1") and main.is_dir(),
          "its task folder (chats and transcripts with it), worktree and local branch are gone; the checkout stays")
    rel = [c for c in stack_calls() if c["args"][:1] == ["teardown"] and c["args"][2] == str(wt)]
    check(rel and out.get("browser") == [{"stack": "app", "slot": 4}],
          "its app's slot is given back, and the browser profile is left for the app to clear (%r)" % out)
    steps = [l.get("step") for l in lines if l.get("event") == "progress" and l.get("state") == "running"]
    check(sorted(set(steps)) == [1, 2, 3] and steps == sorted(steps)
          and all(l.get("command") == "delete" for l in lines if l.get("event") == "progress"),
          "the stream says each step as it goes")
    check(len(gh_calls()) == calls, "GitHub is never asked anything")

    print("== The slot the card's look at the old app holds goes too, even once its checkout is gone")
    d, main, wt = planning("DELOLD-1")
    checkout = d / "base-checkout" / "abc123def456" / "0a1b2c3d" / "DELOLD-1"
    (STACK / "holder-9").write_text(str(checkout))
    (STACK / "holder-8").write_text(str(TMP / "elsewhere-cards" / "base-checkout" / "abc123def456" / "0a1b2c3d" / "x"))
    r = flow("delete", "DELOLD-1", "--yes", "--json")
    out, _ = deleted_line(r)
    held = [c["args"][2] for c in stack_calls() if c["args"][:1] == ["teardown"]]
    check(r.returncode == 0 and str(checkout) in held and not (STACK / "holder-9").exists()
          and out.get("browser") == [{"stack": "app", "slot": 9}],
          "its base checkout's slot is given back by its holder (%r %s)" % (out, r.stderr[-300:]))
    check((STACK / "holder-8").exists() and not [h for h in held if "elsewhere-cards" in h],
          "another card's base checkout keeps its slot")
    (STACK / "holder-8").unlink()

    print("== Work not pushed: refused without --force, and nothing is touched")
    d, main, wt, url = card("DEL-2", 81, pr_state="open", push=True)
    (wt / "calc.js").write_text("c\n")
    git("commit", "-qam", "not pushed", cwd=wt)
    (STACK / "holder-5").write_text(str(wt))
    r = flow("delete", "DEL-2", "--check", "--json")
    pending = (json.loads(r.stdout) if r.returncode == 0 else {}).get("pending")
    check(pending == "1 commit not pushed", "--check names what would be lost (%r)" % pending)
    check(json.loads(r.stdout).get("prs") == [url], "and the PR that stays open on GitHub")
    teardowns = len(stack_calls())
    r = flow("delete", "DEL-2", "--yes", "--json")
    _, lines = deleted_line(r)
    check(r.returncode == 1 and "not pushed" in r.stderr and [l for l in lines if l.get("event") == "unpushed"]
          and d.is_dir() and wt.is_dir() and len(stack_calls()) == teardowns,
          "refused, saying why, before anything is removed (%s)" % r.stderr[-200:])
    r = flow("delete", "DEL-2", "--yes", "--force", "--json")
    check(r.returncode == 0 and not d.exists() and not wt.exists() and not branch_exists(main, "DEL-2"),
          "--force (Delete anyway) deletes it (%s)" % r.stderr[-300:])
    remote = TMP / "remotes" / "DEL-2.git"
    check(git("rev-parse", "--verify", "-q", "refs/heads/DEL-2", cwd=remote, check_=False) != "",
          "its branch on the remote is left as it was")

    print("== A worktree Flow didn't make stays; the card still goes")
    main = repo("DELOWN")[0]
    mine = TMP / "elsewhere" / "DELOWN-1"
    d, main, wt, url = card("DELOWN-1", 82, pr_state="open", where=mine, main=main)
    (wt / "notes.txt").write_text("mine\n")
    r = flow("delete", "DELOWN-1", "--check", "--json")
    check(json.loads(r.stdout).get("pending") is None and json.loads(r.stdout).get("kept") == [str(wt)],
          "nothing of it counts as lost, and --check says it stays")
    r = flow("delete", "DELOWN-1", "--yes", "--json")
    out, _ = deleted_line(r)
    check(r.returncode == 0 and not d.exists() and wt.is_dir() and (wt / "notes.txt").is_file()
          and branch_exists(main, "DELOWN-1") and len(out.get("kept") or []) == 1,
          "it stays as it is, and the answer says so (%r %s)" % (out, r.stderr[-200:]))

    print("== A review: its rounds go with it, its record leaves the store, and the inbox shows the PR waiting again")
    d, main, wt, url = card("review-DEL-3", 83, pr_state="open", kind="review")
    state = json.loads((d / "state.json").read_text())
    state["review"] = {"pr": {"url": url, "number": 83}}
    (d / "state.json").write_text(json.dumps(state))
    later = WORK / "review-DEL-3-since-abc123"
    later.mkdir()
    (later / "state.json").write_text(json.dumps(dict(state, created="later")))
    store = CONFIG / "repos" / "DEL-3" / "record"
    (store / "cards").mkdir(parents=True)
    (store / "media" / "review-DEL-3").mkdir(parents=True)
    (store / "cards" / "review-DEL-3.json").write_text(json.dumps({"card": "review-DEL-3", "record": {}}))
    (store / "cards" / "other.json").write_text(json.dumps({"card": "other", "record": {}}))
    check(API.review_cards().get(url.lower()) in ("review-DEL-3", "review-DEL-3-since-abc123"), "the inbox sees its card")
    key = "acme/%s#83" % main.name
    API._inbox_starts[key] = {"running": False, "error": None, "at": time.time()}
    got = API.delete_check("review-DEL-3")
    check(got.get("also") == ["review-DEL-3-since-abc123"] and got.get("running") == [] and got.get("kind") == "review",
          "GET …/delete names the other rounds that go with it, and nothing running (%r)" % got)
    # Not this test's child, so it is gone once stopped (a child would linger unreaped and still answer kill 0).
    pid = int(subprocess.run(["sh", "-c", "sleep 60 >/dev/null 2>&1 & echo $!"], capture_output=True,
                             text=True).stdout.strip())
    (d / ".lock").write_text("%d review" % pid)
    check(API.delete_check("review-DEL-3").get("running") == ["review"], "and what is running on it")
    apps = API.apps
    asked = []
    API.apps = lambda: asked.append(1) or apps()
    code, lines = API.route("POST", "/api/tasks/review-DEL-3/delete", {}, {})
    API.apps = apps
    check(not asked, "its app never started, so stopping it asks nothing of the stack")
    lines = list(lines)
    try:
        os.kill(pid, 0)
        stopped = False
    except OSError:
        stopped = True
    check(code == 200 and stopped and lines[-1].get("event") == "exit" and lines[-1].get("code") == 0
          and [l for l in lines if l.get("event") == "deleted"],
          "POST …/delete stops what runs on it first, then deletes it (%r)" % lines[-1:])
    check(not d.exists() and not later.exists() and not wt.exists(), "its folder, its rounds and its worktree are gone")
    check(not (store / "cards" / "review-DEL-3.json").exists() and not (store / "media" / "review-DEL-3").exists()
          and (store / "cards" / "other.json").is_file(), "its record leaves the repository's store; others stay")
    check(url.lower() not in API.review_cards() and key not in API._inbox_starts,
          "the inbox no longer has a card for the PR, nor a start in flight: it shows as waiting again")
    try:
        API.route("GET", "/api/tasks/review-DEL-3/delete", {}, None)
        check(False, "a deleted card is not found")
    except flowapi.ApiError as e:
        check(e.code == 404, "a deleted card is not found (%s)" % e.code)

    print("== A card that holds no slot deletes without Docker; one that holds a slot says to start Docker")
    d, main, wt = planning("NOSLOT-1")
    profile = CONFIG / "repos" / "NOSLOT-1" / "stack"
    profile.mkdir(parents=True)
    (profile / "stack.json").write_text(json.dumps({"web_port_base": 8300, "db_port_base": 5600, "database": {
        "user": "app", "name": "app", "password": "p"}, "images": {"web": {"image": "app:latest"}}}))
    (profile / "compose.yml").write_text("services: {}\n")
    (profile.parent / "repo.json").write_text("{}\n")
    nodocker = TMP / "nodocker"
    nodocker.mkdir()
    (nodocker / "docker").write_text("#!/bin/sh\necho \"$@\" >> %s/calls.log\nexit 1\n" % nodocker)
    os.chmod(str(nodocker / "docker"), 0o755)
    env = dict(os.environ, PATH="%s:%s" % (nodocker, os.environ["PATH"]))
    env.pop("FLOW_STACK_BIN")  # the real `flow stack teardown`, with Docker standing in as one that is not running
    r = subprocess.run(FLOW + ["delete", "NOSLOT-1", "--yes", "--json"], cwd=str(WORK), env=env, capture_output=True,
                       text=True, timeout=300)
    check(r.returncode == 0 and not d.exists() and not wt.exists() and not (nodocker / "calls.log").exists(),
          "a Planning card is deleted and Docker is never called (%s)" % r.stderr[-300:])
    check(list((HOME / ".local" / "state" / "flow" / "stack").glob("*/slots")),
          "the real stack teardown ran, and found no slot to remove")
    d, main, wt = planning("DEL-5")
    (STACK / "holder-6").write_text(str(wt))
    (STACK / "fail").write_text("")
    r = flow("delete", "DEL-5", "--yes", "--json")
    (STACK / "fail").unlink()
    check(r.returncode == 1 and "Start Docker, then delete again." in r.stderr and d.is_dir() and wt.is_dir(),
          "a teardown that fails says to start Docker, and nothing is removed (%s)" % r.stderr.strip()[-300:])
    r = flow("delete", "DEL-5", "--yes", "--json")
    check(r.returncode == 0 and not d.exists(), "deleting again once it can works")

    print("== Asked for while its cleanup runs: it waits for that, saying its step, then deletes")
    d, main, wt = planning("DEL-4")
    import fcntl
    (d / flowdone.FILE).write_text(json.dumps({"started": "now", "pid": os.getpid(), "step": {
        "n": 3, "of": 4, "label": "Removing the worktree", "name": "worktrees"}}))
    lock = open(str(d / flowdone.LOCK), "w")
    fcntl.flock(lock, fcntl.LOCK_EX)
    # The cleanup ends once the delete has said it waits for it, however long it took to start.
    p = subprocess.Popen(FLOW + ["delete", "DEL-4", "--yes", "--json"], cwd=str(WORK), stdout=subprocess.PIPE,
                         stderr=subprocess.STDOUT, text=True)
    stuck = threading.Timer(120, p.kill)
    stuck.start()
    first = p.stdout.readline()
    was_there = d.is_dir() and wt.is_dir()
    lock.close()
    rest = p.stdout.read()
    p.wait()
    stuck.cancel()
    check('"label": "Removing the worktree"' in first and was_there, "it says the cleanup's step and waits (%r)" % first)
    check(p.returncode == 0 and '"event": "deleted"' in rest and not d.exists(),
          "it is deleted once the cleanup is over (%s)" % rest[-300:])


def beside(name, wt, branch, title, kind="build", linked=()):
    """Another card on this machine, with no PR, that works in `wt` and has the worktrees `linked` linked."""
    d = WORK / name
    d.mkdir()
    (d / "state.json").write_text(json.dumps({
        "kind": kind, "worktree": str(wt), "branch": branch, "title": title, "stages": {},
        "linked": [{"name": Path(w).parent.name.replace("-worktrees", ""), "worktree": str(w), "branch": Path(w).name,
                    "base_ref": "origin/main"} for w in linked]}))
    return d


def ended_line(r):
    return (json.loads(r.stdout.splitlines()[-1]).get("done") or {}) if r.stdout.strip() else {}


def given_back(wt):
    return [c for c in stack_calls() if c["args"][:1] == ["teardown"] and c["args"][2] == str(wt)]


def shared_worktree_test():
    says = "another card still uses it: Sort the orders list"
    print("== a worktree another card still uses stays, with its branch and its slot, whatever is asked")
    d, main, wt, url = card("SHR-1", 111)
    beside("SHR-1-orders", wt, "SHR-1", "Sort the orders list")
    (STACK / "holder-11").write_text(str(wt))
    r = flow("done", "SHR-1", "--json")
    done = ended_line(r)
    check(r.returncode == 0 and wt.is_dir() and branch_exists(main, "SHR-1") and done.get("state") == "done"
          and done.get("kept") == "Kept the worktree: " + says and not done.get("worktree_removed"),
          "the cleanup keeps it and says whose it is (%r %s)" % (done.get("kept"), r.stderr[-300:]))
    check(done.get("can_force") is False, "and offers no Delete anyway for it")
    check((STACK / "holder-11").exists() and not given_back(wt), "the slot, which its worktree holds, stays too")
    check(flowdone.auto_due(d, json.loads((d / "state.json").read_text())) is None, "nothing is due while it is used")
    (wt / "notes.txt").write_text("draft\n")
    r = flow("done", "SHR-1", "--force", "--json")
    check(r.returncode == 0 and (wt / "notes.txt").is_file() and branch_exists(main, "SHR-1")
          and ended_line(r).get("kept") == "Kept the worktree: " + says, "--force does not take it from the other card")

    print("== deleting a card leaves what another one uses, and asks nothing about work that is not lost")
    third = beside("SHR-1-totals", wt, "SHR-1", "Show the totals")
    r = flow("delete", "SHR-1-totals", "--check", "--json")
    got = json.loads(r.stdout) if r.returncode == 0 else {}
    check(got.get("pending") is None and [x.get("used_by") for x in got.get("repos") or []] == ["Sort the orders list"],
          "--check says who uses it, and that nothing would be lost (%r)" % got)
    for force in ([], ["--force"]):
        if force:
            third = beside("SHR-1-totals", wt, "SHR-1", "Show the totals")
        r = flow("delete", "SHR-1-totals", "--yes", "--json", *force)
        out, _ = deleted_line(r)
        check(r.returncode == 0 and not third.exists() and (wt / "notes.txt").is_file() and branch_exists(main, "SHR-1")
              and (out or {}).get("kept") == ["%s: %s" % (wt, says)] and not given_back(wt),
              "delete%s: the card goes, the worktree, its branch and slot stay (%r %s)" % (
                  " --force" if force else "", out, r.stderr[-200:]))

    print("== a finished card does not count: the last one that uses it removes it")
    (wt / "notes.txt").unlink()
    r = flow("done", "SHR-1-orders", "--json")
    check(r.returncode == 0 and not wt.exists() and not branch_exists(main, "SHR-1")
          and ended_line(r).get("worktree_removed") and not (STACK / "holder-11").exists(),
          "the last card's end removes the worktree, its branch and its slot (%r %s)" % (ended_line(r), r.stderr[-300:]))
    seen = flowdone.view(d)
    check(seen["kept"] is None and seen["worktree_removed"] and not seen["can_force"],
          "and the first one no longer says it was kept (%r)" % seen)

    print("== a linked repository's worktree counts both ways")
    d, main, wt, url = card("SHL-1", 112)
    side, side_main, side_wt, _ = card("SHL-lib", 113)
    state = json.loads((d / "state.json").read_text())
    state["linked"] = [{"name": "lib", "worktree": str(side_wt), "branch": "SHL-lib", "base_ref": "origin/main"}]
    (d / "state.json").write_text(json.dumps(state))
    r = flow("done", "SHL-lib", "--json")
    check(side_wt.is_dir() and branch_exists(side_main, "SHL-lib")
          and ended_line(r).get("kept") == "Kept the worktree: another card still uses it: Change SHL-1",
          "a card's own worktree stays while another has it linked (%r)" % ended_line(r).get("kept"))
    beside("SHL-2", side_wt, "SHL-lib", "Sort the orders list")
    r = flow("done", "SHL-1", "--json")
    check(not wt.exists() and not branch_exists(main, "SHL-1") and side_wt.is_dir()
          and ended_line(r).get("kept") == "Kept the lib worktree: " + says and not ended_line(r).get("can_force"),
          "one linked stays while it is another card's own; the card's own goes (%r)" % ended_line(r).get("kept"))

    print("== \"Delete anyway\" is about the work the card named, not about one that was another card's then")
    (side_wt / "notes.txt").write_text("draft\n")
    flow("done", "SHL-2", "--json")
    r = flow("done", "SHL-1", "--force", "--json")
    check((side_wt / "notes.txt").is_file() and ended_line(r).get("can_force")
          and ended_line(r).get("kept") == "Kept the lib worktree: 1 file not committed",
          "the other card ended and left work in it: that is said first (%r)" % ended_line(r).get("kept"))

    print("== let go of without ending (unlinked): the finished card's cleanup is due again, by itself")
    d, main, wt, url = card("SHU-1", 114)
    (STACK / "holder-12").write_text(str(wt))
    own_main = repo("SHU-app")[0]
    (TMP / "by-another-path").symlink_to(wt.parent)
    user = beside("SHU-2", own_main, "main", "Sort the orders list", linked=[TMP / "by-another-path" / wt.name])
    flow("done", "SHU-1", "--json")
    check(wt.is_dir() and not API.done_later("SHU-1"), "kept while it is linked, by whatever path")
    state = json.loads((user / "state.json").read_text())
    (user / "state.json").write_text(json.dumps(dict(state, linked=[])))
    check(API.done_later("SHU-1"), "due once it is not")
    deadline = time.time() + 120
    while time.time() < deadline and (wt.exists() or (flowdone.view(d) or {}).get("state") != "done"):
        time.sleep(0.3)
    check(not wt.exists() and not branch_exists(main, "SHU-1") and not (STACK / "holder-12").exists()
          and not API.done_later("SHU-1"), "and what it kept is gone, once (%r)" % flowdone.view(d))

    print("== the card's own other task folders are not another card")
    d, main, wt, url = card("SHS-1", 115)
    beside("address-SHS-1", wt, "SHS-1", "Address the comments", kind="address")
    r = flow("done", "SHS-1", "--json")
    check(r.returncode == 0 and not wt.exists() and not branch_exists(main, "SHS-1"),
          "its worktree goes as before (%r %s)" % (ended_line(r).get("kept"), r.stderr[-200:]))

    print("== two cards that share a worktree and end at the same moment: it is removed, once")
    for n, (one, two) in enumerate([(["done"], ["done"]), (["done"], ["delete", "--yes"]),
                                    (["delete", "--yes"], ["delete", "--yes"])]):
        name = "SHT-%d" % n
        d, main, wt, url = card(name, 120 + n)
        beside(name + "-b", wt, name, "Sort the orders list")
        (STACK / ("holder-%d" % (13 + n))).write_text(str(wt))
        runs = [subprocess.Popen(FLOW + [how[0], card_, "--json"] + how[1:], cwd=str(WORK), stdout=subprocess.PIPE,
                                 stderr=subprocess.PIPE, text=True)
                for how, card_ in ((one, name), (two, name + "-b"))]
        said = [p.communicate(timeout=300)[1][-200:] for p in runs]
        check([p.returncode for p in runs] == [0, 0] and not wt.exists() and not branch_exists(main, name)
              and not (STACK / ("holder-%d" % (13 + n))).exists(),
              "%s and %s together leave nothing behind (%r)" % (one[0], two[0], said))


for suite in (readiness_test, merge_test, cleanup_test, reopen_test, auto_test, working_card_test, delete_test,
              shared_worktree_test):
    suite()

shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
sys.exit(1 if failures else 0)
