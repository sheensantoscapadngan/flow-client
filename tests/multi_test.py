#!/usr/bin/python3
"""Tests several repositories in one card (lib/flowmulti.py, app/docs/design.md section 20): python3 tests/multi_test.py

HOME is a throwaway folder from the first line on. GitHub is two local bare repositories (git rewrites github.com URLs
to them) and a stand-in `gh` that answers `pr view` and `pr checkout` from a JSON file. Claude is tests/fake_agent.py.
`flow stack` is tests/fake_stack.py behind a small wrapper that records the FLOW_STACK_USES it is given, so a stack
group starts real little web apps without Docker.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-multi-tests-")))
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
import socket  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402

sys.dont_write_bytecode = True
HERE = Path(os.path.dirname(os.path.abspath(__file__)))
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowmulti  # noqa: E402
import flowpreview  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


def free_base(count=4):
    """A port base with `count` free ports above it, picked at random: macOS hands out bind(0) ports in sequence, so
    test runs going at once (the parallel pool) would pick overlapping bases and serve each other's slots."""
    import random
    for _ in range(200):
        base = random.randrange(20000, 60000)
        if all(free(base + i) for i in range(1, count + 1)):
            return base
    raise SystemExit("no free ports")


def free(port):
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


# ------------------------------------------------------------------------------------------------ stand-ins

CONFIG = HOME / ".config" / "flow"
CONFIG.mkdir(parents=True)
shutil.copy(str(HERE / "fixtures" / "config.json"), str(CONFIG / "config.json"))
WORK = TMP / "work"
WORK.mkdir()
COUNT = TMP / "count"
COUNT.mkdir()
# Named so that a URL git rewrites to it still reads as github.com/<owner>/<name> (as flow link reads origin).
GITHUB = TMP / "github.com"
CLONES = TMP / "clones"
SRC = TMP / "src"
SRC.mkdir()
BIN = TMP / "bin"
BIN.mkdir()
STACK = TMP / "stack"
STACK.mkdir()
(STACK / "delay").write_text("0.02")
PRS = TMP / "prs.json"
PRS.write_text("{}")

for name in ("claude", "codex"):
    (BIN / name).write_text('#!/bin/sh\nexec %s %s %s "$@"\n' % (sys.executable, HERE / "fake_agent.py", name))
    os.chmod(str(BIN / name), 0o755)

GH = r'''#!%(python)s
"""Stand-in gh: `pr view` and `pr checkout` from $FAKE_MULTI_PRS ({owner/name: [raw PR, ...]})."""
import json, os, re, subprocess, sys
args = sys.argv[1:]
open(os.environ["FAKE_MULTI_LOG"], "a").write(json.dumps({"args": args, "cwd": os.getcwd()}) + "\n")
def git(*a):
    return subprocess.run(["git"] + list(a), capture_output=True, text=True).stdout.strip()
def origin():
    m = re.search(r"github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?$", git("config", "--get", "remote.origin.url"))
    return "%%s/%%s" %% m.groups() if m else None
prs = json.load(open(os.environ["FAKE_MULTI_PRS"]))
def repo_arg(rest):
    for flag in ("-R", "--repo"):
        if flag in rest:
            return rest[rest.index(flag) + 1]
    return origin()
def find(repo, target):
    for p in prs.get(repo or "", []):
        if target in (str(p["number"]), p["url"], p["headRefName"]):
            return p
    return None
if args[:1] == ["config"]:
    sys.exit(1)
if args[:2] == ["pr", "view"]:
    rest = args[2:]
    target = rest[0] if rest and not rest[0].startswith("-") else git("rev-parse", "--abbrev-ref", "HEAD")
    m = re.match(r"https://github\.com/([^/]+/[^/]+)/pull/(\d+)", target)
    pr = find(m.group(1), m.group(2)) if m else find(repo_arg(rest), target)
    if not pr:
        print("no pull requests found for branch \"%%s\"" %% target, file=sys.stderr)
        sys.exit(1)
    print(json.dumps(pr))
    sys.exit(0)
if args[:2] == ["pr", "checkout"]:
    pr = find(origin(), args[2])
    if not pr:
        sys.exit(1)
    if subprocess.run(["git", "fetch", "-q", "origin", pr["headRefName"]]).returncode:
        sys.exit(1)
    sys.exit(subprocess.run(["git", "switch", "-q", "-C", pr["headRefName"], "FETCH_HEAD"]).returncode)
print("stand-in gh does not know: %%s" %% " ".join(args), file=sys.stderr)
sys.exit(1)
''' % {"python": sys.executable}
(BIN / "gh").write_text(GH)
os.chmod(str(BIN / "gh"), 0o755)

# `flow stack`: the browser track's stand-in, recording the FLOW_STACK_USES each start and restart is given.
(BIN / "flow-stack").write_text(r'''#!%(python)s
import json, os, subprocess, sys
args = sys.argv[1:]
if args[:1] in (["up"], ["restart"]):
    top = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True).stdout.strip()
    path = os.path.join(os.environ["FAKE_STACK_DIR"], "uses.json")
    data = json.load(open(path)) if os.path.exists(path) else []
    data.append({"worktree": top, "command": args[0], "uses": json.loads(os.environ.get("FLOW_STACK_USES") or "null")})
    json.dump(data, open(path, "w"))
os.execv(sys.executable, [sys.executable, %(fake)r] + args)
''' % {"python": sys.executable, "fake": str(HERE / "fake_stack.py")})
os.chmod(str(BIN / "flow-stack"), 0o755)

os.environ.update(PATH="%s:%s" % (BIN, os.environ["PATH"]), FLOW_WORK_DIR=str(WORK), FAKE_COUNTER_DIR=str(COUNT),
                  FLOW_CLAUDE_BIN=str(BIN / "claude"), FLOW_CODEX_BIN=str(BIN / "codex"),
                  FLOW_STACK_BIN=str(BIN / "flow-stack"), FAKE_STACK_DIR=str(STACK),
                  FAKE_STACK_PORT=str(free_base()), FAKE_MULTI_PRS=str(PRS), FAKE_MULTI_LOG=str(TMP / "gh.log"),
                  # git reads github.com as the local bare repositories.
                  GIT_CONFIG_COUNT="2", GIT_CONFIG_KEY_0="url.file://%s/.insteadOf" % GITHUB,
                  GIT_CONFIG_VALUE_0="https://github.com/", GIT_CONFIG_KEY_1="url.file://%s/.insteadOf" % GITHUB,
                  GIT_CONFIG_VALUE_1="git@github.com:")


