#!/usr/bin/python3
"""Tests lib/flowrepos.py (New card's repository and branch pickers, cloning) and the ticket sources' mine():
python3 tests/repos_test.py

HOME is a throwaway folder from the first line on. GitHub is local bare repositories: the throwaway .gitconfig
rewrites https://github.com/ and git@github.com: to them (url.<base>.insteadOf), so flowrepos talks to "GitHub"
exactly as it would for real. `gh` is a stand-in that answers from a JSON file and logs its calls; Linear is a
stand-in server (FLOW_LINEAR_API). Nothing reads the real ~/src, ~/.config or gh's sign-in.
"""
import os
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-repos-tests-")))
HOME = TMP / "home"
HOME.mkdir()
for var in ("GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GH_HOST", "GH_CONFIG_DIR", "FLOW_CACHE_DIR",
            "FLOW_CONFIG_DIR", "FLOW_TICKET_SOURCES", "GIT_DIR", "GIT_WORK_TREE"):
    os.environ.pop(var, None)
GITHUB = TMP / "github"
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_LINEAR_API="http://127.0.0.1:9/graphql")
(HOME / ".gitconfig").write_text(
    "[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n"
    "[url \"file://%s/\"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n" % GITHUB)

import json  # noqa: E402
import shutil  # noqa: E402
import subprocess  # noqa: E402
import threading  # noqa: E402
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer  # noqa: E402

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = Path(HERE).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowrepos  # noqa: E402
import flowtickets  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def git(*args, cwd=None, env=None):
    return subprocess.run(["git"] + list(args), cwd=str(cwd) if cwd else None, check=True, capture_output=True,
                          text=True, env=dict(os.environ, **(env or {}))).stdout.strip()


def commit(cwd, message, when):
    stamp = "%s +0000" % when
    git("commit", "-q", "--allow-empty", "-m", message, cwd=cwd,
        env={"GIT_AUTHOR_DATE": stamp, "GIT_COMMITTER_DATE": stamp})


def remote_repo(owner, name, default="main", heads=()):
    """A bare repository standing in for github.com/<owner>/<name>, with `default` and each (branch, date) head."""
    bare = GITHUB / owner / ("%s.git" % name)
    bare.mkdir(parents=True)
    git("init", "-q", "--bare", "-b", default, cwd=bare)
    git("config", "uploadpack.allowFilter", "true", cwd=bare)
    seed = TMP / "seed" / owner / name
    seed.mkdir(parents=True)
    git("init", "-q", "-b", default, cwd=seed)
    for i in range(30):
        (seed / ("file-%02d.txt" % i)).write_text(("%s %s line %d\n" % (owner, name, i)) * 200)
    git("add", ".", cwd=seed)
    commit(seed, "init", "2026-01-01T10:00:00")
    for branch, when in heads:
        git("checkout", "-q", "-b", branch, default, cwd=seed)
        commit(seed, "work on %s" % branch, when)
    git("checkout", "-q", default, cwd=seed)
    git("push", "-q", str(bare), "--all", cwd=seed)
    return bare


def checkout(owner, name, where, origin=None):
    """A local clone of the stand-in, with its origin URL as GitHub's."""
    git("clone", "-q", "https://github.com/%s/%s.git" % (owner, name), str(where))
    git("remote", "set-url", "origin", origin or "https://github.com/%s/%s.git" % (owner, name), cwd=where)
    return where


# ---------------------------------------------------------------------------------------------------- stand-in gh

