#!/usr/bin/python3
"""Tests lib/flowgithub.py (a PR's details for the cards): python3 tests/github_test.py

HOME is a throwaway folder from the first line on. `gh` is a stand-in on PATH that answers `gh pr view --json` from a
JSON file the way gh does (by number, URL or branch; in a checkout, from its origin and current branch), logs every
call with its folder, and fails the way gh fails (signed out, SSO, no PR, no repository). Nothing reads the real
gh sign-in, and nothing is sent to GitHub.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-github-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_HOST", "GH_CONFIG_DIR", "GH_REPO", "GIT_DIR",
            "GIT_WORK_TREE"):
    os.environ.pop(var, None)
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1")
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = Path(HERE).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowgithub  # noqa: E402
import flowrepos  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


# ---------------------------------------------------------------------------------------------------- stand-in gh

BIN = TMP / "bin"
BIN.mkdir()
GH_DATA = TMP / "gh.json"
GH_LOG = TMP / "gh-calls.log"
(BIN / "gh").write_text('''#!/usr/bin/python3
import json, os, re, subprocess, sys
args = sys.argv[1:]
open(%(log)r, "a").write(json.dumps({"args": args, "cwd": os.getcwd(),
                                     "prompt": os.environ.get("GH_PROMPT_DISABLED")}) + "\\n")
data = json.load(open(%(data)r))
def fail(message, code=1):
    print(message, file=sys.stderr)
    sys.exit(code)
if data.get("down"):
    fail("To get started with GitHub CLI, please run:  gh auth login", 4)
if data.get("garbage"):
    print("<html>not json</html>")
    sys.exit(0)
if args[:2] == ["api", "graphql"]:
    if "graphql" not in data:
        fail("stand-in gh: no GraphQL answer set", 1)
    print(json.dumps(data["graphql"]))
    sys.exit(0)
m = re.match(r"^repos/([^/]+/[^/]+)/collaborators", args[1] if args[:1] == ["api"] and len(args) > 1 else "")
if m:
    people = data.get("collaborators", {}).get(m.group(1))
    if people is None:
        fail("gh: Must have push access to view repository collaborators. (HTTP 403)")
    print(json.dumps([{"login": p} for p in people]))
    sys.exit(0)
if args[:2] != ["pr", "view"] or "--json" not in args:
    fail("stand-in gh: unexpected %%r" %% args, 2)
rest = args[2:]
fields = rest[rest.index("--json") + 1].split(",")
rest = rest[:rest.index("--json")]
repo = None
if "--repo" in rest:
    repo = rest[rest.index("--repo") + 1]
    rest = rest[:rest.index("--repo")]
target = rest[0] if rest else None
m = re.match(r"^https://github\\.com/([^/]+/[^/]+)/pull/(\\d+)", target or "")
if m:
    repo, target = m.group(1), m.group(2)
if repo is None:
    try:
        origin = subprocess.run(["git", "config", "--get", "remote.origin.url"], capture_output=True, text=True).stdout
    except OSError:
        origin = ""
    found = re.search(r"github\\.com[:/]([^/]+/[^/]+?)(?:\\.git)?$", origin.strip())
    if not found:
        fail("none of the git remotes configured for this repository point to a known GitHub host.")
    repo = found.group(1)
owner = repo.split("/")[0]
if owner in data.get("sso_orgs", []):
    fail("GraphQL: Resource protected by organization SAML enforcement. You must grant your OAuth token access to "
         "this organization. (repository)")
prs = data["prs"].get(repo)
if prs is None:
    fail("GraphQL: Could not resolve to a Repository with the name '%%s'. (repository)" %% repo)
if target is None:
    target = subprocess.run(["git", "branch", "--show-current"], capture_output=True, text=True).stdout.strip()
if target.isdigit():
    pr = prs.get(target)
    if pr is None:
        fail("GraphQL: Could not resolve to a PullRequest with the number of %%s. (repository.pullRequest)" %% target)
else:
    pr = next((p for p in prs.values() if p.get("headRefName") == target), None)
    if pr is None:
        fail('no pull requests found for branch "%%s"' %% target)
print(json.dumps({k: pr.get(k) for k in fields}))
''' % {"log": str(GH_LOG), "data": str(GH_DATA)})
os.chmod(str(BIN / "gh"), 0o755)
os.environ["PATH"] = "%s:%s" % (BIN, os.environ["PATH"])


def gh_calls():
    return [json.loads(line) for line in GH_LOG.read_text().splitlines()] if GH_LOG.exists() else []


def run(name, at, minutes, conclusion="SUCCESS", status="COMPLETED", workflow="CI"):
    """A CheckRun as statusCheckRollup gives it: started at `at` (minutes past 10:00), running `minutes`."""
    return {"__typename": "CheckRun", "name": name, "workflowName": workflow, "status": status,
            "conclusion": conclusion if status == "COMPLETED" else "",
            "detailsUrl": "https://github.com/acme/app/actions/runs/1/job/%s" % name,
            "startedAt": "2026-12-12T10:%02d:00Z" % at,
            "completedAt": "2026-12-12T10:%02d:00Z" % (at + minutes) if status == "COMPLETED" else "0001-01-01T00:00:00Z"}


def comment(login, body, day, mine=False, hidden=False):
    return {"id": "IC_%s_%d" % (login, day), "author": {"login": login}, "authorAssociation": "MEMBER", "body": body,
            "createdAt": "2026-12-%02dT09:00:00Z" % day, "includesCreatedEdit": False, "isMinimized": hidden,
            "minimizedReason": "spam" if hidden else "", "reactionGroups": [], "viewerDidAuthor": mine,
            "url": "https://github.com/acme/app/pull/12#issuecomment-%d" % day}


PR12 = {
    "number": 12, "title": "Fix the login", "url": "https://github.com/acme/app/pull/12", "state": "OPEN",
    "isDraft": False, "body": "Users were logged out after **one minute**.\n\nFixes ENG-123.",
    "author": {"id": "U_1", "is_bot": False, "login": "ada", "name": "Ada Lovelace"},
    "labels": [{"id": "L1", "name": "bug", "description": "Something is wrong", "color": "d73a4a"},
               {"id": "L2", "name": "auth", "description": "", "color": "0e8a16"}],
    "additions": 120, "deletions": 7, "changedFiles": 4, "mergeable": "CONFLICTING", "mergeStateStatus": "DIRTY",
    "reviewDecision": "CHANGES_REQUESTED",
    "latestReviews": [
        {"id": "", "author": {"login": "grace"}, "authorAssociation": "MEMBER", "body": "Looks right to me.",
         "submittedAt": "2026-12-11T10:00:00Z", "includesCreatedEdit": False, "reactionGroups": [], "state": "APPROVED",
         "commit": {"oid": "abc"}},
        {"id": "", "author": {"login": "linus"}, "authorAssociation": "MEMBER", "body": "x" * 5000,
         "submittedAt": "2026-12-11T11:00:00Z", "includesCreatedEdit": False, "reactionGroups": [],
         "state": "CHANGES_REQUESTED", "commit": {"oid": "abc"}},
        {"id": "", "author": {"login": "ada"}, "authorAssociation": "MEMBER", "body": "Note to self",
         "submittedAt": "2026-12-11T12:00:00Z", "includesCreatedEdit": False, "reactionGroups": [],
         "state": "COMMENTED", "commit": {"oid": "abc"}},
    ],
    "reviewRequests": [{"__typename": "User", "login": "linus"}, {"__typename": "User", "login": "margaret"},
                       {"__typename": "Team", "name": "Platform", "slug": "acme/platform"}],
    "statusCheckRollup": [
        run("lint", 0, 2),
        run("unit", 0, 9, "FAILURE"),
        run("e2e", 1, 0, status="IN_PROGRESS"),
        run("label", 0, 0, "SKIPPED", workflow="Triage"),
        {"__typename": "StatusContext", "context": "ci/circleci: build", "state": "SUCCESS",
         "targetUrl": "https://circleci.com/gh/acme/app/1", "startedAt": "2026-12-12T10:00:00Z"},
        {"__typename": "StatusContext", "context": "deploy/preview", "state": "PENDING", "targetUrl": None,
         "startedAt": "2026-12-12T10:00:00Z"},
        run("cancelled-one", 0, 1, "CANCELLED"),
    ],
    "headRefName": "eng-123-fix-the-login", "headRefOid": "0123456789abcdef0123456789abcdef01234567",
    "baseRefName": "main", "updatedAt": "2026-12-12T10:05:00Z",
    "comments": [comment("grace", "First", 1), comment("app/dependabot", "Bumped", 2), comment("linus", "Second", 3),
                 comment("grace", "Third", 4), comment("margaret", "Fourth", 5),
                 comment("spammer", "Buy now", 6, hidden=True), comment("ada", "Mine", 7, mine=True),
                 comment("linus", "Fifth", 8), comment("grace", "y" * 4500, 9)],
}
PR13 = dict(PR12, number=13, url="https://github.com/acme/app/pull/13", title="Draft work", isDraft=True,
            mergeable="MERGEABLE", mergeStateStatus="DRAFT", reviewDecision="REVIEW_REQUIRED", latestReviews=[],
            reviewRequests=[], statusCheckRollup=[], comments=[], labels=[], headRefName="draft-work", body="",
            author={"id": "B_1", "is_bot": True, "login": "app/renovate"})
PR14 = dict(PR12, number=14, url="https://github.com/acme/app/pull/14", state="MERGED", mergeable="UNKNOWN",
            mergeStateStatus="UNKNOWN", reviewDecision="", headRefName="shipped",
            statusCheckRollup=[run("lint", 0, 2), run("label", 0, 0, "SKIPPED")])
GH_DATA.write_text(json.dumps({"prs": {"acme/app": {"12": PR12, "13": PR13, "14": PR14}, "acme/empty": {}},
                               "sso_orgs": ["secretcorp"]}))


def set_gh(**over):
    data = json.loads(GH_DATA.read_text())
    for k in ("down", "garbage"):
        data.pop(k, None)
    data.update(over)
    GH_DATA.write_text(json.dumps(data))


# ---------------------------------------------------------------------------------------------------- the world

CODE = TMP / "code" / "app"
CODE.mkdir(parents=True)
git("init", "-q", "-b", "main", cwd=CODE)
git("commit", "-q", "--allow-empty", "-m", "init", cwd=CODE)
git("remote", "add", "origin", "git@github.com:acme/app.git", cwd=CODE)
git("checkout", "-q", "-b", "eng-123-fix-the-login", cwd=CODE)
git("worktree", "add", "-q", "-b", "draft-work", str(TMP / "code" / "app-worktrees" / "draft"), cwd=CODE)


def details_test():
    print("== pr_details: the PR as the cards show it")
    GH_LOG.unlink() if GH_LOG.exists() else None
    pr = flowgithub.pr_details(str(CODE))
    calls = gh_calls()
    check(len(calls) == 1 and calls[0]["args"][:2] == ["pr", "view"] and calls[0]["args"][2] == "--json"
          and calls[0]["cwd"] == str(CODE) and calls[0]["prompt"] == "1",
          "in a checkout with no PR named, gh is asked in that checkout, for its current branch, without prompts")
    asked = set(calls[0]["args"][3].split(","))
    check({"statusCheckRollup", "latestReviews", "reviewRequests", "mergeable", "mergeStateStatus", "reviewDecision",
           "additions", "deletions", "changedFiles", "body", "labels", "comments", "headRefOid", "isDraft"} <= asked,
          "one call asks for everything the card shows")
    check(pr["number"] == 12 and pr["title"] == "Fix the login" and pr["url"] == "https://github.com/acme/app/pull/12"
          and pr["repo"] == "acme/app" and pr["state"] == "open" and pr["draft"] is False
          and pr["base"] == "main" and pr["head"] == "eng-123-fix-the-login" and pr["head_sha"] == PR12["headRefOid"]
          and pr["updated"] == "2026-12-12T10:05:00Z", "number, title, state, branches and head commit")
    check(pr["author"] == {"login": "ada", "name": "Ada Lovelace", "avatar": "https://avatars.githubusercontent.com/ada?s=80",
                           "bot": False}, "the author, with an avatar URL")
    check(pr["body"].startswith("Users were logged out") and pr["labels"] == [
        {"name": "bug", "color": "d73a4a", "description": "Something is wrong"},
        {"name": "auth", "color": "0e8a16", "description": None}], "the description in full, and labels with colours")
    check((pr["additions"], pr["deletions"], pr["changed_files"]) == (120, 7, 4), "size")
    check(pr["mergeable"] == "conflicting" and pr["merge_state"] == "dirty" and pr["conflicts"] is True,
          "a PR that cannot merge is marked as conflicting")
    check(pr["review_decision"] == "changes_requested", "the review decision")
    reviews = [(r["login"], r["state"], r["requested"], r["team"]) for r in pr["reviews"]]
    check(reviews == [("grace", "approved", False, False), ("linus", "changes_requested", True, False),
                      ("margaret", "requested", True, False), ("acme/platform", "requested", True, True)],
          "each reviewer's latest review, then those asked who have not reviewed; the author's own is left out")
    by = {r["login"]: r for r in pr["reviews"]}
    check(by["grace"]["avatar"] == "https://avatars.githubusercontent.com/grace?s=80" and by["acme/platform"]["avatar"] is None
          and by["acme/platform"]["name"] == "Platform" and by["grace"]["body"] == "Looks right to me."
          and by["grace"]["submitted"] == "2026-12-11T10:00:00Z", "reviewers have avatars (a team has none) and their words")
    check(len(by["linus"]["body"]) == flowgithub.TEXT_MAX + 1 and by["linus"]["truncated"] is True
          and by["grace"]["truncated"] is False, "a long review is cut, and says so")
    c = pr["checks"]
    check((c["state"], c["total"], c["passing"], c["failing"], c["running"], c["skipped"]) == ("failing", 7, 2, 2, 2, 1),
          "CI as one state, with counts: cancelled counts as failing, a pending status as running")
    check([i["name"] for i in c["items"]] == ["cancelled-one", "unit", "deploy/preview", "e2e", "ci/circleci: build",
                                              "lint", "label"],
          "failing checks first, then running, passing, skipped, each by workflow and name")
    items = {i["name"]: i for i in c["items"]}
    check(items["unit"]["duration"] == 540 and items["unit"]["conclusion"] == "failure"
          and items["unit"]["url"] == "https://github.com/acme/app/actions/runs/1/job/unit"
          and items["unit"]["workflow"] == "CI", "a check has its duration, conclusion, workflow and log link")
    check(items["e2e"]["duration"] is None and items["e2e"]["completed"] == "0001-01-01T00:00:00Z"
          and items["ci/circleci: build"]["url"] == "https://circleci.com/gh/acme/app/1"
          and items["ci/circleci: build"]["workflow"] is None and items["deploy/preview"]["url"] is None,
          "a running check has no duration; a commit status is a check too")
    check(set(items["lint"]) == {"name", "workflow", "state", "conclusion", "url", "started", "completed", "duration"}
          and all(set(i) == set(items["lint"]) for i in c["items"]), "every check has the same fields")
    cm = pr["comments"]
    check(cm["count"] == 9 and [x["body"][:6] for x in cm["latest"]] == ["Second", "Third", "Fourth", "Fifth", "yyyyyy"],
          "the latest five comments by others, oldest first; yours and hidden ones left out")
    check(cm["latest"][-1]["truncated"] is True and cm["latest"][0]["url"].endswith("#issuecomment-3")
          and cm["latest"][0]["created"] == "2026-12-03T09:00:00Z", "a comment links to itself, and a long one is cut")
    check(pr["links"] == {"conversation": "https://github.com/acme/app/pull/12",
                          "files": "https://github.com/acme/app/pull/12/files",
                          "checks": "https://github.com/acme/app/pull/12/checks",
                          "commits": "https://github.com/acme/app/pull/12/commits"}, "each part links to its GitHub page")
    check(not any(any(ch.isupper() for ch in k) for k in pr), "no gh field names leak through")


def shapes_test():
    print("== pr_details: draft, merged, bots, other ways to name a PR")
    GH_LOG.unlink() if GH_LOG.exists() else None
    draft = flowgithub.pr_details(str(TMP / "code" / "app-worktrees" / "draft"))
    check(draft["number"] == 13 and draft["state"] == "draft" and draft["draft"] is True and draft["conflicts"] is False,
          "a draft PR, found from a worktree's branch")
    check(draft["checks"] == {"state": "none", "total": 0, "passing": 0, "failing": 0, "running": 0, "skipped": 0,
                              "items": []} and draft["reviews"] == [] and draft["comments"] == {"count": 0, "latest": []}
          and draft["labels"] == [] and draft["review_decision"] == "review_required",
          "a PR with no checks, reviews or comments")
    check(draft["author"]["bot"] is True and draft["author"]["login"] == "app/renovate"
          and draft["author"]["avatar"] == "https://avatars.githubusercontent.com/renovate%5Bbot%5D?s=80",
          "a GitHub App author is a bot, with its bot user's avatar")
    check(flowgithub.comments([comment("app/dependabot", "Bumped", 4)])["latest"][0]["bot"] is True,
          "a GitHub App's comment is a bot's")
    merged = flowgithub.pr_details("acme/app", 14)
    check(merged["state"] == "merged" and merged["conflicts"] is False and merged["review_decision"] is None
          and merged["checks"]["state"] == "passing", "a merged PR: no conflict mark, checks passing with one skipped")
    check(gh_calls()[-1]["args"][2:5] == ["14", "--repo", "acme/app"], "owner/name asks gh with --repo")
    for repo, pr in (("https://github.com/acme/app", "12"), ("acme/app", "#12"), (None, "https://github.com/acme/app/pull/12"),
                     ("acme/app", "https://github.com/acme/app/pull/12/files"), ("acme/app", "eng-123-fix-the-login"),
                     (str(CODE), "eng-123-fix-the-login"), (str(TMP / "code" / "app-worktrees" / "draft"), 12)):
        check(flowgithub.pr_details(repo, pr)["number"] == 12, "the same PR from %r and %r" % (repo, pr))
    check(all(c["args"][:2] == ["pr", "view"] for c in gh_calls()), "gh is only ever asked to read a PR")


def errors_test():
    print("== pr_details: what goes wrong, by reason")

    def reason(repo, pr=None):
        try:
            flowgithub.pr_details(repo, pr)
        except flowgithub.GitHubError as e:
            return e
        return None

    e = reason("acme/app", "no-such-branch")
    check(e and e.reason == "no_pr" and "no-such-branch" in str(e), "a branch with no PR: no_pr")
    e = reason("acme/app", 99)
    check(e and e.reason == "no_pr", "a number with no PR: no_pr")
    e = reason("acme/nothing", 1)
    check(e and e.reason == "not_found", "a repository gh cannot see: not_found")
    e = reason("secretcorp/gateway", 3)
    check(e and e.reason == "sso_required" and e.org == "secretcorp" and e.url == "https://github.com/orgs/secretcorp/sso"
          and e.describe() == {"reason": "sso_required", "message": str(e), "org": "secretcorp",
                               "url": "https://github.com/orgs/secretcorp/sso"},
          "an organisation's SSO: sso_required, with the organisation and where to authorise")
    e = reason(None, "https://github.com/secretcorp/gateway/pull/3")
    check(e and e.reason == "sso_required" and e.org == "secretcorp", "the organisation comes from a PR URL too")
    set_gh(down=True)
    try:
        e = reason(str(CODE))
        check(e and e.reason == "not_signed_in" and "gh auth login" in str(e), "gh signed out: not_signed_in")
    finally:
        set_gh()
    set_gh(garbage=True)
    try:
        e = reason("acme/app", 12)
        check(e and e.reason == "gh_failed", "an answer that is not JSON: gh_failed")
    finally:
        set_gh()
    real = flowrepos.gh_path
    flowrepos.gh_path = lambda: None
    try:
        e = reason("acme/app", 12)
        check(e and e.reason == "gh_missing", "without gh: gh_missing")
    finally:
        flowrepos.gh_path = real
    GH_LOG.unlink() if GH_LOG.exists() else None
    for repo, pr in (("acme/app", None), ("acme/app", "--web"), ("acme/app", "two words"), ("acme/app", ""),
                     ("not a repo", 1), (None, 12), (None, None), (str(TMP / "nowhere"), 1), (str(TMP), 1),
                     ("https://gitlab.com/acme/app", 1)):
        e = reason(repo, pr)
        check(e is not None and e.reason == "bad_repo", "refused before asking gh: %r, %r" % (repo, pr))
    check(gh_calls() == [], "nothing refused reaches gh, so no flag can be smuggled in")


def own_pr_test():
    print("== your own PR: whether only you can push, and which threads wait on you")
    set_gh(collaborators={"me/sandbox": ["me"], "acme/app": ["me", "lead", "sam"]})
    GH_LOG.unlink() if GH_LOG.exists() else None
    check(flowgithub.only_you("me", "sandbox", now=1000) is True, "one collaborator: only you can push")
    check(flowgithub.only_you("acme", "app", now=1000) is False, "several collaborators: others can review")
    check(flowgithub.only_you("acme", "secret", now=1000) is False, "gh cannot read the list (no push access): no")
    set_gh(down=True)
    check(flowgithub.only_you("ME", "Sandbox", now=1100) is True and len(gh_calls()) == 3,
          "the answer is kept a while per repository, whatever the case of its name")
    check(flowgithub.only_you("me", "sandbox", now=1000 + flowgithub.ONLY_YOU_MAX_AGE) is False,
          "and asked again after that (signed out now: no)")
    set_gh()
    w = flowgithub.waits_on_author
    check(w("lead", 1, "me", False) and w("lead", 3, "me", True), "someone else's last word always waits on you")
    check(not w("me", 2, "me", True) and not w("Me", 1, "me", False),
          "your own reply answers a thread; a thread you started is a note for reviewers where others can push")
    check(w("me", 1, "me", True), "where only you can push, a thread you started and nobody answered waits on you")
    check(w(None, 1, "me", False), "a comment from a deleted account (no login) is someone else's")


def rounds_test():
    print("== review_rounds: what a reviewer's next round starts from")
    set_gh()
    by = {r["login"]: r for r in flowgithub.pr_details("acme/app", 12)["reviews"]}
    check(by["grace"]["commit"] == "abc" and by["margaret"].get("commit") is None,
          "each review names the commit it was left on; a reviewer only asked has none")
    set_gh(graphql={"data": {"repository": {"pullRequest": {
        "commits": {"nodes": [{"commit": {"oid": "c1", "messageHeadline": "Return 0 for an empty list"}},
                              {"commit": {"oid": None}}, "junk",
                              {"commit": {"oid": "c2", "messageHeadline": "Guard", "committedDate": "2026-12-14T10:00:00Z"}}]},
        "reviewThreads": {"nodes": [
            {"id": "T1", "path": "calc.js", "line": None, "originalLine": 2, "isResolved": False, "isOutdated": True,
             "comments": {"nodes": [{"author": {"login": "me"}, "body": "Divide by zero", "url": "u1", "createdAt": "a"},
                                    {"author": None, "body": "Fixed", "url": "u2", "createdAt": "b"}]}},
            {"id": "T2", "comments": {"nodes": []}}, "junk"]}}}}})
    GH_LOG.unlink() if GH_LOG.exists() else None
    r = flowgithub.review_rounds("acme", "app", 12)
    calls = gh_calls()
    check(r == {"commits": [{"sha": "c1", "subject": "Return 0 for an empty list"},
                            {"sha": "c2", "subject": "Guard", "date": "2026-12-14T10:00:00Z"}],
                "threads": [{"id": "T1", "url": "u1", "path": "calc.js", "line": 2, "resolved": False, "outdated": True,
                             "comments": [{"author": "me", "body": "Divide by zero", "url": "u1", "created": "a"},
                                          {"author": "ghost", "body": "Fixed", "url": "u2", "created": "b"}]}]},
          "the PR's commits (with when each was made, where GitHub says) and each thread with its comments in order; "
          "a deleted account is ghost, empty threads go")
    check(len(calls) == 1 and calls[0]["args"][:2] == ["api", "graphql"]
          and not any("mutation" in a for a in calls[0]["args"]) and "number=12" in calls[0]["args"],
          "one read-only GraphQL query for that PR")
    set_gh(graphql={"data": {"repository": {"pullRequest": None}}})
    check(flowgithub.review_rounds("acme", "app", 99) is None, "no such PR: nothing to tell")
    set_gh(down=True)
    check(flowgithub.review_rounds("acme", "app", 12) is None, "gh signed out: nothing to tell, no error")
    set_gh()


for test in (details_test, shapes_test, errors_test, own_pr_test, rounds_test):
    try:
        test()
    except Exception as e:  # a crash fails that test and the rest still run
        import traceback
        traceback.print_exc()
        check(False, "%s crashed: %s" % (test.__name__, e))

shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
