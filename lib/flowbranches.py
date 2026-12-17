"""A repository chat reading a chosen branch (app/docs/design.md section 38, "Reading a branch").

A chat about a repository reads its checkout as it is, unless the person picks a branch: then Flow reads that branch
from a detached worktree of its own, in the chat's folder, so the person's checkout and the repository's other
worktrees never change. This module lists the branches a person can pick, finds the commit a branch name stands for,
and keeps that worktree.

  listing(repo, query, ...)   the checkout's own branches and origin's, the default first, then the most recently
                              committed; origin is fetched first when the checkout last fetched over FETCH_AGE ago. A
                              GitHub repository with no checkout here lists GitHub's (lib/flowrepos.py branches).
  resolve(path, branch)       (ref, commit) for a branch: origin's, fetched first, or the local branch when it holds
                              origin's commit (it is ahead) or origin has none; None when neither has it
  on_remote(github, branch)   whether GitHub has the branch (True, False, or None when it cannot tell)
  worktree(main, commit, path) and drop(main, path): Flow's own detached worktree, added, moved, removed

The only changes to a repository are a fetch of origin (which moves remote-tracking branches, as any fetch does) and
the worktree's own entry; nothing here checks out, resets or cleans anything but that worktree.
"""
import os
import shutil
import time
from pathlib import Path

import flowrepos

# How long a checkout's last fetch counts as fresh for the branch list, in seconds.
FETCH_AGE = 600
FETCH_TIMEOUT = 60
CHECKOUT_TIMEOUT = 600
LIMIT = 300


class BranchError(Exception):
    def __init__(self, reason, message):
        Exception.__init__(self, message)
        self.reason = reason


def git(args, cwd=None, timeout=60):
    return flowrepos.git(args, cwd, timeout=timeout)


def ok_name(branch):
    """Whether `branch` is a branch name git takes (and not an option)."""
    if not isinstance(branch, str) or not branch.strip() or branch != branch.strip() or branch.startswith("-") \
            or len(branch) > 250:
        return False
    return git(["check-ref-format", "--branch", branch]).returncode == 0


def has_origin(path):
    return git(["remote", "get-url", "origin"], path).returncode == 0


def default_branch(path):
    """The checkout's default branch: origin's HEAD, else main or master, else None."""
    return flowrepos.describe(path).get("default_branch")


def fetched_at(path):
    """When the checkout last fetched (its FETCH_HEAD's time), or None."""
    common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], path).stdout.strip()
    try:
        return os.path.getmtime(os.path.join(common, "FETCH_HEAD")) if common else None
    except OSError:
        return None


def fetch_if_stale(path, age=FETCH_AGE):
    """Fetches origin when the checkout last fetched over `age` seconds ago. Returns why it could not, or None."""
    if not has_origin(path):
        return None
    at = fetched_at(path)
    if at is not None and time.time() - at < age:
        return None
    r = git(["fetch", "--quiet", "origin"], path, timeout=FETCH_TIMEOUT)
    return None if r.returncode == 0 else "could not fetch: %s" % flowrepos.last_line(r.stderr or r.stdout)


def stamp(unix):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(unix)))


def checkout_branches(path, age=FETCH_AGE):
    """(default, [{name, committed_at, local, remote}], error) for a checkout: its own branches and origin's."""
    error = fetch_if_stale(path, age)
    r = git(["for-each-ref", "--format=%(refname)%09%(committerdate:unix)", "refs/heads", "refs/remotes/origin"], path)
    found, when = {}, {}
    for line in r.stdout.splitlines():
        ref, _, unix = line.partition("\t")
        if ref.startswith("refs/heads/"):
            name, where = ref[len("refs/heads/"):], "local"
        elif ref.startswith("refs/remotes/origin/"):
            name, where = ref[len("refs/remotes/origin/"):], "remote"
        else:
            continue
        if name == "HEAD":
            continue
        entry = found.setdefault(name, {"name": name, "committed_at": None, "local": False, "remote": False})
        entry[where] = True
        if unix.strip().isdigit() and int(unix) > when.get(name, -1):
            when[name] = int(unix)
            entry["committed_at"] = stamp(unix)
    out = sorted(found.values(), key=lambda e: e["name"].lower())
    out.sort(key=lambda e: when.get(e["name"], -1), reverse=True)  # stable: newest first, undated last
    return default_branch(path), out, error


def checkout_of(repo, work_dir=None, config=None, config_dir=None):
    """(main checkout or None, owner/name or None) for a checkout's path, owner/name or a GitHub URL."""
    if isinstance(repo, str) and os.path.isabs(os.path.expanduser(repo)):
        path = flowrepos.main_checkout(os.path.expanduser(repo))
        if not path:
            raise BranchError("bad_repo", "%s is not a git checkout on this machine" % repo)
        found = flowrepos.origin_of(git(["config", "--get", "remote.origin.url"], path).stdout)
        return path, "%s/%s" % found if found else None
    found = flowrepos.parse(repo or "")
    if not found:
        raise BranchError("bad_repo", "%r is not a checkout's path, a GitHub URL or owner/name" % (repo or ""))
    full = "%s/%s" % found[:2]
    return flowrepos.local_path(found[0], found[1], flowrepos.known(work_dir, config, config_dir)), full