BIN = TMP / "bin"
BIN.mkdir()
GH_DATA = TMP / "gh.json"
GH_LOG = TMP / "gh-calls.log"
(BIN / "gh").write_text('''#!/usr/bin/python3
import json, os, re, sys
args = sys.argv[1:]
open(%(log)r, "a").write(json.dumps(args) + "\\n")
if os.environ.get("FAKE_GH_DOWN"):
    print("To get started with GitHub CLI, please run:  gh auth login", file=sys.stderr)
    sys.exit(4)
data = json.load(open(%(data)r))
def out(obj):
    print(json.dumps(obj))
    sys.exit(0)
def not_found():
    print("gh: Not Found (HTTP 404)", file=sys.stderr)
    sys.exit(1)
if args[:3] == ["config", "get", "git_protocol"]:
    print(data.get("protocol", "https"))
    sys.exit(0)
if args[:1] == ["api"] and args[1].startswith("user/repos?"):
    page = int(re.search(r"[?&]page=(\\d+)", args[1]).group(1))
    out(data["user_repos"][(page - 1) * 100:page * 100])
if args[:2] == ["api", "user/orgs?per_page=100"]:
    out([{"login": o} for o in data["orgs"]])
if args[:2] == ["api", "-i"]:
    org = re.match(r"orgs/([^/]+)/repos", args[2]).group(1)
    if org in data["sso_orgs"]:
        sys.stdout.write("HTTP/2.0 403 Forbidden\\r\\nContent-Type: application/json\\r\\nX-Github-Sso: required; "
                         "url=https://github.com/orgs/%%s/sso?authorization_request=AbC123\\r\\n\\r\\n" %% org)
        print(json.dumps({"message": "Resource protected by organization SAML enforcement. You must grant your "
                                     "OAuth token access to this organization."}))
        print("gh: Resource protected by organization SAML enforcement. (HTTP 403)", file=sys.stderr)
        sys.exit(1)
    sys.stdout.write("HTTP/2.0 200 OK\\r\\n\\r\\n[]\\n")
    sys.exit(0)
if args[:2] == ["api", "graphql"]:
    fields = dict(a.split("=", 1) for a in args[2:] if not a.startswith("-"))
    full = "%%s/%%s" %% (fields["owner"], fields["name"])
    heads = data["branches"].get(full)
    if heads is None:
        out({"data": {"repository": None}, "errors": [{"message": "Could not resolve to a Repository"}]})
    start = int(fields.get("after") or 0)
    page = heads[start:start + 2]
    out({"data": {"repository": {"defaultBranchRef": {"name": data["repos"][full]["default_branch"]}, "refs": {
        "pageInfo": {"hasNextPage": start + 2 < len(heads), "endCursor": str(start + 2)},
        "nodes": [{"name": h[0], "target": {"committedDate": h[1]}} for h in page]}}}})
if args[:1] == ["api"] and args[1].startswith("repos/"):
    found = data["repos"].get(args[1][len("repos/"):])
    if not found:
        not_found()
    owner, name = args[1][len("repos/"):].split("/")
    out(dict(found, name=name, full_name="%%s/%%s" %% (owner, name), owner={"login": owner},
             html_url="https://github.com/%%s/%%s" %% (owner, name)))
print("stand-in gh: unexpected %%r" %% args, file=sys.stderr)
sys.exit(2)
''' % {"log": str(GH_LOG), "data": str(GH_DATA)})
os.chmod(str(BIN / "gh"), 0o755)
os.environ["PATH"] = "%s:%s" % (BIN, os.environ["PATH"])


def gh_calls():
    return [json.loads(line) for line in GH_LOG.read_text().splitlines()] if GH_LOG.exists() else []


def gh_down(on=True):
    if on:
        os.environ["FAKE_GH_DOWN"] = "1"
    else:
        os.environ.pop("FAKE_GH_DOWN", None)


def gh_data(**over):
    data = {
        "protocol": "https",
        "orgs": ["acme", "secretcorp", "quietorg"],
        "sso_orgs": ["secretcorp"],
        # 130 service repositories after the four the tests use, most recently pushed first, as GitHub sorts them.
        "user_repos": [
            {"name": n, "full_name": "%s/%s" % (o, n), "owner": {"login": o}, "html_url": "https://github.com/%s/%s" % (o, n),
             "default_branch": d, "private": p, "description": None, "fork": False, "archived": False,
             "pushed_at": "2026-12-%02dT00:00:00Z" % (12 - i)}
            for i, (o, n, d, p) in enumerate([("acme", "app", "main", True), ("acme", "api", "main", True),
                                              ("other", "app", "main", False), ("acme", "lib", "trunk", False)])
        ] + [{"name": "svc-%03d" % i, "full_name": "acme/svc-%03d" % i, "owner": {"login": "acme"},
              "html_url": "https://github.com/acme/svc-%03d" % i, "default_branch": "main", "private": True,
              "pushed_at": "2026-11-01T00:00:00Z"} for i in range(130)],
        "repos": {"acme/app": {"default_branch": "main", "private": True},
                  "acme/api": {"default_branch": "main", "private": True},
                  "other/app": {"default_branch": "main", "private": False},
                  "acme/lib": {"default_branch": "trunk", "private": False}},
        "branches": {"acme/app": [["feature-old", "2026-03-01T00:00:00Z"], ["main", "2026-01-01T00:00:00Z"],
                                  ["release/1.0", "2026-06-01T00:00:00Z"], ["feature-new", "2026-11-01T00:00:00Z"],
                                  ["Fix-login", "2026-09-01T00:00:00Z"]]},
    }
    data.update(over)
    GH_DATA.write_text(json.dumps(data))


# ---------------------------------------------------------------------------------------------------- the world

remote_repo("acme", "app", heads=[("feature-old", "2026-03-01T00:00:00"), ("release/1.0", "2026-06-01T00:00:00"),
                                  ("feature-new", "2026-11-01T00:00:00")])
remote_repo("acme", "api")
remote_repo("other", "app")
remote_repo("acme", "lib", default="trunk")
remote_repo("acme", "tool")
remote_repo("public", "widget", default="develop", heads=[("v2", "2026-05-01T00:00:00")])
gh_data()
CODE = TMP / "code"
CONFIG_DIR = HOME / ".config" / "flow"
WORK = TMP / "work"
CLONES = TMP / "clones"
CONFIG = {"clones_dir": str(CLONES)}


