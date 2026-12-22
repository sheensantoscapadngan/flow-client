"""Several repositories in one card (app/docs/design.md section 20): Acme's server and its CLI, say.

The engine already treats a change across repositories as one through linked worktrees (`flow link`): the reviews,
the walkthrough and the PR comments cover every repository. This module is what the service adds for the app:

- `entries(body)`: POST /api/cards' repositories, `repos: [{repo | github, base?}]` (one or more; the first is the
  card's own), or the older single `repo` / `github` and `base`.
- `Card`: the card's other repositories: each one's checkout here (or a clone to make first), one branch name free
  in all of them, one worktree per repository on it, and the `--link-json` that has the first planning turn link them.
- `repos(...)`: the card's repositories for its status, `[{name, repo, worktree, branch, base, primary, pr}]`, each
  with its own PR (lib/flowgithub.py pr_details, cached per repository in the task folder's .prs.json).
- `related_pr(...)`: a review card's "Add a related PR": another repository's PR checked out in a worktree of its own
  and linked to the review.
- `Group`: the card's stack group. Every repository with a stack gets a slot (lib/flowpreview.py does the work, one
  record per repository); start and stop act on the whole group, and the state has one entry per repository under
  `apps`. The wiring is STACK.md's "Several repositories": an app's stack.json `uses` (`[{"repo", "env", "to"}]`)
  gets the sibling slots as FLOW_STACK_USES when it starts, so its siblings start first; a repository without an app
  (a CLI, repo.json `"stack": {"use": "<repo>", "env": {...}}`) runs against that sibling's slot, its env filled from
  it and written beside the task for the agents.
"""
import json
import os
import queue
import re
import subprocess
import threading
import time
from pathlib import Path

import flowpreview

MAX_REPOS = 5
# The task folder's record of how its repositories were made (bases, at creation), and the linked ones' PR lookups.
REPOS_FILE = ".repos.json"
PRS_FILE = ".prs.json"
PR_MAX_AGE = 300
PR_URL = re.compile(r"^https://github\.com/([^/\s]+)/([^/\s]+)/pull/(\d+)/?(?:[?#].*)?$")
PR_SHORT = re.compile(r"^([A-Za-z0-9][A-Za-z0-9-]*)/([A-Za-z0-9._-]+)#(\d+)$")
ENV_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class MultiError(Exception):
    """A problem with a request, as an HTTP status and a reason the app can act on."""

    def __init__(self, code, message, reason=None):
        Exception.__init__(self, message)
        self.code = code
        self.reason = reason


def git(args, cwd, timeout=120, hooks=True):
    """`hooks=False`: no hook runs (someone else's PR being checked out; flowrepos.no_hooks)."""
    import flowrepos
    env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    if not hooks:
        env = flowrepos.no_hooks(env)
    try:
        # Within a status build, a question already asked of this folder is answered once (flowrepos.one_look).
        return flowrepos.looked_up(["git"] + list(args), cwd=str(cwd), capture_output=True, text=True,
                                   timeout=timeout, env=env, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(args, 1, "", str(e))


def github_of(path):
    """owner/name of a checkout's origin, or None."""
    import flowrepos
    found = flowrepos.origin_of(git(["config", "--get", "remote.origin.url"], path).stdout)
    return "%s/%s" % found if found else None


def no_base(main, base):
    """What a new change says of a base branch neither GitHub nor the checkout `main` has."""
    return "%s has no branch called %s, on GitHub or here; pick another base branch" % (
        github_of(str(main)) or os.path.basename(str(main)), base)


def short_name(path, github=None):
    """A repository's name in a card: its GitHub name, else its main checkout's folder, lower case (as `flow link`
    names a linked worktree)."""
    import flowrepos
    github = github or github_of(path)
    return (github.split("/")[1] if github else Path(flowrepos.main_checkout(path) or path).name).lower()


def read_json(path, default=None):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default
    return data if isinstance(data, type(default)) or default is None else default


def write_json(path, data):
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data) + "\n")
    os.replace(str(tmp), str(path))


# ---------------------------------------------------------------------------------------------------- new cards

def entries(body, branch_ok=None):
    """The card's repositories as [{repo, github, base}], the card's own first; exactly one of repo (a checkout's
    path) and github (owner/name or a URL) is set. `repos` takes one or more entries, each a dict or a plain string;
    without it, the single `repo` / `github` and `base` of older apps. `base` beside `repos` is the first entry's
    when it names none. Raises MultiError (400, bad_repo or bad_branch)."""
    body = body or {}
    raw = body.get("repos")
    if raw is None:
        return [{"repo": body.get("repo"), "github": body.get("github"), "base": body.get("base")}]
    if not isinstance(raw, list) or not raw:
        raise MultiError(400, "repos lists one or more repositories", "bad_repo")
    if len(raw) > MAX_REPOS:
        raise MultiError(400, "a card spans at most %d repositories" % MAX_REPOS, "bad_repo")
    out, seen = [], set()
    for i, item in enumerate(raw):
        if isinstance(item, str):
            item = {"repo": item} if os.path.isabs(item) else {"github": item}
        if not isinstance(item, dict):
            raise MultiError(400, "each repository is {repo} (a checkout's path) or {github} (owner/name or URL)",
                             "bad_repo")
        repo, github, base = item.get("repo"), item.get("github"), item.get("base")
        if (repo is None) == (github is None) or not isinstance(repo if repo is not None else github, str):
            raise MultiError(400, "each repository is {repo} (a checkout's path) or {github} (owner/name or URL)",
                             "bad_repo")
        if base is None and i == 0:
            base = body.get("base")
        if base is not None and (not isinstance(base, str) or (branch_ok and not branch_ok(base))):
            raise MultiError(400, "%r is not a base branch name flow accepts" % (base,), "bad_branch")
        key = (repo or github).strip().lower().rstrip("/")
        if key in seen:
            raise MultiError(400, "%s is listed twice" % (repo or github), "bad_repo")
        seen.add(key)
        out.append({"repo": repo, "github": github, "base": base})
    return out


