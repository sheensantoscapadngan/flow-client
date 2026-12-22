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
import collections
import contextlib
import glob
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import unquote

import flowkept

REMOTE_MAX_AGE = 300
# A branch list asked for again within this long is answered from what is kept without asking GitHub again.
BRANCHES_MAX_AGE = 30
MAX_PAGES = 10  # 1000 repositories, or 1000 branches where only gh can list them
DATES_AT_ONCE = 100  # commits asked for their date in one question, DATES_MAX in all (newly seen ones only)
DATES_MAX = 1000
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


# What a card's status build asks git (design.md section 46, "Each git fact once"). Inside one_look (lib/flowapi.py
# status_now) a question is put to git once per build, and its answer is kept across builds for as long as what it
# depends on is unchanged:
# - a question about the repository (REFS: where a folder sits, HEAD and the refs, counts and merge bases, the remote
#   and the config) depends on the repository's refs, HEAD and config: refs_stamp, read from their files' stats with
#   no git at all;
# - a question about the working tree (TREE: untracked files, a diff against the worktree, a file's hash) depends on
#   that too and on the worktree's files: tree_stamp, one `git status` per worktree and build, with each file it lists
#   stat'ed (mtime, ctime, size, inode), so an edit to a file already changed counts.
# A rebuild after a file changed asks git only what a file change can move; one where nothing changed asks `git
# status` once per worktree. Outside one_look (a command, which changes the repository itself) every question runs.
_LOOK = threading.local()
REFS = {"rev-parse", "rev-list", "merge-base", "ls-tree", "cat-file", "log", "show-ref", "for-each-ref", "merge-tree"}
TREE = {"ls-files", "diff", "hash-object", "status", "diff-files", "diff-index"}
# git's own variables that point it somewhere a stamp does not look: a question asked with one always runs.
ELSEWHERE = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
             "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE", "GIT_CEILING_DIRECTORIES")
# Answers kept across builds, {key: (answer, its size)}: the least recently used go first past FACTS_MAX of them or
# FACTS_MAX_BYTES in all, and none larger than FACT_MAX_BYTES is kept. A build's answers (Look.used) are saved with the
# status it built (lib/flowapi.py keep_status) and put back after a restart (restore), so the first build after `flow
# home` starts asks git only what changed meanwhile.
FACTS_MAX = 4000
FACTS_MAX_BYTES = 32 << 20
FACT_MAX_BYTES = 1 << 20
_FACTS = collections.OrderedDict()
_FACTS_BYTES = 0
_FACTS_LOCK = threading.Lock()


class Look:
    """One status build's look (one_look): `used` holds each kept answer it read or made, {key: answer}."""

    def __init__(self):
        self.used = {}


@contextlib.contextmanager
def one_look():
    """While it holds, on this thread: each git question looked_up knows is answered once per build, and from an
    earlier build while what it depends on is unchanged (a status is built from one moment, lib/flowapi.py
    status_now). Yields the Look; nested, the outer one's."""
    if getattr(_LOOK, "memo", None) is not None:
        yield _LOOK.look
        return
    _LOOK.memo = {}
    _LOOK.stamps = {}
    _LOOK.look = Look()
    try:
        yield _LOOK.look
    finally:
        _LOOK.memo = None
        _LOOK.stamps = None
        _LOOK.look = None


def looking():
    """Whether a one_look holds on this thread (a status build in the service)."""
    return getattr(_LOOK, "memo", None) is not None


def kind_of(args, kw):
    """"refs" or "tree" for a git question looked_up may keep (by what its answer depends on), else None."""
    a = list(args)
    if len(a) < 2 or a[0] != "git" or kw.get("input") is not None or kw.get("stdin") not in (None, subprocess.DEVNULL):
        return None
    environ = kw.get("env") or os.environ
    if any(environ.get(k) for k in ELSEWHERE):
        return None
    sub = a[1]
    if sub == "remote":
        return "refs" if a[2:3] in ([], ["get-url"], ["-v"]) else None
    if sub == "config":
        return "refs" if any(x in a for x in ("--get", "--get-all", "--get-regexp")) else None
    if sub == "rev-parse" and any(x.startswith(":") for x in a[2:]):
        return "tree"  # `:path` names what the index holds
    if sub in REFS:
        return "refs"
    if sub == "hash-object" and ("-w" in a or "--stdin" in a or "--stdin-paths" in a):
        return None
    # What tree_stamp does not see: files outside the worktree, and ignored ones.
    if "--no-index" in a or "--ignored" in a or sub == "ls-files" and (
            "-i" in a or ({"-o", "--others"} & set(a) and "--exclude-standard" not in a)):
        return None
    if sub in TREE:
        return "tree"
    return None