def github(full, branches=()):
    """A bare repository as github.com/<full>, main with one commit, and `branches` each with a commit of its own."""
    bare = GITHUB / (full + ".git")
    seed = TMP / "seed" / full
    seed.mkdir(parents=True)
    git("init", "-q", "--bare", "-b", "main", str(bare))
    git("init", "-q", "-b", "main", cwd=seed)
    (seed / "README.md").write_text(full + "\n")
    git("add", ".", cwd=seed)
    git("commit", "-qm", "init", cwd=seed)
    for b in branches:
        git("checkout", "-q", "-b", b, "main", cwd=seed)
        (seed / (b + ".txt")).write_text(b + "\n")
        git("add", ".", cwd=seed)
        git("commit", "-qm", "work on " + b, cwd=seed)
    git("push", "-q", str(bare), "--all", cwd=seed)
    git("symbolic-ref", "HEAD", "refs/heads/main", cwd=bare)


def raw_pr(full, number, head, title, base="main", state="OPEN"):
    return {"number": number, "url": "https://github.com/%s/pull/%d" % (full, number), "title": title,
            "state": state, "isDraft": False, "body": "", "author": {"login": "teammate"}, "labels": [],
            "additions": 3, "deletions": 1, "changedFiles": 1, "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN",
            "reviewDecision": "REVIEW_REQUIRED", "latestReviews": [], "reviewRequests": [],
            "statusCheckRollup": [{"__typename": "CheckRun", "name": "test", "status": "COMPLETED",
                                   "conclusion": "SUCCESS"}],
            "headRefName": head, "headRefOid": "0" * 40, "baseRefName": base, "comments": [],
            "updatedAt": "2026-12-12T10:00:00Z"}


def set_prs(data):
    PRS.write_text(json.dumps(data))


github("acme/server", ["dev", "fix-login"])
github("acme/cli", ["cli-login"])
github("acme/docs")
SERVER = SRC / "server"
git("clone", "-q", "https://github.com/acme/server", str(SERVER))

API = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "t", "test",
                  settings=lambda: {"clones_dir": str(CLONES)}, config_dir=CONFIG)


def drain(lines):
    return list(lines)


def events(lines, event):
    return [x for x in lines if x.get("type") == "flow" and x.get("event") == event]


# ------------------------------------------------------------------------------------------------ suites

def entries_test():
    print("== POST /api/cards' repositories")
    E = flowmulti.entries
    check(E({"repo": "/x", "base": "dev"}) == [{"repo": "/x", "github": None, "base": "dev"}],
          "the single repo form still reads, base and all")
    got = E({"repos": [{"repo": "/x"}, {"github": "acme/cli", "base": "main"}, "acme/docs"], "base": "dev"})
    check(got == [{"repo": "/x", "github": None, "base": "dev"}, {"repo": None, "github": "acme/cli", "base": "main"},
                  {"repo": None, "github": "acme/docs", "base": None}],
          "repos takes dicts and plain strings; a top-level base is the first entry's")
    for body, why in (({"repos": []}, "an empty list"), ({"repos": "acme/x"}, "a string"),
                      ({"repos": [{"repo": "/x", "github": "a/b"}]}, "an entry naming both"),
                      ({"repos": [{}]}, "an entry naming neither"),
                      ({"repos": ["acme/x", "ACME/x"]}, "the same repository twice"),
                      ({"repos": ["a/%d" % i for i in range(6)]}, "more than five"),
                      ({"repos": [{"github": "a/b", "base": "--x"}]}, "a bad base")):
        try:
            E(body, flowapi.BRANCH.match)
            ok = False
        except flowmulti.MultiError as e:
            ok = e.code == 400
        check(ok, "refused: %s" % why)