class Card:
    """A new card's other repositories (every entry after the first). `api` is lib/flowapi.py's Api: its
    main_checkout, card_base, clone_into, free_branch and git do the work, as they do for the card's own."""

    def __init__(self, api, others, primary_github=None):
        import flowrepos
        self.api = api
        self.items = []
        checkouts = None
        for entry in others:
            if entry["repo"] is not None:
                main = self.api.main_checkout(entry["repo"])  # raises the API's 400
                self.items.append({"main": Path(main), "clone": None, "base": entry["base"],
                                   "github": github_of(main)})
                continue
            found = flowrepos.parse(entry["github"])
            if not found:
                raise MultiError(400, "%r is not a GitHub owner/name or URL" % entry["github"], "bad_repo")
            full = "%s/%s" % found[:2]
            if checkouts is None:
                checkouts = flowrepos.known(api.work, api.settings(), api.config_dir)
            here = flowrepos.local_path(found[0], found[1], checkouts)
            self.items.append({"main": Path(here) if here else None, "clone": None if here else full,
                               "base": entry["base"] or found[2], "github": full})
        names = [primary_github.lower()] if primary_github else []
        for item in self.items:
            g = (item["github"] or "").lower()
            if g and g in names:
                raise MultiError(400, "%s is listed twice" % item["github"], "bad_repo")
            names.append(g)

    def __bool__(self):
        return bool(self.items)

    def taken(self, branch):
        """Whether `branch` (or its worktree folder) exists in any of these repositories already here."""
        for item in self.items:
            main = item["main"]
            if main and (self.api.git(["rev-parse", "--verify", "--quiet", "refs/heads/%s" % branch], main)
                         .returncode == 0 or self.folder(main, branch).exists()):
                return True
        return False

    @staticmethod
    def folder(main, branch):
        return Path(main).parent / ("%s-worktrees" % Path(main).name) / branch.replace("/", "-")

    def branch(self, primary, branch, slug):
        """The card's branch: the one asked for (409 branch_exists when any repository has it), else the first of
        slug, slug-2, ... free in the card's own repository (`primary`, None until it is cloned) and in all of these.
        None when the card has no other repositories, so the card's own rules apply unchanged."""
        if not self.items:
            return branch
        if branch:
            if self.taken(branch):
                raise MultiError(409, "branch %s already exists in one of the repositories" % branch,
                                 "branch_exists")
            return branch
        name, n = slug, 2
        while (primary and self.api.free_branch(Path(primary), name) != name) or self.taken(name):
            name, n = "%s-%d" % (slug, n), n + 1
        return name

    def make(self, branch, put):
        """Clones what is not here yet, then one worktree per repository on `branch` from its base. Returns
        [{name, repo, worktree, base, cloned, main}], or None after putting an exit line (and removing any worktree it
        made) when one cannot be made."""
        import flowrepos
        made = []

        def fail(error, reason=None):
            self.undo(made)
            put({"type": "flow", "event": "exit", "code": 1, "error": error, "reason": reason})

        for item in self.items:
            if item["clone"]:
                try:
                    item["main"] = Path(self.api.clone_into(item["clone"], lambda e: put(dict(e, repo=item["clone"]))))
                except flowrepos.RepoError as e:
                    return fail(str(e), e.reason)
            main = item["main"]
            start = self.api.card_base(main, item["base"])
            if not start:
                return fail(no_base(main, item["base"]), "no_base")
            where = self.folder(main, branch)
            if where.exists() or self.api.git(["rev-parse", "--verify", "--quiet", "refs/heads/%s" % branch],
                                             main).returncode == 0:
                return fail("branch %s already exists in %s" % (branch, main), "branch_exists")
            r = self.api.git(["worktree", "add", "--quiet", "-b", branch, str(where), start], main)
            if r.returncode != 0:
                return fail("git worktree add failed in %s: %s" % (main, (r.stderr or r.stdout).strip()[-400:]))
            made.append({"name": short_name(str(main), item["github"]), "repo": item["github"], "worktree": str(where),
                         "base": start, "cloned": bool(item["clone"]), "main": str(main), "branch": branch})
        return made

    def undo(self, made):
        for m in made:
            self.api.git(["worktree", "remove", "--force", m["worktree"]], m["main"])
            self.api.git(["branch", "-D", m["branch"]], m["main"])

    @staticmethod
    def args(made):
        """What the first planning turn adds to link the worktrees before it starts (`flow plan --link-json`)."""
        if not made:
            return []
        return ["--link-json", json.dumps([{"worktree": m["worktree"], "base": m["base"]} for m in made])]

    @staticmethod
    def created(main, worktree, base, cloned, made, github=None):
        """card_created's `repos`: the card's own repository first."""
        own = {"name": short_name(str(main), github), "repo": github or github_of(str(main)), "worktree": str(worktree),
               "base": base, "cloned": bool(cloned), "primary": True}
        return [own] + [dict({k: m[k] for k in ("name", "repo", "worktree", "base", "cloned")}, primary=False)
                        for m in made]

    @staticmethod
    def remember(task_dir, repos):
        """Keeps each repository's base as the card was made, for status (a PR says its own base later)."""
        if task_dir and Path(task_dir).is_dir():
            write_json(Path(task_dir) / REPOS_FILE, {"repos": [{"worktree": r["worktree"], "base": r["base"]}
                                                                for r in repos]})


# ---------------------------------------------------------------------------------------------------- status

def pr_view(link_pr, cached):
    """A linked repository's PR in the shape of status's `pr` ({url, number, title, state, source, checked, head_sha,
    details, error}), from what `flow link` recorded and the cached lookup."""
    details = (cached or {}).get("details") if isinstance((cached or {}).get("details"), dict) else None
    out = {"url": None, "number": None, "title": None, "state": None, "source": None}
    if link_pr and link_pr.get("url"):
        out.update(url=link_pr["url"], number=link_pr.get("number"), source="flow")
    if details and (not out["url"] or details.get("url") == out["url"]):
        out.update(url=details.get("url"), number=details.get("number"), title=details.get("title"),
                   state=details.get("state"), source=out["source"] or "github")
    out["checked"] = (cached or {}).get("at")
    out["head_sha"] = (details or {}).get("head_sha")
    out["details"] = details if details and details.get("url") == out["url"] else None
    error = (cached or {}).get("error")
    out["error"] = error if isinstance(error, dict) else None
    return out


