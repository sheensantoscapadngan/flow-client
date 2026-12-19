"""Repositories for a new card: the checkouts on this machine, the GitHub repositories `gh` can see, a pasted URL or
owner/name, a repository's branches, and a blobless clone with progress.

  known(work_dir, config, config_dir)   checkouts flow knows: earlier tasks' repositories, the ones the private
                                        folder names (repos/<name>/repo.json, related_repos), and the GitHub checkouts
                                        in the clones folder
  remote(query, limit, config)          what `gh` can see, most recently pushed first, cached a few minutes; SSO
                                        organisations that hide their repositories are reported, not dropped
  resolve(text, ...)                    a GitHub URL (https, /tree/<branch>, ssh) or owner/name, via gh or, for a
                                        public repository without gh, `git ls-remote`
  branches(repo, query, ...)            remote heads, the default branch first, then the most recently committed
  clone(repo, clones_dir, config)       a generator of progress events; the last one is {"phase": "done", "path"}
  search(query, work_dir, ...)          all of the above as the New card picker wants it

Nothing here writes to a repository flow did not clone, and nothing goes in the engine folder: the GitHub listing is
cached under the cache folder. Every git and gh call runs without prompts.
"""
import contextlib
import glob
import json
import os
import re
import shlex
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import unquote

REMOTE_MAX_AGE = 300
MAX_PAGES = 10  # 1000 repositories, or 1000 branches
AFFILIATION = "user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100&page=%d"

OWNER = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})"
NAME = r"[A-Za-z0-9._-]+?"
# What a checkout's origin may look like: https (with or without credentials in it), ssh, scp-style.
ORIGIN = re.compile(r"^(?:https?://(?:[^@/]+@)?(?:www\.)?github\.com/|ssh://git@github\.com(?::\d+)?/|git@github\.com:)"
                    r"(%s)/(%s)(?:\.git)?/?$" % (OWNER, NAME))
# What a person may paste: a web URL (any page of the repository; /tree/<branch> names a branch), a clone URL, or
# owner/name.
WEB = re.compile(r"^(?:https?://)?(?:www\.)?github\.com/(%s)/(%s)(?:\.git)?(?:/tree/([^?#]+?)|/[^?#]*?)?/?(?:[?#].*)?$"
                 % (OWNER, NAME))
SSH = re.compile(r"^(?:ssh://)?git@github\.com[:/](%s)/(%s)(?:\.git)?/?$" % (OWNER, NAME))
SHORT = re.compile(r"^(%s)/(%s)(?:\.git)?$" % (OWNER, NAME))
PROGRESS = re.compile(r"^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+(\d{1,3})%")


class RepoError(Exception):
    """A repository problem, with `reason`: bad_repo, not_found, gh_missing, gh_failed, clone_failed."""

    def __init__(self, reason, message):
        Exception.__init__(self, message)
        self.reason = reason


# ---------------------------------------------------------------------------------------------------- settings

def clones_dir(config=None):
    """Where flow clones repositories: the `clones_dir` setting, default ~/src."""
    return Path(os.path.expanduser((config or {}).get("clones_dir") or "~/src"))


def cache_dir(config=None):
    return Path(os.path.expanduser(os.environ.get("FLOW_CACHE_DIR") or (config or {}).get("cache_dir")
                                   or "~/.cache/flow"))


# ---------------------------------------------------------------------------------------------------- parsing

def parse(text):
    """(owner, name, branch or None) for a pasted GitHub URL or owner/name, else None."""
    text = (text or "").strip()
    for pattern in (WEB, SSH, SHORT):
        m = pattern.match(text)
        if m and m.group(2) not in (".", ".."):
            branch = m.group(3) if pattern is WEB and m.group(3) else None
            return m.group(1), m.group(2), unquote(branch).strip("/") if branch else None
    return None


def origin_of(url):
    """(owner, name) of a GitHub remote URL, else None."""
    m = ORIGIN.match((url or "").strip())
    return (m.group(1), m.group(2)) if m else None