def git_dirs(cwd):
    """(top, git dir, common dir) of the worktree holding `cwd`, read from its `.git` alone (no git), or None when it
    is not a plain worktree (a bare repository, a folder inside .git)."""
    p = os.path.abspath(str(cwd))
    if not os.path.isdir(p):
        return None
    while True:
        dot = os.path.join(p, ".git")
        if os.path.isdir(dot):
            return p, dot, dot
        if os.path.isfile(dot):
            try:
                text = open(dot).read().strip()
            except OSError:
                return None
            if not text.startswith("gitdir:"):
                return None
            gd = os.path.normpath(os.path.join(p, text[len("gitdir:"):].strip()))
            common = gd
            try:
                common = os.path.normpath(os.path.join(gd, open(os.path.join(gd, "commondir")).read().strip()))
            except OSError:
                pass
            return p, gd, common
        if os.path.basename(p) == ".git" or os.path.dirname(p) == p:
            return None
        p = os.path.dirname(p)


def _stat(path):
    try:
        st = os.lstat(path)
    except OSError:
        return None
    return st.st_mtime_ns, st.st_ctime_ns, st.st_size, st.st_ino, st.st_mode


def _ref_dirs(root, out):
    """Every folder under `root` with its stats: a ref is written by renaming a lock file into its folder, which moves
    the folder's mtime, so a ref that moved, came or went shows here without reading a ref."""
    out.append((root, _stat(root)))
    try:
        entries = list(os.scandir(root))
    except OSError:
        return
    for e in entries:
        try:
            if e.is_dir(follow_symlinks=False):
                _ref_dirs(e.path, out)
        except OSError:
            pass


def refs_stamp(cwd):
    """What a REFS question about `cwd` depends on, read from files alone: where its git folders are, HEAD, the refs
    (each refs folder, packed-refs, a reftable's list), FETCH_HEAD, the new packs, the repository's, worktree's and
    person's config. None when its git folders cannot be read from `.git`."""
    dirs = git_dirs(cwd)
    if dirs is None:
        return None
    top, gd, common = dirs
    files = [os.path.join(gd, "HEAD"), os.path.join(gd, "FETCH_HEAD"), os.path.join(gd, "config.worktree"),
             os.path.join(common, "packed-refs"), os.path.join(common, "config"), os.path.join(common, "shallow"),
             os.path.join(common, "objects", "pack"), os.path.join(common, "objects", "info", "alternates"),
             os.path.join(common, "reftable", "tables.list")]
    home = os.path.expanduser("~")
    xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
    files += [os.environ.get("GIT_CONFIG_GLOBAL") or os.path.join(home, ".gitconfig"), os.path.join(xdg, "git", "config")]
    refs = []
    _ref_dirs(os.path.join(common, "refs"), refs)
    if gd != common:
        _ref_dirs(os.path.join(gd, "refs"), refs)
    return ("refs", top, _digest((gd, common, [(f, _stat(f)) for f in files], refs)))


def _digest(value):
    """A short fingerprint of a stamp's parts: the stamp goes in every kept answer's key, and in the saved status."""
    import hashlib
    return hashlib.sha256(repr(value).encode("utf-8", "surrogateescape")).hexdigest()