def lookup_prs(task_dir, links, force=False, max_age=PR_MAX_AGE, details=None):
    """Each linked repository's PR as GitHub has it now, cached in the task folder's .prs.json by name for `max_age`
    seconds ("no PR" and a failed lookup included; a failed lookup keeps the PR last seen). `details` replaces
    lib/flowgithub.py pr_details in tests. Returns {name: cache entry}."""
    import flowgithub
    details = details or flowgithub.pr_details
    path = Path(task_dir) / PRS_FILE
    cache = read_json(path, {})
    out, changed = {}, False
    for link in links:
        name, wt = link.get("name"), link.get("worktree")
        if not name or not wt:
            continue
        target = (link.get("pr") or {}).get("url") or link.get("branch")
        hit = cache.get(name)
        if hit and not force and hit.get("target") == target and time.time() - hit.get("at", 0) < max_age:
            out[name] = hit
            continue
        if not Path(wt).is_dir():
            out[name] = hit
            continue
        value = {"at": time.time(), "target": target, "details": None, "error": None}
        try:
            value["details"] = details(wt, target)
        except flowgithub.GitHubError as e:
            value["error"] = e.describe()
            if e.reason != "no_pr" and hit and hit.get("target") == target:
                value["details"] = hit.get("details")
        except (OSError, ValueError) as e:
            value["error"] = {"reason": "gh_failed", "message": str(e)}
        cache[name] = out[name] = value
        changed = True
    if changed:
        try:
            write_json(path, cache)
        except OSError:
            pass
    return out


def repos(task_dir, state, pr=None, lookup=True, force=False, details=None):
    """The card's repositories for its status, its own first: [{name, repo, worktree, branch, base, primary, pr}].
    `pr` is status's own `pr` (the card's repository); each linked repository's comes from `lookup_prs` (or the cache
    alone without `lookup`)."""
    state = state or {}
    wt = state.get("worktree") or ""
    made = {r.get("worktree"): r.get("base") for r in (read_json(Path(task_dir) / REPOS_FILE, {}) or {}).get("repos")
            or [] if isinstance(r, dict)}
    github = github_of(wt) if wt and Path(wt).is_dir() else None
    own_pr = pr if isinstance(pr, dict) else None
    base = ((own_pr or {}).get("details") or {}).get("base") or (own_pr or {}).get("base") or made.get(wt)
    out = [{"name": short_name(wt, github) if wt and Path(wt).is_dir() else Path(wt or "repo").name.lower(),
            "repo": github, "worktree": wt, "branch": state.get("branch"), "base": base, "primary": True,
            "pr": own_pr}]
    links = [l for l in state.get("linked") or [] if isinstance(l, dict)]
    if not links:
        return out
    if lookup:
        cached = lookup_prs(task_dir, links, force=force, details=details)
    else:
        cached = read_json(Path(task_dir) / PRS_FILE, {})
    for link in links:
        view = pr_view(link.get("pr"), cached.get(link.get("name")))
        base_ref = link.get("base_ref")
        base = ((view.get("details") or {}).get("base") or made.get(link.get("worktree"))
                or (re.sub(r"^origin/", "", base_ref) if base_ref else None))
        out.append({"name": link.get("name"), "repo": link.get("repo"), "worktree": link.get("worktree"),
                    "branch": link.get("branch"), "base": base, "primary": False, "pr": view})
    return out


def board(items, board_pr=None):
    """The repositories as a board tile needs them: no PR descriptions, comments or checks' items."""
    out = []
    for r in items or []:
        pr = r.get("pr")
        out.append(dict(r, pr=board_pr(pr) if board_pr and pr else pr))
    return out


def record_repos(task_dir, state):
    """The card's repositories as its record keeps them, its own first: [{name, repo}]; [] for a card in one."""
    rows = repos(task_dir, state, lookup=False)
    return [{"name": r["name"], "repo": r["repo"]} for r in rows] if len(rows) > 1 else []


def record_stores(state, store_of):
    """The record stores a card across repositories is kept in besides its own repository's (design.md section 20:
    the record is written to each repository's Record): one per linked worktree, by `store_of(worktree)`."""
    out = []
    for link in (state or {}).get("linked") or []:
        wt = link.get("worktree") if isinstance(link, dict) else None
        if wt and Path(wt).is_dir():
            store = Path(store_of(wt))
            if store not in out:
                out.append(store)
    return out


# The cross-repository review's seam ledger (skills/review-cross-repo): one line per place the repositories meet.
SEAM_REF = re.compile(r"(?:[\w.-]+:)?[\w.@/\[\]$-]*[\w\]$]:\d+(?:-\d+)?")
SEAM_MISMATCH = re.compile(r"\bMismatch\b[:\s]*(XR-\d+)?", re.I)
SEAM_OK = re.compile(r"\bOK\b")
SEAM_TRIM = " \t-*|:;,.\u2013\u2014\u2194<>=/`"


def seams(task_dir):
    """The contracts between the card's repositories, from the cross-repository review's `## Seam ledger`
    (review-cross-repo.md): [{sides: [ref, ref], what, ok, finding, title}], a side being `file:line` or
    `<name>:file:line` in a linked repository, and a mismatch naming its finding (XR-n) and that finding's title. []
    when the review has not run."""
    try:
        text = (Path(task_dir) / "review-cross-repo.md").read_text(errors="replace")
    except OSError:
        return []
    m = re.search(r"^#{2,3}\s*Seam ledger\s*$(.*?)(?=^#{1,3}\s|\Z)", text, re.M | re.S)
    if not m:
        return []
    titles = {}
    for block in re.findall(r"```json\s*\n(.*?)\n```", text, re.S):
        try:
            data = json.loads(block)
        except ValueError:
            continue
        for f in (data.get("findings") or []) if isinstance(data, dict) else []:
            if isinstance(f, dict) and f.get("id"):
                titles[str(f["id"])] = f.get("title")
    out = []
    for line in m.group(1).splitlines():
        line = line.strip()
        if not line or re.fullmatch(r"[|\s:-]+", line):
            continue
        sides = [r for r in SEAM_REF.findall(line) if re.search(r"[/.]", r.rsplit(":", 1)[0])][:2]
        bad = SEAM_MISMATCH.search(line)
        if not sides or not (bad or SEAM_OK.search(line)):
            continue
        rest = SEAM_MISMATCH.sub("\0", SEAM_OK.sub("\0", line))
        for r in sides:
            rest = rest.replace(r, "\0")
        bits = [re.sub(r"\*\*|`", "", b).strip(SEAM_TRIM) for b in rest.split("\0")]
        bits = [re.sub(r"^(?:and|vs\.?|against|to)\s+", "", b, flags=re.I).strip(SEAM_TRIM) for b in bits]
        what = max(bits, key=len) if bits else ""
        finding = bad.group(1).upper() if bad and bad.group(1) else None
        out.append({"sides": sides, "what": what, "ok": not bad, "finding": finding,
                    "title": titles.get(finding) if finding else None})
    return out