def card_test():
    """A two-repository card through the API, when lib/flowapi.py takes `repos`."""
    if "flowmulti" not in (ROOT / "lib" / "flowapi.py").read_text():
        print("== API: flowapi does not take repos yet; skipped")
        return
    print("== a card across two repositories, one of them cloned first")
    code, lines = API.route("POST", "/api/cards", {}, {
        "repos": [{"repo": str(SERVER), "base": "dev"}, {"github": "acme/cli"}],
        "description": "Sign in from the CLI"})
    lines = drain(lines)
    created = events(lines, "card_created")
    ready = events(lines, "card_ready")
    clones = [x for x in events(lines, "clone") if x.get("repo") == "acme/cli"]
    server_wt = SRC / "server-worktrees" / "sign-in-from-the-cli"
    cli_wt = CLONES / "cli-worktrees" / "sign-in-from-the-cli"
    check(code == 200 and clones and (CLONES / "cli" / ".git").is_dir(),
          "the repository not on this Mac is cloned first, with progress naming it")
    check(created and [r["name"] for r in created[0].get("repos") or []] == ["server", "cli"]
          and created[0]["worktree"] == str(server_wt) and server_wt.is_dir() and cli_wt.is_dir()
          and git("rev-parse", "--abbrev-ref", "HEAD", cwd=cli_wt) == "sign-in-from-the-cli"
          and git("rev-parse", "--abbrev-ref", "HEAD", cwd=server_wt) == "sign-in-from-the-cli",
          "one worktree per repository, both on the card's one branch")
    check(git("rev-parse", "HEAD", cwd=server_wt) == git("rev-parse", "origin/dev", cwd=SERVER)
          and git("rev-parse", "HEAD", cwd=cli_wt) == git("rev-parse", "origin/main", cwd=CLONES / "cli"),
          "each repository branches from its own base")
    task = ready[0]["task"] if ready else None
    state = json.loads((WORK / task / "state.json").read_text()) if task else {}
    links = state.get("linked") or []
    check(task and [l["name"] for l in links] == ["cli"] and links[0]["worktree"] == str(cli_wt)
          and links[0]["base_ref"] == "origin/main",
          "the first planning turn links the other worktree, with the base it was made from")
    prompts = [json.loads(l)["prompt"] for l in (COUNT / "plan-turn-prompts").read_text().splitlines()] \
        if (COUNT / "plan-turn-prompts").exists() else []
    check(prompts and str(cli_wt) in prompts[0], "and the planner hears about it on its first turn")
    reg = json.loads((WORK / "linked-worktrees.json").read_text()) if (WORK / "linked-worktrees.json").exists() else {}
    check(any(str(cli_wt) in json.dumps(k) or str(cli_wt) in json.dumps(v) for k, v in reg.items()),
          "flow inside the CLI's worktree finds the card (the link registry has it)")

    print("== setting up how it runs: stack-init hears about every repository")
    code, lines = API.route("POST", "/api/tasks/%s/sessions/stack-init/turn" % task, {}, {"message": "Set it up."})
    lines = list(lines)
    stack_prompts = [json.loads(l)["prompt"] for l in (COUNT / "stack-turn-prompts").read_text().splitlines()] \
        if (COUNT / "stack-turn-prompts").exists() else []
    p = stack_prompts[-1] if stack_prompts else ""
    check(code == 200 and events(lines, "exit") and "Several repositories" in p
          and "server (this card's own): %s" % server_wt in p and "cli: %s (GitHub acme/cli)" % cli_wt in p
          and p.count("not set up yet") == 2,
          "the first stack-init turn names each repository, its worktree and that neither is set up yet")

    print("== the card's repositories in its status, each with its own PR")
    set_prs({"acme/server": [raw_pr("acme/server", 41, "sign-in-from-the-cli", "Server: device sign-in", "dev")],
             "acme/cli": [raw_pr("acme/cli", 9, "sign-in-from-the-cli", "CLI: sign in")]})
    API.pr_lookup(task, force=True)
    s = API.status(task, max_age=0)
    repos = s.get("repos") or []
    check([r["name"] for r in repos] == ["server", "cli"] and repos[0]["primary"] and not repos[1]["primary"]
          and repos[0]["repo"] == "acme/server" and repos[1]["repo"] == "acme/cli"
          and repos[0]["worktree"] == str(server_wt) and repos[1]["worktree"] == str(cli_wt),
          "status lists both repositories, the card's own first")
    check(repos and repos[0]["pr"]["number"] == 41 and repos[1]["pr"]["number"] == 9
          and repos[1]["pr"]["details"]["checks"]["state"] == "passing" and repos[1]["pr"]["title"] == "CLI: sign in",
          "each with its own PR and checks")
    check(repos and repos[0]["base"] == "dev" and repos[1]["base"] == "main", "and its own base")
    tasks = API.tasks()
    tile = next((x for x in tasks if x["name"] == task), {})
    check([r["name"] for r in tile.get("repos") or []] == ["server", "cli"]
          and "items" not in ((tile["repos"][1]["pr"].get("details") or {}).get("checks") or {}),
          "the board's tile has the repositories too, without the PR's detail")

    print("== the single form is unchanged")
    code, lines = API.route("POST", "/api/cards", {}, {"repos": [{"repo": str(SERVER)}], "description": "Fix the logo"})
    lines = drain(lines)
    created = events(lines, "card_created")
    check(created and "repos" not in created[0] and created[0]["branch"] == "fix-the-logo"
          and events(lines, "card_ready"), "a repos list of one makes a card exactly as repo does")
    t2 = events(lines, "card_ready")[0]["task"] if events(lines, "card_ready") else None
    one = API.status(t2, max_age=0).get("repos") if t2 else None
    check(one and len(one) == 1 and one[0]["name"] == "server", "its status has one repository")

    print("== a card from long notes has a short title")
    notes = ("Keep the logo on the sign-in page sharp on high-density screens, and stop it jumping while the page "
             "loads. The new artwork is in the design folder.")
    lines = drain(API.route("POST", "/api/cards", {}, {"repos": [{"repo": str(SERVER)}], "description": notes})[1])
    t3 = events(lines, "card_ready")[0]["task"] if events(lines, "card_ready") else None
    s3 = API.status(t3, max_age=0) if t3 else {}
    if t3:  # a plan whose heading only says "Plan" names nothing
        Path(s3["task"]["folder"], "plan.md").write_text("# Plan\n\nThe plan.\n")
    s3 = API.status(t3, max_age=0) if t3 else {}
    tile = next((x for x in API.tasks() if x["name"] == t3), {})
    short = "Keep the logo on the sign-in page sharp on high-density\u2026"
    check(s3.get("task", {}).get("title") == short and tile.get("title") == short
          and notes in (s3.get("task", {}).get("request") or ""),
          "its title is the notes' first sentence cut to about 60 characters, on the card and its tile; the notes stay whole")
    if t3:
        Path(s3["task"]["folder"], "plan.md").write_text("# Plan: Sharp sign-in logo\n\nThe plan.\n")
        # Built now (max_age=0); the board then has it (a read in between answers the last one, marked stale).
        title = API.status(t3, max_age=0)["task"]["title"]
        tile = next((x for x in API.tasks() if x["name"] == t3), {})
        check(title == "Sharp sign-in logo" == tile.get("title"),
              "once there is a plan, the card takes the plan's title")
        code, out = API.route("POST", "/api/tasks/%s/title" % t3, {}, {"title": "  -Logo,\n sharper "})
        s3 = API.status(t3, max_age=0)
        tile = next((x for x in API.tasks() if x["name"] == t3), {})
        log = [json.loads(l) for l in open(os.path.join(s3["task"]["folder"], "events.jsonl"))]
        check(code == 200 and out == {"task": t3, "title": "-Logo, sharper", "was": None}
              and s3["task"]["title"] == "-Logo, sharper" == tile.get("title") and s3["task"]["branch"] == t3
              and os.path.isdir(s3["task"]["folder"]) and notes in s3["task"]["request"]
              and [x for x in log if x["type"] == "renamed" and x["title"] == "-Logo, sharper"],
              "POST /api/tasks/<id>/title renames the card over its plan's title, keeps its branch and folder, and logs it")
        refused = []
        for bad in ({"title": "  "}, {"title": "x" * 121}, {"title": 7}, {}):
            try:
                refused.append(API.route("POST", "/api/tasks/%s/title" % t3, {}, bad)[0])
            except flowapi.ApiError as e:
                refused.append(e.code)
        check(refused == [400] * 4 and API.status(t3, max_age=0)["task"]["title"] == "-Logo, sharper",
              "an empty title, one over 120 characters, or none is refused with a 400 and changes nothing")
    import flowtickets
    review = {"kind": "review", "ticket": "PR #9", "review": {"pr": {"number": 9, "title": "Fix the logo"}}}
    check(flowtickets.card_title(review) == "Fix the logo" and flowtickets.card_title(dict(review, title="Mine")) == "Mine",
          "a review card is named by its PR's title, not \"PR #9\", unless it was given one")
    link = "https://tracker.example.com/acme/issue/ABC-123/close-the-remaining-gaps"
    named = [flowtickets.card_title({"ticket": u}) for u in (
        link, "https://tracker.example.com/browse/ABC-123", "https://github.com/acme/app/issues/42", "ABC-123")]
    check(named == ["Close the remaining gaps (ABC-123)", "ABC-123", "acme/app#42", None],
          "a ticket link that was not read titles its card from the link's last part, never the whole URL (%r)" % named)
    check(flowtickets.card_title({"ticket": link, "ticket_info": {"title": "Close every gap"}}) == "Close every gap"
          and flowtickets.card_title({"request": link}) == "Close the remaining gaps (ABC-123)"
          and flowtickets.card_title({"request": "Fix %s today" % link}).startswith("Fix"),
          "the ticket's own title wins when it was read; notes that are only a link read the same way, other notes "
          "as they were")
    check(API.command_env().get("PYTHONUNBUFFERED") == "1",
          "what the app starts writes its log as it runs, so `.app-logs` shows a review in progress")

    print("== refusals")
    for body, want, why in (
            ({"repos": [{"repo": str(SERVER)}, {"github": "acme/cli"}], "description": "x",
              "branch": "sign-in-from-the-cli"}, 409, "a branch that exists in either repository"),
            ({"repos": [{"repo": str(SERVER)}, {"repo": "relative"}], "description": "x"}, 400, "a relative path"),
            ({"repos": [{"repo": str(SERVER)}, {"github": "acme/server"}], "description": "x"}, 400,
             "the card's own repository twice")):
        try:
            code, out = API.route("POST", "/api/cards", {}, body)
            drain(out)
        except flowapi.ApiError as e:
            code = e.code
        check(code == want, "refused: %s (%s)" % (why, code))
    code, lines = API.route("POST", "/api/cards", {}, {
        "repos": [{"repo": str(SERVER)}, {"github": "acme/docs", "base": "nope"}], "description": "Docs and server"})
    lines = drain(lines)
    ex = events(lines, "exit")
    check(ex and ex[-1]["code"] == 1 and ex[-1]["reason"] == "no_base" and not events(lines, "card_created")
          and not (SRC / "server-worktrees" / "docs-and-server").exists()
          and not (CLONES / "docs-worktrees" / "docs-and-server").exists(),
          "a base one repository lacks stops the card before any worktree is made")
    return task


