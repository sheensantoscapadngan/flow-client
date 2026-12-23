"""A pull request as GitHub has it now, for the cards: state, CI, reviews, conflicts, size, description, labels,
checks and the latest comments, through `gh pr view --json`, normalised so the app never reads gh's own field names.

  pr_details(repo, pr)   the PR, normalised (see below); raises GitHubError
  chat_pr(repo, number)  what a repository chat about the PR needs of it, in one small answer
  only_you(owner, name)  whether one person alone can push to the repository (see waits_on_author)
  waits_on_author(...)   whether an unresolved review thread on a PR waits on its author
  review_rounds(...)     the PR's commits and review threads, for a reviewer's next round

`repo` is a local checkout (gh runs in it, as `gh pr view` does in a terminal), owner/name or a GitHub URL, or None
when `pr` is a PR URL. `pr` is a number, a PR URL or a branch name; None means the checkout's current branch.

Nothing here writes to GitHub. Avatars are GitHub's by-login URLs (avatars.githubusercontent.com), so the app needs
no second request to show them.
"""
import json
import os
import re
import time
from datetime import datetime
from urllib.parse import quote

import flowrepos

FIELDS = ("number,title,url,state,isDraft,body,author,labels,additions,deletions,changedFiles,mergeable,"
          "mergeStateStatus,reviewDecision,latestReviews,reviewRequests,statusCheckRollup,headRefName,headRefOid,"
          "baseRefName,comments,updatedAt,mergeCommit")
# What a repository chat needs of a PR (chat_pr): no checks, reviews or comments, so the answer comes fast.
CHAT_FIELDS = ("number,title,url,state,isDraft,body,author,additions,deletions,changedFiles,headRefName,headRefOid,"
               "baseRefName,mergeCommit,updatedAt,isCrossRepository,headRepositoryOwner")
PR_URL = re.compile(r"^https://github\.com/(%s)/(%s)/pull/(\d+)(?:[/?#].*)?$" % (flowrepos.OWNER, flowrepos.NAME))
# What gh and git print when they cannot reach GitHub at all.
OFFLINE = re.compile(r"error connecting to|could not resolve host|no such host|network is (?:unreachable|down)|"
                     r"failed to connect|couldn't connect|connection (?:refused|timed out|reset)|operation timed out|"
                     r"took longer than")
AVATARS = "https://avatars.githubusercontent.com/"
COMMENTS = 5  # the latest comments by others a card shows
TEXT_MAX = 4000  # a comment's or review's body, cut beyond this

# CheckRun conclusions and StatusContext states, as the card counts them.
PASSING = {"SUCCESS"}
SKIPPED = {"NEUTRAL", "SKIPPED"}
FAILING = {"FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"}
ORDER = {"failing": 0, "running": 1, "passing": 2, "skipped": 3}


class GitHubError(Exception):
    """A PR lookup that failed, with `reason`: bad_repo, gh_missing, not_signed_in, sso_required (with `org` and the
    sign-in `url`), not_found (no such repository), no_pr (no such PR, or none for that branch), offline, gh_failed."""

    def __init__(self, reason, message, org=None, url=None):
        Exception.__init__(self, message)
        self.reason = reason
        self.org = org
        self.url = url

    def describe(self):
        out = {"reason": self.reason, "message": str(self)}
        if self.reason == "sso_required":
            out.update(org=self.org, url=self.url)
        return out


# ---------------------------------------------------------------------------------------------------- normalising

def avatar(login):
    """The avatar URL for a GitHub login; a GitHub App's (gh shows it as app/<slug>) is its <slug>[bot] user's."""
    if not login:
        return None
    if login.startswith("app/"):
        login = login[len("app/"):] + "[bot]"
    return AVATARS + quote(login, safe="") + "?s=80"


def person(who):
    who = who if isinstance(who, dict) else {}
    login = who.get("login")
    return {"login": login, "name": who.get("name") or None, "avatar": avatar(login),
            "bot": bool(who.get("is_bot")) or (login or "").startswith("app/") or (login or "").endswith("[bot]")}


