#!/usr/bin/python3
"""Tests a repository chat reading a chosen branch (lib/flowbranches.py, app/docs/design.md section 38, "Reading a
branch"): python3 tests/repo_chat_branch_test.py

A chat about a repository reads its checkout as it is, unless the person picks a branch: then Flow reads that branch
from a detached worktree of its own in the chat's folder. The branch is stored per repository on the chat; each turn
reads the branch's newest commit and says which branch it reads; changing the branch moves the worktree, and going
back to the checkout, or deleting the chat, removes it. The person's checkout (its branch, its uncommitted change) and
the repository's other worktrees never change. Runs flow itself and the API's routes with the stand-in agents
(tests/fake_agent.py) and a throwaway HOME, as tests/chats_test.py does. All names are invented.
"""
import json
import os
import subprocess
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402
import chats_test as ct  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowbranches  # noqa: E402
import flowchats as fc  # noqa: E402

check = rt.check
GIT_ID = ["-c", "user.email=tester@example.com", "-c", "user.name=Tester"]


def git(cwd, *a):
    return subprocess.run(["git"] + GIT_ID + list(a), cwd=cwd, capture_output=True, text=True, check=True).stdout.strip()


def worktrees(repo):
    """The repository's worktrees as `git worktree list` has them: {real path: HEAD}."""
    out, path = {}, None
    for line in git(repo, "worktree", "list", "--porcelain").splitlines():
        if line.startswith("worktree "):
            path = os.path.realpath(line[len("worktree "):])
        elif line.startswith("HEAD ") and path:
            out[path] = line[len("HEAD "):]
    return out


def unit_test():
    print("== the branch list: the checkout's own and origin's, the default first, then the newest")
    base = os.path.join(rt.TMP, "branches-unit")
    origin, repo, other = (os.path.join(base, d) for d in ("origin.git", "shop", "colleague"))
    os.makedirs(base)
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", origin], check=True)
    git(base, "clone", "-q", origin, repo)
    git(repo, "commit", "-q", "--allow-empty", "-m", "start", "--date", "2026-01-01T00:00:00")
    git(repo, "push", "-q", "origin", "main")
    git(base, "clone", "-q", origin, other)
    git(other, "checkout", "-qb", "feature/refunds")
    open(os.path.join(other, "refunds.js"), "w").write("refund()\n")
    git(other, "add", ".")
    git(other, "commit", "-qm", "refunds")
    git(other, "push", "-q", "origin", "feature/refunds")
    git(repo, "checkout", "-qb", "spike")
    git(repo, "commit", "-q", "--allow-empty", "-m", "local only")
    git(repo, "checkout", "-q", "main")
    git(repo, "remote", "set-head", "origin", "main")
    got = flowbranches.listing(repo)
    names = [b["name"] for b in got["branches"]]
    by = {b["name"]: b for b in got["branches"]}
    check(got["default_branch"] == "main" and names[0] == "main" and by["main"]["default"]
          and set(names) == {"main", "spike", "feature/refunds"} and got["via"] == "git",
          "the default first, then the rest (%s)" % names)
    check(by["feature/refunds"]["remote"] and not by["feature/refunds"]["local"]
          and by["spike"]["local"] and not by["spike"]["remote"] and by["main"]["local"] and by["main"]["remote"],
          "each says whether it is on this machine, on origin, or both: origin was fetched since it was stale")
    check([b["name"] for b in flowbranches.listing(repo, "REF")["branches"]] == ["feature/refunds"],
          "a query narrows the list")
    ref = flowbranches.resolve(repo, "feature/refunds")
    check(ref and ref[0] == "refs/remotes/origin/feature/refunds", "a branch only on origin is read from origin")
    check(flowbranches.resolve(repo, "spike")[0] == "refs/heads/spike", "a local-only branch is read from here")
    check(flowbranches.resolve(repo, "nope") is None and flowbranches.resolve(repo, "-x") is None,
          "no such branch, or not a branch name: nothing")
    check(flowbranches.ok_name("release/1.2") and not flowbranches.ok_name("a..b") and not flowbranches.ok_name(""),
          "branch names are checked as git checks them")