def tree_stamp(cwd):
    """What a TREE question about `cwd` depends on: its refs_stamp, and its worktree as `git status` lists it (HEAD,
    each changed, staged or untracked file with the index's hash of it), each listed file stat'ed. None when git cannot
    say."""
    refs = stamp_of(cwd, "refs")
    if refs is None:
        return None
    top = refs[1]
    try:
        r = subprocess.run(["git", "--no-optional-locks", "status", "--porcelain=v2", "-z", "--branch",
                            "--untracked-files=all"], cwd=top, capture_output=True, timeout=60,
                           stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if r.returncode:
        return None
    listed = []
    rename = False
    for entry in r.stdout.decode("utf-8", "surrogateescape").split("\0"):
        if rename:  # the old path of a rename
            rename = False
            listed.append((entry,))
            continue
        fields = {"1": 9, "2": 10, "u": 11, "?": 2}.get(entry[:1])
        if not fields:
            listed.append((entry,))
            continue
        path = entry[2:] if entry[:1] == "?" else entry.split(" ", fields - 1)[-1]
        rename = entry[:1] == "2"
        # A changed submodule's line stays the same as it moves on: its own HEAD and refs count too.
        sub = entry.split(" ")[2] if entry[:1] != "?" and entry.count(" ") > 2 else ""
        listed.append((entry, _stat(os.path.join(top, path)),
                       refs_stamp(os.path.join(top, path)) if sub.startswith("S") else None))
    return ("tree", top, _digest((refs, listed)))


def stamp_of(cwd, kind):
    """refs_stamp or tree_stamp of the worktree holding `cwd`, read once per build (one_look)."""
    stamps = getattr(_LOOK, "stamps", None)
    dirs = git_dirs(cwd)
    if dirs is None:
        return None
    key = (kind, dirs[0])
    if stamps is not None and key in stamps:
        return stamps[key]
    value = refs_stamp(cwd) if kind == "refs" else tree_stamp(cwd)
    if stamps is not None:
        stamps[key] = value
    return value


def _kept(key, compute):
    """compute(), or the answer kept for `key` from an earlier build; either way noted in the build's Look."""
    with _FACTS_LOCK:
        hit = key in _FACTS
        if hit:
            _FACTS.move_to_end(key)
            value = _FACTS[key][0]
    if not hit:
        value = compute()
        if _size(value) > FACT_MAX_BYTES:
            return value
        _put(key, value)
    look = getattr(_LOOK, "look", None)
    if look is not None:
        look.used[key] = value
    return value


def _put(key, value):
    global _FACTS_BYTES
    size = _size(value)
    with _FACTS_LOCK:
        if key in _FACTS:
            _FACTS_BYTES -= _FACTS.pop(key)[1]
        _FACTS[key] = (value, size)
        _FACTS_BYTES += size
        while len(_FACTS) > FACTS_MAX or _FACTS_BYTES > FACTS_MAX_BYTES:
            _FACTS_BYTES -= _FACTS.popitem(last=False)[1][1]


def _size(value):
    if isinstance(value, subprocess.CompletedProcess):
        return len(value.stdout or "") + len(value.stderr or "")
    return len(value) if isinstance(value, (str, bytes)) else 0


def looked_up(args, cwd=None, **kw):
    """subprocess.run(args, cwd=cwd, **kw) for a git command. Inside one_look a question kind_of knows is asked once
    per build, and answered from an earlier build while its stamp (refs_stamp or tree_stamp) is the same; one that
    failed to run (a timeout) is never kept. Anything else, or outside one_look, runs."""
    memo = getattr(_LOOK, "memo", None)
    kind = kind_of(args, kw) if memo is not None and cwd is not None else None
    if kind is None:
        return subprocess.run(args, cwd=cwd, **kw)
    git_env = tuple(sorted((k, v) for k, v in (kw.get("env") or os.environ).items() if k.startswith("GIT_")))
    key = (tuple(args), str(cwd), bool(kw.get("text") or kw.get("universal_newlines")), git_env)
    if key not in memo:
        stamp = stamp_of(cwd, kind)
        run = lambda: subprocess.run(args, cwd=cwd, **kw)  # noqa: E731
        memo[key] = run() if stamp is None else _kept((stamp, key), run)
    return memo[key]


def remembered(places, what, compute):
    """compute(), for a fact built from the worktrees `places` (a code hash, the tree of the worktree as it is): inside
    one_look kept across builds while each place's tree_stamp is the same. `what` names the fact and everything else
    it is built from. Outside one_look, or for a place git cannot stamp, it is computed."""
    if not looking():
        return compute()
    stamps = tuple(stamp_of(p, "tree") for p in places)
    if any(s is None for s in stamps):
        return compute()
    return _kept(("remembered", what, stamps), compute)


def saved_facts(look):
    """The answers a build used (Look.used), as JSON for keep_status to save with its status."""
    out = []
    for key, value in look.used.items():
        try:
            out.append([_enc(key), _enc(value)])
        except ValueError:
            continue
    return out


def restore(saved):
    """Puts back answers saved_facts saved (after a restart): each counts only while its stamp is still the one now,
    as any kept answer. Anything unreadable is skipped."""
    for item in saved if isinstance(saved, list) else []:
        try:
            key, value = _dec(item[0]), _dec(item[1])
            hash(key)
        except (ValueError, TypeError, KeyError, IndexError):
            continue
        with _FACTS_LOCK:
            known = key in _FACTS
        if not known:
            _put(key, value)


def _enc(x):
    if x is None or isinstance(x, (str, bool, int, float)):
        return x
    if isinstance(x, tuple):
        return {"t": [_enc(i) for i in x]}
    if isinstance(x, list):
        return {"l": [_enc(i) for i in x]}
    if isinstance(x, bytes):
        import base64
        return {"b": base64.b64encode(x).decode()}
    if isinstance(x, subprocess.CompletedProcess):
        return {"p": [_enc(list(x.args) if isinstance(x.args, (list, tuple)) else x.args), x.returncode,
                      _enc(x.stdout), _enc(x.stderr)]}
    raise ValueError("not a fact: %r" % type(x))


def _dec(x):
    if not isinstance(x, dict):
        if isinstance(x, list):
            raise ValueError("a bare list")
        return x
    if "t" in x:
        return tuple(_dec(i) for i in x["t"])
    if "l" in x:
        return [_dec(i) for i in x["l"]]
    if "b" in x:
        import base64
        return base64.b64decode(x["b"])
    if "p" in x:
        args, code, out, err = x["p"]
        return subprocess.CompletedProcess(_dec(args), code, _dec(out), _dec(err))
    raise ValueError("not a fact")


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
    """The main checkout of the repository `path` is in (a worktree's main checkout), else None. Read from its `.git`
    alone: a list of repositories asks this for every card and checkout there is, and a git command for each made
    opening the list take seconds. git is asked only where the files do not say."""
    if not path or not os.path.isdir(str(path)):
        return None
    dirs = git_dirs(path)
    if dirs and os.path.isfile(os.path.join(dirs[2], "HEAD")) and not any(os.environ.get(k) for k in ELSEWHERE):
        common = dirs[2]
    else:
        r = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], path)
        common = r.stdout.strip() if r.returncode == 0 else ""
    if not common.endswith("/.git"):
        return None
    return true_path(os.path.dirname(common))