def checked_seams(found, standing):
    """The seams as the card shows them: each disagreement through its finding (XR-n) as the status says it stands
    (bin/flow seam_findings_view: {checked, findings: {id: {verified, decided}}}). One whose finding the check against
    the code disproved or set aside is left out (that finding is missing once `checked`); one the person decided says
    so (`decided`: their choice); each carries `verified` (confirmed, or unchecked: the review's own word, as every
    agreement is). Without `standing` (no status, an older engine), every seam is unchecked."""
    known = (standing or {}).get("findings") if isinstance(standing, dict) else None
    known = known if isinstance(known, dict) else None
    out = []
    for s in found:
        f = known.get(s["finding"]) if known is not None and not s["ok"] and s.get("finding") else None
        if f is None and known is not None and not s["ok"] and s.get("finding") and standing.get("checked"):
            continue
        f = f if isinstance(f, dict) else {}
        seam = dict(s, verified=f.get("verified") if f.get("verified") in ("confirmed", "observed") else "unchecked")
        if f.get("decided"):
            seam["decided"] = f["decided"]
        out.append(seam)
    return out


# ---------------------------------------------------------------------------------------------------- related PRs

def parse_pr(text):
    """(owner, name, number) for a PR's URL or owner/name#N, else None."""
    text = (text or "").strip() if isinstance(text, str) else ""
    m = PR_URL.match(text) or PR_SHORT.match(text)
    return (m.group(1), m.group(2), int(m.group(3))) if m else None


def worktree_on(main, branch):
    """A worktree of the repository at `main` that has `branch` checked out, or None."""
    out = git(["worktree", "list", "--porcelain"], main).stdout
    path = None
    for line in out.splitlines():
        if line.startswith("worktree "):
            path = line[len("worktree "):]
        elif line == "branch refs/heads/%s" % branch and path:
            return path
    return None


def related_check(api, name, body):
    """What related_pr refuses before it starts (MultiError): a card that is not a review, a PR that is not one, one
    in the review's own repository or in one it already covers. Returns (task_dir, owner, name, number, owner/name)."""
    d = api.task_dir(name)
    state = api.task_state(d)
    if (state.get("kind") or "build") != "review":
        raise MultiError(400, "related PRs are for review cards", "not_review")
    found = parse_pr((body or {}).get("pr"))
    if not found:
        raise MultiError(400, "pr is a PR's GitHub URL or owner/name#number", "bad_pr")
    owner, repo, number = found
    full = "%s/%s" % (owner, repo)
    own = github_of(state.get("worktree") or "") if Path(state.get("worktree") or "").is_dir() else None
    if own and own.lower() == full.lower():
        raise MultiError(400, "that PR is in the repository this review is of; add a PR from another repository",
                         "same_repo")
    if any((l.get("repo") or "").lower() == full.lower() for l in state.get("linked") or []):
        raise MultiError(409, "this review already covers a PR in %s" % full, "already_linked")
    return d, owner, repo, number, full


def checkout_pr(api, owner, repo, number, put):
    """Another repository's PR in a worktree of its own: the repository found here or cloned (clone lines carry
    `repo`), then the PR checked out (an existing worktree on its head branch is reused). Returns the worktree; raises
    MultiError (reason no_pr, gh_failed, a clone's reason) when it cannot."""
    import flowrepos
    full = "%s/%s" % (owner, repo)
    checkouts = flowrepos.known(api.work, api.settings(), api.config_dir)
    main = flowrepos.local_path(owner, repo, checkouts)
    if not main:
        try:
            main = api.clone_into(full, lambda e: put(dict(e, repo=full)))
        except flowrepos.RepoError as e:
            raise MultiError(400, str(e), e.reason)
    main = Path(main)
    try:
        r = flowrepos.gh(["pr", "view", str(number), "-R", full, "--json", "number,url,headRefName,baseRefName,title"])
    except flowrepos.RepoError as e:
        raise MultiError(400, str(e), e.reason)
    if r.returncode != 0:
        raise MultiError(404, "GitHub has no PR %s#%d (%s)" % (full, number, flowrepos.gh_problem(r)), "no_pr")
    try:
        pr = json.loads(r.stdout)
    except ValueError:
        raise MultiError(502, "gh gave something that is not JSON", "gh_failed")
    head = pr.get("headRefName") or "pr-%d" % number
    put({"type": "flow", "event": "step", "step": "checkout", "repo": full})
    where = worktree_on(main, head)
    if where:
        return Path(where)
    where = main.parent / ("%s-worktrees" % main.name) / ("review-%d" % number)
    if not where.exists():
        r = git(["worktree", "add", "--quiet", "--detach", str(where), api.base_ref(main)], main)
        if r.returncode != 0:
            raise MultiError(500, "git worktree add failed: %s" % (r.stderr or r.stdout).strip()[-400:])
    co = flowrepos.gh(["pr", "checkout", str(number)], cwd=str(where), timeout=300, hooks=False)
    if co.returncode != 0:
        # gh pr checkout refuses a branch another worktree holds; GitHub keeps the head under pull/<n>/head.
        if git(["fetch", "--quiet", "origin", "pull/%d/head" % number], where, timeout=300).returncode != 0 or \
                git(["switch", "-q", "-C", head, "FETCH_HEAD"], where, hooks=False).returncode != 0:
            raise MultiError(500, "could not check out %s#%d: %s" % (full, number, flowrepos.gh_problem(co)))
    return where