def known_test():
    print("== known: the checkouts flow knows")
    app = checkout("acme", "app", CODE / "app")
    api = checkout("acme", "api", CODE / "api", origin="git@github.com:acme/api.git")
    git("worktree", "add", "-q", "-b", "card", str(CODE / "api-worktrees" / "card"), cwd=api)
    lib = checkout("acme", "lib", CODE / "lib")
    checkout("acme", "tool", CODE / "tool")
    impostor = checkout("other", "app", CODE / "widget")
    checkout("acme", "tool", CLONES / "tool")
    (CLONES / "notes").mkdir()
    for name, state in (("APP-1", {"repo": str(app / ".git"), "worktree": str(app), "created": "2026-12-01T09:00:00"}),
                        ("APP-2", {"repo": str(app / ".git"), "worktree": str(app), "created": "2026-12-03T09:00:00"}),
                        ("API-1", {"worktree": str(CODE / "api-worktrees" / "card"), "created": "2026-12-02T09:00:00"}),
                        ("GONE-1", {"repo": str(TMP / "deleted" / ".git"), "created": "2026-12-04T09:00:00"})):
        (WORK / name).mkdir(parents=True)
        (WORK / name / "state.json").write_text(json.dumps(state))
    (CONFIG_DIR / "repos" / "lib").mkdir(parents=True)
    (CONFIG_DIR / "repos" / "lib" / "repo.json").write_text('{"remote": "Acme/Lib"}')
    (CONFIG_DIR / "repos" / "app").mkdir(parents=True)
    (CONFIG_DIR / "repos" / "app" / "repo.json").write_text('{"remote": "acme/app"}')
    (CONFIG_DIR / "repos" / "tool").mkdir(parents=True)
    (CONFIG_DIR / "repos" / "tool" / "repo.json").write_text("{}")
    (CONFIG_DIR / "repos" / "widget").mkdir(parents=True)
    (CONFIG_DIR / "repos" / "widget" / "repo.json").write_text('{"remote": "acme/widget"}')
    found = flowrepos.known(WORK, CONFIG, CONFIG_DIR)
    by_path = {e["path"]: e for e in found}
    check([e["path"] for e in found[:2]] == [str(app), str(api)],
          "earlier cards' repositories come first, the most recently used first")
    check(by_path[str(app)]["last_used"] == "2026-12-03T09:00:00" and set(by_path[str(app)]["sources"]) == {"task", "configured"},
          "a repository with several tasks is listed once, with its latest use")
    check(by_path[str(api)]["full_name"] == "acme/api" and by_path[str(api)]["url"] == "https://github.com/acme/api",
          "a task in a worktree names its main checkout, and an ssh origin gives owner/name")
    check(by_path.get(str(lib), {}).get("sources") == ["configured"] and by_path[str(lib)]["default_branch"] == "trunk",
          "a configured repository is found beside the known checkouts, with its default branch")
    check(by_path.get(str(CODE / "tool"), {}).get("sources") == ["configured"]
          and set(by_path.get(str(CLONES / "tool"), {}).get("sources", [])) == {"clones_dir", "configured"},
          "a repo.json without a remote is found by its folder's name")
    check(str(CLONES / "tool") in by_path and str(CLONES / "notes") not in by_path,
          "checkouts in the clones folder are known; other folders are not")
    check(str(impostor) not in by_path, "a folder of the configured name whose origin is another repository is left out")
    check(all(set(e) == {"path", "owner", "name", "full_name", "url", "default_branch", "last_used", "sources"}
              for e in found) and not any("deleted" in e["path"] for e in found),
          "every entry has the same fields, and a task whose checkout is gone adds nothing")
    plain = CODE / "plain"
    plain.mkdir()
    git("init", "-q", cwd=plain)
    (WORK / "PLAIN-1").mkdir()
    (WORK / "PLAIN-1" / "state.json").write_text(json.dumps({"repo": str(plain / ".git"), "created": "2026-11-01T00:00:00"}))
    entry = next(e for e in flowrepos.known(WORK, CONFIG, CONFIG_DIR) if e["path"] == str(plain))
    check(entry["owner"] is None and entry["name"] == "plain" and entry["url"] is None,
          "a checkout without a GitHub origin is still listed, by its folder name")
    related = TMP / "related" / "thing"
    related.mkdir(parents=True)
    git("init", "-q", cwd=related)
    git("remote", "add", "origin", "git@github.com:acme/thing.git", cwd=related)
    with_related = dict(CONFIG, related_repos=[{"repo": "acme/thing", "local": str(TMP / "related" / "th*")}])
    entry = next((e for e in flowrepos.known(WORK, with_related, CONFIG_DIR) if e["path"] == str(related)), {})
    check(entry.get("full_name") == "acme/thing" and entry.get("sources") == ["configured"],
          "a related repository's local checkout (a glob) is known")
    check(flowrepos.clones_dir({}) == HOME / "src" and flowrepos.clones_dir(CONFIG) == CLONES,
          "clones_dir defaults to ~/src")