def true_path(path):
    """os.path.realpath, with each folder's name in its own case where the disk ignores case (a Mac): `Shop` in a
    setting and `shop` on disk are one checkout, listed once."""
    if sys.platform == "darwin":
        import fcntl
        try:
            fd = os.open(path, os.O_RDONLY)
        except OSError:
            return os.path.realpath(path)
        try:
            return os.fsdecode(fcntl.fcntl(fd, getattr(fcntl, "F_GETPATH", 50), b"\0" * 1024).split(b"\0", 1)[0])
        except OSError:
            pass
        finally:
            os.close(fd)
    return os.path.realpath(path)


def checkout_stamp(path):
    """What describe()'s answer for the main checkout `path` depends on, from files' stats alone: the config (its own
    and the person's), origin's HEAD, and whether main and master are there."""
    common = os.path.join(str(path), ".git")
    home = os.path.expanduser("~")
    xdg = os.environ.get("XDG_CONFIG_HOME") or os.path.join(home, ".config")
    return _digest([_stat(f) for f in (
        os.path.join(common, "config"), os.path.join(common, "refs", "remotes", "origin", "HEAD"),
        os.path.join(common, "refs", "heads", "main"), os.path.join(common, "refs", "heads", "master"),
        os.path.join(common, "packed-refs"), os.path.join(common, "reftable", "tables.list"),
        os.environ.get("GIT_CONFIG_GLOBAL") or os.path.join(home, ".gitconfig"), os.path.join(xdg, "git", "config"))])


def ask_checkout(path):
    """(owner, name, default branch) of a main checkout, from git: owner is None without a GitHub origin."""
    found = origin_of(git(["config", "--get", "remote.origin.url"], path).stdout)
    head = git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], path).stdout.strip()
    default = head.split("/", 1)[1] if head.startswith("origin/") else None
    if not default:
        default = next((b for b in ("main", "master") if git(["rev-parse", "--verify", "--quiet",
                                                               "refs/heads/%s" % b], path).returncode == 0), None)
    return (found or (None, os.path.basename(path))) + (default,)


def describe(path):
    """{path, owner, name, full_name, url, default_branch} for a main checkout. origin is read as configured, before any
    url.<base>.insteadOf rewrite, which `git remote get-url` would apply. git's answers are kept (_kept) for as long as
    checkout_stamp is the same."""
    path = str(path)
    owner, name, default = _kept(("checkout", path, checkout_stamp(path)), lambda: ask_checkout(path))
    full = "%s/%s" % (owner, name) if owner else None
    return {"path": path, "owner": owner, "name": name, "full_name": full,
            "url": web_url(owner, name) if owner else None, "default_branch": default}


def learn(paths):
    """describe() of the main checkouts not known yet, a few at a time together: the first list after an install, or
    after many clones, asks git about each."""
    new = [p for p in paths if ("checkout", p, checkout_stamp(p)) not in _FACTS]
    if len(new) > 3:
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(describe, new))


_CHECKOUTS = {"file": None, "saved": None}