def status_unit_test():
    print("== repos(): a task folder written by hand")
    wt = SRC / "server-worktrees" / "by-hand"
    git("worktree", "add", "-q", "-b", "by-hand", str(wt), "origin/main", cwd=SERVER)
    d = WORK / "by-hand"
    d.mkdir()
    state = {"worktree": str(wt), "branch": "by-hand",
             "linked": [{"name": "cli", "worktree": str(wt), "repo": "acme/cli", "branch": "x", "base_ref": "origin/dev",
                         "pr": {"number": 3, "url": "https://github.com/acme/cli/pull/3"}}]}
    calls = []

    def details(where, target):
        calls.append(target)
        return {"url": "https://github.com/acme/cli/pull/3", "number": 3, "title": "T", "state": "open",
                "head_sha": "abc", "base": "dev", "checks": {"state": "passing", "items": [1]}}
    r = flowmulti.repos(d, state, pr={"url": None}, details=details)
    r2 = flowmulti.repos(d, state, pr={"url": None}, details=details)
    check(len(r) == 2 and r[1]["pr"]["number"] == 3 and r[1]["pr"]["state"] == "open" and r[1]["base"] == "dev"
          and calls == ["https://github.com/acme/cli/pull/3"] and r2[1]["pr"]["title"] == "T",
          "a linked repository's PR is looked up by its URL, then cached")

    def gone(where, target):
        import flowgithub
        raise flowgithub.GitHubError("gh_failed", "offline")
    r3 = flowmulti.repos(d, state, pr=None, details=gone, force=True)
    check(r3[1]["pr"]["error"]["reason"] == "gh_failed" and r3[1]["pr"]["number"] == 3 and r3[1]["pr"]["title"] == "T",
          "a failed lookup keeps the PR last seen, and says why")
    b = flowmulti.board(r, flowapi.board_pr)
    check("items" not in b[1]["pr"]["details"]["checks"], "board() trims what a tile does not show")


def web_tabs_test():
    print("== a repository's several web apps as tabs, on a card across repositories")
    entry = {"repo": "shop", "primary": False, "role": "app", "uses": ["api"], "env": {"API": "x"}, "state": "running",
             "url": "http://slot2.localhost:9002", "api": "http://localhost:9002", "slot": 2, "stack": "shop"}
    slot = {"web_apps": [{"name": "store", "url": "http://slot2.localhost:9002", "main": True},
                         {"name": "admin", "url": "http://admin.slot2.localhost:9002", "main": False}]}
    tabs = flowmulti.web_tabs(entry, slot, False)
    check(tabs[0] == entry and tabs[1]["repo"] == "shop/admin" and tabs[1]["label"] == "admin"
          and tabs[1]["of"] == "shop" and tabs[1]["url"] == "http://admin.slot2.localhost:9002"
          and tabs[1]["slot"] == 2 and tabs[1]["stack"] == "shop" and tabs[1]["uses"] == [] and not tabs[1]["primary"],
          "the repository keeps its own tab under its name; each other web app is a tab of its own in its slot")
    stopped = flowmulti.web_tabs(dict(entry, state="stopped", url=None), slot, False)
    check(stopped[1]["url"] is None and stopped[1]["state"] == "stopped", "a stopped slot gives its web apps no URL")
    check(flowmulti.web_tabs(entry, {"web_apps": slot["web_apps"][:1]}, False) == [entry]
          and flowmulti.web_tabs(dict(entry, role="uses"), slot, False) == [dict(entry, role="uses")],
          "one web app, or a repository without an app of its own, is one tab as before")