def known_cost_test():
    print("== known: a list asked for again asks git nothing")
    asked, real = [], flowrepos.looked_up
    flowrepos.looked_up = lambda args, cwd=None, **kw: (asked.append(list(args)), real(args, cwd, **kw))[1]
    try:
        before = flowrepos.known(WORK, CONFIG, CONFIG_DIR)
        asked.clear()
        check(flowrepos.known(WORK, CONFIG, CONFIG_DIR) == before and not asked,
              "every letter typed lists the checkouts again without one git command: %s" % asked[:3])
        # A restart: what was learned is put back from the cache folder.
        flowrepos._FACTS.clear()
        flowrepos._CHECKOUTS.update(file=None, saved=None)
        check(flowrepos.known(WORK, CONFIG, CONFIG_DIR) == before and not asked,
              "nor does the first list after a restart: %s" % asked[:3])
        app = CODE / "app"
        git("remote", "set-url", "origin", "https://github.com/acme/renamed.git", cwd=app)
        names = {e["path"]: e["full_name"] for e in flowrepos.known(WORK, CONFIG, CONFIG_DIR)}
        check(names[str(app)] == "acme/renamed" and asked and all("svc" not in str(a) for a in asked),
              "a checkout that changed is asked about again")
        git("remote", "set-url", "origin", "https://github.com/acme/app.git", cwd=app)
        git("remote", "set-head", "origin", "feature-new", cwd=app)
        by = {e["path"]: e for e in flowrepos.known(WORK, CONFIG, CONFIG_DIR)}
        check(by[str(app)]["default_branch"] == "feature-new", "and so is one whose default branch moved")
        git("remote", "set-head", "origin", "main", cwd=app)
    finally:
        flowrepos.looked_up = real
    saved = HOME / ".cache" / "flow" / "checkouts.json"
    check(saved.is_file() and oct(saved.stat().st_mode & 0o777) == "0o600", "what is kept is readable only by its owner")


def remote_test():
    print("== remote: what gh can see, cached")
    GH_LOG.unlink() if GH_LOG.exists() else None
    out = flowrepos.remote(limit=500, config=CONFIG)
    calls = gh_calls()
    pages = [c for c in calls if c[:1] == ["api"] and c[1].startswith("user/repos?")]
    check(len(out["repos"]) == 134 and len(pages) == 2 and "affiliation=owner,collaborator,organization_member" in pages[0][1]
          and "sort=pushed" in pages[0][1], "every page of your repositories is read (134 over two pages)")
    check([r["full_name"] for r in out["repos"][:4]] == ["acme/app", "acme/api", "other/app", "acme/lib"]
          and out["repos"][0]["private"] is True and out["repos"][0]["url"] == "https://github.com/acme/app"
          and out["repos"][3]["default_branch"] == "trunk", "most recently pushed first, with what the picker shows")
    check(out["sso_required"] == [{"org": "secretcorp",
                                   "url": "https://github.com/orgs/secretcorp/sso?authorization_request=AbC123"}]
          and out["error"] is None, "an organisation hidden by SSO is reported with its sign-in link, not dropped")
    probed = [c[2] for c in calls if c[:2] == ["api", "-i"]]
    check(sorted(probed) == ["orgs/quietorg/repos?per_page=1", "orgs/secretcorp/repos?per_page=1"],
          "only organisations that show no repositories are asked whether SSO hides them")
    cache = HOME / ".cache" / "flow" / "github-repos.json"
    check(cache.is_file() and oct(cache.stat().st_mode & 0o777) == "0o600",
          "the listing is cached under ~/.cache/flow, readable only by its owner")
    asked = len(gh_calls())
    again = flowrepos.remote("SVC-01", limit=5, config=CONFIG)
    check(len(gh_calls()) == asked, "a second listing within minutes asks gh nothing")
    check([r["full_name"] for r in again["repos"]] == ["acme/svc-010", "acme/svc-011", "acme/svc-012", "acme/svc-013",
                                                       "acme/svc-014"], "a query filters by owner/name, any case, up to limit")
    check([r["full_name"] for r in flowrepos.remote("other/", config=CONFIG)["repos"]] == ["other/app"],
          "a query matches the owner too")
    data = json.loads(cache.read_text())
    data["at"] -= flowrepos.REMOTE_MAX_AGE + 1
    cache.write_text(json.dumps(data))
    flowrepos.remote(config=CONFIG)
    check(len(gh_calls()) > asked, "an old listing is read again")
    gh_down()
    try:
        stale = json.loads(cache.read_text())
        stale["at"] -= flowrepos.REMOTE_MAX_AGE + 1
        cache.write_text(json.dumps(stale))
        out = flowrepos.remote(config=CONFIG)
        check(len(out["repos"]) == 50 and "gh auth login" in out["error"],
              "when gh fails, the last listing is shown with the problem")
        cache.unlink()
        out = flowrepos.remote(config=CONFIG)
        check(out["repos"] == [] and "gh auth login" in out["error"] and not cache.exists(),
              "with no listing to fall back on, the problem is the answer, and nothing is cached")
    finally:
        gh_down(False)
    real = flowrepos.gh_path
    flowrepos.gh_path = lambda: None
    try:
        out = flowrepos.remote(config=CONFIG, refresh=True)
        check(out["error"] == "gh is not installed", "without gh the listing says so")
    finally:
        flowrepos.gh_path = real
    check(not any(p.name == "github-repos.json" for p in ROOT.rglob("github-repos.json")),
          "nothing is written to the flow checkout")