def checkouts_back(config):
    """What describe() learned before a restart, put back once (restore): it counts while the checkout is unchanged."""
    path = cache_dir(config) / "checkouts.json"
    with _FACTS_LOCK:
        if _CHECKOUTS["file"] == str(path):
            return
        _CHECKOUTS.update(file=str(path), saved=None)
    restore(read_json(path).get("facts"))


def checkouts_keep(config, paths):
    """Saves what describe() knows of `paths` for the next start, when it says something new."""
    keys = [("checkout", p, checkout_stamp(p)) for p in sorted(paths)]
    with _FACTS_LOCK:
        facts = [[_enc(k), _enc(_FACTS[k][0])] for k in keys if k in _FACTS]
    new = _digest(facts)
    if not facts or _CHECKOUTS["saved"] == new:
        return
    _CHECKOUTS["saved"] = new
    try:
        flowkept.write_private(cache_dir(config) / "checkouts.json", {"facts": facts})
    except OSError:
        pass  # only the next start is slower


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
    checkouts_back(config)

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
    here = []
    for state in sorted(work.glob("*/state.json")) if work and work.is_dir() else []:
        data = read_json(state)
        repo = data.get("repo")
        path = os.path.dirname(repo) if isinstance(repo, str) and repo.endswith("/.git") else data.get("worktree")
        here.append((path, "task", data.get("created") if isinstance(data.get("created"), str) else None))

    clones = clones_dir(config)
    if clones.is_dir():
        for d in sorted(clones.iterdir())[:500]:
            if not d.name.startswith(".") and (d / ".git").exists():
                here.append((str(d), "clones_dir", None))
    learn({main_checkout(path) for path, _, _ in here} - {None})
    for path, source, used in here:
        add(path, source, used)

    # The private folder: related repositories' local checkouts, and each repos/<name>/repo.json, found by name (its
    # "remote"'s, else its folder's, as repo settings match) in the clones folder or beside the checkouts known.
    repo_files = [(f, read_json(f)) for f in sorted(Path(config_dir).glob("repos/*/repo.json"))] if config_dir else []
    for data in [config] + [data for _, data in repo_files]:
        for entry in data.get("related_repos") or []:
            for path in globbed(entry.get("local") if isinstance(entry, dict) else None):
                add(path, "configured")
    folders = {clones} | {Path(e["path"]).parent for e in found.values()}
    asked = set()  # looked at, listed or not: what git said of each is kept
    for f, data in repo_files:
        remote = data.get("remote") if isinstance(data.get("remote"), str) else None
        name = remote.split("/")[-1] if remote else f.parent.name
        for folder in sorted(folders):
            main = main_checkout(str(folder / name))
            if not main:
                continue
            asked.add(main)
            if remote and (describe(main)["full_name"] or "").lower() != remote.lower():
                continue
            add(main, "configured")

    checkouts_keep(config, asked | set(found))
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


def fetch_remote(old=None, put=None):
    """Every repository gh lists, page by page. With no listing kept from before, each page is `put` as it lands."""
    repos, seen = [], set()
    for page in range(1, MAX_PAGES + 1):
        items = gh_json(["api", AFFILIATION % page])
        if not isinstance(items, list):
            break
        for item in items:
            if isinstance(item, dict) and item.get("full_name") and item["full_name"].lower() not in seen:
                seen.add(item["full_name"].lower())
                repos.append(row(item))
        if put and not old:
            put({"repos": list(repos), "sso_required": []})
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
    return {"repos": repos, "sso_required": sso}


def remote_kept(config=None):
    """(Kept, fetch) of what gh lists (lib/flowkept.py)."""
    return flowkept.kept(cache_dir(config) / "github-repos.json", REMOTE_MAX_AGE), fetch_remote


def remote(query=None, limit=50, config=None, refresh=False, mode="current", known_now=None):
    """{repos, sso_required, error, cached_at, refreshing}: GitHub repositories gh can see (yours, your
    collaborations, your organisations'), most recently pushed first, those whose owner/name contains `query`. `mode`:
    how long to wait for GitHub (lib/flowkept.py); `known_now`: the listing, when the caller has asked already."""
    k = known_now or flowkept.answer([remote_kept(config)], mode, force=refresh)[0]
    data = k.data or {}
    q = (query or "").strip().lower()
    repos = [r for r in data.get("repos") or [] if not q or q in (r.get("full_name") or "").lower()]
    return {"repos": repos[:max(0, limit)], "sso_required": data.get("sso_required") or [],
            "error": str(k.error) if k.error else None, "cached_at": k.at, "refreshing": k.refreshing}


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


def signed_in(url):
    """git's options to read `url` over https with gh's sign-in when git has none of its own, as `gh auth setup-git`
    would set up."""
    exe = gh_path()
    if not exe or not url.startswith("https://github.com/"):
        return []
    return ["-c", "credential.https://github.com.helper=!%s auth git-credential" % shlex.quote(exe)]