def clip(text):
    text = (text or "").strip()
    return (text[:TEXT_MAX].rstrip() + "…", True) if len(text) > TEXT_MAX else (text, False)


def stamp(text):
    try:
        return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
        return None


def check_item(c):
    """One entry of statusCheckRollup: a CheckRun (Actions and other apps) or a StatusContext (commit statuses)."""
    if c.get("__typename") == "StatusContext" or ("context" in c and "name" not in c):
        raw = (c.get("state") or "").upper()
        state = "passing" if raw in PASSING else "failing" if raw in FAILING else "running"
        return {"name": c.get("context") or "", "workflow": None, "state": state, "conclusion": raw.lower() or None,
                "url": c.get("targetUrl") or None, "started": c.get("startedAt") or None, "completed": None,
                "duration": None}
    status = (c.get("status") or "").upper()
    conclusion = (c.get("conclusion") or "").upper()
    if status and status != "COMPLETED":
        state = "running"
    elif conclusion in PASSING:
        state = "passing"
    elif conclusion in SKIPPED:
        state = "skipped"
    elif conclusion in FAILING:
        state = "failing"
    else:
        state = "running" if not conclusion else "failing"
    started, completed = stamp(c.get("startedAt")), stamp(c.get("completedAt"))
    duration = int((completed - started).total_seconds()) if started and completed and state != "running" else None
    return {"name": c.get("name") or "", "workflow": c.get("workflowName") or None, "state": state,
            "conclusion": conclusion.lower() or None, "url": c.get("detailsUrl") or None,
            "started": c.get("startedAt") or None, "completed": c.get("completedAt") or None,
            "duration": duration if duration is not None and duration >= 0 else None}


def checks(rollup):
    """{state, total, passing, failing, running, skipped, items}: `state` is failing when any check fails, else
    running when any runs, else passing when any ran, else none. Items: failing first, then running, passing,
    skipped, each by name."""
    items = [check_item(c) for c in rollup or [] if isinstance(c, dict)]
    items.sort(key=lambda i: (ORDER[i["state"]], (i["workflow"] or "").lower(), i["name"].lower()))
    count = {s: sum(1 for i in items if i["state"] == s) for s in ORDER}
    state = "failing" if count["failing"] else "running" if count["running"] else \
        "passing" if count["passing"] or count["skipped"] else "none"
    return dict(count, state=state, total=len(items), items=items)


def reviews(latest, requests, author):
    """[{login, name, avatar, bot, team, state, requested, submitted, body, truncated, commit}]: each reviewer's latest
    review (approved, changes_requested, commented, dismissed, pending), then those asked who have not reviewed
    (state requested). A reviewer asked again after reviewing keeps their state, with requested true. The author's
    own comments on their PR are left out, as GitHub's reviewer list does."""
    out, by_login = [], {}
    for r in latest or []:
        if not isinstance(r, dict):
            continue
        who = person(r.get("author"))
        if not who["login"] or who["login"] == author:
            continue
        body, cut = clip(r.get("body"))
        # The commit the review was left on: what "Since <reviewer>'s review" diffs from.
        commit = (r.get("commit") or {}).get("oid") if isinstance(r.get("commit"), dict) else None
        entry = dict(who, team=False, state=(r.get("state") or "").lower() or None, requested=False,
                     submitted=r.get("submittedAt") or None, body=body, truncated=cut, commit=commit or None)
        by_login[who["login"].lower()] = entry
        out.append(entry)
    for r in requests or []:
        if not isinstance(r, dict):
            continue
        team = r.get("__typename") == "Team"
        login = r.get("slug") or r.get("name") if team else r.get("login")
        if not login:
            continue
        if login.lower() in by_login:
            by_login[login.lower()]["requested"] = True
            continue
        who = {"login": login, "name": r.get("name") if team else None, "avatar": None if team else avatar(login),
               "bot": False}
        out.append(dict(who, team=team, state="requested", requested=True, submitted=None, body="", truncated=False,
                        commit=None))
    return out