def resolve_test():
    print("== resolve: a pasted URL or owner/name")
    forms = ["https://github.com/acme/lib", "https://github.com/acme/lib.git", "http://www.github.com/acme/lib/",
             "github.com/acme/lib", "git@github.com:acme/lib.git", "ssh://git@github.com/acme/lib.git", "acme/lib",
             "https://github.com/acme/lib/pull/3", "  acme/lib.git  "]
    results = [flowrepos.resolve(f, WORK, CONFIG, CONFIG_DIR) for f in forms]
    check(all(r["full_name"] == "acme/lib" and r["default_branch"] == "trunk" and r["private"] is False
              and r["local"] == str(CODE / "lib") and r["branch"] is None for r in results),
          "every form names the same repository, with its default branch and its checkout here")
    r = flowrepos.resolve("https://github.com/acme/app/tree/release/1.0", WORK, CONFIG, CONFIG_DIR)
    check(r["branch"] == "release/1.0" and r["private"] is True and r["url"] == "https://github.com/acme/app",
          "a /tree/<branch> URL names the branch, slashes and all")
    r = flowrepos.resolve("other/app", WORK, CONFIG, CONFIG_DIR)
    check(r["local"] is None and r["clone_to"] == str(CLONES / "app"),
          "a repository not on this machine says where it would be cloned")
    for bad in ("hello there", "acme", "https://gitlab.com/acme/lib", "acme/lib/extra", "../etc", ""):
        try:
            flowrepos.resolve(bad, WORK, CONFIG, CONFIG_DIR)
            check(False, "%r is refused" % bad)
        except flowrepos.RepoError as e:
            check(e.reason == "bad_repo", "%r is not a repository" % bad)
    gh_down()
    try:
        r = flowrepos.resolve("https://github.com/public/widget", WORK, CONFIG, CONFIG_DIR)
        check(r["full_name"] == "public/widget" and r["default_branch"] == "develop" and r["private"] is None
              and r["local"] is None, "a public repository resolves through git when gh cannot")
        try:
            flowrepos.resolve("acme/nothing", WORK, CONFIG, CONFIG_DIR)
            check(False, "a repository nobody can reach is not found")
        except flowrepos.RepoError as e:
            check(e.reason == "not_found" and "acme/nothing" in str(e) and "gh auth login" in str(e),
                  "a repository nobody can reach is not found, with the gh problem as a hint")
    finally:
        gh_down(False)
    try:
        flowrepos.resolve("acme/nothing", WORK, CONFIG, CONFIG_DIR)
        check(False, "not found with gh")
    except flowrepos.RepoError as e:
        check(e.reason == "not_found" and "(" not in str(e), "a repository gh does not know is not found")


def branches_test():
    print("== branches: default first, then most recently committed")
    out = flowrepos.branches("acme/app")
    check([b["name"] for b in out["branches"]] == ["main", "feature-new", "Fix-login", "release/1.0", "feature-old"]
          and out["default_branch"] == "main" and out["branches"][0]["default"] and out["via"] == "gh"
          and out["branches"][1]["committed_at"] == "2026-11-01T00:00:00Z", "every page, in the order the picker shows")
    check([b["name"] for b in flowrepos.branches("https://github.com/acme/app", "FEAT")["branches"]]
          == ["feature-new", "feature-old"], "a query filters, any case")
    check([b["name"] for b in flowrepos.branches(str(CODE / "app"), "fix")["branches"]] == ["Fix-login"],
          "a local checkout's branches come from its GitHub repository")
    gh_down()
    try:
        out = flowrepos.branches(str(CODE / "app"))
        check(out["via"] == "git" and [b["name"] for b in out["branches"]] == ["main", "feature-new", "release/1.0",
                                                                               "feature-old"]
              and out["branches"][1]["committed_at"] == "2026-11-01T00:00:00Z",
              "without gh, git lists the heads, ordered by the checkout's own dates")
        out = flowrepos.branches("public/widget")
        check(out["default_branch"] == "develop" and [b["name"] for b in out["branches"]] == ["develop", "v2"],
              "a public repository's branches without gh or a checkout")
        try:
            flowrepos.branches("acme/nothing")
            check(False, "no branches for a repository nobody can reach")
        except flowrepos.RepoError as e:
            check(e.reason == "not_found", "no branches for a repository nobody can reach")
    finally:
        gh_down(False)
    try:
        flowrepos.branches(str(TMP / "seed"))
        check(False, "a folder that is not a checkout")
    except flowrepos.RepoError as e:
        check(e.reason == "bad_repo", "a folder that is not a checkout is refused")