def listing(repo, query=None, work_dir=None, config=None, config_dir=None, age=FETCH_AGE):
    """GET /api/chats/branches: {repo, default_branch, checked_out, branches: [{name, committed_at, default, local,
    remote}], via, error}. `checked_out` is the branch the checkout here is on now (what a chat with no branch picked
    reads), null when there is none here or it is detached. `via` is git (a checkout here) or gh / git (GitHub's
    list, for a repository not on this machine)."""
    path, github = checkout_of(repo, work_dir, config, config_dir)
    current = None
    if path:
        default, heads, error = checkout_branches(path, age)
        via = "git"
        current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], path).stdout.strip() or None
    else:
        try:
            got = flowrepos.branches(github, None, limit=LIMIT, work_dir=work_dir, config=config, config_dir=config_dir)
        except flowrepos.RepoError as e:
            raise BranchError(e.reason, str(e))
        default, via, error = got["default_branch"], got["via"], None
        heads = [{"name": b["name"], "committed_at": b["committed_at"], "local": False, "remote": True}
                 for b in got["branches"]]
    heads = sorted(heads, key=lambda h: h["name"] != default)  # stable: the default first
    q = (query or "").strip().lower()
    out = [dict(h, default=h["name"] == default) for h in heads if not q or q in h["name"].lower()]
    return {"repo": github or path, "default_branch": default, "checked_out": current, "branches": out[:LIMIT],
            "via": via, "error": error}


def resolve(path, branch, fetch=True):
    """(ref, commit) for `branch` of the checkout `path`, or None when it has no such branch here or on origin.
    origin's is fetched first (`fetch`). When both exist the local branch is read only if it holds origin's commit
    (it is ahead, or the same); else origin's, which is what everyone else sees."""
    if not ok_name(branch):
        return None
    if fetch and has_origin(path):
        git(["fetch", "--quiet", "origin", branch], path, timeout=FETCH_TIMEOUT)

    def commit(ref):
        r = git(["rev-parse", "--verify", "--quiet", ref + "^{commit}"], path)
        return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else None

    remote, local = "refs/remotes/origin/%s" % branch, "refs/heads/%s" % branch
    theirs, mine = commit(remote), commit(local)
    if mine and (not theirs or git(["merge-base", "--is-ancestor", theirs, mine], path).returncode == 0):
        return local, mine
    if theirs:
        return remote, theirs
    return None


def on_remote(github, branch):
    """Whether GitHub's owner/name has `branch`: True, False, or None when it cannot tell (offline, no access)."""
    if not ok_name(branch):
        return False
    found = flowrepos.parse(github or "")
    if not found:
        return None
    r = git(["ls-remote", "--heads", flowrepos.https_clone_url(found[0], found[1]), "refs/heads/%s" % branch],
            timeout=FETCH_TIMEOUT)
    if r.returncode != 0:
        return None
    return bool(r.stdout.strip())


def same(a, b):
    return os.path.realpath(str(a)) == os.path.realpath(str(b))


def worktree(main, commit, path):
    """Flow's own detached worktree of the checkout `main` at `path`, on `commit`: moved there when it exists, added
    when it does not. Raises BranchError."""
    path = Path(path)
    top = git(["rev-parse", "--show-toplevel"], path).stdout.strip() if (path / ".git").exists() else ""
    if top and same(top, path):
        if git(["rev-parse", "HEAD"], path).stdout.strip() == commit:
            return
        r = git(["checkout", "--quiet", "--detach", "--force", commit], path, timeout=CHECKOUT_TIMEOUT)
        if r.returncode == 0:
            git(["clean", "-fdq"], path, timeout=CHECKOUT_TIMEOUT)
            return
    drop(main, path)
    path.parent.mkdir(parents=True, exist_ok=True)
    r = git(["worktree", "add", "--quiet", "--detach", str(path), commit], main, timeout=CHECKOUT_TIMEOUT)
    if r.returncode != 0:
        shutil.rmtree(str(path), ignore_errors=True)
        raise BranchError("worktree_failed", "could not check out %s to read it: %s"
                          % (commit[:12], flowrepos.last_line(r.stderr or r.stdout)))


def drop(main, path):
    """Removes Flow's worktree at `path` and its entry in the checkout `main`, and nothing else (no prune, which
    would also drop the repository's other worktrees whose folder is missing)."""
    path = Path(path)
    if main and os.path.isdir(str(main)):
        r = git(["worktree", "remove", "--force", "--force", str(path)], main, timeout=120)
        if r.returncode != 0:
            common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], main).stdout.strip()
            for admin in (Path(common) / "worktrees").glob("*") if common else []:
                try:
                    points = Path((admin / "gitdir").read_text().strip())
                except OSError:
                    continue
                if same(points.parent, path):
                    shutil.rmtree(str(admin), ignore_errors=True)
    shutil.rmtree(str(path), ignore_errors=True)