def group_pages_test():
    print("== the pages of a card's repositories, as the pane's tabs")
    inbox = {"id": "mail", "name": "Mail inbox", "kind": "mail", "url": "http://localhost:8025", "count": 3}
    shop = {"state": "running", "pages": [{"id": "admin", "name": "Admin", "kind": "app",
                                           "url": "http://admin.slot2.localhost:9002"}, inbox]}
    api = {"state": "running", "pages": [{"id": "admin", "name": "Admin", "kind": "app",
                                          "url": "http://admin.slot1.localhost:9101"}, dict(inbox),
                                         {"id": "database-admin", "name": "Database admin", "kind": "tool",
                                          "url": "http://database-admin.localhost:9131"}]}
    pages = flowmulti.group_pages([("shop", shop), ("api", api), ("cli", None)])
    check([(p["id"], p["repo"], p["name"]) for p in pages]
          == [("shop/admin", "shop", "Admin"), ("shop/mail", "shop", "Mail inbox"), ("api/admin", "api", "Admin"),
              ("api/database-admin", "api", "Database admin")],
          "each repository's pages carry it as `repo`, with ids unique across the card")
    check(pages[1]["count"] == 3 and pages[1]["url"] == "http://localhost:8025",
          "the machine's one mail catcher, which both repositories send to, shows once, under the first")
    check(flowmulti.group_pages([("shop", {"state": "stopped"})]) == [], "a repository that is not running has none")


def group_test():
    print("== a stack group: the server runs, the CLI runs against it")
    srv = SRC / "server-worktrees" / "group"
    git("worktree", "add", "-q", "-b", "group", str(srv), "origin/main", cwd=SERVER)
    cli_main = TMP / "src" / "cli"
    if not cli_main.exists():
        git("clone", "-q", "https://github.com/acme/cli", str(cli_main))
    cli = SRC / "cli-worktrees" / "group"
    git("worktree", "add", "-q", "-b", "group", str(cli), "origin/main", cwd=cli_main)
    d = WORK / "group"
    d.mkdir()
    (d / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(srv), "branch": "group", "stages": {},
                                              "request": "Group",
                                              "linked": [{"name": "cli", "worktree": str(cli), "repo": "acme/cli",
                                                                          "branch": "group", "base_ref": "origin/main"}]}))
    for name, data in (("server", {"remote": "acme/server"}),
                       ("cli", {"remote": "acme/cli", "stack": {"use": "server",
                                                                "env": {"ACME_API_URL": "{api}",
                                                                        "SITE": "{url}/login"}}})):
        (CONFIG / "repos" / name).mkdir(parents=True, exist_ok=True)
        (CONFIG / "repos" / name / "repo.json").write_text(json.dumps(data))
    (CONFIG / "repos" / "server" / "stack").mkdir(exist_ok=True)
    (CONFIG / "repos" / "server" / "stack" / "stack.json").write_text(json.dumps({"web_port_base": 9000,
                                                                                  "database": {}}))
    # The CLI's worktree has no stack: the stand-in says so if it is ever asked to run it.
    (cli / ".fake-no-stack").write_text("")
    preview = flowpreview.Preview([sys.executable, str(ROOT / "bin" / "flow")], WORK, env=lambda: dict(os.environ),
                                  health_wait=60)
    G = flowmulti.Group(preview, CONFIG)
    s = G.state(d)
    apps = {a["repo"]: a for a in s.get("apps") or []}
    check(s["state"] == "none" and apps.get("server", {}).get("role") == "app"
          and apps.get("cli", {}).get("role") == "uses" and apps["cli"]["uses"] == ["server"]
          and apps["cli"]["env"] == {"ACME_API_URL": None, "SITE": None},
          "before a start: the server is an app, the CLI uses it, and its env waits for the server")
    if "app_route" in (ROOT / "lib" / "flowapi.py").read_text():
        code, via = API.route("GET", "/api/tasks/group/app", {}, None)
        check(code == 200 and [(a["repo"], a["role"]) for a in via.get("apps") or []]
              == [("server", "app"), ("cli", "uses")], "GET /api/tasks/<id>/app answers for the whole group")
    lines = drain(G.act(d, "start", {}))
    ex = events(lines, "exit")
    s = G.state(d)
    apps = {a["repo"]: a for a in s.get("apps") or []}
    port = int(os.environ["FAKE_STACK_PORT"])
    check(ex and ex[-1]["code"] == 0 and s["state"] == "running" and apps["server"]["state"] == "running"
          and apps["cli"]["state"] == "running" and s["url"] == apps["server"]["url"],
          "Start app runs the group: the server's slot, and the CLI counts as running with it")
    check(apps["cli"]["env"]["ACME_API_URL"] == apps["server"]["api"]
          and apps["cli"]["env"]["SITE"] == apps["server"]["url"] + "/login"
          and apps["server"]["api"] == "http://localhost:%d" % (port + apps["server"]["slot"]),
          "the CLI's environment is filled from the server's slot")
    env_file = Path(apps["cli"]["env_file"] or "/nowhere")
    check(env_file.is_file() and "ACME_API_URL=%s" % apps["server"]["api"] in env_file.read_text(),
          "and written beside the task for the agents")
    check(all(x.get("repo") == "server" for x in events(lines, "step")) and events(lines, "app_exit")
          and events(lines, "slot") and all("apps" in x["slot"] for x in events(lines, "slot")),
          "the stream names the repository of each step, and each state carries every repository")
    evs = [json.loads(l) for l in (d / "events.jsonl").read_text().splitlines()]
    check(any(e["type"] == "slot" and e.get("state") == "running" for e in evs), "the card's events say it runs")
    r = subprocess.run([sys.executable, str(ROOT / "bin" / "flow"), "test"], cwd=str(srv), capture_output=True, text=True,
                       env=dict(os.environ, FLOW_APP_TASK="group"))
    prompt = (COUNT / "test-last-prompt").read_text() if (COUNT / "test-last-prompt").exists() else ""
    check("This card spans several repositories" in prompt
          and "server (this card's own), %s: its app at %s, API %s" % (srv, apps["server"]["url"], apps["server"]["api"]) in prompt
          and "cli, %s: no app of its own; it runs against server's slot. Load %s" % (cli, env_file) in prompt
          and "give each scenario `apps`: the repositories it exercised, by these names (server, cli)" in prompt,
          "the test pass hears each repository's app and the CLI's env file (%s)" % (r.stderr.strip()[-300:] or "ok"))
    drain(G.act(d, "stop", {}))
    s = G.state(d)
    check(s["state"] in ("stopped", "none") and all(a["state"] != "running" for a in s["apps"]), "Stop stops the group")

    print("== two apps, the second wired to the first")
    (cli / ".fake-no-stack").unlink()
    (CONFIG / "repos" / "cli" / "stack").mkdir(exist_ok=True)
    (CONFIG / "repos" / "cli" / "stack" / "stack.json").write_text(json.dumps({
        "web_port_base": 9100, "database": {},
        "uses": [{"repo": "server", "env": {"API_URL": "{api_docker}"}, "to": ["web"]}]}))
    (CONFIG / "repos" / "cli" / "repo.json").write_text(json.dumps({"remote": "acme/cli"}))
    lines = drain(G.act(d, "start", {}))
    s = G.state(d)
    apps = {a["repo"]: a for a in s.get("apps") or []}
    uses = json.loads((STACK / "uses.json").read_text())
    check(events(lines, "exit")[-1]["code"] == 0 and apps["server"]["state"] == "running"
          and apps["cli"]["state"] == "running" and apps["server"]["slot"] != apps["cli"]["slot"]
          and apps["cli"]["role"] == "app" and apps["cli"]["uses"] == ["server"],
          "both start, each in a slot of its own")
    order = [x["repo"] for x in events(lines, "app_exit")]
    check(order == ["server", "cli"], "the app others use starts first")
    want = {"server": {"url": apps["server"]["url"], "api": apps["server"]["api"],
                       "web_port": apps["server"]["url"].rsplit(":", 1)[1], "slot": str(apps["server"]["slot"])}}
    started = [u for u in uses if u["command"] == "up"][-2:]
    check([u["worktree"] for u in started] == [str(srv), str(cli)] and started[0]["uses"] is None
          and started[1]["uses"] == want,
          "the second app starts with the first one's slot as FLOW_STACK_USES (STACK.md)")
    check(apps["cli"]["env"] == {"API_URL": apps["server"]["api"].replace("localhost", "host.docker.internal")},
          "its env reads as the containers reach the server ({api_docker})")
    calls = [json.loads(l)["argv"] for l in (STACK / "calls.log").read_text().splitlines()]
    before = len(calls)
    drain(G.act(d, "restart", {"repo": "cli"}))
    calls = [json.loads(l)["argv"] for l in (STACK / "calls.log").read_text().splitlines()][before:]
    uses = json.loads((STACK / "uses.json").read_text())
    check([c[0] for c in calls if c[0] != "ls"] == ["restart"] and uses[-1]["worktree"] == str(cli)
          and uses[-1]["uses"] == want, "restart with a repo acts on that repository alone, wired the same")
    try:
        G.act(d, "start", {"slot": 2})
        refused = False
    except flowpreview.PreviewError as e:
        refused = e.code == 400
    check(refused, "a group picks its own slots")
    # Stopped to make room for another change's app (lib/flowapi.py app_room): the card says so until it starts again.
    drain(G.act(d, "stop", {}))
    G.preview.set_gave_way(d, "Change the login")
    gave = G.state(d).get("gave_way") or {}
    said = [json.loads(l) for l in (d / "events.jsonl").read_text().splitlines()][-1]
    check(gave.get("to") == "Change the login" and set(gave) == {"at", "to"} and said.get("gave_way") == gave,
          "a card of several repositories says it gave way, in its state and as a slot event (%r)" % (gave,))
    drain(G.act(d, "start", {}))
    s = G.state(d)
    check(s["state"] == "running" and "gave_way" not in s, "until its apps start again")
    drain(G.act(d, "stop", {}))
    check("gave_way" not in G.state(d), "and a stop of the person's own never says it")
    drain(G.act(d, "start", {}))
    (STACK / "fail").write_text("the server's container exited")
    drain(G.act(d, "stop", {}))
    lines = drain(G.act(d, "start", {}))
    (STACK / "fail").unlink()
    s = G.state(d)
    check(events(lines, "exit")[-1]["code"] != 0 and s["state"] == "failed" and s["error"].startswith("server:")
          and [x["repo"] for x in events(lines, "app_exit")] == ["server"],
          "when the server fails, the CLI is not started against it, and the failure names the server")
    check("container exited" in G.log_text(d)["text"], "Show log shows the log of the repository that failed")
    drain(G.act(d, "stop", {}))

    print("== a one-repository card reads as flowpreview always did, plus apps")
    solo = WORK / "solo"
    solo.mkdir()
    (solo / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(srv), "branch": "group",
                                                 "stages": {}}))
    a, b = G.state(solo, emit_changes=False), preview.state(solo, emit_changes=False)
    check({k: v for k, v in a.items() if k != "apps"} == b and len(a["apps"]) == 1 and a["apps"][0]["repo"] == "server",
          "same state, with one entry under apps")