def web_url(owner, name):
    return "https://github.com/%s/%s" % (owner, name)


# ---------------------------------------------------------------------------------------------------- processes

def env():
    return dict(os.environ, GIT_TERMINAL_PROMPT="0", GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1",
                LC_ALL="C")


def no_hooks(base):
    """`base` (an environment) with git told to run no hook: for checking out someone else's PR, where a relative
    core.hooksPath (husky's `.husky/_`) would run a hook the PR itself adds (bin/flow no_hooks)."""
    out = dict(base)
    try:
        n = int(out.get("GIT_CONFIG_COUNT") or 0)
    except ValueError:
        n = 0
    out.update({"GIT_CONFIG_COUNT": str(n + 1), "GIT_CONFIG_KEY_%d" % n: "core.hooksPath",
                "GIT_CONFIG_VALUE_%d" % n: "/dev/null"})
    return out


# What a card's status build asks git about where a folder sits (its top, its main checkout, its origin, HEAD, whether
# a ref is there), asked once per build (one_look) rather than once per part of the status that wants it. Only these
# questions: none of them writes.
_LOOK = threading.local()


@contextlib.contextmanager
def one_look():
    """While it holds, on this thread: each question in looked_up's list is put to git once per folder, and asked
    again it answers the same (a status is built from one moment, lib/flowapi.py status_now). Nests."""
    if getattr(_LOOK, "memo", None) is not None:
        yield
        return
    _LOOK.memo = {}
    try:
        yield
    finally:
        _LOOK.memo = None


def looked_up(args, cwd=None, **kw):
    """subprocess.run(args, cwd=cwd, **kw) for a git command, answered from one_look when this same question about
    this same folder was asked in it already: `git rev-parse ...`, `git remote` / `git remote get-url ...`, and
    `git config --get ...`. Anything else, or outside one_look, runs."""
    memo = getattr(_LOOK, "memo", None)
    a = list(args)
    asks = len(a) > 1 and a[0] == "git" and (a[1] == "rev-parse" or a[1:2] == ["remote"] and a[2:3] in ([], ["get-url"])
                                             or a[1] == "config" and "--get" in a)
    if memo is None or not asks:
        return subprocess.run(args, cwd=cwd, **kw)
    key = (tuple(a), str(cwd), bool(kw.get("text") or kw.get("universal_newlines")))
    if key not in memo:
        memo[key] = subprocess.run(args, cwd=cwd, **kw)
    return memo[key]


def git(args, cwd=None, timeout=60):
    try:
        return looked_up(["git"] + list(args), cwd=str(cwd) if cwd else None, capture_output=True, text=True,
                         env=env(), timeout=timeout, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(args, 1, "", str(e))


def gh_path():
    return shutil.which("gh")


def gh(args, timeout=30, cwd=None, hooks=True):
    """One gh call (in `cwd`, when gh should pick the repository from a checkout); RepoError(gh_missing) when gh is
    not installed. `hooks=False`: the git commands gh runs (`gh pr checkout`) run no hook."""
    exe = gh_path()
    if not exe:
        raise RepoError("gh_missing", "gh is not installed")
    try:
        return subprocess.run([exe] + list(args), cwd=str(cwd) if cwd else None, capture_output=True, text=True,
                              env=env() if hooks else no_hooks(env()), timeout=timeout, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 1, "", "gh took longer than %d seconds" % timeout)


def gh_json(args, timeout=30):
    r = gh(args, timeout)
    if r.returncode != 0:
        raise RepoError("gh_failed", gh_problem(r))
    try:
        return json.loads(r.stdout or "null")
    except ValueError:
        raise RepoError("gh_failed", "gh gave something that is not JSON")


def gh_problem(r):
    text = (r.stderr or r.stdout or "").strip()
    if "gh auth login" in text or "not logged" in text.lower():
        return "gh is not signed in to GitHub (run `gh auth login`)"
    return text.splitlines()[-1][:300] if text else "gh failed"


# ---------------------------------------------------------------------------------------------------- local checkouts

def main_checkout(path):
    """The main checkout of the repository `path` is in (a worktree's main checkout), else None."""
    if not path or not os.path.isdir(str(path)):
        return None
    r = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], path)
    common = r.stdout.strip()
    if r.returncode != 0 or not common.endswith("/.git"):
        return None
    return os.path.realpath(os.path.dirname(common))