def engine_test():
    print("== a chat reads a chosen branch from its own worktree; the checkout and other worktrees never change")
    e = rt.Env("chats-branch")
    origin = os.path.join(os.path.dirname(e.repo), "origin.git")
    colleague = os.path.join(os.path.dirname(e.repo), "colleague")
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", origin], check=True)
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/refunds.js", "w").write("// no refunds yet\n")
    e.git("add", ".")
    git(e.repo, "commit", "-qm", "start")
    e.git("remote", "add", "origin", origin)
    e.git("push", "-q", "-u", "origin", "main")
    e.git("remote", "set-head", "origin", "main")
    subprocess.run(["git", "clone", "-q", origin, colleague], check=True, capture_output=True)
    git(colleague, "checkout", "-qb", "feature/refunds")
    open(colleague + "/refunds.js", "w").write("export function refund(order) { return order.total }\n")
    git(colleague, "commit", "-qam", "refunds")
    git(colleague, "push", "-q", "origin", "feature/refunds")
    git(colleague, "checkout", "-qb", "release/1.2", "main")
    open(colleague + "/refunds.js", "w").write("// release 1.2\n")
    git(colleague, "commit", "-qam", "release")
    git(colleague, "push", "-q", "origin", "release/1.2")
    # The person's own state: a feature branch checked out with an uncommitted change, and another worktree.
    e.git("checkout", "-qb", "my-work")
    open(e.repo + "/notes.txt", "w").write("mine, not committed\n")
    side = os.path.join(os.path.dirname(e.repo), "shop-side")
    e.git("worktree", "add", "-q", "--detach", side, "main")
    repo = os.path.realpath(e.repo)
    before = worktrees(repo)
    api = ct.api_for(e)

    def untouched(what):
        now = worktrees(repo)
        check(e.git("rev-parse", "--abbrev-ref", "HEAD") == "my-work"
              and open(e.repo + "/notes.txt").read() == "mine, not committed\n"
              and open(e.repo + "/refunds.js").read() == "// no refunds yet\n"
              and all(now.get(p) == h for p, h in before.items()),
              "%s: the person's checkout (branch, uncommitted change) and the other worktree are as they were" % what)

    r = e.run("repo-chat", "--new", "--repo", e.repo, "--branch", "nope/not-here", expect=1)
    check(r.returncode == 1 and "has no branch nope/not-here" in r.stderr, "a branch that is nowhere is refused")
    r = e.run("repo-chat", "--new", "--branch", "main", expect=1)
    check(r.returncode == 1 and "--branch comes right after" in r.stderr, "--branch belongs to a repository")
    chat = e.json("repo-chat", "--new", "--repo", e.repo, "--branch", "feature/refunds", "--json")
    cid = chat.get("id", "")
    folder = os.path.join(e.work, ".chats", cid)
    check(chat["repos"] == [{"name": "repo", "repo": repo, "github": None, "branch": "feature/refunds",
                                "pr": None}]
          and json.load(open(os.path.join(folder, "chat.json")))["repos"][0]["branch"] == "feature/refunds",
          "the chat keeps the branch on the repository, and shows it")
    check(not any("/.chats/" in p for p in worktrees(repo)), "nothing is checked out before the first turn")

    r = e.run("repo-chat", cid, "--turn", "--message", "How are refunds worked out?")
    lines = ct.ndjson(r.stdout)
    read = json.load(open(os.path.join(folder, "chat.json")))["repos"][0].get("read") or {}
    path = str(fc.repo_read_path(e.work, cid, chat["repos"][0]))
    feature = git(colleague, "rev-parse", "feature/refunds")
    check(r.returncode == 0 and read.get("path") == path and read.get("commit") == feature
          and read.get("ref") == "refs/remotes/origin/feature/refunds" and os.path.realpath(path) in worktrees(repo)
          and worktrees(repo)[os.path.realpath(path)] == feature
          and open(os.path.join(path, "refunds.js")).read().startswith("export function refund"),
          "the turn reads the branch from Flow's own detached worktree in the chat's folder")
    check(ct.events(lines, "read_branch") and ct.events(lines, "read_branch")[0]["branch"] == "feature/refunds",
          "the turn's stream says which branch it reads")
    first = ct.prompts(e, "repochat")[0]["prompt"]
    where = json.load(open(e.count + "/repochat-turn-cwd"))
    check("branch feature/refunds (commit %s)" % feature[:12] in first and path in first
          and "not in the checkout at %s" % repo in first, "its opening says which branch it reads, and where")
    check(os.path.realpath(where["cwd"]) == os.path.realpath(folder),
          "a chat that reads only a chosen branch runs in its own folder, which stays put as the branch changes")
    untouched("after the first turn")

    # The colleague pushes again: the next turn reads the newest commit, and says so.
    git(colleague, "checkout", "-q", "feature/refunds")
    open(colleague + "/refunds.js", "a").write("// partial refunds\n")
    git(colleague, "commit", "-qam", "partial")
    git(colleague, "push", "-q", "origin", "feature/refunds")
    newer = git(colleague, "rev-parse", "HEAD")
    r = e.run("repo-chat", cid, "--turn", "--message", "And partial ones?")
    told = ct.prompts(e, "repochat")[-1]["prompt"]
    check(r.returncode == 0 and worktrees(repo)[os.path.realpath(path)] == newer
          and told.startswith("(This turn reads repo at branch feature/refunds, commit %s" % newer[:12])
          and told.rstrip().endswith("And partial ones?"), "each turn reads the branch's newest commit and says which")

    # The person picks another branch from the chip: same worktree, moved; the next turn is told.
    code, got = api.route("POST", "/api/chats/%s/branch" % cid, {}, {"repo": e.repo, "branch": "release/1.2"})
    check(code == 200 and got["repos"][0]["branch"] == "release/1.2", "POST /api/chats/<id>/branch picks another")
    e.run("repo-chat", cid, "--turn", "--message", "Same on the release?")
    told = ct.prompts(e, "repochat")[-1]["prompt"]
    release = git(colleague, "rev-parse", "release/1.2")
    check("changed which branch this chat reads" in told and "branch release/1.2" in told
          and worktrees(repo)[os.path.realpath(path)] == release
          and len([p for p in worktrees(repo) if ".chats" in p]) == 1,
          "the next turn reads the new branch in the same worktree, and is told the branch changed")
    untouched("after a change of branch")
    e.run("repo-chat", cid, "--turn", "--message", "Thanks")
    check("changed which branch" not in ct.prompts(e, "repochat")[-1]["prompt"], "told once")

    check(ct.refused(api, "POST", "/api/chats/%s/branch" % cid, {"repo": e.repo, "branch": "a..b"})[0] == 400
          and ct.refused(api, "POST", "/api/chats/%s/branch" % cid, {"repo": e.repo, "branch": "gone/away"})[0] == 400
          and ct.refused(api, "POST", "/api/chats/%s/branch" % cid, {"github": "acme/other", "branch": "main"})[0]
          == 400, "a bad branch name, a branch that is nowhere, or a repository not in the chat is refused")

    # Back to the checkout: the worktree goes now, and the next turn reads the checkout.
    code, got = api.route("POST", "/api/chats/%s/branch" % cid, {}, {"repo": e.repo, "branch": None})
    check(code == 200 and got["repos"][0]["branch"] is None and not os.path.exists(path)
          and os.path.realpath(path) not in worktrees(repo), "back to the checkout removes Flow's worktree at once")
    e.run("repo-chat", cid, "--turn", "--message", "And on my checkout?")
    told = ct.prompts(e, "repochat")[-1]["prompt"]
    check("changed which branch this chat reads" in told and "- repo: %s" % repo in told
          and "(This turn reads" not in told, "the next turn reads the checkout, and is told so")
    untouched("after going back")

    # The branch list the pickers show.
    code, got = api.route("GET", "/api/chats/branches", {"repo": [e.repo]}, None)
    names = [b["name"] for b in got["branches"]]
    check(code == 200 and got["default_branch"] == "main" and names[0] == "main"
          and {"feature/refunds", "release/1.2", "my-work"} <= set(names)
          and next(b for b in got["branches"] if b["name"] == "my-work")["local"] and got["checked_out"] == "my-work",
          "GET /api/chats/branches lists the checkout's branches and origin's, the default first")
    check(ct.refused(api, "GET", "/api/chats/branches")[0] == 400, "it needs a repository")

    # A chat deleted takes its worktree with it.
    made = e.json("repo-chat", "--new", "--repo", e.repo, "--branch", "release/1.2", "--json")
    e.run("repo-chat", made["id"], "--turn", "--message", "What changed in the release?")
    made_path = str(fc.repo_read_path(e.work, made["id"], made["repos"][0]))
    check(os.path.realpath(made_path) in worktrees(repo), "its worktree is there")
    code, _ = api.route("DELETE", "/api/chats/%s" % made["id"], {}, None)
    check(code == 200 and os.path.realpath(made_path) not in worktrees(repo) and not os.path.exists(made_path)
          and all(worktrees(repo).get(p) == h for p, h in before.items()),
          "deleting the chat removes its worktree and nothing else")
    untouched("after a delete")

    # Build this: the brief's pass knows the branch the chat read.
    given = json.load(open(e.count + "/draft-build-given.json"))
    check(given["repos"][0]["branch"] == "release/1.2", "the build pass is given the branch the chat read")

    # A repository added later may name its branch too.
    other = e.json("repo-chat", "--new", "--json")
    got = e.json("repo-chat", other["id"], "--add", "--repo", e.repo, "--branch", "feature/refunds", "--json")
    check(got["repos"][0]["branch"] == "feature/refunds", "--add takes a branch for the repository it adds")


def main():
    try:
        unit_test()
        rt.setup_home()
        engine_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