def core_test(task):
    """The core entities of a card across two repositories (design.md sections 19 and 20): its record is kept in each
    repository's store and found from either's Record, the review's seam ledger becomes cross-repo contracts, and each
    test scenario says which apps it exercised."""
    print("== the core entities across two repositories: record, contracts, evidence")
    d = WORK / task
    server_wt = SRC / "server-worktrees" / task

    def md(name, title, data, body="text"):
        (d / name).write_text("# %s\n\n%s\n\n```json\n%s\n```\n" % (title, body, json.dumps(data)))
    md("plan.md", "Plan: sign in from the CLI", {
        "plan": "plan", "acceptance_criteria": [{"id": "A1", "text": "The CLI signs in with a device code",
                                                 "question": "behaves"}],
        "test_scenarios": [{"id": "T1", "name": "device sign-in", "question": "behaves", "proves": ["A1"]},
                           {"id": "T2", "name": "the server page", "question": "looks", "proves": ["A1"]}]})
    md("test-report.md", "Tests", {"report": "test-report", "scenarios": [
        {"id": "T1", "name": "device sign-in", "via": "cli", "result": "pass", "actual": "signed in",
         "proves": ["A1"], "apps": ["server", "cli"]},
        {"id": "T2", "name": "the server page", "via": "ui", "result": "pass", "actual": "the code page",
         "proves": ["A1"], "apps": ["server"]}]})
    md("review-cross-repo.md", "Cross-repository review", {"review": "review-cross-repo", "verdict": "fail",
                                                           "findings": [{"id": "XR-1", "title": "The CLI polls a field "
                                                                         "the server never sends"}]},
       body="## Seam ledger\n\n"
            "- `api/device.py:12` and `cli:src/login.ts:30`: the device-code request the CLI sends: **OK**\n"
            "- `api/device.py:40-44` <-> `cli:src/poll.ts:8`: the token response the CLI polls: **Mismatch: XR-1**\n"
            "\n## Findings\n\n### XR-1: The CLI polls a field the server never sends\n")
    s = API.status(task, max_age=0)
    rec = s.get("record") or {}
    ev = {e["id"]: e for e in rec.get("evidence") or []}
    check(rec.get("summary") and ev.get("test:T1", {}).get("apps") == ["server", "cli"]
          and ev.get("test:T2", {}).get("apps") == ["server"],
          "each test scenario's evidence says which apps it exercised (%r)" % {k: v.get("apps") for k, v in ev.items()})
    seams = s.get("seams") or []
    check([x["sides"] for x in seams] == [["api/device.py:12", "cli:src/login.ts:30"],
                                          ["api/device.py:40-44", "cli:src/poll.ts:8"]]
          and seams[0]["ok"] and seams[0]["what"] == "the device-code request the CLI sends"
          and not seams[1]["ok"] and seams[1]["finding"] == "XR-1"
          and seams[1]["title"] == "The CLI polls a field the server never sends",
          "status has the contracts between the repositories, from the review's seam ledger (%r)" % seams)
    check("seams" not in API.status("solo", max_age=0) if (WORK / "solo").is_dir() else True,
          "a card in one repository has none")

    print("== opening the card again costs no rebuild: status is cached by what it is built from")
    calls = []
    real = API.flow_json
    API.flow_json = lambda args, *a, **k: (calls.append(args[0]), real(args, *a, **k))[1]

    def built_again(n, limit=15):
        """Reads the card until its status was built `n` more times and is current: a read answers the last status at
        once, marked stale, and builds it again in the background (lib/flowowner.py); a worktree is looked at every
        couple of seconds (flowapi TREE_EVERY)."""
        deadline = time.time() + limit
        while time.time() < deadline:
            stale = API.status(task).get("stale")
            if len(calls) >= n and not stale:
                return
            time.sleep(0.05)
    try:
        API.status(task, max_age=0)
        built = len(calls)
        time.sleep(2.2)  # older than the old two-second cache
        again = API.status(task)
        API.route("GET", "/api/tasks/%s/walkthrough" % task, {}, None) if (d / "walkthrough.json").exists() else None
        check(len(calls) == built and again.get("seams"), "a second status, and the walkthrough's, reuse the first "
                                                          "(%d builds)" % (len(calls) - built))
        with open(str(d / "plan.md"), "a") as f:
            f.write("\n")
        API.status(task)
        built_again(built + 1)
        check(len(calls) == built + 1, "a changed file in the task folder is picked up (%d)" % (len(calls) - built))
        built = len(calls)
        (CLONES / "cli-worktrees" / task / "client.py").write_text("print('changed')\n")
        built_again(built + 1)
        (CLONES / "cli-worktrees" / task / "client.py").write_text("print('changed again')\n")
        built_again(built + 2)
        check(len(calls) == built + 2, "so is an edit in a linked worktree, twice over the same changed file (%d)"
              % (len(calls) - built))
        (CLONES / "cli-worktrees" / task / "client.py").unlink()
    finally:
        API.flow_json = real

    print("== the diff view has each repository's patches, a rename as one file")
    cli_wt = CLONES / "cli-worktrees" / task
    git("mv", "README.md", "GUIDE.md", cwd=cli_wt)
    (cli_wt / "login.py").write_text("print('sign in')\n")
    try:
        files = {f["path"]: f for f in API.diff(task)["files"]}
        guide, login = files.get("cli:GUIDE.md") or {}, files.get("cli:login.py") or {}
        check(guide.get("repo") == "cli" and guide.get("from") == "README.md"
              and "rename from README.md\nrename to GUIDE.md" in (guide.get("patch") or ""),
              "a linked repository's rename has its patch, from its own worktree (%r)" % guide)
        check(login.get("repo") == "cli" and (login.get("patch") or "").startswith("diff --git a/login.py b/login.py")
              and "+print('sign in')" in login["patch"],
              "and so does a new file there, with the paths as that repository has them (%r)" % login)
    finally:
        git("mv", "GUIDE.md", "README.md", cwd=cli_wt)
        (cli_wt / "login.py").unlink()

    r = subprocess.run([sys.executable, str(ROOT / "bin" / "flow"), "record", "--save"], cwd=str(server_wt),
                       capture_output=True, text=True, env=dict(os.environ, FLOW_APP_TASK=task))
    kept = {p.parts[-4]: json.loads(p.read_text()) for p in CONFIG.glob("repos/*/record/cards/%s.json" % task)}
    check(r.returncode == 0 and sorted(kept) == ["cli", "server"],
          "the record is written to each repository's store (%s)" % (sorted(kept) or r.stderr.strip()[-300:]))
    check(all(c.get("repo") == "acme/server" and c.get("repos") == [{"name": "server", "repo": "acme/server"},
                                                                    {"name": "cli", "repo": "acme/cli"}]
              for c in kept.values()), "each copy names the card's own repository and both of them")
    for repo in ("acme/server", "acme/cli", "cli"):
        found = next((c for c in API.record(repo)["cards"] if c["card"] == task), None)
        check(found and found["live"] and [x["name"] for x in found.get("repos") or []] == ["server", "cli"],
              "the Record of %s finds the card in progress, with its repositories" % repo)
    import flowrecord
    stored = flowrecord.load_cards(flowrecord.repo_stores(CONFIG, "acme/cli"))
    check(any(c["card"] == task for c in stored), "and the CLI's own store has it once the task folder is gone")
    check(not any(c["card"] == task for c in API.record("acme/docs")["cards"]), "another repository's Record does not")