def describe(path):
    """{path, owner, name, full_name, url, default_branch} for a main checkout. origin is read as configured, before any
    url.<base>.insteadOf rewrite, which `git remote get-url` would apply."""
    found = origin_of(git(["config", "--get", "remote.origin.url"], path).stdout)
    head = git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], path).stdout.strip()
    default = head.split("/", 1)[1] if head.startswith("origin/") else None
    if not default:
        default = next((b for b in ("main", "master") if git(["rev-parse", "--verify", "--quiet",
                                                               "refs/heads/%s" % b], path).returncode == 0), None)
    owner, name = found if found else (None, os.path.basename(path))
    return {"path": path, "owner": owner, "name": name, "full_name": "%s/%s" % found if found else None,
            "url": web_url(*found) if found else None, "default_branch": default}


def read_json(path):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def globbed(pattern):
    return sorted(glob.glob(os.path.expanduser(pattern))) if isinstance(pattern, str) and pattern else []


def known(work_dir, config=None, config_dir=None):
    """The checkouts flow knows on this machine, earlier cards' repositories first (most recent first), each
    {path, owner, name, full_name, url, default_branch, last_used, sources}. `sources` says why it is known: task,
    configured, clones_dir."""
    config = config or {}
    found = {}

    def add(path, source, used=None):
        main = main_checkout(path)
        if not main:
            return None
        entry = found.get(main)
        if not entry:
            entry = found[main] = dict(describe(main), last_used=None, sources=[])
        if source not in entry["sources"]:
            entry["sources"].append(source)
        if used and (entry["last_used"] or "") < used:
            entry["last_used"] = used
        return entry

    work = Path(os.path.expanduser(str(work_dir))) if work_dir else None
    for state in sorted(work.glob("*/state.json")) if work and work.is_dir() else []:
        data = read_json(state)
        repo = data.get("repo")
        path = os.path.dirname(repo) if isinstance(repo, str) and repo.endswith("/.git") else data.get("worktree")
        add(path, "task", data.get("created") if isinstance(data.get("created"), str) else None)

    clones = clones_dir(config)
    if clones.is_dir():
        for d in sorted(clones.iterdir())[:500]:
            if not d.name.startswith(".") and (d / ".git").exists():
                add(str(d), "clones_dir")

    # The private folder: related repositories' local checkouts, and each repos/<name>/repo.json, found by name (its
    # "remote"'s, else its folder's, as repo settings match) in the clones folder or beside the checkouts known.
    repo_files = [(f, read_json(f)) for f in sorted(Path(config_dir).glob("repos/*/repo.json"))] if config_dir else []
    for data in [config] + [data for _, data in repo_files]:
        for entry in data.get("related_repos") or []:
            for path in globbed(entry.get("local") if isinstance(entry, dict) else None):
                add(path, "configured")
    folders = {clones} | {Path(e["path"]).parent for e in found.values()}
    for f, data in repo_files:
        remote = data.get("remote") if isinstance(data.get("remote"), str) else None
        name = remote.split("/")[-1] if remote else f.parent.name
        for folder in sorted(folders):
            main = main_checkout(str(folder / name))
            if not main:
                continue
            if remote and (describe(main)["full_name"] or "").lower() != remote.lower():
                continue
            add(main, "configured")

    out = sorted(found.values(), key=lambda e: (e["full_name"] or e["name"]).lower())
    out.sort(key=lambda e: e["last_used"] or "", reverse=True)  # stable: used ones first, newest first
    return out


def local_path(owner, name, checkouts):
    want = ("%s/%s" % (owner, name)).lower()
    return next((e["path"] for e in checkouts if (e["full_name"] or "").lower() == want), None)


# ---------------------------------------------------------------------------------------------------- GitHub listing