def remote_heads(url, cwd=None):
    """(default branch or None, [(branch, commit)]) from one `git ls-remote`, every branch however many there are; None
    when it fails."""
    r = git(signed_in(url) + ["ls-remote", "--symref", url, "HEAD", "refs/heads/*"], cwd, timeout=60)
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
            heads.append((parts[1][len("refs/heads/"):], parts[0]))
    return default, heads


def ls_remote(url, cwd=None):
    """(default branch or None, [branch names]) from `git ls-remote`, or None when it fails."""
    found = remote_heads(url, cwd)
    return (found[0], [b for b, _ in found[1]]) if found else None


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


def gh_page(owner, name, after=None):
    """(default, [(name, committed_at)], the next page's cursor or None): one page of a repository's branches through
    GitHub's GraphQL API, which, unlike the REST branch list, gives each head's commit date."""
    args = ["api", "graphql", "-f", "query=" + BRANCHES, "-f", "owner=" + owner, "-f", "name=" + name]
    if after:
        args += ["-f", "after=" + after]
    repo = ((gh_json(args) or {}).get("data") or {}).get("repository")
    if not repo:
        raise RepoError("not_found", "GitHub has no repository %s/%s that gh can see" % (owner, name))
    refs = repo.get("refs") or {}
    heads = [(n.get("name"), (n.get("target") or {}).get("committedDate")) for n in refs.get("nodes") or []
             if isinstance(n, dict) and n.get("name")]
    page = refs.get("pageInfo") or {}
    return (repo.get("defaultBranchRef") or {}).get("name"), heads, page.get("endCursor") if page.get("hasNextPage") else None


def gh_branches(owner, name):
    """(default, [(name, committed_at)]) page after page: for a repository git itself cannot reach."""
    default, heads, after = None, [], None
    for _ in range(MAX_PAGES):
        first, page, after = gh_page(owner, name, after)
        default = default or first
        heads += page
        if not after:
            break
    return default, heads


def gh_dates(owner, name, commits):
    """{commit: committed_at} for up to DATES_MAX commits, asked for many at a time and a few questions at once. What
    GitHub does not say is left out."""
    def ask(some):
        query = "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { %s } }" % " ".join(
            'c%d: object(oid: "%s") { ... on Commit { oid committedDate } }' % (i, c) for i, c in enumerate(some))
        try:
            data = gh_json(["api", "graphql", "-f", "query=" + query, "-f", "owner=" + owner, "-f", "name=" + name])
        except RepoError:
            return {}
        found = ((data or {}).get("data") or {}).get("repository") or {}
        return {c["oid"]: c["committedDate"] for c in found.values() if isinstance(c, dict) and c.get("committedDate")}
    commits = [c for c in dict.fromkeys(commits) if re.match(r"^[0-9a-f]{40,64}$", c)][:DATES_MAX]
    if not commits or not gh_path():
        return {}
    dates = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for got in pool.map(ask, [commits[i:i + DATES_AT_ONCE] for i in range(0, len(commits), DATES_AT_ONCE)]):
            dates.update(got)
    return dates


def tracked(path, refs="refs/remotes/origin"):
    """[(branch, commit, committed_at)] a checkout holds under `refs`: origin's as last fetched, or its own."""
    if not path:
        return []
    r = git(["for-each-ref", "--format=%(refname)%09%(objectname)%09%(committerdate:unix)", refs], path)
    out = []
    for line in r.stdout.splitlines():
        name, _, rest = line[len(refs) + 1:].partition("\t")
        commit, _, stamp = rest.partition("\t")
        if name and name != "HEAD":
            out.append((name, commit, time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(int(stamp)))
                        if stamp.strip().isdigit() else None))
    return out