def related_test(task):
    print("== a review card: Add a related PR")
    srv = SRC / "server-worktrees" / "review-41"
    git("worktree", "add", "-q", "-b", "fix-login", str(srv), "origin/fix-login", cwd=SERVER)
    name = "review-fix-login"
    d = WORK / name
    d.mkdir()
    common = str(Path(git("rev-parse", "--path-format=absolute", "--git-common-dir", cwd=srv)).resolve())
    (d / "state.json").write_text(json.dumps({"kind": "review", "ticket": "fix-login", "branch": "fix-login",
                                              "worktree": str(srv), "repo": common, "created": "2026-12-12T10:00:00",
                                              "stages": {}, "review": {}}))
    set_prs({"acme/server": [raw_pr("acme/server", 41, "fix-login", "Fix login")],
             "acme/cli": [raw_pr("acme/cli", 12, "cli-login", "CLI login")]})
    out = []
    for bad, why in (({"pr": "nope"}, "not a PR"), ({"pr": "https://github.com/acme/server/pull/41"}, "the same repo")):
        try:
            flowmulti.related_pr(API, name, bad, out.append)
            ok = False
        except flowmulti.MultiError as e:
            ok = e.code == 400
        check(ok, "refused: %s" % why)
    lines = []
    flowmulti.related_pr(API, name, {"pr": "acme/cli#12"}, lines.append)
    ex = events(lines, "exit")
    rel = events(lines, "related")
    state = json.loads((d / "state.json").read_text())
    links = state.get("linked") or []
    where = Path(ex[0].get("worktree") or "/nowhere") if ex else Path("/nowhere")
    check(ex and ex[0]["code"] == 0 and len(links) == 1 and links[0]["repo"] == "acme/cli"
          and links[0]["worktree"] == str(where) and where.is_dir()
          and git("rev-parse", "--abbrev-ref", "HEAD", cwd=where) == "cli-login",
          "the CLI's PR is checked out in a worktree of its own and linked to the review (%s)"
          % ((ex[0].get("error") if ex else None) or ""))
    check(rel and rel[0]["repo"] and rel[0]["repo"]["name"] == "cli" and rel[0]["repo"]["pr"]["number"] == 12,
          "the stream ends with the new repository, PR and all")
    try:
        flowmulti.related_pr(API, name, {"pr": "https://github.com/acme/cli/pull/12"}, [].append)
        again = None
    except flowmulti.MultiError as e:
        again = e.code
    check(again == 409, "the same repository twice is refused")
    if "related" in (ROOT / "lib" / "flowapi.py").read_text():
        try:
            code, lines = API.route("POST", "/api/tasks/%s/related" % task, {}, {"pr": "acme/docs#1"})
            drain(lines)
        except flowapi.ApiError as e:
            code = e.code
        check(code == 400, "POST /api/tasks/<id>/related refuses a build card")