def row(repo):
    return {"owner": (repo.get("owner") or {}).get("login"), "name": repo.get("name"),
            "full_name": repo.get("full_name"), "url": repo.get("html_url"),
            "default_branch": repo.get("default_branch"), "private": bool(repo.get("private")),
            "description": repo.get("description"), "pushed_at": repo.get("pushed_at"),
            "fork": bool(repo.get("fork")), "archived": bool(repo.get("archived"))}


def sso_probe(org):
    """{org, url} when the organisation's SAML SSO hides its repositories from gh's token, else None."""
    try:
        r = gh(["api", "-i", "orgs/%s/repos?per_page=1" % org])
    except RepoError:
        return None
    if r.returncode == 0:
        return None
    text = (r.stdout or "") + "\n" + (r.stderr or "")
    header = re.search(r"^x-github-sso:\s*(.+)$", text, re.I | re.M)
    if not header and "saml" not in text.lower():
        return None
    url = re.search(r"url=(\S+)", header.group(1)) if header else None
    return {"org": org, "url": url.group(1).strip() if url else "https://github.com/orgs/%s/sso" % org}


def fetch_remote():
    repos, seen = [], set()
    for page in range(1, MAX_PAGES + 1):
        items = gh_json(["api", AFFILIATION % page])
        if not isinstance(items, list):
            break
        for item in items:
            if isinstance(item, dict) and item.get("full_name") and item["full_name"].lower() not in seen:
                seen.add(item["full_name"].lower())
                repos.append(row(item))
        if len(items) < 100:
            break
    try:
        orgs = [o.get("login") for o in gh_json(["api", "user/orgs?per_page=100"]) or [] if isinstance(o, dict)]
    except RepoError:
        orgs = []
    # An organisation that shows none of its repositories may be hiding them behind SSO; ask it.
    listed = {(r["owner"] or "").lower() for r in repos}
    quiet = [o for o in orgs if o and o.lower() not in listed]
    with ThreadPoolExecutor(max_workers=8) as pool:
        sso = [hit for hit in pool.map(sso_probe, quiet) if hit]
    return {"at": time.time(), "repos": repos, "sso_required": sso}


def remote(query=None, limit=50, config=None, refresh=False):
    """{repos, sso_required, error, cached_at}: GitHub repositories gh can see (yours, your collaborations, your
    organisations'), most recently pushed first, those whose owner/name contains `query`."""
    cache = cache_dir(config) / "github-repos.json"
    data = None if refresh else read_json(cache)
    error = None
    if not data or not isinstance(data.get("at"), (int, float)) or time.time() - data["at"] > REMOTE_MAX_AGE:
        try:
            data = fetch_remote()
        except RepoError as e:  # an older listing beats none
            data, error = data or {"at": None, "repos": [], "sso_required": []}, str(e)
        else:
            cache.parent.mkdir(parents=True, exist_ok=True)
            tmp = cache.with_name(cache.name + ".%d.tmp" % os.getpid())
            fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump(data, f)
            os.replace(str(tmp), str(cache))
    q = (query or "").strip().lower()
    repos = [r for r in data.get("repos") or [] if not q or q in (r.get("full_name") or "").lower()]
    return {"repos": repos[:max(0, limit)], "sso_required": data.get("sso_required") or [], "error": error,
            "cached_at": data.get("at")}


# ---------------------------------------------------------------------------------------------------- one repository

def https_clone_url(owner, name):
    return "https://github.com/%s/%s.git" % (owner, name)


def clone_url(owner, name):
    """The URL to clone from: ssh when gh is set to use ssh, else https."""
    exe = gh_path()
    if exe:
        r = gh(["config", "get", "git_protocol", "-h", "github.com"], timeout=10)
        if r.returncode == 0 and r.stdout.strip() == "ssh":
            return "git@github.com:%s/%s.git" % (owner, name)
    return https_clone_url(owner, name)


