#!/usr/bin/python3
"""Tests a card's base branch (lib/flowbase.py, app/docs/design.md section 36): python3 tests/base_test.py

The base is the branch the card was made on: kept on the card, and what its status, its diff, its updates and its pull
request all go by. HOME is a throwaway folder from the first line on; GitHub is local bare repositories (git rewrites
github.com URLs to them) and the stand-in gh of tests/fake_agent.py, and so is Claude.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-base-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_STACK_BIN", "FLOW_CONFIG_DIR", "FLOW_WORK_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_APP_TASK"):
    os.environ.pop(var, None)
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
sys.dont_write_bytecode = True
HERE = Path(os.path.dirname(os.path.abspath(__file__)))
ROOT = HERE.parent
FLOW = ROOT / "bin" / "flow"
CONFIG, WORK, COUNT, GITHUB, SRC, BIN = (HOME / ".config" / "flow", TMP / "work", TMP / "count", TMP / "github.com",
                                         TMP / "src", TMP / "bin")
for d in (CONFIG, WORK, COUNT, SRC, BIN):
    d.mkdir(parents=True)
shutil.copy(str(HERE / "fixtures" / "config.json"), str(CONFIG / "config.json"))
for name in ("claude", "codex", "gh", "flow-stack"):
    (BIN / name).write_text('#!/bin/sh\nexec %s %s %s "$@"\n' % (sys.executable, HERE / "fake_agent.py", name))
    os.chmod(str(BIN / name), 0o755)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_MERGE_HOOK="1", FLOW_SETUP="0",
                  FLOW_LINEAR_API="http://127.0.0.1:9/graphql", PATH="%s:%s" % (BIN, os.environ["PATH"]),
                  FLOW_WORK_DIR=str(WORK), FAKE_COUNTER_DIR=str(COUNT), FLOW_CLAUDE_BIN=str(BIN / "claude"),
                  FLOW_CODEX_BIN=str(BIN / "codex"), FLOW_STACK_BIN=str(BIN / "flow-stack"),
                  GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="url.file://%s/.insteadOf" % GITHUB,
                  GIT_CONFIG_VALUE_0="https://github.com/")
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None, ok=True):
    r = subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, capture_output=True, text=True)
    if ok and r.returncode:
        raise AssertionError("git %s: %s" % (" ".join(args), r.stderr))
    return r.stdout.strip()


def github(full, default="main", branches=()):
    """github.com/<full> with one commit on `default`, and each of `branches` with a commit of its own on top; and its
    checkout, as `git clone` leaves it."""
    bare, seed = GITHUB / (full + ".git"), TMP / "seed" / full
    seed.mkdir(parents=True)
    git("init", "-q", "--bare", "-b", default, str(bare))
    git("init", "-q", "-b", default, cwd=seed)
    (seed / "README.md").write_text(full + "\n")
    git("add", ".", cwd=seed)
    git("commit", "-qm", "init", cwd=seed)
    for b in branches:
        git("checkout", "-q", "-b", b, default, cwd=seed)
        (seed / (b.replace("/", "-") + ".txt")).write_text(b + "\n")
        git("add", ".", cwd=seed)
        git("commit", "-qm", "work on " + b, cwd=seed)
    git("push", "-q", str(bare), "--all", cwd=seed)
    checkout = SRC / full.split("/")[1]
    git("clone", "-q", "https://github.com/" + full, str(checkout))
    return checkout


API = flowapi.Api([sys.executable, str(FLOW)], WORK, "t", "test", settings=lambda: {}, config_dir=CONFIG)


def card(checkout, notes, **body):
    """A new card, as New change makes it: (its worktree, its folder)."""
    lines = list(API.route("POST", "/api/cards", {}, dict({"repo": str(checkout), "notes": notes}, **body))[1])
    made = [x for x in lines if x.get("event") == "card_created"]
    ready = [x for x in lines if x.get("event") == "card_ready"]
    if not made or not ready:
        raise AssertionError("no card: %s" % lines[-3:])
    return Path(made[0]["worktree"]), WORK / ready[0]["task"]


def flow(where, *args):
    r = subprocess.run([sys.executable, str(FLOW)] + list(args), cwd=str(where), capture_output=True, text=True,
                       stdin=subprocess.DEVNULL)
    return r.returncode, r.stdout + r.stderr


def base_of(where):
    """status's row for the card's own repository, or what the status failed with."""
    code, out = flow(where, "status", "--json")
    row = json.loads(out)["base"]["repos"][0] if code == 0 else {"failed": out.strip()[-300:]}
    return {k: row[k] for k in ("failed", "base", "behind", "ahead", "error", "gone") if k in row}


def changed(where):
    code, out = flow(where, "diff", "--json")
    return [f["path"] for f in json.loads(out)["files"]] if code == 0 else out.strip()[-300:]


def state(folder, **new):
    """state.json, after `new` is put in it (a key set to None is taken out)."""
    path = folder / "state.json"
    data = json.loads(path.read_text())
    if new:
        data.update(new)
        data = {k: v for k, v in data.items() if not (k in new and v is None)}
        path.write_text(json.dumps(data))
    return data


def work(where, name="totals.txt"):
    (where / name).write_text("the change\n")
    git("add", ".", cwd=where)
    git("commit", "-qm", "the change", cwd=where)


def open_pr(where, folder):
    """`flow pr --now` on the card as if it was built: (the base the pull request was opened into or None, output)."""
    log = COUNT / "gh-calls"
    seen = len(log.read_text().splitlines()) if log.exists() else 0
    stages = state(folder)["stages"]
    state(folder, stages=dict(stages, implement={"status": "done", "finished": "2026-12-01T10:00:00"}))
    _, out = flow(where, "pr", "--now")
    calls = [l.split() for l in log.read_text().splitlines()[seen:] if l.startswith("pr create ")]
    return calls[0][calls[0].index("--base") + 1] if calls else None, out


def pushed(full, branch):
    return git("rev-parse", "--verify", "-q", "refs/heads/" + branch, cwd=GITHUB / (full + ".git"), ok=False)


def repo_settings(name, data):
    d = CONFIG / "repos" / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "repo.json").write_text(json.dumps(data))


# ------------------------------------------------------------------------------------------------ suites

def default_test():
    print("== a repository whose default branch is master: status, diff and the pull request all go by it")
    shop = github("acme/shop", "master")
    for how, body in (("picked", {"base": "master"}), ("left as it is", {})):
        where, folder = card(shop, "Show totals, base %s" % how, **body)
        row = base_of(where)
        check(row.get("base") == "master" and row.get("error") is None and row.get("ahead") == 0,
              "%s: the status after planning reads, against master (%s)" % (how, row.get("failed") or row))
        work(where)
        check(changed(where) == ["totals.txt"], "%s: the diff is the change against master (%s)" % (how, changed(where)))
        check(state(folder).get("base") == {"ref": "origin/master", "commit": git("rev-parse", "origin/master", cwd=shop)},
              "%s: the card keeps the branch it was made on, and where it left it" % how)
    into, out = open_pr(where, folder)
    check(into == "master", "the pull request is opened into master (%s: %s)" % (into, out.strip()[-300:]))
    where = SRC / "shop-by-hand"
    git("worktree", "add", "-q", "-b", "by-hand", str(where), "master", cwd=shop)
    code, _ = flow(where, "plan", "--turn", "--message", "Show totals")
    check(code == 0 and base_of(where).get("base") == "master",
          "a card planned in a worktree of the person's own reads against master too (%s)" % base_of(where))


def picked_test():
    print("== another base picked, while main is there too")
    store = github("acme/store", "main", ["release/4.2"])
    where, folder = card(store, "Fix the receipt", base="release/4.2")
    row = base_of(where)
    check(row.get("base") == "release/4.2" and row.get("behind") == 0 and row.get("ahead") == 0,
          "the status is against release/4.2, nothing of the change's own yet (%s)" % row)
    work(where)
    check(changed(where) == ["totals.txt"],
          "the diff holds the change alone, none of what release/4.2 has over main (%s)" % changed(where))
    check([r["base"] for r in API.status(folder.name, max_age=0).get("repos") or []] == ["release/4.2"],
          "the card names its base before it has a pull request")
    into, out = open_pr(where, folder)
    check(into == "release/4.2", "the pull request goes into release/4.2, whole name and all (%s: %s)"
          % (into, out.strip()[-300:]))


def older_test():
    print("== a card from before its base was kept")
    # A main repository: as it always was.
    plain = github("acme/plain", "main", ["release/4.2"])
    where, folder = card(plain, "Sort the list")
    work(where)
    kept = flow(where, "diff", "--json")[1]
    state(folder, base=None)
    check(base_of(where).get("base") == "main" and flow(where, "diff", "--json")[1] == kept
          and "base" not in state(folder), "made on main, it reads exactly as it did, and reading it writes nothing")
    into, out = open_pr(where, folder)
    check(into == "main", "and its pull request goes into main (%s: %s)" % (into, out.strip()[-200:]))
    # A master repository, where it failed.
    old = github("acme/old-shop", "master", ["next"])
    where, folder = card(old, "Sort the shop's list")
    state(folder, base=None)
    work(where)
    check(base_of(where).get("base") == "master" and changed(where) == ["totals.txt"],
          "made in a master repository, where its status failed, it works now (%s)" % base_of(where))
    # Another base picked: git's log of the branch says which, before and after a push moves the branch's upstream.
    where, folder = card(plain, "Sort the receipts", base="release/4.2")
    state(folder, base=None)
    work(where)
    check(base_of(where).get("base") == "release/4.2" and changed(where) == ["totals.txt"],
          "made on another base, it is compared with the branch Flow made its worktree from (%s)" % base_of(where))
    git("push", "-q", "-u", "origin", "HEAD", cwd=where)
    check(base_of(where).get("base") == "release/4.2", "still so once it is pushed")
    # A branch that was on GitHub first: git says it was made from its own copy there, which is never what it goes into.
    git("push", "-q", "origin", "origin/release/4.2:refs/heads/print-receipts", cwd=plain)
    git("fetch", "-q", "origin", cwd=plain)
    where = plain.parent / (plain.name + "-worktrees") / "print-receipts"
    git("worktree", "add", "-q", "--track", "-b", "print-receipts", str(where), "origin/print-receipts", cwd=plain)
    work(where)
    flow(where, "plan", "--turn", "--message", "Print the receipts")
    kept = state(WORK / "print-receipts").get("base") or {}
    check(kept.get("ref") == "origin/main", "a card made on a branch already on GitHub keeps main (%s)" % kept)
    state(WORK / "print-receipts", base=None)
    check(base_of(where).get("base") == "main" and "totals.txt" in changed(where) and len(changed(where)) == 2,
          "and an older one is compared with main, not with its own branch on GitHub (%s)" % base_of(where))
    # In a worktree of the person's own, what the branch was made from says nothing about where it goes: as before.
    where = SRC / "stacked"
    git("worktree", "add", "-q", "-b", "stacked", str(where), "origin/release/4.2", cwd=plain)
    flow(where, "plan", "--turn", "--message", "Sort the invoices")
    state(WORK / "stacked", base=None)
    check(base_of(where).get("base") == "main", "one in a worktree made by hand is compared with main, as it was")
    # The branches the person named for the repository come before anything guessed.
    repo_settings("plain", {"base_branches": ["origin/release/4.2"]})
    check(base_of(where).get("base") == "release/4.2", "the branches the repository's settings name come first")
    repo_settings("plain", {})


def settings_test():
    print("== the base the repository's settings name")
    api = github("acme/api", "main", ["develop"])
    repo_settings("api", {"base_branches": ["origin/develop", "develop"]})
    where, folder = card(api, "Page the list")
    check(state(folder)["base"]["ref"] == "origin/develop" and base_of(where).get("base") == "develop",
          "a card with no base picked is made on it")
    where, folder = card(api, "Page the other list", base="main")
    check(base_of(where).get("base") == "main", "a base picked for the card counts over it")


def gone_test():
    print("== a base deleted on GitHub after the card was made")
    web = github("acme/web", "main", ["release/4.2"])
    where, folder = card(web, "Resize the logo", base="release/4.2")
    work(where)
    git("update-ref", "-d", "refs/heads/release/4.2", cwd=GITHUB / "acme/web.git")
    into, out = open_pr(where, folder)
    check(into is None and "release/4.2, the branch this change was made on, isn't there any more" in out
          and not pushed("acme/web", "resize-the-logo"),
          "while the checkout still has it, opening the pull request says so and pushes nothing (%s)" % out.strip()[-300:])
    code, out = flow(where, "update-base")
    check(code == 1 and "release/4.2 isn't on origin any more: it was deleted or renamed there" in out,
          "an update says so (%s)" % out.strip()[-300:])
    git("fetch", "-q", "--prune", cwd=web)
    row = base_of(where)
    check(row.get("error") == "base_gone" and row.get("base") == "release/4.2" and "isn't there any more" in (row.get("gone") or ""),
          "once the checkout dropped it, the status still reads and says which branch is gone (%s)" % row)
    check(changed(where) == ["totals.txt"], "the change is measured from where it left that branch (%s)" % changed(where))
    into, out = open_pr(where, folder)
    check(into is None and "isn't there any more" in out and "set base_branches" in out,
          "its pull request is never opened into a guess (%s)" % out.strip()[-300:])
    code, out = flow(where, "update-base")
    check(code == 1 and "isn't there any more" in out, "and an update never brings in a guess (%s)" % out.strip()[-300:])
    code, out = flow(where, "update-base", "--check", "--offline")
    check(code == 0 and "release/4.2 isn't there any more" in out, "update-base --check says it in a line (%s)" % out.strip())
    repo_settings("web", {"base_branches": ["origin/main"]})
    check(base_of(where).get("base") == "main" and base_of(where).get("error") is None,
          "the branch the settings name then takes its place")
    into, out = open_pr(where, folder)
    check(into == "main", "and the pull request goes into it (%s)" % out.strip()[-300:])
    # Only not fetched here yet (a card that came from another computer): asked for, never called gone.
    where, folder = card(github("acme/site", "main", ["release/4.2"]), "Resize the banner", base="release/4.2")
    work(where)
    git("update-ref", "-d", "refs/remotes/origin/release/4.2", cwd=where)
    into, out = open_pr(where, folder)
    check(into == "release/4.2", "a base this checkout never fetched is still where the pull request goes (%s)" % out.strip()[-300:])
    code, out = flow(where, "update-base")
    check(code == 0 and base_of(where).get("error") is None, "and an update fetches it (%s)" % out.strip()[-300:])


def moved_test():
    print("== a pull request moved to another base on GitHub")
    kit = github("acme/kit", "main", ["release/4.2"])
    where, folder = card(kit, "Name the parts")
    work(where)
    (folder / ".pr.json").write_text(json.dumps({"details": {"base": "release/4.2"}}))
    check(base_of(where).get("base") == "release/4.2", "the update line is against the pull request's own base")
    code, out = flow(where, "update-base")
    check(code == 0 and state(folder)["base"] == {"ref": "origin/release/4.2",
                                                  "commit": git("rev-parse", "origin/release/4.2", cwd=where)}
          and changed(where) == ["totals.txt"],
          "once that base is brought in, the change is compared with it: %s (%s)" % (changed(where), out.strip()[-200:]))
    rec = state(folder)["update_base"]
    for r in rec["repos"]:
        r["pushed"] = False
    state(folder, update_base=dict(rec, state="waiting"))
    code, out = flow(where, "update-base", "--undo")
    check(code == 0 and state(folder)["base"]["ref"] == "origin/main" and changed(where) == ["totals.txt"],
          "an undo puts the earlier base back with the branch (%s)" % out.strip()[-200:])


def across_test():
    print("== a card across repositories: each one's base is kept in one place")
    github("acme/server", "master", ["dev"])
    github("acme/cli", "trunk", ["next"])
    lines = list(API.route("POST", "/api/cards", {}, {"notes": "Sign in from the CLI", "repos": [
        {"repo": str(SRC / "server"), "base": "dev"}, {"repo": str(SRC / "cli")}]})[1])
    folder = WORK / [x for x in lines if x.get("event") == "card_ready"][0]["task"]
    st = state(folder)
    where, link = Path(st["worktree"]), st["linked"][0]
    check(st.get("base", {}).get("ref") == "origin/dev" and link["base_ref"] == "origin/trunk"
          and link.get("base_commit") and not (folder / ".repos.json").exists(),
          "the card's own in its state, the linked one's on its link (%s)" % link)
    work(where)
    work(Path(link["worktree"]), "sign-in.txt")
    check(sorted(changed(where)) == ["cli:sign-in.txt", "totals.txt"], "the diff is each repository's change alone (%s)" % changed(where))
    names = [r["base"] for r in API.status(folder.name, max_age=0).get("repos") or []]
    check(names == ["dev", "trunk"], "the status names both (%s)" % names)
    # The linked repository's base goes away: the status still reads.
    git("update-ref", "-d", "refs/heads/trunk", cwd=GITHUB / "acme/cli.git")
    git("fetch", "-q", "--prune", cwd=SRC / "cli")
    git("branch", "-m", "trunk", "gone-too", cwd=SRC / "cli")
    code, out = flow(where, "status", "--json")
    rows = json.loads(out)["base"]["repos"] if code == 0 else []
    check([r["error"] for r in rows] == [None, "base_gone"] and "(cli)" in rows[1]["gone"]
          and sorted(changed(where)) == ["cli:sign-in.txt", "totals.txt"],
          "a linked repository's base that is gone is said, and its change still reads (%s)" % (rows or out[-300:]))
    # An older one: the card's own base is in .repos.json.
    (folder / ".repos.json").write_text(json.dumps({"repos": [{"worktree": str(where), "base": "origin/dev"}]}))
    state(folder, base=None, branch="renamed-since")
    check(base_of(where).get("base") == "dev", "an older card's is read from where it was kept (%s)" % base_of(where))


def main():
    suites = [default_test, picked_test, older_test, settings_test, gone_test, moved_test, across_test]
    names = sys.argv[1:]
    try:
        for suite in suites:
            if not names or suite.__name__ in names:
                try:
                    suite()
                except Exception as e:  # noqa: BLE001 - one suite that breaks never hides the rest
                    check(False, "%s stopped: %r" % (suite.__name__, e))
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