def related_pr(api, name, body, put):
    """"Add a related PR" on a review card (POST /api/tasks/<id>/related {pr}): the PR checked out beside the review's
    (checkout_pr) and that worktree linked to the review with `flow link`. Puts clone progress, then `related {repo}`
    (the new entry of status's `repos`), then `exit`."""
    d, owner, repo, number, full = related_check(api, name, body)
    review_wt = api.worktree(d)

    def exit_(code, error=None, reason=None, **more):
        put(dict({"type": "flow", "event": "exit", "code": code, "error": error, "reason": reason}, **more))

    try:
        where = checkout_pr(api, owner, repo, number, put)
    except MultiError as e:
        return exit_(1, str(e), e.reason)
    r = api.flow(["link", str(where)], review_wt, name)
    if r.returncode != 0:
        return exit_(1, (r.stderr or r.stdout).strip().replace("flow: ", "", 1)[-400:] or "flow link failed")
    state = api.task_state(d)
    link = next((l for l in state.get("linked") or [] if Path(l.get("worktree") or "").resolve()
                 == Path(where).resolve()), None)
    entry = next((x for x in repos(d, state) if link and x["name"] == link["name"]), None)
    put({"type": "flow", "event": "related", "repo": entry})
    exit_(0, worktree=str(where))