def ls_remote(url, cwd=None):
    """(default branch or None, [branch names]) from `git ls-remote`, or None when it fails."""
    r = git(["ls-remote", "--symref", url, "HEAD", "refs/heads/*"], cwd, timeout=60)
    if r.returncode != 0:
        return None
    default, heads = None, []
    for line in r.stdout.splitlines():
        m = re.match(r"^ref: refs/heads/(\S+)\s+HEAD$", line)
        if m:
            default = m.group(1)
            continue
        parts = line.split("\t")
        if len(parts) == 2 and parts[1].startswith("refs/heads/"):
            heads.append(parts[1][len("refs/heads/"):])
    return default, heads


def need(text):
    found = parse(text)
    if not found:
        raise RepoError("bad_repo", "%r is not a GitHub repository URL or owner/name" % (text or ""))
    return found


def resolve(text, work_dir=None, config=None, config_dir=None, checkouts=None):
    """{owner, name, full_name, url, default_branch, private, branch, local, clone_to} for a pasted GitHub URL or
    owner/name. `branch` is the one a /tree/<branch> URL names; `local` the checkout on this machine, if any;
    `clone_to` where clone() would put it otherwise. `private` is null when only git could reach it."""
    owner, name, branch = need(text)
    try:
        repo = gh_json(["api", "repos/%s/%s" % (owner, name)])
        info = {"owner": (repo.get("owner") or {}).get("login") or owner, "name": repo.get("name") or name,
                "default_branch": repo.get("default_branch"), "private": bool(repo.get("private"))}
    except RepoError as e:
        heads = ls_remote(https_clone_url(owner, name))
        if heads is None:
            hint = " (%s)" % e if e.reason == "gh_missing" or "signed in" in str(e) else ""
            raise RepoError("not_found", "GitHub has no repository %s/%s that this machine can see%s"
                            % (owner, name, hint))
        info = {"owner": owner, "name": name, "default_branch": heads[0], "private": None}
    owner, name = info["owner"], info["name"]
    if checkouts is None:
        checkouts = known(work_dir, config, config_dir)
    local = local_path(owner, name, checkouts)
    return dict(info, full_name="%s/%s" % (owner, name), url=web_url(owner, name), branch=branch, local=local,
                clone_to=None if local else str(clone_target(owner, name, clones_dir(config))[0]))


BRANCHES = """query($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    refs(refPrefix: "refs/heads/", first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { name target { ... on Commit { committedDate } } }
    }
  }
}"""


def gh_branches(owner, name):
    """(default, [(name, committed_at)]) through GitHub's GraphQL API, which, unlike the REST branch list, gives each
    head's commit date."""
    default, heads, after = None, [], None
    for _ in range(MAX_PAGES):
        args = ["api", "graphql", "-f", "query=" + BRANCHES, "-f", "owner=" + owner, "-f", "name=" + name]
        if after:
            args += ["-f", "after=" + after]
        data = gh_json(args)
        repo = ((data or {}).get("data") or {}).get("repository")
        if not repo:
            raise RepoError("not_found", "GitHub has no repository %s/%s that gh can see" % (owner, name))
        default = default or (repo.get("defaultBranchRef") or {}).get("name")
        refs = repo.get("refs") or {}
        heads += [(n.get("name"), (n.get("target") or {}).get("committedDate")) for n in refs.get("nodes") or []
                  if isinstance(n, dict) and n.get("name")]
        page = refs.get("pageInfo") or {}
        if not page.get("hasNextPage") or not page.get("endCursor"):
            break
        after = page["endCursor"]
    return default, heads


def local_dates(path):
    """{branch: committed_at} for the remote-tracking branches a checkout has fetched."""
    if not path:
        return {}
    r = git(["for-each-ref", "--format=%(refname:lstrip=3)%09%(committerdate:unix)", "refs/remotes/origin"], path)
    dates = {}
    for line in r.stdout.splitlines():
        name, _, stamp = line.partition("\t")
        if name != "HEAD" and stamp.strip().isdigit():
            dates[name] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(stamp)))
    return dates