def fetch_branches(owner, name, path, quick):
    """The fetch (lib/flowkept.py) of a repository's branch list: {default, via, heads: [[name, commit,
    committed_at]]}. `git ls-remote` gives every name and the default in one question, however many there are; dates
    come from the last list and the checkout, by commit, and from gh only for commits neither has seen. `quick`: with
    nothing known yet, gh's first page is asked beside it, and whichever comes first shows. A repository git cannot
    reach is listed by gh, page after page."""
    def run(old, put):
        dates = {h[1]: h[2] for h in (old or {}).get("heads") or [] if h[1] and h[2]}
        dates.update((commit, at) for _, commit, at in tracked(path) if at)
        done = threading.Event()

        def first():
            try:
                default, heads, _ = gh_page(owner, name)
            except RepoError:
                return
            with flowkept.CHANGED:  # the whole list, once there, is never replaced by its first page
                if not done.is_set():
                    put({"default": default, "via": "gh", "heads": [[b, None, at] for b, at in heads]})
        if quick and owner and not old and not path:
            threading.Thread(target=first, daemon=True).start()
        listed = remote_heads(https_clone_url(owner, name)) if owner else None
        if listed is None and path:
            listed = remote_heads("origin", path)
        if listed is None:
            try:
                default, heads = gh_branches(owner, name) if owner else (None, None)
            except RepoError:
                heads = None
            if heads is None:
                raise RepoError("not_found", "could not list the branches of %s" % (
                    "%s/%s" % (owner, name) if owner else path))
            done.set()
            return {"default": default, "via": "gh", "heads": [[b, None, at] for b, at in heads]}
        default, heads = listed

        def whole():
            return {"default": default, "via": "git", "heads": [[b, c, dates.get(c)] for b, c in heads]}
        new = [c for _, c in heads if c not in dates]
        if new and owner:
            with flowkept.CHANGED:
                done.set()
                put(whole())
            dates.update(gh_dates(owner, name, new))
        done.set()
        return whole()
    return run


def branches_kept(owner, name, path, config=None, quick=False):
    """(Kept, fetch) of a repository's branch list: by its GitHub name, else by its checkout."""
    import hashlib
    key = ("%s/%s" % (owner, name)).lower() if owner else str(path)
    file = cache_dir(config) / "branches" / (hashlib.sha256(key.encode("utf-8", "surrogateescape")).hexdigest()[:32] + ".json")
    return flowkept.kept(file, BRANCHES_MAX_AGE, many=True), fetch_branches(owner, name, path, quick)


def in_order(heads, default):
    """[(name, committed_at)] as a picker lists them: the default branch, then the most recently committed, those with
    no date known last, by name."""
    out = sorted(heads, key=lambda h: h[0].lower())
    out.sort(key=lambda h: h[1] or "", reverse=True)  # each sort is stable
    out.sort(key=lambda h: h[0] != default)
    return out


def default_known(owner, name, config=None):
    """The default branch a listing kept here gives for owner/name, asking nobody; None when none does."""
    full = ("%s/%s" % (owner, name)).lower()
    for (k, _), pick in ((remote_kept(config), lambda d: d.get("repos") or []),
                         (resolved_kept(owner, name, config), lambda d: [d])):
        with flowkept.CHANGED:
            k.load()
            data = k.data or {}
        hit = next((r for r in pick(data) if (r.get("full_name") or "").lower() == full), None)
        if hit and hit.get("default_branch"):
            return hit["default_branch"]
    return None


def branches(repo, query=None, limit=200, work_dir=None, config=None, config_dir=None, mode="current", after=None):
    """{repo, default_branch, branches: [{name, committed_at, default}], total, via, at, refreshing, rev, error} for
    owner/name, a GitHub URL or a local checkout: the default branch first, then the most recently committed. `via` is
    gh or git.

    The list is kept (lib/flowkept.py): `mode` says how long to wait for GitHub, and `after` waits for something newer
    than that `rev`. `at` is when GitHub last gave the list whole; None: what shows is what this machine knows without
    it (the checkout's origin branches as last fetched, the default branch a listing gave), and `refreshing` says
    whether GitHub is being asked. `error` is why it could not be."""
    path = None
    if isinstance(repo, str) and os.path.isabs(os.path.expanduser(repo)) and os.path.isdir(os.path.expanduser(repo)):
        path = main_checkout(os.path.expanduser(repo))
        if not path:
            raise RepoError("bad_repo", "%s is not a git checkout" % repo)
        here = describe(path)
        owner, name = (here["owner"], here["name"]) if here["owner"] else (None, None)
    else:
        owner, name, _ = need(repo)
        path = local_path(owner, name, known(work_dir, config, config_dir))
    if path and not owner and git(["config", "--get", "remote.origin.url"], path).returncode != 0:
        # A checkout with no origin: its own branches are all there is.
        got = flowkept.Known({"default": describe(path)["default_branch"], "via": "git",
                              "heads": tracked(path, "refs/heads")}, time.time(), False, None, 0)
    else:
        got = flowkept.answer([branches_kept(owner, name, path, config, mode != "current")], mode, after)[0]
    data = got.data or {}
    default, heads = data.get("default"), [(h[0], h[2]) for h in data.get("heads") or []]
    if got.data is None:
        # Never listed here: what this machine knows without asking.
        default = (describe(path)["default_branch"] if path else None) or default_known(owner, name, config)
        heads = [(b, at) for b, _, at in tracked(path)]
        if default and default not in {b for b, _ in heads}:
            heads.append((default, None))
        if got.error and not got.refreshing and not heads:
            raise got.error if isinstance(got.error, RepoError) else RepoError("not_found", str(got.error))
    q = (query or "").strip().lower()
    out = [{"name": b, "committed_at": at, "default": b == default} for b, at in in_order(heads, default)
           if not q or q in b.lower()]
    return {"repo": "%s/%s" % (owner, name) if owner else path, "default_branch": default,
            "branches": out[:limit] if limit else out, "total": len(out), "via": data.get("via") or "git",
            "at": got.at, "refreshing": got.refreshing, "rev": got.rev, "error": str(got.error) if got.error else None}