def clone_test():
    print("== clone: blobless, with progress, idempotent")
    target = TMP / "fresh-clones"
    events = list(flowrepos.clone("acme/app", target))
    done = events[-1]
    path = target / "app"
    check(done["phase"] == "done" and done["path"] == str(path) and done["reused"] is False
          and (path / "file-00.txt").is_file(), "a repository is cloned into the clones folder by its name")
    check(events[0]["phase"] == "starting" and all(set(e) >= {"phase", "message"} for e in events),
          "every event has a phase and a message")
    progress = [e for e in events if e.get("percent") is not None and e["phase"] != "done"]
    check(progress and any(e["phase"] == "receiving objects" for e in progress)
          and all(0 <= e["percent"] <= 100 for e in progress) and any(e["percent"] == 100 for e in progress),
          "git's progress arrives as phases with percentages: %s" % sorted({e["phase"] for e in progress}))
    check(git("config", "remote.origin.partialclonefilter", cwd=path) == "blob:none"
          and git("config", "--get", "remote.origin.url", cwd=path) == "https://github.com/acme/app.git"
          and git("symbolic-ref", "--short", "refs/remotes/origin/HEAD", cwd=path) == "origin/main",
          "the clone is blobless, from GitHub's https URL, with origin's default branch known")
    check(not [p for p in target.iterdir() if p.name.startswith(".")], "nothing is left beside it")
    seed = TMP / "seed" / "acme" / "app"
    git("checkout", "-q", "-b", "after-clone", cwd=seed)
    commit(seed, "later", "2026-12-01T00:00:00")
    git("push", "-q", str(GITHUB / "acme" / "app.git"), "after-clone", cwd=seed)
    again = list(flowrepos.clone("https://github.com/acme/app", target))
    check([e["phase"] for e in again] == ["fetching", "done"] and again[-1]["path"] == str(path) and again[-1]["reused"]
          and git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/after-clone", cwd=path),
          "cloning again reuses the clone and fetches it")
    other = list(flowrepos.clone("other/app", target))[-1]
    check(other["path"] == str(target / "app-2") and git("config", "--get", "remote.origin.url", cwd=target / "app-2")
          == "https://github.com/other/app.git", "another repository of the same name goes to app-2")
    check(list(flowrepos.clone("git@github.com:other/app.git", target))[-1]["path"] == str(target / "app-2"),
          "and is found there again")
    (target / "lib").mkdir()
    gh_data(protocol="ssh")
    try:
        lib = list(flowrepos.clone("acme/lib", target))[-1]
        check(lib["path"] == str(target / "lib-2") and git("config", "--get", "remote.origin.url", cwd=target / "lib-2")
              == "git@github.com:acme/lib.git", "a folder in the way is skipped; gh's ssh choice is followed")
    finally:
        gh_data()
    try:
        list(flowrepos.clone("acme/missing", target))
        check(False, "a missing repository fails")
    except flowrepos.RepoError as e:
        check(e.reason == "clone_failed" and "acme/missing" in str(e) and not (target / "missing").exists()
              and not [p for p in target.iterdir() if p.name.startswith(".")],
              "a failed clone says why and leaves nothing behind")
    gen = flowrepos.clone("acme/tool", target)
    next(gen)
    next(gen)
    gen.close()
    check(not (target / "tool").exists() and not [p for p in target.iterdir() if p.name.startswith(".")],
          "a clone abandoned midway stops git and leaves nothing behind")
    for bad in ("not a repo", "https://gitlab.com/a/b"):
        try:
            list(flowrepos.clone(bad, target))
            check(False, "%r is refused" % bad)
        except flowrepos.RepoError as e:
            check(e.reason == "bad_repo", "cloning %r is refused" % bad)
    found = {e["path"]: e for e in flowrepos.known(WORK, {"clones_dir": str(target)}, CONFIG_DIR)}
    check(str(path) in found and found[str(path)]["full_name"] == "acme/app" and str(target / "app-2") in found,
          "clones are known checkouts")