def branches(repo, query=None, limit=200, work_dir=None, config=None, config_dir=None):
    """{repo, default_branch, branches: [{name, committed_at, default}], via} for owner/name, a GitHub URL or a local
    checkout: the default branch first, then the most recently committed. `via` is gh or git."""
    path = None
    if isinstance(repo, str) and os.path.isabs(os.path.expanduser(repo)) and os.path.isdir(os.path.expanduser(repo)):
        path = main_checkout(os.path.expanduser(repo))
        if not path:
            raise RepoError("bad_repo", "%s is not a git checkout" % repo)
        found = origin_of(git(["config", "--get", "remote.origin.url"], path).stdout)
        owner, name = found if found else (None, None)
    else:
        owner, name, _ = need(repo)
    default, heads, via = None, None, "gh"
    if owner:
        try:
            default, heads = gh_branches(owner, name)
        except RepoError:
            heads = None
    if heads is None:
        via = "git"
        if path is None and owner:
            path = local_path(owner, name, known(work_dir, config, config_dir))
        listed = ls_remote(https_clone_url(owner, name)) if owner else None
        if listed is None and path:
            listed = ls_remote("origin", path)
        if listed is None:
            raise RepoError("not_found", "could not list the branches of %s" % (repo,))
        dates = local_dates(path)
        default, heads = listed[0], [(b, dates.get(b)) for b in listed[1]]
    heads.sort(key=lambda h: h[0].lower())
    heads.sort(key=lambda h: h[1] or "", reverse=True)  # each sort is stable: newest commit first, undated last
    heads.sort(key=lambda h: h[0] != default)
    q = (query or "").strip().lower()
    out = [{"name": b, "committed_at": at, "default": b == default} for b, at in heads if not q or q in b.lower()]
    return {"repo": "%s/%s" % (owner, name) if owner else path, "default_branch": default, "branches": out[:limit],
            "via": via}


# ---------------------------------------------------------------------------------------------------- cloning

def same_repo(path, owner, name):
    found = origin_of(git(["config", "--get", "remote.origin.url"], path).stdout)
    return bool(found) and ("%s/%s" % found).lower() == ("%s/%s" % (owner, name)).lower()


def clone_target(owner, name, base):
    """(path, already there): the clone of owner/name in `base` (name, else name-2, name-3...), or the first free
    name for a new one."""
    base = Path(base)
    for n in range(1, 100):
        path = base / (name if n == 1 else "%s-%d" % (name, n))
        if not path.exists():
            return path, False
        if (path / ".git").exists() and same_repo(path, owner, name):
            return path, True
    raise RepoError("clone_failed", "%s has too many folders named %s" % (base, name))