def comments(items, limit=COMMENTS):
    """{count, latest}: how many comments the conversation has, and the latest `limit` by others (not you, not
    hidden), oldest of them first, as the conversation reads."""
    items = [c for c in items or [] if isinstance(c, dict)]
    shown = [c for c in items if not c.get("viewerDidAuthor") and not c.get("isMinimized")]
    latest = []
    for c in shown[-limit:] if limit else []:
        body, cut = clip(c.get("body"))
        latest.append(dict(person(c.get("author")), body=body, truncated=cut, created=c.get("createdAt") or None,
                           url=c.get("url") or None))
    return {"count": len(items), "latest": latest}


def lower(value):
    return (value or "").lower() or None


def normalise(raw):
    """gh's `pr view --json` answer as the app reads it."""
    state = lower(raw.get("state"))
    draft = bool(raw.get("isDraft"))
    url = raw.get("url")
    mergeable = lower(raw.get("mergeable"))  # mergeable, conflicting, unknown (GitHub has not worked it out yet)
    merge_state = lower(raw.get("mergeStateStatus"))  # clean, dirty, blocked, behind, unstable, has_hooks, draft...
    author = person(raw.get("author"))
    m = PR_URL.match(url or "")
    return {
        "number": raw.get("number"), "title": raw.get("title") or "", "url": url,
        "repo": "%s/%s" % (m.group(1), m.group(2)) if m else None,
        "state": "draft" if state == "open" and draft else state, "draft": draft,
        "body": raw.get("body") or "", "author": author,
        "labels": [{"name": l.get("name"), "color": l.get("color") or None, "description": l.get("description") or None}
                   for l in raw.get("labels") or [] if isinstance(l, dict) and l.get("name")],
        "base": raw.get("baseRefName"), "head": raw.get("headRefName"), "head_sha": raw.get("headRefOid"),
        "merge_commit": (raw.get("mergeCommit") or {}).get("oid") if isinstance(raw.get("mergeCommit"), dict) else None,
        "updated": raw.get("updatedAt"),
        "additions": raw.get("additions") or 0, "deletions": raw.get("deletions") or 0,
        "changed_files": raw.get("changedFiles") or 0,
        "mergeable": mergeable, "merge_state": merge_state,
        "conflicts": state == "open" and (mergeable == "conflicting" or merge_state == "dirty"),
        "review_decision": lower(raw.get("reviewDecision")),  # approved, changes_requested, review_required, or null
        "reviews": reviews(raw.get("latestReviews"), raw.get("reviewRequests"), author["login"]),
        "checks": checks(raw.get("statusCheckRollup")),
        "comments": comments(raw.get("comments")),
        "links": {"conversation": url, "files": url and url + "/files", "checks": url and url + "/checks",
                  "commits": url and url + "/commits"},
    }


# ---------------------------------------------------------------------------------------------------- asking gh

def problem(text, owner):
    """The GitHubError for a failed `gh pr view`, from what it printed."""
    low = text.lower()
    last = text.strip().splitlines()[-1][:300] if text.strip() else "gh failed"
    if "saml" in low or ("sso" in low and "organization" in low):
        sso = re.search(r"https://github\.com/orgs/([^/\s]+)/sso\S*", text)
        org = sso.group(1) if sso else owner
        return GitHubError("sso_required", "%s protects its repositories with single sign-on; authorise gh for it"
                           % (org or "the organisation"), org,
                           sso.group(0) if sso else ("https://github.com/orgs/%s/sso" % org if org else None))
    if "gh auth login" in low or "not logged" in low or ("authentication" in low and "required" in low):
        return GitHubError("not_signed_in", "gh is not signed in to GitHub (run `gh auth login`)")
    if "no pull requests found" in low or "could not resolve to a pullrequest" in low or \
            "no pull request" in low or "no open pull requests" in low:
        return GitHubError("no_pr", last)
    if "could not resolve to a repository" in low or ("not found" in low and "repository" in low):
        return GitHubError("not_found", last)
    if OFFLINE.search(low):
        return GitHubError("offline", last)
    return GitHubError("gh_failed", last)


