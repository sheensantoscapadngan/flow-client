#!/usr/bin/python3
"""Tests the Review board's inbox (lib/flowinbox.py, GET /api/reviews/inbox, app/docs/design.md section 6):
python3 tests/inbox_test.py

HOME is a throwaway folder from the first line on. GitHub is a stand-in `gh` that answers `gh api graphql` from JSON
files (the inbox query's answer, or how gh fails, and a PR's preview), and one local bare repository that git clones
in place of github.com/acme/app. Claude and Codex are tests/fake_agent.py. Nothing reaches GitHub.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-inbox-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("FLOW_CONFIG_DIR", "FLOW_WORK_DIR", "GIT_DIR", "GIT_WORK_TREE", "FLOW_APP_TASK"):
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
import flowinbox  # noqa: E402
import flowmachines  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True).stdout.strip()


CONFIG = HOME / ".config" / "flow"
CONFIG.mkdir(parents=True)
shutil.copy(str(HERE / "fixtures" / "config.json"), str(CONFIG / "config.json"))
WORK = TMP / "work"
WORK.mkdir()
CLONES = TMP / "clones"
GITHUB = TMP / "github.com"
BIN = TMP / "bin"
BIN.mkdir()
GH_DIR = TMP / "gh"
GH_DIR.mkdir()
for name in ("claude", "codex"):
    (BIN / name).write_text('#!/bin/sh\nexec %s %s %s "$@"\n' % (sys.executable, HERE / "fake_agent.py", name))
    os.chmod(str(BIN / name), 0o755)

GH = r'''#!%(python)s
"""Stand-in gh: `api graphql` answers the inbox query from inbox.json and any other query from preview.json; an
answer {"exit": N, "stderr": "..."} is gh failing. `search prs --review-requested=@me|--assignee=@me` answers from
search-requested.json / search-assigned.json ([] without one); `api -i orgs/<org>/repos?per_page=1` answers from
sso-<org>.txt as single sign-on refusing it, its link in X-GitHub-SSO (an empty answer without one); `api user/orgs...`
answers from orgs.json. Every call is logged; anything else fails as gh would offline."""
import json, os, sys
args = sys.argv[1:]
d = os.environ["FAKE_INBOX_DIR"]
open(os.path.join(d, "calls.log"), "a").write(json.dumps(args) + "\n")
if args[:1] == ["api"] and "Accept: application/vnd.github.v3.diff" in args:
    number = args[-1].rsplit("/", 1)[-1]
    path = os.path.join(d, "diff-%%s.diff" %% number)
    if not os.path.exists(path):
        sys.stderr.write("gh: Not Found (HTTP 404)\n")
        sys.exit(1)
    sys.stdout.write(open(path).read())
    sys.exit(0)
if args[:2] == ["api", "graphql"]:
    query = next((a[6:] for a in args if a.startswith("query=")), "")
    answer = json.load(open(os.path.join(d, "inbox.json" if "search(" in query else "preview.json")))
    if "exit" in answer:
        sys.stderr.write(answer.get("stderr", ""))
        if answer.get("stdout"):
            sys.stdout.write(json.dumps(answer["stdout"]))
        sys.exit(answer["exit"])
    print(json.dumps(answer))
    sys.exit(0)
if args[:2] == ["search", "prs"]:
    kind = "requested" if "--review-requested=@me" in args else "assigned" if "--assignee=@me" in args else None
    path = os.path.join(d, "search-%%s.json" %% kind)
    sys.stdout.write(open(path).read() if kind and os.path.exists(path) else "[]")
    sys.exit(0)
if args[:2] == ["api", "-i"] and args[2].startswith("orgs/"):
    path = os.path.join(d, "sso-%%s.txt" %% args[2].split("/")[1])
    if os.path.exists(path):
        sys.stdout.write("HTTP/2.0 403 Forbidden\nX-Github-Sso: required; url=%%s\n\n{}" %% open(path).read())
        sys.stderr.write("gh: Resource protected by organization SAML enforcement. (HTTP 403)\n")
        sys.exit(1)
    sys.stdout.write("HTTP/2.0 200 OK\n\n[]")
    sys.exit(0)
if args[:2] == ["api", "user/orgs?per_page=100"] and os.path.exists(os.path.join(d, "orgs.json")):
    sys.stdout.write(open(os.path.join(d, "orgs.json")).read())
    sys.exit(0)
sys.stderr.write("gh: not in this test\n")
sys.exit(1)
''' % {"python": sys.executable}
(BIN / "gh").write_text(GH)
os.chmod(str(BIN / "gh"), 0o755)
# The glance's Claude (skills/glance-pr): logs how it was run and answers from pr.json, rewording one area.
GLANCE = r'''#!%(python)s
import json, os, re, sys
d = os.environ["FAKE_INBOX_DIR"]
open(os.path.join(d, "claude.log"), "a").write(json.dumps(sys.argv[1:]) + "\n")
pr = json.load(open(re.search(r"The PR: (\S+pr\.json)", sys.argv[-1]).group(1)))
if os.path.exists(os.path.join(d, "glance-slow")):
    import time; time.sleep(1.5)
print("Read it.\n\n```json\n" + json.dumps({"summary": ["%%s: what it changes, in behaviour." %% pr["title"],
      "A second sentence."], "underneath": {"config": {"changed": True, "what": ["reads INVOICE_PREFIX, default INV"]}}})
      + "\n```")
''' % {"python": sys.executable}
(BIN / "glance-claude").write_text(GLANCE)
os.chmod(str(BIN / "glance-claude"), 0o755)
os.environ.update(PATH="%s:%s" % (BIN, os.environ["PATH"]), FAKE_INBOX_DIR=str(GH_DIR),
                  FAKE_COUNTER_DIR=str(TMP / "count"),
                  GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="url.file://%s/.insteadOf" % GITHUB,
                  GIT_CONFIG_VALUE_0="https://github.com/")
(TMP / "count").mkdir()

# The one repository GitHub has here.
(GITHUB / "acme").mkdir(parents=True)
seed = TMP / "seed"
seed.mkdir()
git("init", "-q", cwd=seed)
(seed / "calc.js").write_text("module.exports = (a) => a\n")
git("add", ".", cwd=seed)
git("commit", "-qm", "first", cwd=seed)
git("clone", "-q", "--bare", str(seed), str(GITHUB / "acme" / "app.git"))

API = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "t", "test",
                  settings=lambda: {"clones_dir": str(CLONES)}, config_dir=CONFIG)
API.inbox()
API._glances.claude = str(BIN / "glance-claude")


def pr(repo, number, title, requested=(), teams=(), reviews=(), head="h1", updated="2026-12-12T09:00:00Z",
       asked_at="2026-12-12T08:00:00Z", checks="SUCCESS", recent=(), pushed="2026-12-12T06:00:00Z"):
    """One PR as the inbox query's fragment gives it: `reviews` are yours, (submitted, commit[, state]); `recent` the
    last commits, (oid, committed), oldest first."""
    return {"number": number, "title": title, "url": "https://github.com/%s/pull/%d" % (repo, number),
            "isDraft": False, "updatedAt": updated, "createdAt": "2026-12-10T09:00:00Z", "changedFiles": 3,
            "additions": 40, "deletions": 5, "headRefOid": head, "author": {"login": "priya"},
            "repository": {"nameWithOwner": repo}, "labels": {"nodes": [{"name": "backend"}]},
            "reviewRequests": {"nodes": [{"requestedReviewer": {"__typename": "User", "login": u}} for u in requested]
                               + [{"requestedReviewer": {"__typename": "Team", "slug": t.lower(), "name": t,
                                                         "organization": {"login": "acme"}}} for t in teams]},
            "commits": {"nodes": [{"commit": {"oid": head, "committedDate": pushed,
                                              "statusCheckRollup": {"state": checks}}}]},
            "recent": {"nodes": [{"commit": {"oid": oid, "committedDate": at}} for oid, at in recent]},
            "reviews": {"nodes": [{"author": {"login": "me"}, "submittedAt": r[0], "commit": {"oid": r[1]},
                                   "state": r[2] if len(r) > 2 else "COMMENTED"} for r in reviews]},
            "timelineItems": {"nodes": [{"__typename": "ReviewRequestedEvent", "createdAt": asked_at}]}}


def github(requested=(), assigned=(), errors=None, mine=(), reviewed=()):
    answer = {"data": {"viewer": {"login": "me"}, "requested": {"nodes": list(requested)},
                       "assigned": {"nodes": list(assigned)}, "reviewed": {"nodes": list(reviewed)},
                       "mine": {"nodes": list(mine)}}}
    if errors:
        answer["errors"] = errors
    (GH_DIR / "inbox.json").write_text(json.dumps(answer))


def calls():
    try:
        return [json.loads(l) for l in (GH_DIR / "calls.log").read_text().splitlines()]
    except OSError:
        return []


def inbox(fresh=True, **query):
    q = {k: [str(v)] for k, v in query.items()}
    if fresh:
        q["fresh"] = ["1"]
    return API.route("GET", "/api/reviews/inbox", q, None)[1]


def inbox_test():
    print("== the inbox: every PR on GitHub waiting on you, read through gh")
    direct = pr("acme/app", 7, "Fix average", requested=("me",), updated="2026-12-12T10:00:00Z")
    team = pr("acme/web", 12, "New export page", requested=("ana",), teams=("Platform",))
    again = pr("acme/app", 9, "Retry the upload", requested=("me",), head="h2",
               reviews=[("2026-12-11T09:00:00Z", "h1")], asked_at="2026-12-12T07:00:00Z")
    mine = pr("other/tool", 3, "Bump the CLI", updated="2026-12-09T09:00:00Z")
    github([direct, team, again], [mine, direct])
    out = inbox()
    by = {e["key"]: e for e in out["prs"]}
    check(out["signed_in"] and sorted(by) == ["acme/app#7", "acme/app#9", "acme/web#12", "other/tool#3"]
          and [e["key"] for e in out["prs"]][0] == "acme/app#7" and out["count"] == 4,
          "every PR asked of you or assigned to you, each once, newest first (%r)" % [e["key"] for e in out["prs"]])
    check(by["acme/app#7"]["why"] == "asked you" and by["acme/web#12"]["why"] == "asked Platform"
          and by["other/tool#3"]["why"] == "assigned to you",
          "each says why: asked you, asked a team, assigned to you (%r)" % {k: e["why"] for k, e in by.items()})
    e = by["acme/app#7"]
    check((e["repo"], e["number"], e["title"], e["author"], e["files"], e["additions"], e["deletions"], e["checks"],
           e["labels"], e["draft"], e["card"]) == ("acme/app", 7, "Fix average", "priya", 3, 40, 5, "passing",
                                                   ["backend"], False, None),
          "a PR has its repository, title, author, size, checks and labels, and no card yet (%r)" % e)
    check(by["acme/app#9"]["re_requested"] and by["acme/app#9"]["reviewed"] == "before_push"
          and not by["acme/app#7"]["re_requested"] and by["acme/app#7"]["reviewed"] == "never",
          "a PR you reviewed before its last push and are asked again is re-requested")
    seq = out["seq"]

    print("== Not for me: hidden here, back when asked again")
    r = API.route("POST", "/api/reviews/inbox/acme/web/12/hide", {}, {})[1]
    out = inbox(fresh=False)
    check(r == {"hidden": "acme/web#12"} and "acme/web#12" not in [e["key"] for e in out["prs"]]
          and out["hidden"] == 1 and not any("--method" in c or "POST" in c for c in calls()),
          "a hidden PR leaves the inbox, and nothing is written to GitHub")
    time.sleep(1.1)
    asked = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 1))
    github([direct, dict(team, timelineItems={"nodes": [{"__typename": "ReviewRequestedEvent", "createdAt": asked}]}),
            again], [mine])
    out = inbox()
    check("acme/web#12" in [e["key"] for e in out["prs"]] and out["hidden"] == 0,
          "it comes back when your review is asked again after the hide")

    print("== leaving and arriving")
    github([direct, again], [])
    out = inbox()
    check(sorted(e["key"] for e in out["prs"]) == ["acme/app#7", "acme/app#9"] and out["seq"] == seq,
          "a PR closed, merged or no longer asked of you leaves; seq stays when nothing arrived")
    new = pr("acme/app", 15, "Cache the totals", requested=("me",))
    github([direct, again, new], [])
    started = time.time()
    API.inbox().ask = lambda: (json.loads((GH_DIR / "inbox.json").read_text())["data"], [], None)
    out = API.route("GET", "/api/reviews/inbox", {"after": [str(seq)], "wait": ["5"], "fresh": ["1"]}, None)[1]
    check(out["seq"] == seq + 1 and "acme/app#15" in [e["key"] for e in out["prs"]] and time.time() - started < 4,
          "a PR that arrives moves seq, and a request waiting on it answers at once")
    API.inbox().ask = lambda: flowinbox.gh_graphql(flowinbox.QUERY)
    started = time.time()
    out = API.route("GET", "/api/reviews/inbox", {"after": [str(out["seq"])], "wait": ["1"]}, None)[1]
    check(time.time() - started >= 0.9, "with nothing new, it waits as long as asked, then answers as it is")
    # The app asks by several requests at once and shows the newest answer: each is numbered as it is put together.
    import threading
    got = []
    asks = [threading.Thread(target=lambda: got.append(inbox())) for _ in range(8)]
    for a in asks:
        a.start()
    waited = API.route("GET", "/api/reviews/inbox", {"after": [str(out["seq"])], "wait": ["1"]}, None)[1]
    for a in asks:
        a.join()
    revs = [g["rev"] for g in got]
    check(len(set(revs)) == 8 and min(revs) > out["rev"] and waited["rev"] > max(revs) and waited["seq"] == out["seq"],
          "every answer is numbered in the order it was put together, one that waited as of when it answered (%r)"
          % (revs,))

    print("== your own PRs: a reviewer waiting on you")

    def own(number, threads, decision=None):
        return {"number": number, "url": "https://github.com/acme/app/pull/%d" % number, "reviewDecision": decision,
                "repository": {"nameWithOwner": "acme/app"}, "reviewThreads": {"nodes": [
                    {"id": "PRRT_%d_%d" % (number, i), "isResolved": t[1],
                     "comments": {"nodes": [{"databaseId": t[2] if len(t) > 2 else 100 + i, "author": {"login": t[0]}}]}}
                    for i, t in enumerate(threads)]}}

    API.inbox().ask = lambda: (json.loads((GH_DIR / "inbox.json").read_text())["data"], [], None)
    github([direct, again], [], mine=[own(20, [("lead", False), ("me", False), ("sam", True)]), own(21, [("me", False)]),
                                      own(22, [], decision="CHANGES_REQUESTED")])
    out = inbox()
    seq = out["seq"]
    check(sorted((m["key"], m["waiting"], m["changes_requested"]) for m in out["mine"])
          == [("acme/app#20", 1, False), ("acme/app#22", 0, True)],
          "a PR of yours waits on you when a thread has someone else's last word, or changes are requested (%r)"
          % out["mine"])
    github([direct, again], [], mine=[own(20, [("lead", False), ("me", False), ("sam", False)]),
                                      own(22, [], decision="CHANGES_REQUESTED")])
    out = API.route("GET", "/api/reviews/inbox", {"after": [str(seq)], "wait": ["5"], "fresh": ["1"]}, None)[1]
    check(out["seq"] == seq + 1 and [m["waiting"] for m in out["mine"] if m["key"] == "acme/app#20"] == [2],
          "a new comment on your PR moves seq, so the board hears of it at once")
    github([direct, again], [], mine=[own(20, [("lead", False), ("me", False), ("me", False)])])
    out = inbox()
    check(out["seq"] == seq + 1 and [m["waiting"] for m in out["mine"]] == [1],
          "answering a thread lowers the count without moving seq")
    # Skipped in Reviewers said: off the count, until the reviewer writes again (a new last comment, a new key).
    notes = WORK / "address-feature" / "address-notes.md"
    notes.parent.mkdir(parents=True, exist_ok=True)
    notes.write_text("# Address notes\n\n```json\n%s\n```\n" % json.dumps({"address": "comments", "decisions": [
        {"key": "PRRT_20_0-100", "decision": "skip"}, {"key": "PRRT_20_1-101", "decision": "reply"}]}))
    github([direct, again], [], mine=[own(20, [("lead", False), ("lead", False), ("me", False)])])
    out = inbox()
    check([m["waiting"] for m in out["mine"]] == [1] and "threads" not in out["mine"][0],
          "a thread you skipped stops counting; one you answered in a draft still counts until it is posted")
    github([direct, again], [], mine=[own(20, [("lead", False, 300), ("me", False)])])
    out = inbox()
    check([m["waiting"] for m in out["mine"]] == [1], "the reviewer writing again in a skipped thread counts it again")
    github([direct, again], [], mine=[own(20, [("lead", False)])])
    out = inbox()
    check(out["mine"] == [], "a PR whose only waiting thread you skipped is not waiting on you")
    notes.unlink()
    # Two threads that ask the same thing (Reviewers said's `same_as`) are one comment to address on the board's chip.
    briefs = WORK / "address-feature" / "address-briefs" / "abc123"
    briefs.mkdir(parents=True, exist_ok=True)
    (briefs / "PRRT_20_1-101.md").write_text("Same as the first.\n\n```json\n%s\n```\n" % json.dumps(
        {"action": "fix", "about": "x", "change": "y", "reply": "z", "same_as": "PRRT_20_0-100"}))
    github([direct, again], [], mine=[own(20, [("lead", False), ("sam", False), ("lead", False)])])
    out = inbox()
    check([m["waiting"] for m in out["mine"]] == [2], "a thread that asks the same as another waiting one counts once (%r)"
          % out["mine"])
    github([direct, again], [], mine=[own(20, [("lead", True), ("sam", False)])])
    out = inbox()
    check([m["waiting"] for m in out["mine"]] == [1], "once the one it repeats is resolved, it counts on its own")
    shutil.rmtree(WORK / "address-feature" / "address-briefs")
    API.inbox().ask = lambda: flowinbox.gh_graphql(flowinbox.QUERY)

    print("== the light preview")
    (GH_DIR / "preview.json").write_text(json.dumps({"data": {"repository": {"pullRequest": {
        "number": 7, "title": "Fix average", "url": "https://github.com/acme/app/pull/7", "body": "Divides by n.",
        "isDraft": False, "state": "OPEN", "updatedAt": "2026-12-12T10:00:00Z", "additions": 40, "deletions": 5,
        "changedFiles": 3, "author": {"login": "priya"},
        "files": {"totalCount": 3, "nodes": [{"path": "src/stats/average.js", "additions": 30, "deletions": 4},
                                             {"path": "src/stats/sum.js", "additions": 2, "deletions": 1},
                                             {"path": "README.md", "additions": 8, "deletions": 0}]},
        "reviewRequests": {"nodes": [{"requestedReviewer": {"__typename": "User", "login": "me"}}]},
        "latestReviews": {"nodes": [{"author": {"login": "ana"}, "state": "APPROVED", "submittedAt": "x"}]},
        "comments": {"totalCount": 2}, "reviewThreads": {"totalCount": 1},
        "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS", "contexts": {"nodes": [
            {"__typename": "CheckRun", "name": "unit", "status": "COMPLETED", "conclusion": "SUCCESS",
             "detailsUrl": "https://ci/1"}]}}}}]}}}}}))
    p = API.route("GET", "/api/reviews/inbox/acme/app/7", {}, None)[1]
    check(p["body"] == "Divides by n." and [f["path"] for f in p["files"]] == ["src/stats/average.js",
                                                                              "src/stats/sum.js", "README.md"]
          and [(a["area"], a["files"]) for a in p["areas"]] == [("src/stats/", 2), ("(top level)", 1)]
          and p["checks"] == [{"name": "unit", "state": "success", "url": "https://ci/1"}]
          and [(r["login"], r["state"]) for r in p["reviewers"]] == [("me", "requested"), ("ana", "approved")]
          and p["conversation"] == 3 and p["card"] is None,
          "the preview has the description, files by path and by area, checks, reviewers and the conversation")
    check(not CLONES.exists() and not list(TMP.glob("**/*-worktrees")) and not list(WORK.glob("*/state.json"))
          and all(c[0] == "api" and not {"-X", "--method", "POST"} & set(c) for c in calls())
          and not any("mutation" in a for c in calls() for a in c),
          "reading the inbox and a preview clones nothing, makes no worktree, and only reads GitHub")

    print("== GitHub out of reach")
    (GH_DIR / "inbox.json").write_text(json.dumps({"exit": 4, "stderr": "To get started with GitHub CLI, please run:"
                                                                       "  gh auth login\n"}))
    out = inbox()
    check(out["signed_in"] is False and out["prs"] == [] and out["fix"] == "gh auth login" and out["count"] == 0,
          "signed out: no PRs, signed_in false, and the command that fixes it (%r)" % {k: out[k] for k in ("error", "fix")})
    (GH_DIR / "inbox.json").write_text(json.dumps({"exit": 1, "stderr": "gh: Resource protected by organization SAML"
                                                   " enforcement.\n", "stdout": {"data": {
        "viewer": {"login": "me"}, "requested": {"nodes": [direct]}, "assigned": {"nodes": []}}, "errors": [
        {"type": "FORBIDDEN", "message": "Resource protected by organization SAML enforcement. You must grant your "
                                         "OAuth token access to the `secretco` organization."}]}}))
    out = inbox()
    check(out["signed_in"] and [e["key"] for e in out["prs"]] == ["acme/app#7"]
          and out["errors"] == [{"org": "secretco", "error": "secretco uses single sign-on, so its PRs aren't shown. "
                                 "Sign in there once; no gh command can do it.",
                                 "fix": None, "url": "https://github.com/orgs/secretco/sso", "sso": True}],
          "an organization that needs single sign-on is named, with where to sign in, and the rest still shows (%r)"
          % out["errors"])

    print("== Single sign-on nulls a PR and names no organization: search lists it")
    API.inbox().ask = flowinbox.ask_github
    saml = "Resource protected by organization SAML enforcement. You must grant your OAuth token access to this " \
           "organization."
    link = "https://github.com/orgs/secretco/sso?authorization_request=A1b2C3-d4"
    (GH_DIR / "inbox.json").write_text(json.dumps({"exit": 1, "stderr": "gh: %s\n" % saml, "stdout": {"data": {
        "viewer": {"login": "me"}, "requested": {"nodes": [direct]}, "assigned": {"nodes": [None]},
        "mine": {"nodes": [None]}}, "errors": [
        {"type": "FORBIDDEN", "path": ["assigned", "nodes", 0], "extensions": {"saml_failure": True}, "message": saml},
        {"type": "FORBIDDEN", "path": ["mine", "nodes", 0], "extensions": {"saml_failure": True}, "message": saml}]}}))
    found = {"author": {"login": "docs-bot[bot]", "type": "Bot"}, "createdAt": "2026-04-08T22:24:18Z",
             "isDraft": False, "labels": [{"name": "docs"}], "number": 5977,
             "repository": {"name": "gateway", "nameWithOwner": "secretco/gateway"}, "title": "docs: strict host checks note",
             "updatedAt": "2026-04-08T22:31:00Z", "url": "https://github.com/secretco/gateway/pull/5977"}
    # Your own PR, assigned to yourself: search cannot leave it out, and the inbox does.
    own = dict(found, number=4821, title="feat: my own change", author={"login": "Me"},
               url="https://github.com/secretco/gateway/pull/4821")
    (GH_DIR / "search-assigned.json").write_text(json.dumps([found, own]))
    (GH_DIR / "search-requested.json").write_text(json.dumps([dict(found, number=7, title="Fix average",
        repository={"name": "app", "nameWithOwner": "acme/app"}, url="https://github.com/acme/app/pull/7")]))
    (GH_DIR / "sso-secretco.txt").write_text(link)
    (GH_DIR / "calls.log").unlink()
    out = inbox()
    by = {e["key"]: e for e in out["prs"]}
    gateway = by.get("secretco/gateway#5977") or {}
    check(out["signed_in"] and sorted(by) == ["acme/app#7", "secretco/gateway#5977"] and out["count"] == 2
          and gateway.get("sso") == {"org": "secretco", "url": link} and gateway.get("why") == "assigned to you"
          and gateway.get("title") == "docs: strict host checks note" and gateway.get("author") == "docs-bot[bot]"
          and gateway.get("url") == found["url"] and gateway.get("labels") == ["docs"] and by["acme/app#7"]["sso"] is None,
          "the PR GraphQL nulled comes from search, with what search knows and the organization to sign in to, and "
          "never your own PR assigned to you (%r)"
          % gateway)
    check(out["errors"] == [{"org": "secretco", "error": "secretco uses single sign-on, so gh sees only the titles "
                             "of its PRs. Sign in there once; no gh command can do it.",
                             "fix": None, "url": link, "sso": True}],
          "one line for the organization, with GitHub's own sign-in link for this token (%r)" % out["errors"])
    kept = (GH_DIR / "preview.json").read_text()
    (GH_DIR / "preview.json").write_text(json.dumps({"exit": 1, "stderr": "gh: %s\n" % saml, "stdout": {
        "data": {"repository": None}, "errors": [{"type": "FORBIDDEN", "path": ["repository"],
                                                  "extensions": {"saml_failure": True}, "message": saml}]}}))
    try:
        said = API.route("GET", "/api/reviews/inbox/secretco/gateway/5977", {}, None)
    except flowapi.ApiError as e:
        said = (e.code, e.reason, str(e))
    check(said[:2] == (403, "sso") and "secretco uses single sign-on" in said[2],
          "its preview says the organization needs single sign-on (%r)" % (said,))
    (GH_DIR / "preview.json").write_text(kept)
    check(calls() and all(c[:2] == ["search", "prs"] or (c[0] == "api" and not {"-X", "--method"} & set(c))
                          for c in calls()) and not any("mutation" in a for c in calls() for a in c),
          "finding it only searches and reads GitHub (%r)" % calls())
    for name in ("search-assigned.json", "search-requested.json", "sso-secretco.txt"):
        (GH_DIR / name).unlink()
    (GH_DIR / "inbox.json").write_text(json.dumps({"exit": 1, "stderr": "gh: %s\n" % saml, "stdout": {"data": {
        "viewer": {"login": "me"}, "requested": {"nodes": [direct]}, "assigned": {"nodes": [None]}}, "errors": [
        {"type": "FORBIDDEN", "path": ["assigned", "nodes", 0], "extensions": {"saml_failure": True},
         "message": saml}]}}))
    out = inbox()
    check([e["key"] for e in out["prs"]] == ["acme/app#7"] and len(out["errors"]) == 1
          and out["errors"][0]["org"] is None and out["errors"][0]["fix"] is None
          and "single sign-on" in out["errors"][0]["error"],
          "when search cannot list it either, the rest still shows with a line about single sign-on (%r)"
          % out["errors"])

    print("== PRs you reviewed: yours again once the author pushes, else the author's")
    API.inbox().ask = lambda: flowinbox.gh_graphql(flowinbox.QUERY)
    (GH_DIR / "calls.log").unlink()
    pushed = pr("acme/app", 50, "Split the invoice job", head="c3", pushed="2026-12-12T10:00:00Z",
                reviews=[("2026-12-10T09:00:00Z", "c1", "CHANGES_REQUESTED")],
                recent=[("c1", "2026-12-09T09:00:00Z"), ("c2", "2026-12-11T09:00:00Z"), ("c3", "2026-12-12T10:00:00Z")])
    quiet = pr("acme/app", 51, "Rename the plans table", head="q1",
               reviews=[("2026-12-11T09:00:00Z", "q0", "COMMENTED"), ("2026-12-11T12:00:00Z", "q1", "APPROVED")],
               recent=[("q0", "2026-12-10T09:00:00Z"), ("q1", "2026-12-11T10:00:00Z")])
    forced = pr("acme/app", 52, "Drop the old export", head="f2", reviews=[("2026-12-10T09:00:00Z", "gone")],
                recent=[("f1", "2026-12-09T09:00:00Z"), ("f2", "2026-12-12T09:00:00Z")])
    fresh_one = pr("acme/web", 53, "Add the audit page")
    done = pr("acme/web", 54, "Fix the footer", head="d1", reviews=[("2026-12-11T09:00:00Z", "d1", "APPROVED")])
    asked = pr("acme/web", 55, "Tidy the logs", requested=("me",), head="t1", reviews=[("2026-12-11T09:00:00Z", "t1")])
    started = pr("acme/web", 56, "Queue the emails", reviews=[(None, "h1", "PENDING")])
    github([asked], [fresh_one, done, pushed], reviewed=[pushed, quiet, forced, done, asked, started])
    out = inbox()
    by = {e["key"]: e for e in out["prs"]}
    query = next((a for c in calls() for a in c if a.startswith("query=")), "")
    check("reviewed-by:@me -author:@me" in query and "first: %d" % flowinbox.FIRST in query,
          "the inbox also searches the open PRs you reviewed (not your own), 50 at most")
    check(sorted(by) == ["acme/app#50", "acme/app#51", "acme/app#52", "acme/web#53", "acme/web#54", "acme/web#55",
                         "acme/web#56"],
          "a PR you reviewed is listed once, however many searches found it (%r)" % sorted(by))
    check((by["acme/app#50"]["turn"], by["acme/app#50"]["new_commits"], by["acme/app#50"]["why"],
           by["acme/app#50"]["requested_at"]) == ("yours", 2, "assigned to you", "2026-12-12T10:00:00Z"),
          "the author pushed twice since your review: your turn, 2 new commits, waiting since the push (%r)"
          % by["acme/app#50"])
    check((by["acme/app#51"]["turn"], by["acme/app#51"]["new_commits"], by["acme/app#51"]["why"],
           by["acme/app#51"]["requested_at"]) == ("author", 0, "you approved", "2026-12-11T12:00:00Z"),
          "you reviewed the head and nothing came since: the author's turn, since your latest review (%r)"
          % by["acme/app#51"])
    check((by["acme/app#52"]["turn"], by["acme/app#52"]["new_commits"], by["acme/app#52"]["why"])
          == ("yours", 1, "you commented"),
          "after a force-push the commits made since your review count (%r)" % by["acme/app#52"])
    check(by["acme/web#53"]["turn"] == "yours" and by["acme/web#53"]["why"] == "assigned to you"
          and by["acme/web#54"]["turn"] == "author" and by["acme/web#55"]["turn"] == "yours"
          and by["acme/web#55"]["re_requested"] and by["acme/web#55"]["new_commits"] == 0,
          "assigned and never reviewed is yours; assigned and reviewed with nothing new is the author's; asked again "
          "is yours with no new commits")
    check((by["acme/web#56"]["turn"], by["acme/web#56"]["why"]) == ("yours", "you started a review"),
          "a review you started and never submitted is yours to finish (%r)" % by["acme/web#56"])
    check(out["count"] == 5, "only the PRs that are your turn count (%r)" % out["count"])
    seq = out["seq"]
    later = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 60))
    quiet2 = dict(quiet, headRefOid="q2", commits={"nodes": [{"commit": {"oid": "q2", "committedDate": later}}]},
                  recent={"nodes": quiet["recent"]["nodes"] + [{"commit": {"oid": "q2", "committedDate": later}}]})
    github([asked], [fresh_one, done, pushed], reviewed=[pushed, quiet2, forced, done, asked])
    out = inbox()
    e = {e["key"]: e for e in out["prs"]}["acme/app#51"]
    check(out["seq"] == seq + 1 and (e["turn"], e["new_commits"], e["requested_at"]) == ("yours", 1, later),
          "the author pushing to a PR that waited on them moves seq: it is yours again (%r)" % e)
    API.route("POST", "/api/reviews/inbox/acme/app/51/hide", {}, {})
    check("acme/app#51" not in [x["key"] for x in inbox()["prs"]], "Not for me hides it")
    time.sleep(1.1)
    later = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + 1))
    quiet3 = dict(quiet2, headRefOid="q3", commits={"nodes": [{"commit": {"oid": "q3", "committedDate": later}}]},
                  recent={"nodes": quiet2["recent"]["nodes"] + [{"commit": {"oid": "q3", "committedDate": later}}]})
    github([asked], [fresh_one, done, pushed], reviewed=[pushed, quiet3, forced, done, asked])
    e = {e["key"]: e for e in inbox()["prs"]}.get("acme/app#51") or {}
    check(e.get("new_commits") == 2, "and it comes back when the author pushes again after the hide (%r)" % e)

    print("== an organization's single sign-on hides its PRs from search: one line, with GitHub's link")
    API.inbox().ask = flowinbox.ask_github
    flowinbox.ORG_CACHE.update(at=0.0, orgs=[], open={})
    (GH_DIR / "orgs.json").write_text(json.dumps([{"login": "acme"}, {"login": "secretco"}]))
    (GH_DIR / "sso-secretco.txt").write_text(link)
    github([direct], [])
    (GH_DIR / "calls.log").unlink()
    out = inbox()
    check([e["key"] for e in out["prs"]] == ["acme/app#7"]
          and out["errors"] == [{"org": "secretco", "error": "secretco uses single sign-on, so its PRs aren't shown. "
                                 "Sign in there once; no gh command can do it.", "fix": None, "url": link,
                                 "sso": True}],
          "with none of its PRs in the answer, the organization is still named, with GitHub's link (%r)"
          % out["errors"])
    asked_orgs = [c[2] for c in calls() if c[:2] == ["api", "-i"]]
    inbox()
    again = [c[2] for c in calls() if c[:2] == ["api", "-i"]][len(asked_orgs):]
    check(sorted(asked_orgs) == ["orgs/acme/repos?per_page=1", "orgs/secretco/repos?per_page=1"]
          and again == ["orgs/secretco/repos?per_page=1"]
          and sum(1 for c in calls() if c[:2] == ["api", "user/orgs?per_page=100"]) == 1,
          "each organization is asked once; only the one still closed is asked at the next refresh (%r)" % again)
    (GH_DIR / "inbox.json").write_text(json.dumps({"exit": 1, "stderr": "gh: %s\n" % saml, "stdout": {"data": {
        "viewer": {"login": "me"}, "requested": {"nodes": [direct]}, "assigned": {"nodes": []},
        "reviewed": {"nodes": [None]}}, "errors": [
        {"type": "FORBIDDEN", "path": ["reviewed", "nodes", 0], "extensions": {"saml_failure": True},
         "message": saml}]}}))
    out = inbox()
    check([(e["org"], e["url"]) for e in out["errors"]] == [("secretco", link)],
          "a PR of yours GraphQL nulled without naming its organization adds no second line (%r)" % out["errors"])
    github([direct], [])
    (GH_DIR / "sso-secretco.txt").unlink()
    out = inbox()
    check(out["errors"] == [], "once you allow it there, the line goes at the next refresh")
    check(all(c[:2] == ["search", "prs"] or (c[0] == "api" and not {"-X", "--method"} & set(c)) for c in calls())
          and not any("mutation" in a for c in calls() for a in c),
          "finding it only reads GitHub (%r)" % calls())
    (GH_DIR / "orgs.json").unlink()
    flowinbox.ORG_CACHE.update(at=0.0, orgs=[], open={})

    print("== Start review: the card, cloning the repository when it is not here")
    github([direct], [])
    code, r = API.route("POST", "/api/reviews/inbox/acme/app/7/start", {}, {})
    first = inbox(fresh=False)["prs"][0]
    check(code == 202 and r == {"starting": "acme/app#7"} and first.get("starting"),
          "starting answers at once, and the PR says it is starting")
    check((first.get("working") or {}).get("command") == "review-start"
          and first["working"]["steps"] == ["Get the code", "Make the review card"],
          "the starting PR says how far along its start is (%r)" % first.get("working"))
    deadline = time.time() + 120
    while time.time() < deadline and (API._inbox_starts.get("acme/app#7") or {}).get("running"):
        time.sleep(0.5)
    done = API._inbox_starts.get("acme/app#7") or {}
    check(inbox(fresh=False)["prs"][0]["working"]["step"] == 2,
          "once the code is here, its start is at making the review card")
    wt = CLONES / "app-worktrees" / "review-7"
    check(not done.get("running") and not done.get("error") and (CLONES / "app" / ".git").exists() and wt.is_dir(),
          "it clones acme/app into the clones folder, then makes the review's worktree (%r)" % done)
    # The review records its PR once it has read it; stand in for that.
    (WORK / "review-7").mkdir(exist_ok=True)
    (WORK / "review-7" / "state.json").write_text(json.dumps({"kind": "review", "worktree": str(wt), "review": {
        "pr": {"number": 7, "url": "https://github.com/acme/app/pull/7"}}}))
    out = inbox(fresh=False)
    check(out["prs"][0]["card"] == "review-7" and out["count"] == 0 and not out["prs"][0].get("starting"),
          "once its card exists the PR names it and no longer counts as waiting")
    code, r = API.route("POST", "/api/reviews/inbox/acme/app/7/start", {}, {})
    check(code == 200 and r["card"] == "review-7", "starting it again opens the card it has")

    print("== Start review from New review: related PRs go with it, here or to the machine it is placed on")
    try:
        API.route("POST", "/api/reviews/inbox/acme/app/8/start", {}, {"related": ["acme/app#3"]})
        refused = None
    except flowapi.ApiError as e:
        refused = e
    check(refused is not None and refused.code == 400 and "this review's repository" in str(refused)
          and "acme/app#8" not in API._inbox_starts,
          "a related PR from the review's own repository is refused before anything starts (%r)" % refused)
    seen, sent = [], []

    def wait_start(key):
        deadline = time.time() + 30
        while time.time() < deadline and (API._inbox_starts.get(key) or {}).get("running"):
            time.sleep(0.1)
        return API._inbox_starts.get(key) or {}

    def fake_flow(args, cwd, timeout=None):
        body = json.loads(Path(args[args.index("--body-file") + 1]).read_text()) if "--body-file" in args else None
        sent.append((args[:5], body))
        return subprocess.CompletedProcess(args, 0, "", "")

    saved = {n: getattr(API, n) for n in ("start_review", "inbox_machine", "follow_to", "flow")}
    try:
        API.start_review = lambda body: seen.append(body) or {"worktree": "/x"}
        code, _ = API.route("POST", "/api/reviews/inbox/acme/app/8/start", {}, {"related": ["acme/web#4"]})
        done = wait_start("acme/app#8")
        check(code == 202 and not done.get("error") and seen and seen[-1]["related"] == ["acme/web#4"]
              and seen[-1]["pr"] == "https://github.com/acme/app/pull/8",
              "run here, the review starts with its related PRs (%r, %r)" % (done, seen))
        code, state = API.route("GET", "/api/reviews/inbox/acme/app/8/start", {}, None)
        check(code == 200 and state["running"] is False and state["error"] is None and state["machine"] == "local",
              "how the start went can be read back, for a PR the inbox does not list (%r)" % state)
        API.inbox_machine = lambda machine, repo: "box-a"
        API.follow_to = lambda where, body: iter(())
        API.flow = fake_flow
        code, _ = API.route("POST", "/api/reviews/inbox/acme/app/9/start", {}, {"machine": "auto",
                                                                                 "related": ["acme/web#4"]})
        done = wait_start("acme/app#9")
        check(code == 202 and done.get("machine") == "box-a" and sent
              and sent[-1] == (["machine", "call", "box-a", "POST", "/api/reviews/inbox/acme/app/9/start"],
                                {"related": ["acme/web#4"]}),
              "placed on another machine, its own start there gets the related PRs (%r, %r)" % (done, sent))
        API.route("POST", "/api/reviews/inbox/acme/app/10/start", {}, {"machine": "auto"})
        wait_start("acme/app#10")
        check(sent[-1] == (["machine", "call", "box-a", "POST", "/api/reviews/inbox/acme/app/10/start"], None),
              "with none, nothing more is sent (%r)" % sent[-1:])

        print("== Start review on a machine whose Flow is being updated: it says so, and Cancel takes it back")
        hold = threading.Event()

        def held(host, flags):
            hold.wait(30)
            yield {"type": "flow", "event": "machine_updated", "host": host, "ok": True}
        saved["_updates"] = API._updates
        API._updates = flowmachines.Updates(held)
        for wanted in ("cancel", "go"):
            hold.clear()
            API._updates.run("box-a", force=True)
            before = len(sent)
            API.route("POST", "/api/reviews/inbox/acme/app/13/start", {}, {"machine": "box-a"})
            deadline = time.time() + 10
            while time.time() < deadline and not (API._inbox_starts.get("acme/app#13") or {}).get("waits"):
                time.sleep(0.05)
            code, state = API.route("GET", "/api/reviews/inbox/acme/app/13/start", {}, None)
            check(state["running"] and (state["waits"] or {}).get("machine") == "box-a" and len(sent) == before,
                  "while box-a's Flow is updated the start waits, says for what, and nothing is sent there (%r)" % state)
            if wanted == "cancel":
                code, r = API.route("DELETE", "/api/reviews/inbox/acme/app/13/start", {}, None)
                code2, again = API.route("DELETE", "/api/reviews/inbox/acme/app/13/start", {}, None)
                hold.set()
                time.sleep(1.5)
                code3, state = API.route("GET", "/api/reviews/inbox/acme/app/13/start", {}, None)
                check(code == 200 and r == {"cancelled": True} and again == {"cancelled": False}
                      and not state["running"] and not state["error"] and len(sent) == before
                      and "acme/app#13" not in API._inbox_starts,
                      "Cancel takes it back before anything is made there, and the PR waits for you again (%r, %r)"
                      % (r, state))
            else:
                hold.set()
                done = wait_start("acme/app#13")
                check(done.get("machine") == "box-a" and not done.get("error") and "waits" not in done
                      and sent[-1][0] == ["machine", "call", "box-a", "POST", "/api/reviews/inbox/acme/app/13/start"],
                      "not cancelled, it goes there once the update ends (%r)" % done)
                code, late = API.route("DELETE", "/api/reviews/inbox/acme/app/13/start", {}, None)
                check(late == {"cancelled": False}, "Cancel once it was handed over takes nothing back (%r)" % late)

        print("== Runs on changed while the start waits: it goes where it was asked now, waiting there only if it must")
        API.inbox_machine = lambda machine, repo: "box-a" if machine == "auto" else machine

        def waits_on(key, host):
            deadline = time.time() + 10
            while time.time() < deadline and ((API._inbox_starts.get(key) or {}).get("waits") or {}).get("machine") != host:
                time.sleep(0.05)
            return API.route("GET", "/api/reviews/inbox/%s/start" % key.replace("#", "/"), {}, None)[1]
        hold.clear()
        API._updates.run("box-a", force=True)
        API._updates.run("box-c", force=True)
        before = len(sent)
        API.route("POST", "/api/reviews/inbox/acme/app/14/start", {}, {"machine": "box-a"})
        waits_on("acme/app#14", "box-a")
        code, r = API.route("POST", "/api/reviews/inbox/acme/app/14/start", {}, {"machine": "box-c"})
        state = waits_on("acme/app#14", "box-c")
        check(code == 202 and state["running"] and state["waits"]["machine"] == "box-c" and len(sent) == before,
              "moved to a machine whose Flow is being updated too, it waits there now, and says so (%r)" % state)
        code, r = API.route("POST", "/api/reviews/inbox/acme/app/14/start", {}, {"machine": "box-b"})
        done = wait_start("acme/app#14")
        check(code == 202 and done.get("machine") == "box-b" and not done.get("error") and len(sent) == before + 1
              and sent[-1][0] == ["machine", "call", "box-b", "POST", "/api/reviews/inbox/acme/app/14/start"],
              "moved to a machine with room, it starts there at once, and nothing goes where it was first asked (%r, %r)"
              % (done, sent[before:]))
        hold.set()
        gate = threading.Event()
        API.flow = lambda args, cwd, timeout=None: (gate.wait(10), fake_flow(args, cwd, timeout))[1]
        API.route("POST", "/api/reviews/inbox/acme/app/15/start", {}, {"machine": "box-b"})
        deadline = time.time() + 10
        while time.time() < deadline and not (API._inbox_starts.get("acme/app#15") or {}).get("going"):
            time.sleep(0.05)
        code, same = API.route("POST", "/api/reviews/inbox/acme/app/15/start", {}, {"machine": "box-b"})
        try:
            API.route("POST", "/api/reviews/inbox/acme/app/15/start", {}, {"machine": "box-c"})
            refused = None
        except flowapi.ApiError as e:
            refused = e
        gate.set()
        done = wait_start("acme/app#15")
        check(code == 202 and same == {"starting": "acme/app#15"} and refused is not None and refused.code == 409
              and str(refused) == "it is already being made on box-b" and done.get("machine") == "box-b",
              "once handed over it is not moved: asked again for the same machine it goes on, for another it says "
              "where it is being made (%r, %r)" % (refused, done))
    finally:
        for n, v in saved.items():
            setattr(API, n, v)

    print("== Start review on a machine whose Flow never read its own inbox")
    fresh = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "t", "test",
                        settings=lambda: {"clones_dir": str(CLONES)}, config_dir=CONFIG)
    asked = []
    fresh.start_review = lambda body: asked.append(body) or {"worktree": "/x"}
    code, r = fresh.route("POST", "/api/reviews/inbox/acme/app/11/start", {}, None)
    deadline = time.time() + 30
    while time.time() < deadline and (fresh._inbox_starts.get("acme/app#11") or {}).get("running"):
        time.sleep(0.1)
    done = fresh._inbox_starts.get("acme/app#11") or {}
    check(code == 202 and not done.get("error") and asked and asked[-1]["pr"] == "https://github.com/acme/app/pull/11",
          "a just-started service starts a review asked of it from another machine (%r)" % done)
    code, state = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], WORK, "t", "test").route(
        "GET", "/api/reviews/inbox/acme/app/12/start", {}, None)
    check(code == 200 and state["running"] is False and state["error"] is None,
          "and how a start is going can be asked before anything started (%r)" % state)


def unit_test():
    print("== the areas a PR touches")
    check(flowinbox.areas([{"path": "a/b/c/d.py", "additions": 1, "deletions": 0}, {"path": "a/x.py", "additions": 5},
                           {"path": "top.md", "additions": 9}]) == [
        {"area": "(top level)", "files": 1, "changed": 9}, {"area": "a/", "files": 1, "changed": 5},
        {"area": "a/b/", "files": 1, "changed": 1}], "files group two folders deep, most changed first")
    check(flowinbox.parse_key("acme/app#7") == ("acme", "app", 7), "a key is owner/name#number")
    parsed = flowinbox.parse_diff(DIFF)
    found = flowinbox.underneath(list(parsed), parsed)
    check(sorted(a for a, v in found.items() if v["changed"]) == ["api", "config", "database", "dependencies"]
          and found["config"]["what"] == ["reads INVOICE_PREFIX"],
          "the patterns find a migration, routes, an environment variable and an upgrade (%r)" % found)
    quiet = flowinbox.underneath(["src/stats/average.js", "README.md"], flowinbox.parse_diff(
        "diff --git a/src/stats/average.js b/src/stats/average.js\n+++ b/src/stats/average.js\n+  return sum / n\n"))
    check(not any(v["changed"] for v in quiet.values()), "a change to plain code touches nothing underneath")
    check(flowinbox.agent_answer('Done.\n```json\n{"summary": ["a"]}\n```') == {"summary": ["a"]},
          "the glance's answer is the JSON block at its end")
    try:
        flowinbox.parse_key("acme/app/7")
        check(False, "a bad key is refused")
    except flowinbox.InboxError as e:
        check(e.code == 400, "a bad key is refused")

    print("== your own PR on a repository only you can push to")

    def thread(n, who, count):
        return {"id": "PRRT_%d" % n, "isResolved": False,
                "comments": {"totalCount": count, "nodes": [{"databaseId": n * 10, "author": {"login": who}}]}}

    data = {"viewer": {"login": "me"}, "mine": {"nodes": [
        {"number": 2, "url": "https://github.com/me/sandbox/pull/2", "repository": {"nameWithOwner": "me/sandbox"},
         "reviewThreads": {"nodes": [thread(1, "me", 1), thread(2, "me", 1), thread(3, "me", 2)]}},
        {"number": 9, "url": "https://github.com/acme/app/pull/9", "repository": {"nameWithOwner": "acme/app"},
         "reviewThreads": {"nodes": [thread(4, "me", 1), thread(5, "lead", 1)]}}]}}
    asked = []

    def alone(repo):
        asked.append(repo)
        return repo == "me/sandbox"

    mine = flowinbox.yours(data, alone)
    check(mine["https://github.com/me/sandbox/pull/2"]["threads"] == ["PRRT_1-10", "PRRT_2-20"],
          "where only you can push, the threads you started and nobody answered wait on you; one you answered does "
          "not (%r)" % mine)
    check(mine["https://github.com/acme/app/pull/9"]["threads"] == ["PRRT_5-50"],
          "where others can push, a thread you started is a note for them, never yours to answer")
    check(sorted(asked) == ["acme/app", "me/sandbox"], "GitHub is asked once per PR that has such a thread (%r)" % asked)
    check([m["threads"] for m in flowinbox.yours(data).values()] == [["PRRT_5-50"]],
          "without a way to ask, only others' comments count")

    print("== a read of the comments newer than the inbox's settles its count at once; it never adds")
    url = "https://github.com/acme/app/pull/9"
    mine_now = {"viewer": {"login": "me"}, "requested": {"nodes": []}, "assigned": {"nodes": []},
                "reviewed": {"nodes": []}, "mine": {"nodes": [
                    {"number": 9, "url": url, "repository": {"nameWithOwner": "acme/app"}, "reviewThreads": {
                        "nodes": [thread(5, "lead", 1), thread(6, "lead", 1), thread(7, "lead", 1)]}}]}}
    box = flowinbox.Inbox(TMP / "settle.json", lambda: {}, ask=lambda: (mine_now, [], None))
    box.refresh()
    box.at = 1000.0
    seq = box.seq
    woke = []

    def wait_for_news():
        # As Inbox.get(after=seq, wait=...) waits, without its refresh.
        with box.lock:
            deadline = time.time() + 5
            while box.seq <= seq and time.time() < deadline:
                box.changed.wait(0.5)
            woke.append(box.seq)
    waiter = threading.Thread(target=wait_for_news)
    waiter.start()
    check(box.settle(url, ["PRRT_5-50", "PRRT_8-80"], at=2000.0) == 2 and box.mine[url]["threads"] == ["PRRT_5-50"]
          and box.mine[url]["waiting"] == 1 and box.seq == seq + 1,
          "the keys the read no longer finds waiting go, and seq moves; one only the read has is not added")
    waiter.join(5)
    check(woke == [seq + 1], "and whoever waits on the inbox hears of it at once (%r)" % woke)
    check(box.settle(url, [], at=500.0) == 0 and box.mine[url]["threads"] == ["PRRT_5-50"] and box.seq == seq + 1,
          "a read older than the inbox's own refresh changes nothing")
    check(box.settle(url.upper(), None, at=2000.0, gone=["PRRT_5-50"]) == 1 and box.mine[url]["threads"] == []
          and box.mine[url]["waiting"] == 0,
          "a reply just posted goes by its key, whatever case the PR's address is in")
    check(box.settle("https://github.com/acme/other/pull/1", [], at=2000.0) == 0, "a PR the inbox has not is left be")

    print("== the list only empties when GitHub says so")
    good = {"viewer": {"login": "me"}, "requested": {"nodes": [pr("acme/shop", 42, "Cart total", requested=("me",))]},
            "assigned": {"nodes": []}, "reviewed": {"nodes": []}, "mine": {"nodes": []}}
    answers = [(good, [], None)]
    box = flowinbox.Inbox(TMP / "keeps.json", lambda: {}, ask=lambda: answers[0])
    box.refresh()
    # Read well at a known time, long ago: a later problem must not move it.
    box.at = box.read_at = 1000.0
    answers[0] = (None, [], {"error": "GitHub did not answer in time.", "signed_in": True})
    box.refresh()
    out = box.get()
    check([e["key"] for e in out["prs"]] == ["acme/shop#42"] and out["stale"] is True
          and out["error"] == "GitHub did not answer in time." and out["checked"] == "1970-01-01T00:16:40Z"
          and out["count"] == 1,
          "GitHub not answering keeps the PRs last read, marked stale, as of when they were read (%r)"
          % {k: out.get(k) for k in ("stale", "error", "checked", "count")})
    answers[0] = (None, [], {"error": "gh is not signed in.", "fix": "gh auth login", "signed_in": False})
    box.refresh()
    out = box.get()
    check(out["prs"] == [] and out["signed_in"] is False and not out.get("stale"),
          "signed out is real: the list clears")
    answers[0] = (good, [], None)
    box.refresh()
    out = box.get()
    check([e["key"] for e in out["prs"]] == ["acme/shop#42"] and not out.get("stale") and out["error"] is None,
          "a good read again shows what GitHub says, not marked stale")


def claude_runs():
    try:
        return [json.loads(l) for l in (GH_DIR / "claude.log").read_text().splitlines()]
    except OSError:
        return []


HEAD = "abc1234def"
DIFF = """diff --git a/db/migrations/20261212_invoices.sql b/db/migrations/20261212_invoices.sql
new file mode 100644
--- /dev/null
+++ b/db/migrations/20261212_invoices.sql
@@ -0,0 +1,3 @@
+CREATE TABLE invoices (id uuid primary key, total int not null);
+ALTER TABLE users ADD COLUMN plan text;
diff --git a/src/routes/invoices.js b/src/routes/invoices.js
--- a/src/routes/invoices.js
+++ b/src/routes/invoices.js
@@ -1,3 +1,6 @@
 const router = require('express').Router()