def review_start_test():
    print("== New review with a related PR: checked out first, then `flow review --with` links it")
    rec = TMP / "review-argv.json"
    stand_in = TMP / "flow-review.py"
    stand_in.write_text("import json, os, sys\njson.dump({'argv': sys.argv[1:], 'cwd': os.getcwd()}, open(%r, 'w'))\n"
                        % str(rec))
    api = flowapi.Api([sys.executable, str(stand_in)], WORK, "t", "test", settings=lambda: {"clones_dir": str(CLONES)},
                      config_dir=CONFIG)
    for related, why in ((["acme/server#40"], "a related PR in the review's own repository"),
                         (["nope"], "something that is not a PR")):
        try:
            api.route("POST", "/api/reviews", {}, {"repo": str(SERVER), "pr": "https://github.com/acme/server/pull/41",
                                                   "related": related})
            code = None
        except flowapi.ApiError as e:
            code = e.code
        check(code == 400, "refused before anything starts: %s" % why)
    code, out = api.route("POST", "/api/reviews", {}, {"repo": str(SERVER), "pr": "https://github.com/acme/server/pull/41",
                                                       "related": ["https://github.com/acme/cli/pull/12"]})
    for _ in range(600):
        if rec.exists():
            break
        time.sleep(0.1)
    got = json.loads(rec.read_text()) if rec.exists() else {}
    argv = got.get("argv") or []
    cli = Path(argv[argv.index("--with") + 1]) if "--with" in argv else Path("/nowhere")
    check(code == 202 and out["related"] == ["acme/cli#12"] and argv[:2] == ["review", "https://github.com/acme/server/pull/41"]
          and got.get("cwd") == out["worktree"] and cli.is_dir()
          and git("rev-parse", "--abbrev-ref", "HEAD", cwd=cli) == "cli-login",
          "the CLI's PR is checked out, then flow review starts with --with its worktree (%r)" % argv)


def trust_test():
    print("== someone else's PR: its app starts only when Flow may run its code")
    preview = flowpreview.Preview([sys.executable, str(ROOT / "bin" / "flow")], WORK, env=lambda: dict(os.environ),
                                  health_wait=60)
    G = flowmulti.Group(preview, CONFIG)
    d = WORK / "untrusted"
    d.mkdir()
    pr = {"number": 9, "url": "https://github.com/acme/server/pull/9", "owner": "acme", "repo": "server",
          "author": "outsider", "association": "FIRST_TIME_CONTRIBUTOR"}
    state = {"kind": "review", "worktree": str(SERVER), "branch": "pr-9", "stages": {}, "review": {"pr": pr}}

    def refused(action):
        (d / "state.json").write_text(json.dumps(state))
        try:
            drain(G.act(d, action, {}))
        except flowpreview.PreviewError as e:
            return e.reason == "untrusted_author" and e.code == 409 and "outsider isn't a member" in str(e)
        return False
    check(refused("start") and refused("restart") and refused("run-pr"),
          "Try it and Run this PR are refused, saying why, while the author is not a member")
    state["review"]["run_code"] = {"at": "2026-12-15T10:00:00"}
    check(not refused("run-pr"), "once you allowed their code, the gate lets it start")
    state["review"] = {"pr": dict(pr, association="MEMBER")}
    check(not refused("start"), "a member's PR starts as before")

    rec = TMP / "run-code-argv.json"
    stand_in = TMP / "flow-run-code.py"
    stand_in.write_text("import json, sys\njson.dump(sys.argv[1:], open(%r, 'w'))\n" % str(rec))
    api = flowapi.Api([sys.executable, str(stand_in)], WORK, "t", "test", config_dir=CONFIG)
    state["review"] = {"pr": pr}
    (d / "state.json").write_text(json.dumps(state))
    code, out = api.route("POST", "/api/tasks/untrusted/actions/run-code", {}, {"args": ["--no-test"]})
    for _ in range(100):
        if rec.exists():
            break
        time.sleep(0.1)
    argv = json.loads(rec.read_text()) if rec.exists() else None
    check(code == 202 and argv == ["review", "--run-code", "--yes", "--no-triage"],
          "POST .../actions/run-code runs flow review --run-code, taking no other flag (%r)" % argv)
    b = WORK / "built"
    b.mkdir()
    (b / "state.json").write_text(json.dumps({"kind": "build", "worktree": str(SERVER), "branch": "b", "stages": {}}))
    try:
        api.route("POST", "/api/tasks/built/actions/run-code", {}, {})
        code = None
    except flowapi.ApiError as e:
        code = e.code
    check(code == 400, "and is refused on a build card")


try:
    entries_test()
    status_unit_test()
    web_tabs_test()
    group_pages_test()
    task = card_test()
    group_test()
    core_test(task)
    related_test(task)
    review_start_test()
    trust_test()
finally:
    try:
        rows = json.loads((STACK / "slots.json").read_text())
        for r in rows.values():
            try:
                os.killpg(r["pid"], 15)
            except OSError:
                pass
    except (OSError, ValueError):
        pass
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