def review_related(value, own):
    """New review's `related` (PR links or owner/name#number, at most MAX_REPOS - 1), as [(owner, name, number)];
    `own` are the GitHub names of the review's repository. Raises MultiError 400 (bad_pr, same_repo)."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MAX_REPOS - 1:
        raise MultiError(400, "related lists at most %d PRs from other repositories" % (MAX_REPOS - 1), "bad_pr")
    out, seen = [], {o.lower() for o in own}
    for item in value:
        found = parse_pr(item)
        if not found:
            raise MultiError(400, "each related PR is a PR's GitHub URL or owner/name#number", "bad_pr")
        full = "%s/%s" % found[:2]
        if full.lower() in seen:
            raise MultiError(400, "%s is this review's repository, or listed twice; a related PR is from another "
                             "repository" % full, "same_repo")
        seen.add(full.lower())
        out.append(found)
    return out


def prepare_related(api, related, log):
    """Checks out each related PR before `flow review` starts (its `--with` links them before the first reading).
    Progress and any failure go to `log` as NDJSON; a PR that cannot be checked out is left out, and the review card
    offers Add a related PR again. Returns the worktrees."""
    out = []
    with open(str(log), "a") as f:
        put = lambda line: (f.write(json.dumps(line) + "\n"), f.flush())
        for owner, repo, number in related:
            try:
                out.append(str(checkout_pr(api, owner, repo, number, put)))
            except MultiError as e:
                put({"type": "flow", "event": "related_failed", "pr": "%s/%s#%d" % (owner, repo, number),
                     "error": str(e), "reason": e.reason})
    return out


def test_lines(apps):
    """The test pass's lines for a card across repositories (Group.state's `apps`): each repository's app and where it
    answers, and for one that runs against a sibling (a CLI), the env file that points it there. Nothing for one."""
    # A repository's other web apps (web_tabs) are pages of its own app, not repositories.
    apps = [a for a in apps or [] if not a.get("of")]
    if len(apps) < 2:
        return []
    words = {"starting": "still starting", "failed": "failed to start", "stopped": "stopped", "busy": "waiting for a slot"}
    out = ["- This card spans several repositories. Test where they meet through each one's running app:"]
    for a in apps:
        who = "%s%s, %s" % (a.get("repo"), " (this card's own)" if a.get("primary") else "", a.get("worktree"))
        uses = ", ".join(a.get("uses") or [])
        if a.get("role") == "app" and a.get("state") == "running" and a.get("url"):
            out.append("  - %s: its app at %s, API %s%s" % (who, a["url"], a.get("api") or a["url"],
                                                            "; it calls %s's" % uses if uses else ""))
        elif a.get("role") == "app":
            out.append("  - %s: its app is %s. Start app on the card starts the whole group; until then, test what "
                       "you can without it and say in the report which scenarios it held up."
                       % (who, words.get(a.get("state"), "not running")))
        elif a.get("role") == "uses" and a.get("env_file"):
            out.append("  - %s: no app of its own; it runs against %s's slot. Load %s before running it (`set -a; . "
                       "<file>; set +a`), so it calls that slot and not anything else." % (who, uses, a["env_file"]))
        elif a.get("role") == "uses":
            out.append("  - %s: no app of its own; it runs against %s's slot, which is not running, so its env file "
                       "is not written yet." % (who, uses))
        else:
            out.append("  - %s: flow cannot run it yet (it has no stack); test it only through the others." % who)
    out.append("  In test-report.md, give each scenario `apps`: the repositories it exercised, by these names (%s), so "
               "the evidence says which app each one ran against." % ", ".join(str(a.get("repo")) for a in apps))
    return out


# ---------------------------------------------------------------------------------------------------- stack groups

def repo_config(config_dir, worktree):
    """(folder, repo.json) of the private folder's settings for the repository at `worktree`, matched as bin/flow's
    repo_settings matches: by "remote" (owner/name, any case), else by folder name. (None, {}) without one."""
    if not config_dir:
        return None, {}
    import flowrepos
    slug = github_of(worktree)
    name = slug.split("/")[1] if slug else Path(flowrepos.main_checkout(worktree) or worktree).name
    for f in sorted(Path(config_dir).glob("repos/*/repo.json")):
        data = read_json(f, {}) or {}
        remote = data.get("remote")
        if (isinstance(remote, str) and slug and remote.lower() == slug.lower()) or \
                (not remote and f.parent.name.lower() == name.lower()):
            return f.parent, data
    return None, {}


def wiring(value, env=None):
    """STACK.md's `uses` as [{repo, env}]: a list of {"repo", "env", "to"}, one such entry, or a repository's name
    alone (with `env` beside it, as repo.json's `"stack": {"use", "env"}` has it)."""
    items = value if isinstance(value, list) else [value] if value else []
    out = []
    for item in items:
        if isinstance(item, str) and item.strip():
            item = {"repo": item.strip(), "env": env or {}}
        if not isinstance(item, dict) or not isinstance(item.get("repo"), str) or not item["repo"].strip():
            continue
        values = item.get("env") if isinstance(item.get("env"), dict) else {}
        out.append({"repo": item["repo"].strip(), "env": {str(k): str(v) for k, v in values.items()
                                                          if ENV_KEY.match(str(k)) and isinstance(v, (str, int))}})
    return out


def role(config_dir, worktree):
    """(role, uses, config name) for a repository in a group: "app" when it has a stack of its own (`uses` from its
    stack.json), "uses" when it runs against a sibling's slot (repo.json's "stack": {"use", "env"}), else "none"."""
    folder, data = repo_config(config_dir, worktree)
    stack = data.get("stack") if isinstance(data.get("stack"), dict) else {}
    if folder and (folder / "stack" / "stack.json").is_file():
        own = read_json(folder / "stack" / "stack.json", {}) or {}
        return "app", wiring(own.get("uses")), folder.name
    uses = wiring(stack.get("use"), stack.get("env"))[:1]
    return ("uses" if uses else "none"), uses, folder.name if folder else None


def slot_values(slot):
    """What STACK.md's env templates and FLOW_STACK_USES give of a running slot: url, api, web_port, slot."""
    url, api = slot.get("url") or "", slot.get("api") or slot.get("url") or ""
    port = re.search(r":(\d+)(?:/|$)", url)
    return {"url": url, "api": api, "web_port": port.group(1) if port else "", "slot": str(slot.get("slot") or "")}


def fill(template, slot):
    """An env value with {url}, {api}, {web_port}, {slot} and {api_docker} filled from a sibling's slot; None while it
    does not run."""
    if not slot or slot.get("state") != "running":
        return None
    values = dict(slot_values(slot))
    values["api_docker"] = re.sub(r"//(localhost|127\.0\.0\.1)\b", "//host.docker.internal", values["api"])
    return re.sub(r"\{(url|api|web_port|slot|api_docker)\}", lambda m: values[m.group(1)], template)


class RepoPreview(flowpreview.Preview):
    """lib/flowpreview.py's slot for one repository of a group: its worktree fixed, its own record in the task folder
    (the card's own repository keeps flowpreview's, so a one-repository card is unchanged), its `slot` events naming
    it, and `extra` added to the environment of the `flow stack` commands it runs (FLOW_STACK_USES)."""

    def __init__(self, base, name, worktree, primary):
        flowpreview.Preview.__init__(self, base.flow_cmd, base.work, health_wait=base.health_wait,
                                     env=lambda: dict(base.env(), **self.extra))
        self._lock, self._lists = base._lock, base._lists
        self.name, self.wt, self.primary, self.extra = name, str(worktree), primary, {}

    def worktree(self, task_dir, state=None):
        if not Path(self.wt).is_dir():
            raise flowpreview.PreviewError(409, "the worktree of %s no longer exists" % self.name, "no_worktree")
        return self.wt, self.listing(self.wt)

    def record_path(self, task_dir):
        return Path(task_dir) / (flowpreview.RECORD if self.primary else ".app-slot@%s.json" % self.name)

    def record(self, task_dir):
        return read_json(self.record_path(task_dir), {}) or {}

    def save_record(self, task_dir, rec):
        write_json(self.record_path(task_dir), rec)

    def seen(self, task_dir, out, emit_changes):
        if not emit_changes or self.primary:
            return flowpreview.Preview.seen(self, task_dir, out, emit_changes)
        sig = [out["state"], out["url"], out["error"], out["step"], out["changed"]]
        with self._lock:
            rec = self.record(task_dir)
            if rec.get("seen") == sig:
                return out
            rec["seen"] = sig
            try:
                self.save_record(task_dir, rec)
            except OSError:
                return out
        flowpreview.emit(task_dir, "slot", repo=self.name, state=out["state"], step=out["step"], error=out["error"],
                         changed=out["changed"])
        return out


def web_tabs(entry, slot, single):
    """A repository's app as the browser pane's tabs: one, or with the profile's several web apps (flow stack's
    `web_apps`) one per web app. The main web app stays the repository's own entry (named after the app on a card of
    one repository); each other one is `<repo>/<app>`, with its own URL, `label` and `of` (the repository)."""
    apps = (slot or {}).get("web_apps") or []
    if entry.get("role") != "app" or len(apps) < 2:
        return [entry]
    main = dict(entry, label=apps[0]["name"]) if single else dict(entry)
    return [main] + [dict(entry, repo="%s/%s" % (entry["repo"], a["name"]), label=a["name"], of=entry["repo"],
                          primary=False, uses=[], env={}, url=a["url"] if entry.get("url") else None, home=None,
                          api=entry.get("api")) for a in apps[1:]]


def group_pages(slots):
    """The pages of a card's repositories, for the pane's tabs: each running slot's `pages` (flowpreview's state) with
    its `repo`, and an id unique across the card (`<repo>/<id>`). `slots` is [(repo, slot state)] in the card's order.
    A page two repositories share (the machine's one mail catcher) shows once, under the first."""
    found, seen = [], set()
    for repo, slot in slots:
        for page in (slot or {}).get("pages") or []:
            if not isinstance(page, dict) or not page.get("id") or page.get("url") in seen:
                continue
            seen.add(page.get("url"))
            found.append(dict(page, id="%s/%s" % (repo, page["id"]), repo=repo))
    return found


class Group:
    """A task's stack group: GET and POST /api/tasks/<id>/app. The state is flowpreview's for the card (its own
    repository's slot, or the group's when it spans several), plus `apps`: one entry per repository, {repo, primary,
    role: app|uses|none, uses: [names], env, env_file, state, url, api, error, step, slot, stack, ...}. Start, stop and
    restart act on every repository with a stack, siblings that others use first; `{"repo": name}` acts on one.
    `pages`: the running repositories' pages beyond their apps, each with its `repo` (group_pages)."""

    def __init__(self, preview, config_dir=None):
        self.preview = preview
        self.config_dir = Path(config_dir) if config_dir else None

    def members(self, task_dir):
        state = self.preview.task(task_dir)
        items = [(None, state.get("worktree"))] + [(l.get("name"), l.get("worktree")) for l in state.get("linked") or []
                                                   if isinstance(l, dict)]
        out = []
        for i, (name, wt) in enumerate(items):
            if not wt:
                continue
            if name is None:
                name = short_name(wt) if Path(wt).is_dir() else Path(wt).name.lower()
            kind, uses, config = role(self.config_dir, wt) if self.config_dir and Path(wt).is_dir() else (None, [], None)
            out.append({"name": name, "worktree": wt, "primary": i == 0, "role": kind, "uses": uses, "config": config,
                        "slot": RepoPreview(self.preview, name, wt, i == 0)})
        if not self.config_dir:
            # Without the private folder, a repository runs when flow stack lists a stack for it, as flowpreview reads.
            for m in out:
                listing = self.preview.listing(m["worktree"]) if Path(m["worktree"]).is_dir() else {"no_setup": True}
                m["role"] = "none" if listing.get("no_setup") else "app"
        return out

    @staticmethod
    def sibling(members, use):
        """The member a `uses` entry names: by its folder under repos/, else by its name in the card."""
        want = (use or {}).get("repo", "").lower()
        return next((m for m in members if want and want in ((m["config"] or "").lower(), m["name"].lower())), None)

    def single(self, members):
        """Whether the task is one repository as flowpreview has always run it."""
        if len(members) <= 1:
            return True
        return not any(m["role"] in ("app", "uses") for m in members[1:]) and not members[0]["uses"]

    def listed(self, task_dir):
        """Whether every repository of the card was listed already (flowpreview listed): state() then never waits."""
        return self.preview.listed(task_dir)

    def state(self, task_dir, emit_changes=True):
        task_dir = Path(task_dir)
        try:
            members = self.members(task_dir)
        except flowpreview.PreviewError:
            members = []
        if not members or self.single(members):
            out = self.preview.state(task_dir, emit_changes)
            out["apps"] = [t for m in members[:1] for t in web_tabs(self.entry(task_dir, m, dict(out), members), out,
                                                                    True)]
            return out
        slots = {m["name"]: m["slot"].state(task_dir, emit_changes) for m in members if m["role"] == "app"}
        apps = [self.entry(task_dir, m, slots.get(m["name"]), members, slots) for m in members]
        out = self.summary(task_dir, [a for a in apps if a["role"] == "app"])
        out["apps"] = [t for a in apps for t in web_tabs(a, slots.get(a["repo"]), False)]
        pages = group_pages([(m["name"], slots.get(m["name"])) for m in members if m["role"] == "app"])
        if pages:
            out["pages"] = pages
        return out

    def env_of(self, m, members, slots):
        """The env a member's `uses` gives it, filled from its siblings' slots (None where a sibling does not run)."""
        env = {}
        for use in m["uses"]:
            sib = self.sibling(members, use)
            env.update({k: fill(v, (slots or {}).get(sib["name"]) if sib else None) for k, v in use["env"].items()})
        return env

    def entry(self, task_dir, m, slot, members, slots=None):
        names = [(self.sibling(members, u) or {}).get("name") or u["repo"] for u in m["uses"]]
        base = {"repo": m["name"], "worktree": m["worktree"], "primary": m["primary"], "role": m["role"] or "app",
                "uses": names, "env": self.env_of(m, members, slots), "env_file": None}
        if m["role"] == "uses":
            sib = self.sibling(members, m["uses"][0])
            sib_slot = (slots or {}).get(sib["name"]) if sib else None
            env_file = Path(task_dir) / ("app-env-%s.env" % m["name"])
            base.update({"state": (sib_slot or {}).get("state", "none") if sib else "no_setup", "url": None,
                         "api": None, "step": None, "slot": None, "stack": None,
                         "env_file": str(env_file) if env_file.is_file() else None,
                         "error": None if sib else "%s runs against %s, which this card does not include"
                         % (m["name"], m["uses"][0]["repo"])})
            return base
        if m["role"] == "none":
            base.update({"state": "no_setup", "url": None, "api": None, "error": None, "step": None, "slot": None,
                         "stack": None})
            return base
        base.update({k: (slot or {}).get(k) for k in ("state", "url", "home", "api", "error", "step", "slot", "stack",
                                                     "log", "holders", "reloads", "changed")})
        return base

    def summary(self, task_dir, apps):
        """The group as one state for the pane: starting while any starts, failed when any failed, running when all
        run (showing the card's own app, else the first), and so on. Errors name their repository."""
        out = {"state": "no_setup", "url": None, "api": None, "error": None, "log": self.preview.record(task_dir).get("log"),
               "holders": [], "step": None, "slot": None, "stack": None, "reloads": True, "changed": False}
        if not apps:
            return out
        primary = next((a for a in apps if a["primary"]), apps[0])
        states = [a["state"] for a in apps]
        if all(s == "running" for s in states):
            out.update(state="running", url=primary.get("url"), home=primary.get("home"), api=primary.get("api"),
                       slot=primary.get("slot"), stack=primary.get("stack"), reloads=primary.get("reloads", True) is not False,
                       changed=any(a.get("changed") for a in apps))
            return out
        pick = next((a for want in ("starting", "failed", "busy", "no_setup") for a in apps if a["state"] == want), None) \
            or next((a for a in apps if a["state"] != "running"), primary)
        out.update({k: pick.get(k) for k in ("step", "holders", "stack", "log") if pick.get(k) is not None})
        out["state"] = pick["state"] or "none"
        if out["state"] == "failed":
            out["error"] = "%s: %s" % (pick["repo"], pick.get("error") or "it stopped")
        return out

    # ------------------------------------------------------------------------------------------------ actions

    def route(self, method, rest, task_dir, body):
        """(status, object or line iterator) for /api/tasks/<id>/app[/log], as flowpreview's route."""
        if method == "GET" and not rest:
            return 200, self.state(task_dir)
        if method == "GET" and rest == ["log"]:
            return 200, self.log_text(task_dir)
        if method == "POST" and not rest:
            return 200, self.act(task_dir, (body or {}).get("action"), body or {})
        raise flowpreview.PreviewError(404, "no such endpoint")

    def log_text(self, task_dir):
        """The output of the last start: the repository that failed, else the card's own."""
        members = self.members(task_dir)
        apps = [m for m in members if m["role"] == "app"] if not self.single(members) else []
        failed = next((m for m in apps if m["slot"].state(task_dir, emit_changes=False)["state"] == "failed"), None)
        return (failed["slot"] if failed else self.preview).log_text(task_dir)

    def order(self, members):
        """Apps in the order they start: each after the siblings its `uses` names (a sibling it cannot reach is left
        out of the order and reported by flow stack), else in the card's order."""
        apps = [m for m in members if m["role"] == "app"]
        done, out = set(), []

        def visit(m, path=()):
            if m["name"] in done or m["name"] in path:
                return
            for use in m["uses"]:
                sib = self.sibling(members, use)
                if sib and sib["role"] == "app":
                    visit(sib, path + (m["name"],))
            done.add(m["name"])
            out.append(m)
        for m in apps:
            visit(m)
        return out

    def act(self, task_dir, action, body):
        task_dir = Path(task_dir)
        if action in ("start", "restart", "run-pr"):
            # Someone else's PR runs only when Flow may run its code (lib/flowtrust.py): Run their code allows it.
            import flowtrust
            trust = flowtrust.verdict(self.preview.task(task_dir))
            if not trust["allowed"]:
                raise flowpreview.PreviewError(409, trust["why"], flowtrust.SKIPPED)
        members = self.members(task_dir)
        if not members or self.single(members):
            return self.with_apps(task_dir, self.preview.act(task_dir, action, body))
        if action not in flowpreview.ACTIONS:
            raise flowpreview.PreviewError(400, "action is one of %s" % ", ".join(flowpreview.ACTIONS))
        if body.get("slot") is not None:
            raise flowpreview.PreviewError(400, "a card with several repositories picks its own slots")
        state = self.preview.task(task_dir)
        if action == "run-pr" and (state.get("kind") or "build") != "review":
            raise flowpreview.PreviewError(400, "Run this PR is for review tasks")
        targets = self.order(members)
        want = body.get("repo")
        if want is not None:
            targets = [m for m in targets if m["name"] == want]
            if not targets:
                raise flowpreview.PreviewError(400, "%r is not a repository of this card with a stack" % (want,),
                                               "bad_repo")
        if action == "stop":
            targets = list(reversed(targets))
        if not targets:
            raise flowpreview.PreviewError(409, "none of this card's repositories has a stack yet", "no_setup")
        with self.preview._lock:
            for m in targets:
                rec = m["slot"].record(task_dir)
                if rec.get("active") and flowpreview.alive(rec.get("owner")):
                    raise flowpreview.PreviewError(409, "%s is already %s" % (
                        m["name"], "stopping" if rec.get("action") == "stop" else "starting"), "busy")
            for m in targets:
                rec = m["slot"].record(task_dir)
                rec.update(active=True, owner=os.getpid(), action=action, step=None, started=time.time())
                if action != "stop":
                    rec["error"] = None
                m["slot"].save_record(task_dir, rec)
        out = queue.Queue()

        def work():
            try:
                for line in self.lines(task_dir, action, targets, members, body):
                    out.put(line)
            finally:
                out.put(None)

        threading.Thread(target=work, daemon=True).start()

        def lines():
            while True:
                item = out.get()
                if item is None:
                    return
                yield item
        return lines()

    def with_apps(self, task_dir, lines):
        """flowpreview's lines with `apps` added to every state they carry."""
        for line in lines:
            if line.get("event") in ("slot", "exit") and isinstance(line.get("slot"), dict):
                line = dict(line, slot=self.state(task_dir, emit_changes=False))
            yield line

    def uses_env(self, task_dir, m, members):
        """FLOW_STACK_USES for a member that uses siblings: each running sibling's url, api, web_port and slot."""
        found = {}
        for use in m["uses"]:
            sib = self.sibling(members, use)
            if sib and sib["role"] == "app":
                slot = sib["slot"].state(task_dir, emit_changes=False)
                if slot.get("state") == "running":
                    found[use["repo"]] = slot_values(slot)
        return {"FLOW_STACK_USES": json.dumps(found)} if found else {}

    def lines(self, task_dir, action, targets, members, body):
        final = {"code": 0, "error": None}
        failed = False
        for m in targets:
            if failed and action != "stop":
                # Nothing starts against a sibling that did not; its record is released untouched.
                m["slot"].update_record(task_dir, active=False, step=None)
                continue
            m["slot"].extra = self.uses_env(task_dir, m, members) if action != "stop" else {}
            for line in m["slot"].lines(task_dir, "start" if action == "run-pr" else action, None, body):
                event = line.get("event")
                if event == "exit":
                    if line.get("code") != 0:
                        failed = True
                        final.update(code=line.get("code") or 1,
                                     error="%s: %s" % (m["name"], line.get("error") or "it did not start"))
                    yield {"type": "flow", "event": "app_exit", "repo": m["name"], "code": line.get("code"),
                           "error": line.get("error")}
                elif event == "slot":
                    yield {"type": "flow", "event": "slot", "repo": m["name"],
                           "slot": self.state(task_dir, emit_changes=False)}
                else:
                    yield dict(line, repo=m["name"])
        if action != "stop" and not failed:
            self.write_env(task_dir, members)
        yield {"type": "flow", "event": "exit", "code": final["code"], "error": final["error"],
               "log": self.preview.record(task_dir).get("log"), "stopped": False, "slot": self.state(task_dir)}

    def write_env(self, task_dir, members):
        """Each repository that runs against a sibling gets its env as a file in the task folder
        (`app-env-<name>.env`), for the agents and the test pass."""
        slots = {m["name"]: m["slot"].state(task_dir, emit_changes=False) for m in members if m["role"] == "app"}
        for m in members:
            if m["role"] != "uses":
                continue
            env = self.env_of(m, members, slots)
            try:
                (Path(task_dir) / ("app-env-%s.env" % m["name"])).write_text(
                    "".join("%s=%s\n" % (k, v) for k, v in sorted(env.items()) if v is not None))
            except OSError:
                pass