+router.post('/api/invoices', create)
+const prefix = process.env.INVOICE_PREFIX || 'INV'
 router.get('/api/invoices/:id', show)
-router.delete('/api/invoices/:id', remove)
diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -3,3 +3,3 @@
   "dependencies": {
-    "stripe": "^13.11.0"
+    "stripe": "^14.2.0"
   }
"""


def glance_test():
    print("== what a PR changes, from its diff, before the review")
    (GH_DIR / "preview.json").write_text(json.dumps({"data": {"repository": {"pullRequest": {
        "number": 7, "title": "Invoices", "url": "https://github.com/acme/app/pull/7", "body": "Adds invoices.",
        "isDraft": False, "state": "OPEN", "updatedAt": "2026-12-12T10:00:00Z", "additions": 6, "deletions": 2,
        "changedFiles": 3, "headRefOid": HEAD, "author": {"login": "priya"},
        "files": {"totalCount": 3, "nodes": [{"path": "db/migrations/20261212_invoices.sql", "additions": 2, "deletions": 0},
                                             {"path": "src/routes/invoices.js", "additions": 2, "deletions": 1},
                                             {"path": "package.json", "additions": 1, "deletions": 1}]},
        "reviewRequests": {"nodes": []}, "latestReviews": {"nodes": []}, "comments": {"totalCount": 0},
        "reviewThreads": {"totalCount": 0}, "commits": {"nodes": []}}}}}))
    (GH_DIR / "diff-7.diff").write_text(DIFF)
    (GH_DIR / "glance-slow").write_text("")
    g = API.route("GET", "/api/reviews/inbox/acme/app/7/glance", {}, None)[1]
    check(g["state"] == "none" and g["head"] == HEAD and not claude_runs(),
          "a preview opening reads nothing: no glance until the person asks (%r)" % g)
    g = API.route("GET", "/api/reviews/inbox/acme/app/7/glance", {"start": ["1"]}, None)[1]
    check(g["state"] == "running" and g["head"] == HEAD, "asking for it starts the glance (%r)" % g)
    deadline = time.time() + 30
    seen = []
    while time.time() < deadline and g["state"] == "running":
        seen.append(g.get("working"))
        time.sleep(0.2)
        g = API.route("GET", "/api/reviews/inbox/acme/app/7/glance", {"head": [HEAD]}, None)[1]
    (GH_DIR / "glance-slow").unlink()
    seen = [w for w in seen if w]
    check(seen and all(w["command"] == "glance" and w["of"] == 2 and w["state"] == "running" for w in seen)
          and seen[-1]["phase"] == "glance" and seen[-1]["label"] == "Say what it changes" and "eta_s" in seen[-1]
          and not g.get("working"),
          "while it reads, the glance says how far along it is, as every long command does (%r)" % seen[-1:])
    u = g.get("underneath") or {}
    check(g["state"] == "ready" and g["summary"] == ["Invoices: what it changes, in behaviour.", "A second sentence."],
          "it says in plain sentences what the PR changes (%r)" % g)
    check(g.get("verified") == "unchecked", "the glance says it is not checked against the code, for the app to say so")
    check(u.get("database") == {"changed": True, "what": ["new table invoices", "changes table users",
                                                            "migration 20261212_invoices.sql"]},
          "a migration is a database change, with what it does (%r)" % u.get("database"))
    check(u.get("api") == {"changed": True, "what": ["POST /api/invoices added", "DELETE /api/invoices/:id removed"]},
          "a route added and one removed are an API change (%r)" % u.get("api"))
    check(u.get("dependencies") == {"changed": True, "what": ["stripe 13.11.0 → 14.2.0"]}
          and u.get("permissions") == {"changed": False, "what": []},
          "an upgrade is named with its versions; an untouched area says none (%r)" % u)
    check(u.get("config") == {"changed": True, "what": ["reads INVOICE_PREFIX, default INV"]},
          "the skill's own words for an area replace the patterns' (%r)" % u.get("config"))
    runs = claude_runs()
    args = runs[-1] if runs else []
    check(len(runs) == 1 and "--model" in args and args[args.index("--model") + 1] == "sonnet"
          and "low" in args and any("Bash" in a and "Write" in a and "Edit" in a for a in args)
          and "skills/glance-pr/SKILL.md" in args[-1],
          "the glance is one cheap read-only Claude run following skills/glance-pr")
    tools = args[args.index("--tools") + 1] if "--tools" in args else None
    check(tools == "Read,Grep,Glob" and "--strict-mcp-config" in args and "--mcp-config" not in args,
          "the glance reads the PR author's words with only the tools that read files and no MCP server (%r)" % args)
    again = API.route("GET", "/api/reviews/inbox/acme/app/7/glance", {"head": [HEAD]}, None)[1]
    check(again["state"] == "ready" and len(claude_runs()) == 1, "it is kept per head commit, not asked again")
    github([pr("acme/app", 7, "Invoices", requested=("me",), head=HEAD)], [])
    e = inbox()["prs"][0]
    check(e["underneath"] == {"database": True, "api": True, "config": True, "permissions": False,
                              "dependencies": True}, "the PR's tile knows what it changes underneath (%r)"
          % e["underneath"])
    check(not CLONES.exists() and not list(TMP.glob("**/*-worktrees")) and not list(WORK.glob("*/state.json"))
          and all(c[0] == "api" and not {"-X", "--method", "POST"} & set(c) for c in calls())
          and any("Accept: application/vnd.github.v3.diff" in c for c in calls()),
          "the diff is read through gh; nothing is cloned or checked out")

    print("== nothing is read ahead: a PR costs nothing until the person asks")
    before = len(claude_runs())
    github([pr("acme/app", n, "PR %d" % n, requested=("me",), head="%07x" % (0xbeef00 + n)) for n in range(20, 34)], [])
    inbox()
    time.sleep(2)
    check(len(claude_runs()) == before and not API._glances.running,
          "a refresh with fourteen new PRs waiting on you starts no glance (%d)" % (len(claude_runs()) - before))
    flags = [e["underneath"] for e in inbox(fresh=False)["prs"] if e["number"] != 7]
    check(not any(flags), "and their tiles carry no marks until someone reads them")

SUITES = [unit_test, glance_test, inbox_test]
try:
    for suite in SUITES:
        if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
            suite()
finally:
    subprocess.run(["pkill", "-f", str(TMP)], capture_output=True)
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