# ---------------------------------------------------------------------------------------------------- cloning

def same_repo(path, owner, name):
    main = main_checkout(path)
    return bool(main) and (describe(main)["full_name"] or "").lower() == ("%s/%s" % (owner, name)).lower()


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
    args = ["git"] + signed_in(url) + ["clone", "--progress", "--filter=blob:none", "--", url, str(tmp)]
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

def resolved_kept(owner, name, config=None):
    """(Kept, fetch) of what GitHub says of one repository nobody lists (a pasted link): resolve()'s answer, less what
    depends on this machine's checkouts."""
    import hashlib
    full = "%s/%s" % (owner, name)
    file = cache_dir(config) / "resolved" / (hashlib.sha256(full.lower().encode()).hexdigest()[:32] + ".json")
    return (flowkept.kept(file, REMOTE_MAX_AGE, many=True),
            lambda old, put: {k: v for k, v in resolve(full, config=config, checkouts=[]).items()
                              if k not in ("branch", "local", "clone_to")})


def search(query=None, work_dir=None, config=None, config_dir=None, limit=50, refresh=False, mode="current",
           after=None):
    """What New card's repository picker shows for `query`:
    {query, clones_dir, recent, local, remote, sso_required, error, resolved, resolve_error, at, refreshing, rev}.
    `recent` are the checkouts earlier cards used (newest first, five), `local` every checkout flow knows, `remote`
    what gh can see (each with `local`: its checkout here or null, and `clone_to`), all filtered by owner/name or
    folder containing `query`. A pasted URL or owner/name nobody lists is looked up (`resolved`), so a public
    repository works too.

    What GitHub says is kept (lib/flowkept.py): `mode` says how long to wait for it, `after` waits for something newer
    than that `rev`, and `refreshing` says it is being asked. The checkouts here never wait."""
    q = (query or "").strip()
    config = config or {}
    parsed = parse(q)
    needle = ("%s/%s" % parsed[:2]).lower() if parsed else q.lower()
    checkouts = known(work_dir, config, config_dir)
    lists = [remote_kept(config)]
    got = flowkept.answer(lists, "now" if after is not None else mode, force=refresh)
    listed = any((e.get("full_name") or "").lower() == needle for e in checkouts + ((got[0].data or {}).get("repos") or []))
    if parsed and not listed:
        lists.append(resolved_kept(parsed[0], parsed[1], config))
    if after is not None or len(lists) > 1:
        got = flowkept.answer(lists, mode, after)
    if after is not None:
        checkouts = known(work_dir, config, config_dir)  # as they are now, after the wait

    def hit(e):
        return not needle or needle in (e.get("full_name") or "").lower() or needle in e["path"].lower()

    local = [e for e in checkouts if hit(e)]
    listing = remote(needle or None, limit, config, known_now=got[0])
    base = clones_dir(config)

    def placed(r):
        here = local_path(r["owner"], r["name"], checkouts)
        return dict(r, local=here, clone_to=None if here else str(clone_target(r["owner"], r["name"], base)[0]))
    rows = [placed(r) for r in listing["repos"]]
    resolved, resolve_error = None, None
    if len(got) > 1:
        if got[1].data:
            resolved = dict(placed(got[1].data), branch=parsed[2])
            resolved.pop("at", None)
        elif got[1].error and not got[1].refreshing:
            e = got[1].error
            resolve_error = {"reason": getattr(e, "reason", "gh_failed"), "message": str(e)}
    return {"query": q, "clones_dir": str(base),
            "recent": [e for e in local if e["last_used"]][:5], "local": local[:limit], "remote": rows,
            "sso_required": listing["sso_required"], "error": listing["error"], "resolved": resolved,
            "resolve_error": resolve_error, "at": got[0].at, "refreshing": any(k.refreshing for k in got),
            "rev": max(k.rev for k in got)}