def search_test():
    print("== search: the picker's sections")
    out = flowrepos.search("app", WORK, CONFIG, CONFIG_DIR)
    check([e["path"] for e in out["recent"]] == [str(CODE / "app")] and out["clones_dir"] == str(CLONES),
          "recent holds the repositories earlier cards used")
    rows = {r["full_name"]: r for r in out["remote"]}
    check(rows["acme/app"]["local"] == str(CODE / "app") and rows["other/app"]["local"] is None
          and rows["other/app"]["clone_to"] == str(CLONES / "app"),
          "each GitHub row says where it is, or where Flow would clone it")
    check(out["sso_required"] and out["sso_required"][0]["org"] == "secretcorp" and out["resolved"] is None,
          "the SSO organisation is reported, and nothing is looked up for a plain word")
    out = flowrepos.search("https://github.com/public/widget/tree/v2", WORK, CONFIG, CONFIG_DIR)
    check(out["remote"] == [] and out["resolved"]["full_name"] == "public/widget" and out["resolved"]["branch"] == "v2",
          "a pasted URL nobody lists is looked up")
    out = flowrepos.search("acme/app", WORK, CONFIG, CONFIG_DIR)
    check(out["resolved"] is None and [r["full_name"] for r in out["remote"]] == ["acme/app"],
          "a pasted repository already listed is not looked up again")
    out = flowrepos.search("acme/nothing", WORK, CONFIG, CONFIG_DIR)
    check(out["resolved"] is None and out["resolve_error"]["reason"] == "not_found",
          "a pasted repository nobody can see says so")


# ---------------------------------------------------------------------------------------------------- tickets

LINEAR_KEY = "lin_api_secret_mine_42"
ISSUES = [
    ("ENG-1", "Old todo", "unstarted", "Todo", "2026-12-01T00:00:00.000Z"),
    ("ENG-2", "Shipped", "completed", "Done", "2026-12-11T00:00:00.000Z"),
    ("ENG-3", "In flight", "started", "In Progress", "2026-12-10T00:00:00.000Z"),
    ("ENG-4", "Dropped", "canceled", "Canceled", "2026-12-12T00:00:00.000Z"),
    ("ENG-5", "Fresh triage", "triage", "Triage", "2026-12-11T12:00:00.000Z"),
    ("ENG-6", "Backlog item", "backlog", "Backlog", "2026-11-01T00:00:00.000Z"),
]


def issues():
    """The issues as Linear's GraphQL API gives them, with every field flow asks for."""
    return [{"id": "uuid-" + k, "identifier": k, "title": t, "description": "About " + t + "\n\n- [ ] step one",
             "url": "https://linear.app/acme/issue/%s/x" % k, "branchName": k.lower() + "-x",
             "priority": float(i % 5), "priorityLabel": ["No priority", "Urgent", "High", "Medium", "Low"][i % 5],
             "state": {"name": s, "type": typ, "color": "#f2c94c"}, "team": {"name": "Engineering"},
             "assignee": {"name": "Ada Lovelace", "avatarUrl": "https://public.linear.app/avatars/ada.png"},
             "labels": {"nodes": [{"name": "bug", "color": "#eb5757"}, {"name": "auth", "color": None}]},
             "updatedAt": u}
            for i, (k, t, typ, s, u) in enumerate(ISSUES)]


class Linear:
    """Linear's GraphQL endpoint for the viewer, one issue and their assigned issues, applying the state filter it
    is sent."""

    def __init__(self):
        stand_in = self
        self.requests = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode() or "{}")
                stand_in.requests.append({"path": self.path, "auth": self.headers.get("Authorization"), "body": body})
                if self.headers.get("Authorization") != LINEAR_KEY:
                    return self.answer(400, {"errors": [{"message": "Authentication required, not authenticated",
                                                         "extensions": {"code": "AUTHENTICATION_ERROR"}}]})
                query = body.get("query", "")
                if "issue(id:" in query:
                    found = [n for n in issues() if n["identifier"] == (body.get("variables") or {}).get("id")]
                    return self.answer(200, {"data": {"issue": found[0]}} if found else {"data": None, "errors": [
                        {"message": "Entity not found: Issue", "extensions": {
                            "userPresentableMessage": "Could not find referenced Issue."}}]})
                if "assignedIssues" not in query:
                    return self.answer(200, {"data": {"viewer": {"name": "Ada Lovelace", "email": "ada@example.com"}}})
                drop = ("completed", "canceled") if 'nin: ["completed", "canceled"]' in query else ()
                nodes = [n for n in issues() if n["state"]["type"] not in drop]
                if "orderBy: updatedAt" in query:
                    nodes.sort(key=lambda n: n["updatedAt"], reverse=True)
                self.answer(200, {"data": {"viewer": {"assignedIssues": {
                    "nodes": nodes[:body.get("variables", {}).get("first", 50)]}}}})

            def answer(self, code, obj):
                raw = json.dumps(obj).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d/graphql" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()