def target(repo, pr):
    """(argv after `gh pr view`, cwd, owner): where and how to ask gh."""
    pr = None if pr is None else str(pr).strip()
    if pr and pr.startswith("#") and pr[1:].isdigit():
        pr = pr[1:]
    if pr is not None and (not pr or pr.startswith("-") or re.search(r"\s", pr)):
        raise GitHubError("bad_repo", "%r is not a PR number, PR URL or branch name" % pr)
    by_url = PR_URL.match(pr or "")
    if isinstance(repo, str) and repo.strip():
        path = os.path.expanduser(repo.strip())
        if os.path.isabs(path):
            if not os.path.isdir(path) or not flowrepos.main_checkout(path):
                raise GitHubError("bad_repo", "%s is not a git checkout" % repo)
            found = flowrepos.origin_of(flowrepos.git(["config", "--get", "remote.origin.url"], path).stdout)
            owner = by_url.group(1) if by_url else found[0] if found else None
            return ([pr] if pr else []), path, owner
        parsed = flowrepos.parse(repo)
        if not parsed:
            raise GitHubError("bad_repo", "%r is not a checkout, a GitHub URL or owner/name" % repo)
        if not pr:
            raise GitHubError("bad_repo", "name the PR (a number, URL or branch) for %s/%s" % parsed[:2])
        if by_url:
            return [pr], None, by_url.group(1)
        return [pr, "--repo", "%s/%s" % parsed[:2]], None, parsed[0]
    if by_url:
        return [pr], None, by_url.group(1)
    raise GitHubError("bad_repo", "give a checkout or owner/name, or the PR's URL")


def pr_details(repo, pr=None, timeout=30, fields=FIELDS):
    """The PR, normalised:
    {number, title, url, repo, state: open|draft|merged|closed, draft, body, author: {login, name, avatar, bot},
     labels: [{name, color, description}], base, head, head_sha, merge_commit (once merged), updated, additions,
     deletions, changed_files, mergeable: mergeable|conflicting|unknown, merge_state, conflicts, review_decision:
     approved|changes_requested|review_required|null, reviews: [...] (see reviews()), checks: {state, total, passing,
     failing, running, skipped, items: [{name, workflow, state, conclusion, url, started, completed, duration}]},
     comments: {count, latest: [{login, name, avatar, bot, body, truncated, created, url}]},
     links: {conversation, files, checks, commits}}.
    Raises GitHubError (see its reasons)."""
    args, cwd, owner = target(repo, pr)
    try:
        r = flowrepos.gh(["pr", "view"] + args + ["--json", fields], timeout=timeout, cwd=cwd)
    except flowrepos.RepoError as e:
        raise GitHubError(e.reason, str(e))
    if r.returncode != 0:
        raise problem((r.stderr or "") + "\n" + (r.stdout or ""), owner)
    try:
        raw = json.loads(r.stdout or "null")
    except ValueError:
        raise GitHubError("gh_failed", "gh gave something that is not JSON")
    if not isinstance(raw, dict):
        raise GitHubError("gh_failed", "gh gave something that is not a PR")
    return dict(normalise(raw), **({"fork": bool(raw.get("isCrossRepository")),
                                    "head_owner": (raw.get("headRepositoryOwner") or {}).get("login") or None}
                                   if "isCrossRepository" in raw else {}))


def chat_pr(repo, number, timeout=20):
    """PR `number` of owner/name as a repository chat keeps it (lib/flowbranches.py): {number, url, title, state, head,
    base, fork, head_owner, author, body, additions, deletions, changed_files, merge_commit}. Raises GitHubError."""
    pr = pr_details(None, "https://github.com/%s/pull/%d" % (repo, int(number)), timeout, CHAT_FIELDS)
    return dict({k: pr.get(k) for k in ("number", "url", "title", "state", "head", "base", "fork", "head_owner", "body",
                                        "additions", "deletions", "changed_files", "merge_commit")},
                author=pr["author"]["login"])


# ---------------------------------------------------------------------------------------------------- your own PRs

