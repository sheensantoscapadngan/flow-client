"""A repository chat reading a chosen branch (app/docs/design.md section 38, "Reading a branch").

A chat about a repository reads its checkout as it is, unless the person picks a branch: then Flow reads that branch
from a detached worktree of its own, in the chat's folder, so the person's checkout and the repository's other
worktrees never change. This module lists the branches a person can pick, finds the commit a branch name stands for,
and keeps that worktree.

  listing(repo, query, ...)   the checkout's own branches and origin's, the default first, then the most recently
                              committed; origin's come from the one kept list New change's base picker reads too
                              (lib/flowrepos.py branches), so nothing is fetched to show them. A GitHub repository
                              with no checkout here lists GitHub's.
  resolve(path, branch)       (ref, commit) for a branch: origin's, fetched first, or the local branch when it holds
                              origin's commit (it is ahead) or origin has none; None when neither has it
  on_remote(github, branch)   whether GitHub has the branch (True, False, or None when it cannot tell)
  worktree(main, commit, path) and drop(main, path): Flow's own detached worktree, added, moved, removed

The only changes to a repository are a fetch of origin (which moves remote-tracking branches, as any fetch does) and
the worktree's own entry; nothing here checks out, resets or cleans anything but that worktree.
"""
import os
import shutil
from pathlib import Path

import flowrepos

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


def listing(repo, query=None, work_dir=None, config=None, config_dir=None, mode="current", after=None, limit=LIMIT):
    """GET /api/chats/branches: {repo, default_branch, checked_out, branches: [{name, committed_at, default, local,
    remote}], via, at, refreshing, rev, error}. `checked_out` is the branch the checkout here is on now (what a chat
    with no branch picked reads), null when there is none here or it is detached. origin's branches, `via`, `at`,
    `refreshing`, `rev`, `error`, `mode` and `after` are lib/flowrepos.py branches'."""
    path, github = checkout_of(repo, work_dir, config, config_dir)
    try:
        got = flowrepos.branches(path or github, None, None, work_dir, config, config_dir, mode, after)
    except flowrepos.RepoError as e:
        if not path:
            raise BranchError(e.reason, str(e))
        got = {"default_branch": default_branch(path), "branches": [], "via": "git", "at": None, "refreshing": False,
               "rev": 0, "error": str(e)}
    default, current = got["default_branch"], None
    theirs = not path or has_origin(path)
    found = {b["name"]: {"name": b["name"], "committed_at": b["committed_at"], "local": False, "remote": theirs}
             for b in got["branches"]}
    if path:
        current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], path).stdout.strip() or None
        for name, _, at in flowrepos.tracked(path, "refs/heads"):
            entry = found.setdefault(name, {"name": name, "committed_at": None, "local": False, "remote": False})
            entry.update(local=True, committed_at=max(entry["committed_at"] or "", at or "") or None)
    q = (query or "").strip().lower()
    names = flowrepos.in_order([(e["name"], e["committed_at"]) for e in found.values()], default)
    out = [dict(found[n], default=n == default) for n, _ in names if not q or q in n.lower()]
    return {"repo": github or path, "default_branch": default, "checked_out": current,
            "branches": out[:limit] if limit else out, "via": got["via"], "at": got["at"],
            "refreshing": got["refreshing"], "rev": got["rev"], "error": got["error"]}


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