def mine_test():
    print("== tickets: mine() lists your open tickets")
    linear = Linear()
    os.environ["FLOW_LINEAR_API"] = linear.url
    source = flowtickets.source("linear")
    check(flowtickets.mine() == {"tickets": [], "connected": [], "errors": []},
          "with nothing connected there is nothing to list, and nothing is asked")
    check(linear.requests == [], "no tracker is called")
    source.connect(LINEAR_KEY)
    tickets = source.mine(10)
    check([t["key"] for t in tickets] == ["ENG-5", "ENG-3", "ENG-1", "ENG-6"],
          "open tickets only, most recently updated first")
    check(set(tickets[0]) == set(flowtickets.FETCHED + flowtickets.DETAILS) and tickets[0]["state"] == "Triage"
          and tickets[0]["branch"] == "eng-5-x" and tickets[0]["updated"] == "2026-12-11T12:00:00.000Z"
          and tickets[0]["labels"] == ["bug", "auth"], "each is normalised as details() gives it")
    check(tickets[0]["priority"] == 4 and tickets[0]["priority_label"] == "Low" and tickets[0]["state_type"] == "triage"
          and tickets[0]["assignee_avatar"] == "https://public.linear.app/avatars/ada.png"
          and tickets[0]["label_colors"] == {"bug": "#eb5757", "auth": None} and tickets[0]["state_color"] == "#f2c94c",
          "with priority, state type and colour, the assignee's avatar and label colours")
    check([(t["key"], t["priority"], t["priority_label"]) for t in tickets if t["key"] == "ENG-1"]
          == [("ENG-1", 0, None)], "no priority is 0, with no label")
    check(len(source.mine(2)) == 2 and linear.requests[-1]["body"]["variables"] == {"first": 2}, "limit is sent")
    one = flowtickets.details("https://linear.app/acme/issue/ENG-3/in-flight")
    check(one["key"] == "ENG-3" and one["body"] == "About In flight\n\n- [ ] step one" and one["priority"] == 2
          and one["priority_label"] == "High" and one["assignee"] == "Ada Lovelace" and one["updated"]
          and set(one) == set(flowtickets.FETCHED + flowtickets.DETAILS), "details() gives one ticket in full")
    check(flowtickets.fetch("ENG-3") == {k: one[k] for k in flowtickets.FETCHED},
          "fetch() gives the same ticket with only its own fields, as flow ticket and ticket.md always had")
    md = flowtickets.markdown(one, "Linear")
    check("- Priority: High" in md and "- [ ] step one" in md, "ticket.md names the priority when it has one")
    try:
        flowtickets.details("ENG-404")
        check(False, "a missing ticket")
    except flowtickets.TicketError as e:
        check(e.reason == "not_found", "details() of a ticket Linear does not have: not_found")
    tracker = TMP / "tracker.py"
    tracker.write_text("import re\nfrom flowtickets import Source\n\nclass T(Source):\n    name = 'tracker'\n"
                       "    title = 'Tracker'\n\n"
                       "    def whoami(self, key):\n        return {'name': 'T', 'email': None}\n\n"
                       "    def matches(self, text):\n        return text if re.match(r'^T#\\d+$', text) else None\n\n"
                       "    def fetch(self, ref):\n        return {'source': 'tracker', 'key': ref, 'title': 'Plain',"
                       " 'labels': ['x']}\n\nSOURCE = T()\n")
    os.environ["FLOW_TICKET_SOURCES"] = str(tracker)
    try:
        flowtickets.source("tracker").connect("tracker-token")
        out = flowtickets.mine(3)
        check([t["key"] for t in out["tickets"]] == ["ENG-5", "ENG-3", "ENG-1"] and out["connected"] == ["linear", "tracker"]
              and out["errors"] == [], "every connected source is asked; one without mine() adds nothing")
        plain = flowtickets.details("T#7")
        check(plain["key"] == "T#7" and plain["labels"] == ["x"] and plain["priority"] is None
              and plain["label_colors"] == {} and set(plain) >= set(flowtickets.DETAILS),
              "a tracker without details() gives fetch()'s ticket, the rest null")
        creds = HOME / ".config" / "flow" / "connections" / "linear.json"
        creds.write_text(json.dumps({"key": "lin_api_revoked_77", "account": {"name": "Ada"}}))
        out = flowtickets.mine()
        check(out["tickets"] == [] and out["errors"] and out["errors"][0]["source"] == "linear"
              and out["errors"][0]["reason"] == "rejected", "a refused key is reported per source")
        check("lin_api_revoked_77" not in json.dumps(out), "the key is not in what mine() reports")
    finally:
        os.environ.pop("FLOW_TICKET_SOURCES", None)
    check(all(r["path"] == "/graphql" for r in linear.requests)
          and all(LINEAR_KEY not in json.dumps(r["body"]) for r in linear.requests),
          "the key travels only in the Authorization header, never in the URL or the query")
    check(LINEAR_KEY not in json.dumps(tickets), "the key is not in the tickets")
    linear.server.shutdown()


for test in (known_test, known_cost_test, remote_test, resolve_test, branches_test, clone_test, search_test, mine_test):
    try:
        test()
    except Exception as e:  # a crash fails that test and the rest still run
        import traceback
        traceback.print_exc()
        check(False, "%s crashed: %s" % (test.__name__, e))

shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