ONLY_YOU_MAX_AGE = 600
_only_you = {}


def only_you(owner, name, now=None):
    """Whether owner/name has one collaborator only, so nobody but the PR's author can review there (a sandbox, a
    personal repository): GitHub's collaborator list, read with the author's own gh. False whenever gh cannot tell
    (no push access to read the list, signed out, offline). Kept ONLY_YOU_MAX_AGE seconds per repository."""
    key = ("%s/%s" % (owner, name)).lower()
    now = time.time() if now is None else now
    hit = _only_you.get(key)
    if hit and now - hit[0] < ONLY_YOU_MAX_AGE:
        return hit[1]
    try:
        r = flowrepos.gh(["api", "repos/%s/%s/collaborators?per_page=2" % (owner, name)], timeout=20)
        people = json.loads(r.stdout or "null") if r.returncode == 0 else None
    except (flowrepos.RepoError, OSError, ValueError):
        people = None
    alone = isinstance(people, list) and len(people) == 1
    _only_you[key] = (now, alone)
    return alone


def waits_on_author(last, count, author, alone):
    """Whether an unresolved review thread waits on the PR's author: someone else has the last word in it (`last`, a
    login; `count` comments in all), or, on a repository only the author can push to (`alone`), the author started it
    and nobody has answered yet - there they review their own PR, and a reply of theirs answers it. On any other
    repository a thread the author starts is a note for the reviewers, never something to answer."""
    mine = (last or "ghost").lower() == (author or "").lower()
    return not mine or bool(alone and count == 1)


# ---------------------------------------------------------------------------------------------------- review rounds

ROUNDS_QUERY = """query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
    commits(last: 100) { nodes { commit { oid messageHeadline committedDate } } }
    reviewThreads(first: 100) { nodes { id isResolved isOutdated path line originalLine
      comments(first: 50) { nodes { author { login } body url createdAt } } } } } } }"""


def review_rounds(owner, name, number, timeout=30):
    """{commits: [{sha, subject, date}] oldest first (the PR's last 100; `date`, when GitHub gives it, is when the
    commit was made), threads: [{id, url, path, line, resolved, outdated, comments: [{author, body, url, created}]}]}:
    what a reviewer's next round starts from - the commits pushed since the one they reviewed, and the author's replies
    on their threads. None when gh cannot tell. Read only."""
    try:
        r = flowrepos.gh(["api", "graphql", "-f", "query=" + ROUNDS_QUERY, "-f", "owner=" + owner, "-f", "repo=" + name,
                          "-F", "number=%d" % int(number)], timeout=timeout)
        data = json.loads(r.stdout or "null") if r.returncode == 0 else None
        pr = data["data"]["repository"]["pullRequest"]
    except (flowrepos.RepoError, OSError, ValueError, TypeError, KeyError):
        return None
    if not isinstance(pr, dict):
        return None
    commits = []
    for n in ((pr.get("commits") or {}).get("nodes") or []):
        if not isinstance(n, dict):
            continue
        c = n.get("commit") or {}
        commits.append({"sha": c.get("oid"), "subject": c.get("messageHeadline") or ""})
        if isinstance(c.get("committedDate"), str):
            commits[-1]["date"] = c["committedDate"]
    threads = []
    for th in ((pr.get("reviewThreads") or {}).get("nodes") or []):
        if not isinstance(th, dict):
            continue
        comments = [{"author": (c.get("author") or {}).get("login") or "ghost", "body": clip(c.get("body"))[0],
                     "url": c.get("url"), "created": c.get("createdAt")}
                    for c in ((th.get("comments") or {}).get("nodes") or []) if isinstance(c, dict)]
        if comments:
            threads.append({"id": th.get("id"), "url": comments[0]["url"], "path": th.get("path"),
                            "line": th.get("line") or th.get("originalLine"), "resolved": bool(th.get("isResolved")),
                            "outdated": bool(th.get("isOutdated")), "comments": comments})
    return {"commits": [c for c in commits if c["sha"]], "threads": threads}
