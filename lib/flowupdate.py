"""Bringing a change's branch up to date with its base branch (app/docs/design.md section 36).

The git side of `flow update-base` and of what a card's status says about its base:

- `compare(worktree, base_ref)`: how far the branch is behind its base, and whether merging the base would conflict,
  from `git merge-tree --write-tree` against the fetched base. Cheap, and it never touches the worktree or the index.
- `fetch(worktree, base_ref)`: the base branch from its remote, one branch. The service runs it on the PR lookup's
  quiet cadence (FETCH_MAX_AGE), once per repository; `flow status --json` never goes online.
- `merge` / `rebase` / `carry_on` / `undo` / `push`: the steps `flow update-base` takes in each repository. A merge is
  the default, so the person's PR history and its review threads stay as they are; a rebase only when the repository's
  settings say so (`"update_base": "rebase"`) or the card's command asks for it. `in_progress` is a merge or rebase
  already open in the worktree (one the person began by hand), which the update carries on from.
- `stop` / `take` / `drop`: how an update that did not finish ends, in one place. `stop` keeps what it had done as a
  commit of its own (under KEPT_REF, on no branch) and puts the branch back; `take` puts that commit on the branch when
  the person accepts it; `drop` forgets it. Nothing an update resolved is thrown away unseen.
- `view(...)`: the card's `base` in status: each repository's state, and the update in progress or waiting.

Nothing here runs an agent or decides what the change means: bin/flow does that (the conflicts' resolution, the
merge check, the person's Push or Undo).
"""
import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path

CHECK_FILE = ".base.json"
# How often the service fetches a repository's base, the same quiet cadence as the PR lookup (lib/flowapi.py).
FETCH_MAX_AGE = 300
STATE_KEY = "update_base"
# An update that waits for the person: conflicts Flow resolved, or a merge check that found something, before a push.
WAITING = ("waiting", "push_failed")
# An update that stopped with what it had done kept (stop): the person uses it or discards it.
KEPT = "kept"
# Where a stopped update's work is kept, per branch: a commit on no branch, so the branch itself is as it was.
KEPT_REF = "refs/flow/update/%s"
# How much of a resolved file's diff the status carries for Details.
DIFF_MAX = 6000
MARKER = re.compile(r"^(<{7} |>{7} |={7}$|\|{7} )", re.M)


def env():
    """git's environment for the update: no prompts, no editor, and no merge hook (flow runs the merge check itself)."""
    return dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_EDITOR="true", GIT_MERGE_AUTOEDIT="no", GIT_SEQUENCE_EDITOR="true",
                FLOW_NO_MERGE_HOOK="1")