def clone(repo, base=None, config=None):
    """Clones owner/name (or a GitHub URL) into the clones folder, blobless, and yields progress events
    {phase, percent?, message}; the last is {"phase": "done", "percent": 100, "path", "reused", "message"}. A clone
    of the same repository already there is fetched and reused. Raises RepoError (clone_failed, bad_repo)."""
    owner, name, _ = need(repo)
    base = Path(os.path.expanduser(str(base))) if base else clones_dir(config)
    target, there = clone_target(owner, name, base)
    if there:
        yield {"phase": "fetching", "message": "Fetching %s/%s in %s" % (owner, name, target)}
        r = git(["fetch", "--quiet", "--prune", "origin"], target, timeout=600)
        note = "" if r.returncode == 0 else " (could not fetch: %s)" % last_line(r.stderr or r.stdout)
        yield {"phase": "done", "percent": 100, "path": str(target), "reused": True,
               "message": "%s/%s is already in %s%s" % (owner, name, target, note)}
        return
    base.mkdir(parents=True, exist_ok=True)
    tmp = base / (".%s.cloning-%d" % (target.name, os.getpid()))
    if tmp.exists():
        shutil.rmtree(str(tmp), ignore_errors=True)
    url = clone_url(owner, name)
    args = ["git"]
    exe = gh_path()
    if exe and url.startswith("https://"):
        # A private repository over https signs in with gh, as `gh auth setup-git` would set up.
        args += ["-c", "credential.https://github.com.helper=!%s auth git-credential" % shlex.quote(exe)]
    args += ["clone", "--progress", "--filter=blob:none", "--", url, str(tmp)]
    yield {"phase": "starting", "message": "Cloning %s/%s into %s" % (owner, name, target)}
    proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            env=env())
    done, tail, last, pending = False, [], None, b""
    try:
        fd = proc.stderr.fileno()
        while True:
            chunk = os.read(fd, 4096)
            if not chunk:
                break
            pieces = re.split(rb"[\r\n]", pending + chunk)
            pending = pieces.pop()
            for piece in pieces:
                event = progress(piece.decode("utf-8", "replace"), tail)
                if event and (event["phase"], event["percent"]) != last:
                    last = (event["phase"], event["percent"])
                    yield event
        if pending:
            progress(pending.decode("utf-8", "replace"), tail)
        if proc.wait() != 0:
            raise RepoError("clone_failed", "git could not clone %s/%s: %s" % (owner, name, " ".join(tail[-2:])
                                                                                or "git failed"))
        if target.exists():
            raise RepoError("clone_failed", "%s appeared while cloning; try again" % target)
        os.rename(str(tmp), str(target))
        done = True
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stderr.close()
        if not done:
            shutil.rmtree(str(tmp), ignore_errors=True)
    yield {"phase": "done", "percent": 100, "path": str(target), "reused": False,
           "message": "Cloned %s/%s into %s" % (owner, name, target)}


def progress(line, tail):
    """A progress event for one line of git's --progress output; other lines are kept in `tail` for errors."""
    line = line.strip()
    if not line:
        return None
    m = PROGRESS.match(line)
    if m:
        return {"phase": m.group(1).strip().lower(), "percent": min(int(m.group(2)), 100),
                "message": re.sub(r",\s*done\.?$", "", re.sub(r"^remote:\s*", "", line)).strip()}
    if not line.startswith("Cloning into"):
        tail.append(line[:300])
        del tail[:-5]
    return None


def last_line(text):
    lines = [l for l in (text or "").strip().splitlines() if l.strip()]
    return lines[-1][:300] if lines else "git failed"


# ---------------------------------------------------------------------------------------------------- the picker

def search(query=None, work_dir=None, config=None, config_dir=None, limit=50, refresh=False):
    """What New card's repository picker shows for `query`:
    {query, clones_dir, recent, local, remote, sso_required, error, resolved, resolve_error}. `recent` are the
    checkouts earlier cards used (newest first, five), `local` every checkout flow knows, `remote` what gh can see
    (each with `local`: its checkout here or null, and `clone_to`), all filtered by owner/name or folder containing
    `query`. A pasted URL or owner/name nobody lists is looked up (`resolved`), so a public repository works too."""
    q = (query or "").strip()
    config = config or {}
    checkouts = known(work_dir, config, config_dir)
    parsed = parse(q)
    needle = ("%s/%s" % parsed[:2]).lower() if parsed else q.lower()

    def hit(e):
        return not needle or needle in (e.get("full_name") or "").lower() or needle in e["path"].lower()

    local = [e for e in checkouts if hit(e)]
    listing = remote(needle or None, limit, config, refresh)
    base = clones_dir(config)
    rows = []
    for r in listing["repos"]:
        here = local_path(r["owner"], r["name"], checkouts)
        rows.append(dict(r, local=here, clone_to=None if here else str(clone_target(r["owner"], r["name"], base)[0])))
    resolved, resolve_error = None, None
    if parsed and not any((e.get("full_name") or "").lower() == needle for e in local + rows):
        try:
            resolved = resolve(q, config=config, checkouts=checkouts)
        except RepoError as e:
            resolve_error = {"reason": e.reason, "message": str(e)}
    return {"query": q, "clones_dir": str(base),
            "recent": [e for e in local if e["last_used"]][:5], "local": local[:limit], "remote": rows,
            "sso_required": listing["sso_required"], "error": listing["error"], "resolved": resolved,
            "resolve_error": resolve_error}