def git(args, cwd, timeout=120):
    import flowrepos
    try:
        # Within a status build, a question already asked of this folder is answered once (flowrepos.one_look).
        return flowrepos.looked_up(["git"] + list(args), cwd=str(cwd), capture_output=True, text=True,
                                   timeout=timeout, env=env(), stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(args, 1, "", str(e))


def out(args, cwd):
    r = git(args, cwd)
    return r.stdout.strip() if r.returncode == 0 else None


def first_line(text):
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    return lines[0][:300] if lines else ""


def split_ref(worktree, ref):
    """(remote, branch) for a remote-tracking ref like origin/main, or (None, ref) for a local branch."""
    remotes = set((out(["remote"], worktree) or "").split())
    head, _, rest = (ref or "").partition("/")
    return (head, rest) if rest and head in remotes else (None, ref)


def base_name(worktree, ref):
    """The base branch as people name it: main, not origin/main."""
    return split_ref(worktree, ref)[1] if ref else None


def exists(worktree, ref):
    return bool(ref) and git(["rev-parse", "--verify", "-q", "--end-of-options", ref + "^{commit}"], worktree).returncode == 0


def fetch(worktree, base_ref, timeout=60):
    """Fetches the base branch from its remote. Returns None, or why it failed in one line. A local base has nothing
    to fetch."""
    remote, branch = split_ref(worktree, base_ref)
    if not remote:
        return None
    r = git(["fetch", "--quiet", "--no-tags", remote, "+refs/heads/%s:refs/remotes/%s/%s" % (branch, remote, branch)],
            worktree, timeout=timeout)
    if r.returncode and "find remote ref" in r.stderr:
        return "%s isn't on %s any more: it was deleted or renamed there" % (branch, remote)
    return None if r.returncode == 0 else (first_line(r.stderr or r.stdout) or "git fetch failed")


def on_remote(worktree, base_ref, timeout=60):
    """Whether the base branch is on its remote now: True or False, None for a local branch or when the remote could
    not be asked."""
    remote, branch = split_ref(worktree, base_ref)
    if not remote:
        return None
    code = git(["ls-remote", "--exit-code", "--heads", remote, "refs/heads/" + branch], worktree, timeout=timeout).returncode
    return {0: True, 2: False}.get(code)


def count(worktree, spec):
    n = out(["rev-list", "--count", spec], worktree)
    return int(n) if n and n.isdigit() else 0


def compare(worktree, base_ref, known=None):
    """{head, base_sha, behind, ahead, conflicts, files, tree} of the branch against its base as fetched: `conflicts`
    is whether merging the base now would stop on conflicts (None when git cannot tell), `files` the files it would
    stop on. The branch includes its uncommitted work, which `flow update-base` commits before it merges. `known` is
    an earlier answer: its conflict check is reused while HEAD, the work and the base are where they were."""
    head = out(["rev-parse", "HEAD"], worktree)
    base = out(["rev-parse", "--verify", "-q", "--end-of-options", (base_ref or "") + "^{commit}"], worktree) \
        if base_ref else None
    if not head or not base:
        return {"head": head, "base_sha": None, "behind": None, "ahead": None, "conflicts": None, "files": [],
                "error": "no_base"}
    behind, ahead = count(worktree, "HEAD..%s" % base), count(worktree, "%s..HEAD" % base)
    conflicts, files, tree = False, [], None
    if behind:
        tree = work_tree(worktree)
        dirty_work = bool(tree) and tree != out(["rev-parse", "HEAD^{tree}"], worktree)
        if dirty_work or ahead:
            if known and known.get("head") == head and known.get("base_sha") == base and known.get("tree") == tree \
                    and "conflicts" in known:
                conflicts, files = known["conflicts"], known.get("files") or []
            else:
                mine = snapshot(worktree, tree, head) if dirty_work else head
                r = git(["merge-tree", "--write-tree", "--name-only", "--no-messages", mine, base], worktree) \
                    if mine else None
                if r is not None and r.returncode == 1:
                    conflicts = True
                    files = list(dict.fromkeys(l for l in r.stdout.splitlines()[1:] if l.strip()))
                elif r is None or r.returncode != 0:
                    conflicts = None
    return {"head": head, "base_sha": base, "behind": behind, "ahead": ahead, "conflicts": conflicts, "files": files,
            "tree": tree}


def work_tree(worktree):
    """The tree of the worktree as it is now, uncommitted work included, written through a copy of the index so the
    real one is never touched. None when git cannot say. Within a status build, kept across builds while the worktree
    is as it was (flowrepos.remembered)."""
    import flowrepos
    return flowrepos.remembered([str(worktree)], ("work-tree",), lambda: _work_tree(worktree))


def _work_tree(worktree):
    index = out(["rev-parse", "--git-path", "index"], worktree)
    if not index:
        return None
    index = Path(worktree, index)
    # Per process and thread: the service reads cards that share a worktree side by side (bin/flow EngineReads).
    tmp = index.with_name("flow-base-%d-%d.index" % (os.getpid(), threading.get_ident()))
    try:
        if index.exists():
            tmp.write_bytes(index.read_bytes())
        e = dict(env(), GIT_INDEX_FILE=str(tmp))
        steps = ([] if index.exists() else [["read-tree", "HEAD"]]) + [["add", "-A", "--", "."], ["write-tree"]]
        r = None
        for step in steps:
            r = subprocess.run(["git"] + step, cwd=str(worktree), capture_output=True, text=True, env=e,
                               stdin=subprocess.DEVNULL, timeout=120)
            if r.returncode != 0:
                return None
        return r.stdout.strip() or None
    except (OSError, subprocess.TimeoutExpired):
        return None
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass


def snapshot(worktree, tree, head):
    """A commit of `tree` on top of HEAD for merge-tree to merge, with fixed names and dates so the same work always
    makes the same commit. Never on any branch."""
    e = dict(env(), GIT_AUTHOR_NAME="Flow", GIT_AUTHOR_EMAIL="flow@localhost", GIT_COMMITTER_NAME="Flow",
             GIT_COMMITTER_EMAIL="flow@localhost", GIT_AUTHOR_DATE="2000-01-01T00:00:00Z",
             GIT_COMMITTER_DATE="2000-01-01T00:00:00Z")
    try:
        r = subprocess.run(["git", "commit-tree", tree, "-p", head, "-m", "flow: the uncommitted work"],
                           cwd=str(worktree), capture_output=True, text=True, env=e, stdin=subprocess.DEVNULL, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return r.stdout.strip() if r.returncode == 0 else None


def dirty(worktree, pathspec=("--", ".")):
    """The worktree's uncommitted changes, as `git status --porcelain` lines."""
    r = git(["status", "--porcelain"] + list(pathspec), worktree)
    return [l for l in r.stdout.splitlines() if l.strip()] if r.returncode == 0 else []


def unmerged(worktree):
    return [l for l in (out(["diff", "--name-only", "--diff-filter=U"], worktree) or "").splitlines() if l]


def merge(worktree, base_ref):
    """Merges the base into the branch. Returns (state, files): clean, conflicts (files it stopped on), or failed
    (files is git's message)."""
    r = git(["merge", "--no-edit", "--no-stat", base_ref], worktree, timeout=600)
    if r.returncode == 0:
        return "clean", []
    files = unmerged(worktree)
    if files:
        return "conflicts", files
    git(["merge", "--abort"], worktree)
    return "failed", first_line(r.stderr or r.stdout) or "git merge failed"


def rebase(worktree, base_ref):
    """Replays the branch onto the base. Returns as merge() does; on conflicts the rebase is stopped at that commit."""
    r = git(["rebase", base_ref], worktree, timeout=600)
    return rebase_result(worktree, r)


def rebase_continue(worktree):
    r = git(["-c", "core.editor=true", "rebase", "--continue"], worktree, timeout=600)
    return rebase_result(worktree, r)


def rebase_result(worktree, r):
    if r.returncode == 0 and not rebasing(worktree):
        return "clean", []
    files = unmerged(worktree)
    if files:
        return "conflicts", files
    if rebasing(worktree):
        git(["rebase", "--abort"], worktree)
    return "failed", first_line(r.stderr or r.stdout) or "git rebase failed"


def git_path(worktree, name):
    p = out(["rev-parse", "--git-path", name], worktree)
    return Path(worktree, p) if p else None


def rebasing(worktree):
    return any((git_path(worktree, n) or Path("/nonexistent")).exists() for n in ("rebase-merge", "rebase-apply"))


def merging(worktree):
    return (git_path(worktree, "MERGE_HEAD") or Path("/nonexistent")).exists()


def in_progress(worktree):
    """A merge or rebase open in the worktree: {method, before, onto}, or None. `before` is the commit the branch was
    at when it began, `onto` the commit being brought in."""
    for name in ("rebase-merge", "rebase-apply"):
        folder = git_path(worktree, name)
        if folder and folder.exists():
            read = lambda n: (folder / n).read_text().strip() if (folder / n).exists() else None  # noqa: E731
            return {"method": "rebase", "before": read("orig-head"), "onto": read("onto")}
    if merging(worktree):
        return {"method": "merge", "before": out(["rev-parse", "HEAD"], worktree),
                "onto": out(["rev-parse", "MERGE_HEAD"], worktree)}
    return None


def brings_in(worktree, op, base_ref):
    """Whether the open merge or rebase `op` (in_progress) is bringing in `base_ref`, as fetched now or as it was
    earlier: the same update the person began by hand, not a merge of something else."""
    onto = (op or {}).get("onto")
    return bool(onto) and git(["merge-base", "--is-ancestor", onto, base_ref], worktree).returncode == 0


def carry_on(worktree, method):
    """Takes an open merge or rebase as far as it goes with what is resolved and staged. Returns as merge() does:
    conflicts while files are unmerged; else the merge committed, or the rebase continued to its next stop or its
    end."""
    files = unmerged(worktree)
    if files:
        return "conflicts", files
    if method == "rebase":
        return rebase_continue(worktree)
    r = git(["commit", "--no-edit", "-q"], worktree)
    return ("clean", []) if r.returncode == 0 else ("failed", first_line(r.stderr or r.stdout) or "git commit failed")


def abort(worktree, before):
    """Puts the worktree back at `before`: the merge or rebase stopped, and nothing of it left in the worktree."""
    if rebasing(worktree):
        git(["rebase", "--abort"], worktree)
    if merging(worktree):
        git(["merge", "--abort"], worktree)
    if out(["rev-parse", "HEAD"], worktree) != before:
        git(["reset", "--hard", "-q", before], worktree)


def kept_ref(key):
    return KEPT_REF % re.sub(r"[^A-Za-z0-9._/-]", "-", str(key)).strip("/.")


def keep(worktree, key, before, pathspec=("--", ".")):
    """Saves what an update has done so far as a commit on no branch, under kept_ref(key). An open merge becomes the
    merge commit it would be (parents: the branch, the base); a rebase stopped on a commit becomes that commit replayed
    with what is in the worktree, on the commits replayed so far; an update already committed is its own commit.
    Returns {commit, at, left}, or None with nothing to keep: `at` is the last commit of the branch the kept commit
    already holds (take replays what follows it), `left` the files that still hold conflict markers."""
    op = in_progress(worktree)
    head = out(["rev-parse", "HEAD"], worktree)
    if not head:
        return None
    if not op:
        if head == before:
            return None
        commit, at, left = head, before, []
    else:
        left = markers(worktree, unmerged(worktree))
        if git(["add", "-A"] + list(pathspec), worktree).returncode != 0:
            return None
        tree = out(["write-tree"], worktree)
        if not tree:
            return None
        e = env()
        if op["method"] == "rebase":
            at = out(["rev-parse", "--verify", "-q", "REBASE_HEAD"], worktree)
            if not at:
                return None
            # The stopped commit's own author, date and message, as the rebase would have written it.
            who = (out(["show", "-s", "--format=%an%n%ae%n%aI", at], worktree) or "").splitlines()
            if len(who) == 3:
                e.update(GIT_AUTHOR_NAME=who[0], GIT_AUTHOR_EMAIL=who[1], GIT_AUTHOR_DATE=who[2])
            parents, message = [head], out(["show", "-s", "--format=%B", at], worktree) or "flow: the update as it stopped"
        else:
            at = head
            msg = git_path(worktree, "MERGE_MSG")
            text = msg.read_text() if msg and msg.exists() else ""
            message = "\n".join(l for l in text.splitlines() if not l.startswith("#")).strip() or "Merge the base branch"
            parents = [head, op["onto"]]
        try:
            r = subprocess.run(["git", "commit-tree", tree, "-m", message] + [x for p in parents for x in ("-p", p)],
                               cwd=str(worktree), capture_output=True, text=True, env=e, stdin=subprocess.DEVNULL,
                               timeout=60)
        except (OSError, subprocess.TimeoutExpired):
            return None
        commit = r.stdout.strip() if r.returncode == 0 else None
        if not commit:
            return None
    if git(["update-ref", kept_ref(key), commit], worktree).returncode != 0:
        return None
    return {"commit": commit, "at": at, "left": left}


def stop(worktree, key, before, by_hand=False, pathspec=("--", ".")):
    """The one way an update that did not finish leaves a repository: what it had done is kept (keep), and the branch
    is put back at `before`. A merge or rebase the person began by hand stays open as it is: Flow aborts only what it
    started. Returns keep()'s record, or None with nothing kept."""
    if by_hand:
        return None
    kept = keep(worktree, key, before, pathspec)
    abort(worktree, before)
    return kept


def take(worktree, kept, method):
    """Puts a kept update (keep) on the branch, which is where it was before that update. A merge is fast-forwarded to
    its kept merge commit; a rebase replays the rest of the branch's commits on the kept one. Returns as merge() does."""
    if method == "rebase":
        return rebase_result(worktree, git(["rebase", "--onto", kept["commit"], kept["at"]], worktree, timeout=600))
    r = git(["merge", "--ff-only", "--no-stat", kept["commit"]], worktree, timeout=600)
    return ("clean", []) if r.returncode == 0 else ("failed", first_line(r.stderr or r.stdout) or "git merge failed")


def drop(worktree, key):
    """Forgets a kept update: its commit is on no branch, so nothing else changes."""
    git(["update-ref", "-d", kept_ref(key)], worktree)


def markers(worktree, files):
    """The files that still hold conflict markers."""
    left = []
    for f in files:
        try:
            text = Path(worktree, f).read_text(errors="replace")
        except OSError:
            continue
        if MARKER.search(text):
            left.append(f)
    return left


def resolved_diff(worktree, commit, path, max_chars=DIFF_MAX):
    """What the update wrote into `path`, for Details: a merge's own lines (`git diff-tree --cc`), or a rebased
    commit's change to it."""
    parents = (out(["rev-list", "--parents", "-n", "1", commit], worktree) or "").split()
    args = ["diff-tree", "--cc", "-p", "--no-commit-id", commit, "--", path] if len(parents) > 2 else \
        ["show", "--format=", commit, "--", path]
    text = out(args, worktree) or ""
    return text if len(text) <= max_chars else text[:max_chars].rsplit("\n", 1)[0] + "\n..."


def push(worktree, branch, method="merge", before=None):
    """Pushes the branch to its PR's branch on origin. A rebase rewrote it, so it is pushed only over the commit it was
    at before (--force-with-lease). Returns None, or why it failed in one line."""
    args = ["push", "origin", "HEAD:refs/heads/%s" % branch]
    if method == "rebase" and before:
        args.insert(1, "--force-with-lease=refs/heads/%s:%s" % (branch, before))
    r = git(args, worktree, timeout=300)
    return None if r.returncode == 0 else (first_line(r.stderr or r.stdout) or "git push failed")


def undo(worktree, before, after):
    """Resets the worktree to where it was before the update: only while HEAD is still the update's own result, so
    nothing made after it is lost. Returns None, or why not."""
    head = out(["rev-parse", "HEAD"], worktree)
    if head != after:
        return "the branch has moved on since the update"
    if dirty(worktree):
        return "the worktree has changes made since the update"
    r = git(["reset", "--hard", "-q", before], worktree)
    return None if r.returncode == 0 else first_line(r.stderr) or "git reset failed"


# ---------------------------------------------------------------------------------------------- the card's status

def read_json(path, default=None):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default
    return data if isinstance(data, dict) else default


def write_json(path, data):
    path = Path(path)
    tmp = path.with_name("%s.%d-%d.tmp" % (path.name, os.getpid(), threading.get_ident()))
    tmp.write_text(json.dumps(data) + "\n")
    os.replace(str(tmp), str(path))


def fetched(task_dir, name, error=None, at=None):
    """Remembers that a repository's base was fetched for the card (or why it could not be)."""
    path = Path(task_dir) / CHECK_FILE
    data = read_json(path, {}) or {}
    data.setdefault("fetched", {})[name] = {"at": at or time.time(), "error": error}
    try:
        write_json(path, data)
    except OSError:
        pass


def fetch_due(task_dir, names, now=None, max_age=FETCH_MAX_AGE):
    """Whether any of these repositories' base was last fetched for the card longer ago than `max_age`."""
    seen = (read_json(Path(task_dir) / CHECK_FILE, {}) or {}).get("fetched") or {}
    now = time.time() if now is None else now
    return any(now - ((seen.get(n) or {}).get("at") or 0) >= max_age for n in names)


def github_state(pr):
    """What GitHub says of a PR's base: {mergeable, merge_state, conflicts, behind}, or None without a PR lookup."""
    details = (pr or {}).get("details") if isinstance((pr or {}).get("details"), dict) else None
    if not details:
        return None
    merge_state = details.get("merge_state")
    return {"mergeable": details.get("mergeable"), "merge_state": merge_state,
            "conflicts": bool(details.get("conflicts")), "behind": merge_state == "behind"}


def view(task_dir, repos, update=None):
    """The card's `base`: {repos: [{name, worktree, base, base_ref, primary, behind, ahead, conflicts, files, github,
    fetched_at, fetch_error, error, gone}], update}. `repos`: [{name, worktree, base_ref, gone, primary, pr (status's PR
    shape or None)}]. `error`: no_worktree, no_base (nothing says which branch it is), or base_gone (`gone` in words)."""
    path = Path(task_dir) / CHECK_FILE
    data = read_json(path, {}) or {}
    known = data.get("compared") or {}
    seen = data.get("fetched") or {}
    rows, changed = [], False
    for r in repos:
        wt, ref, name = r.get("worktree"), r.get("base_ref"), r.get("name")
        row = {"name": name, "worktree": wt, "base": None, "base_ref": ref, "primary": bool(r.get("primary")),
               "behind": None,
               "ahead": None, "conflicts": None, "files": [], "github": github_state(r.get("pr")),
               "fetched_at": (seen.get(name) or {}).get("at"), "fetch_error": (seen.get(name) or {}).get("error"),
               "error": None, "gone": None}
        if not wt or not Path(wt).is_dir():
            row["error"] = "no_worktree"
        elif not ref:
            row["error"] = "no_base"
        else:
            row["base"] = base_name(wt, ref)
            c = compare(wt, ref, known.get(name))
            row.update({k: c.get(k) for k in ("behind", "ahead", "conflicts", "files")})
            # The branch it had is not here any more (deleted or renamed); `gone` says so for the person.
            row["error"] = "base_gone" if c.get("error") == "no_base" else c.get("error")
            row["gone"] = r.get("gone")
            keep = {k: c.get(k) for k in ("head", "base_sha", "tree", "conflicts", "files")}
            if known.get(name) != keep and c.get("base_sha"):
                known[name] = keep
                changed = True
        rows.append(row)
    if changed:
        data["compared"] = known
        try:
            write_json(path, data)
        except OSError:
            pass
    return {"repos": rows, "update": update}


def update_view(record, heads=None):
    """The update in progress, waiting or last ended, as status shows it: {state, method, started, finished, error,
    findings, usable, repos: [{name, base, commits, before, after, pushed, push_error, left, look: [{file, why,
    deleted}], conflicts: [{file, branch, base, kept, deleted, diff}]}]}. A waiting update whose branch moved on
    since (a later commit, a push from elsewhere) reads `moved`, and neither Push nor Undo is offered for it; so does
    one that ended on an error once its branch is no longer where the update began. An update
    that stopped with its work kept (state `kept`) is `usable` while that work is whole and each branch is still where
    the update began; `left` are the files it left with conflict markers. `heads`: {name: HEAD now}."""
    if not isinstance(record, dict) or not record.get("state"):
        return None
    out_ = {k: record.get(k) for k in ("state", "method", "started", "finished", "error", "findings", "has_pr")}
    items = record.get("repos") or []
    out_["repos"] = [dict({k: r.get(k) for k in ("name", "base", "commits", "before", "after", "pushed", "push_error",
                                                  "conflicts", "kept_flow_work", "look")},
                          left=(r.get("kept") or {}).get("left") or []) for r in items]
    if out_["state"] in WAITING and heads is not None:
        if any(r.get("after") and heads.get(r.get("name")) != r.get("after") for r in items):
            out_["state"] = "moved"
    if out_["state"] == "failed" and heads is not None:
        # An update that ended on an error put each branch back where it began (bin/flow update_stopped). A branch
        # that is somewhere else now was changed since: what that update ended on is about the branch as it was, so
        # it is said no longer, whatever the base does later.
        if any(r.get("before") and heads.get(r.get("name")) and heads[r["name"]] != r["before"] for r in items):
            out_["state"] = "moved"
    out_["usable"] = out_["state"] == KEPT and bool(record.get("usable")) and (
        heads is None or all(heads.get(r.get("name")) == r.get("before") for r in items if r.get("kept")))
    return out_


def chosen_method(settings, asked=None):
    """merge, unless the card's command asks for a rebase or the repository's settings say so."""
    if asked in ("merge", "rebase"):
        return asked
    return "rebase" if (settings or {}).get("update_base") == "rebase" else "merge"
