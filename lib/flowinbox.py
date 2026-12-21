"""The Review board's inbox (design.md section 6): every open PR on GitHub that waits on you - your review asked
directly or through a team, the PR assigned to you, or one you reviewed that the author pushed to since - and those
you reviewed that wait on their author, read with one GraphQL query through `gh`, never a clone, a fetch or a worktree,
and nothing written to GitHub. Standard library only.

Your own open PRs ride along in the same query: `mine` lists each one a reviewer is waiting on you in, with how many
unresolved threads have someone else's last word (`yours()`), so the Build board moves that card to your turn. On a
repository only you can push to, the threads you started on your own PR and nobody answered count too: there you
review your own PR (lib/flowgithub.py waits_on_author).

An entry (`entry()`):
  {key: "owner/name#number", repo: owner/name, number, title, url, author, updated, created, draft,
   why: "asked you" | "asked <team>" | "assigned to you" | "you approved" | "you asked for changes" | "you commented"
        | "your review was dismissed", team, files, additions, deletions,
   checks: passing | failing | pending | none, labels: [names], reviewed: never | before_push | since_push,
   re_requested, new_commits: pushed since your latest review, turn: yours | author, requested_at, head,
   card: <task> | null,
   sso: {org, url} | null (in an organization whose single sign-on gh has not passed: only what search shows),
   underneath: {database, api, config, permissions, dependencies: true|false} | null (once its glance is done)}

`Inbox` keeps the last answer, asks GitHub again every EVERY seconds in the background once asked, counts a `seq`
that moves when a PR arrives that was not there before (GET /api/reviews/inbox?after=<seq>&wait=<s> waits on it), and
keeps "Not for me" in a local file: a hidden PR comes back when it is asked of you again (or pushed to since your
review) after it was hidden.
"""
import json
import os
import re
import subprocess
import threading
import time
from pathlib import Path

EVERY = 180
GH_TIMEOUT = 40
FIRST = 50
WAIT_MAX = 60
SIGN_IN = "gh auth login"
SSO_FIX = "gh auth refresh -h github.com -s read:org"
KEY = re.compile(r"^([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)#(\d+)$")

_PR = """
fragment pr on PullRequest {
  number title url isDraft updatedAt createdAt changedFiles additions deletions headRefOid
  author { login }
  repository { nameWithOwner }
  labels(first: 10) { nodes { name } }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login }
    ... on Team { slug name organization { login } } } } }
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state } } } }
  recent: commits(last: 30) { nodes { commit { oid committedDate } } }
  reviews(last: 30) { nodes { author { login } state submittedAt commit { oid } } }
  latestReviews(first: 30) { nodes { author { login } state submittedAt commit { oid } } }
  timelineItems(last: 10, itemTypes: [REVIEW_REQUESTED_EVENT, ASSIGNED_EVENT]) { nodes { __typename
    ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login }
      ... on Team { slug organization { login } } } }
    ... on AssignedEvent { createdAt assignee { __typename ... on User { login } } } } }
}
"""
QUERY = _PR + """
query {
  viewer { login }
  requested: search(query: "is:open is:pr archived:false review-requested:@me", type: ISSUE, first: %d) {
    nodes { ...pr } }
  assigned: search(query: "is:open is:pr archived:false assignee:@me -author:@me", type: ISSUE, first: %d) { nodes { ...pr } }
  reviewed: search(query: "is:open is:pr archived:false reviewed-by:@me -author:@me", type: ISSUE, first: %d) {
    nodes { ...pr } }
  mine: search(query: "is:open is:pr archived:false author:@me", type: ISSUE, first: %d) { nodes { ...mine } }
}
fragment mine on PullRequest {
  number url reviewDecision repository { nameWithOwner }
  reviewThreads(first: 100) { nodes { id isResolved
    comments(last: 1) { totalCount nodes { databaseId author { login } } } } }
}
""" % (FIRST, FIRST, FIRST, FIRST)

PREVIEW = """
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number title url body isDraft state updatedAt additions deletions changedFiles headRefOid author { login }
      files(first: 100) { totalCount nodes { path additions deletions } }
      reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login }
        ... on Team { slug name } } } }
      latestReviews(first: 20) { nodes { author { login } state submittedAt } }
      comments { totalCount }
      reviewThreads { totalCount }
      commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes { __typename
        ... on CheckRun { name status conclusion detailsUrl }
        ... on StatusContext { context state targetUrl } } } } } } }
    }
  }
}
"""


class InboxError(Exception):
    def __init__(self, code, message, reason=None):
        Exception.__init__(self, message)
        self.code = code
        self.reason = reason


def key_of(repo, number):
    return "%s#%s" % (repo, number)


def parse_key(key):
    m = KEY.match(key or "")
    if not m:
        raise InboxError(400, "a PR is owner/name#number", "bad_key")
    return m.group(1), m.group(2), int(m.group(3))


def gh_graphql(query, variables=None, timeout=GH_TIMEOUT):
    """(data or None, errors, problem): one `gh api graphql` call. `problem` is {signed_in: false, error, fix} when gh
    is missing or signed out, or {error} when it failed otherwise. A partial answer (an organization that needs SSO)
    comes back as data with its errors."""
    args = ["gh", "api", "graphql", "-f", "query=%s" % query]
    for k, v in (variables or {}).items():
        args += ["-F" if isinstance(v, int) else "-f", "%s=%s" % (k, v)]
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL,
                           env=dict(os.environ, GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1"))
    except FileNotFoundError:
        return None, [], {"signed_in": False, "error": "GitHub's command line tool (gh) is not installed.",
                          "fix": "brew install gh && %s" % SIGN_IN}
    except subprocess.TimeoutExpired:
        return None, [], {"error": "GitHub did not answer in %d seconds." % timeout}
    try:
        body = json.loads(r.stdout) if r.stdout.strip() else None
    except ValueError:
        body = None
    if isinstance(body, dict) and isinstance(body.get("data"), dict):
        return body["data"], [e for e in body.get("errors") or [] if isinstance(e, dict)], None
    said = (r.stderr or r.stdout or "").strip()
    if re.search(r"gh auth login|not logged in|authentication required|HTTP 401|Bad credentials", said, re.I):
        return None, [], {"signed_in": False, "error": "gh is not signed in to GitHub.", "fix": SIGN_IN}
    return None, [], {"error": last_line(said) or "gh exited %d" % r.returncode}


def last_line(text):
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    return lines[-1][:300] if lines else ""


def saml(e):
    """Whether a GraphQL error is an organization's SAML single sign-on keeping gh out."""
    msg = str(e.get("message") or "")
    return bool((e.get("extensions") or {}).get("saml_failure")) or "SAML" in msg or "single sign-on" in msg.lower()


def org_errors(errors):
    """Each organization GitHub kept out of the answer, with what lets gh in: [{org, error, fix, url, sso}].

    Single sign-on (SAML) has no command: the person opens `url` (GitHub's own link for this token, from
    `sso_fallback`, else the organization's sign-on page) and signs in once. A missing scope has a command (`fix`)."""
    out = []
    for e in errors:
        msg = str(e.get("message") or "")
        org = e.get("org")
        if not org:
            m = re.search(r"`([^`]+)` organization", msg) or re.search(r"orgs/([\w.-]+)", msg) \
                or re.search(r"The '([\w.-]+)' organization", msg)
            org = m.group(1) if m else None
        if saml(e):
            item = {"org": org, "error": "%s uses single sign-on, so %s. Sign in there once; no gh command can do "
                                         "it." % (org or "An organization", "gh sees only the titles of its PRs"
                                                  if e.get("listed") else "its PRs aren't shown"),
                    "fix": None, "url": e.get("sso_url") or ("https://github.com/orgs/%s/sso" % org if org else None),
                    "sso": True}
        elif e.get("type") == "INSUFFICIENT_SCOPES" or "read:org" in msg:
            item = {"org": org, "error": "gh needs read:org to see PRs asked of your teams.", "fix": SSO_FIX,
                    "url": None, "sso": False}
        else:
            item = {"org": org, "error": "%s Some PRs may be missing." % last_line(msg) if last_line(msg)
                    else "GitHub left some PRs out.", "fix": None, "url": None, "sso": False}
        if item not in out:
            out.append(item)
    return out


SEARCH_FIELDS = "number,title,url,author,repository,updatedAt,createdAt,isDraft,labels"


ORGS_EVERY = 1800
# Your organizations (`at`: when listed) and those found open to gh's token ({org: when}), for `sso_orgs`.
ORG_CACHE = {"at": 0.0, "orgs": [], "open": {}}


def ask_github():
    """The inbox query; when an organization's single sign-on keeps PRs out of it, `sso_fallback` adds them, and
    every organization of yours that single sign-on closes to gh is named (`sso_orgs`), even with none of its PRs in
    the answer."""
    data, errors, problem = gh_graphql(QUERY)
    if problem:
        return data, errors, problem
    closed = sso_orgs()
    if any(saml(e) for e in errors):
        data, errors, _ = sso_fallback(data, errors, closed)
    named = {(e.get("org") or "").lower() for e in errors if saml(e)}
    for org in sorted(closed):
        if org.lower() not in named:
            errors.append({"type": "FORBIDDEN", "extensions": {"saml_failure": True}, "org": org,
                           "sso_url": closed[org], "message": "Resource protected by organization SAML enforcement."})
    if closed:
        # A null GraphQL gave with no organization is one of these: no line of its own.
        errors = [e for e in errors if not (saml(e) and not e.get("org"))]
    return data, errors, None


def sso_orgs():
    """{org: GitHub's sign-on link for this token} for each organization you belong to whose SAML single sign-on gh's
    token has not passed. GitHub's search leaves such an organization's private PRs out without a word (it answers 200
    with no X-GitHub-SSO header, and GraphQL errors only for a PR it does list), so each organization is asked directly
    (flowrepos.sso_probe: X-GitHub-SSO on `gh api -i orgs/<org>/repos`). The list of organizations, and an organization
    found open, are asked again after ORGS_EVERY seconds; a closed one at every refresh, so signing in shows at the
    next. Read only."""
    import flowrepos
    from concurrent.futures import ThreadPoolExecutor
    now = time.time()
    if now - ORG_CACHE["at"] > ORGS_EVERY:
        try:
            got = flowrepos.gh_json(["api", "user/orgs?per_page=100"])
            ORG_CACHE.update(at=now, orgs=[o["login"] for o in got if isinstance(o, dict) and o.get("login")]
                             if isinstance(got, list) else [])
        except flowrepos.RepoError:
            pass
    ask = [o for o in ORG_CACHE["orgs"] if now - ORG_CACHE["open"].get(o, 0) > ORGS_EVERY]
    if not ask:
        return {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        hits = list(pool.map(flowrepos.sso_probe, ask))
    out = {}
    for org, hit in zip(ask, hits):
        if hit:
            out[org] = hit.get("url") or "https://github.com/orgs/%s/sso" % org
        else:
            ORG_CACHE["open"][org] = now
    return out


def sso_fallback(data, errors, links=None):
    """GraphQL answers null for a PR in an organization whose single sign-on gh has not passed, and names no
    organization. GitHub's search (`gh search prs`) still lists those PRs with their repository, title, author and link,
    so they are added to the answer marked `sso` (no details, no diff), and each such organization gets its own error
    with GitHub's sign-on link for this token (`links`, from `sso_orgs`, else flowrepos.sso_probe, as New card's
    repository search finds it). A PR there that you only reviewed before is not searched for: search cannot say
    whether the author pushed since, so it waits on the organization's banner. Read only."""
    import flowrepos
    data = dict(data or {})
    known = {key_of((p.get("repository") or {}).get("nameWithOwner"), p.get("number"))
             for kind in ("requested", "assigned", "reviewed") for p in _nodes(data.get(kind))}
    added = set()
    for kind, flag in (("requested", "--review-requested=@me"), ("assigned", "--assignee=@me")):
        try:
            r = subprocess.run(["gh", "search", "prs", flag, "--state=open", "--limit", str(FIRST), "--json",
                                SEARCH_FIELDS], capture_output=True, text=True, timeout=GH_TIMEOUT,
                               stdin=subprocess.DEVNULL, env=dict(os.environ, GH_PROMPT_DISABLED="1"))
            found = json.loads(r.stdout) if r.returncode == 0 and r.stdout.strip() else []
        except (OSError, ValueError, subprocess.TimeoutExpired):
            found = []
        nodes = [n for n in _nodes(data.get(kind))]
        for p in found if isinstance(found, list) else []:
            repo = (p.get("repository") or {}).get("nameWithOwner")
            k = key_of(repo, p.get("number"))
            if not repo or not p.get("number") or k in known:
                continue
            known.add(k)
            owner = repo.split("/")[0]
            added.add(owner)
            nodes.append({"number": p["number"], "title": p.get("title"), "url": p.get("url"),
                          "isDraft": bool(p.get("isDraft")), "updatedAt": p.get("updatedAt"),
                          "createdAt": p.get("createdAt"), "author": {"login": (p.get("author") or {}).get("login")},
                          "repository": {"nameWithOwner": repo},
                          "labels": {"nodes": [{"name": l.get("name")} for l in p.get("labels") or [] if l.get("name")]},
                          "sso": {"org": owner}})
        data[kind] = {"nodes": nodes}
    out = [e for e in errors if not saml(e)]
    for owner in sorted(added):
        link = (links or {}).get(owner) or (flowrepos.sso_probe(owner) or {}).get("url")
        for kind in ("requested", "assigned"):
            for n in data[kind]["nodes"]:
                if (n.get("sso") or {}).get("org") == owner:
                    n["sso"]["url"] = link
        out.append({"type": "FORBIDDEN", "extensions": {"saml_failure": True}, "org": owner, "sso_url": link,
                    "listed": True, "message": "Resource protected by organization SAML enforcement."})
    # Search found none of them: say what GitHub said about the inbox's own lists (not your PRs' list, `mine`).
    if not added:
        out += [e for e in errors if saml(e) and (e.get("path") or ["requested"])[0] in ("requested", "assigned",
                                                                                          "reviewed")]
    return data, out, None


def _nodes(v):
    return [n for n in ((v or {}).get("nodes") or []) if isinstance(n, dict)]


MY_REVIEW = {"APPROVED": "you approved", "CHANGES_REQUESTED": "you asked for changes", "COMMENTED": "you commented",
             "DISMISSED": "your review was dismissed"}


def entry(pr, me, requested, assigned):
    """One PR as the inbox lists it (module docstring), from the query's fragment. `requested`: your review is asked
    (directly or through a team); `assigned`: the PR is assigned to you; neither: you reviewed it before (the
    `reviewed-by:@me` search). Whose turn it is (`turn`): yours when your review is asked, when you have never reviewed
    it, or when the author pushed since your latest review (`new_commits`); else the author's."""
    repo = (pr.get("repository") or {}).get("nameWithOwner") or ""
    me_l = (me or "").lower()
    asked = [(n.get("requestedReviewer") or {}) for n in _nodes(pr.get("reviewRequests"))]
    direct = any(a.get("__typename") == "User" and (a.get("login") or "").lower() == me_l for a in asked)
    teams = [a for a in asked if a.get("__typename") == "Team"]
    team = None
    if requested and not direct and teams:
        team = teams[0].get("name") or teams[0].get("slug")
    head = pr.get("headRefOid")
    # Your submitted reviews (a pending one has no submittedAt), latest last; latestReviews keeps yours on a busy PR.
    mine = sorted({(r.get("submittedAt"), (r.get("commit") or {}).get("oid"), r.get("state"))
                   for kind in ("reviews", "latestReviews") for r in _nodes(pr.get(kind))
                   if ((r.get("author") or {}).get("login") or "").lower() == me_l and r.get("submittedAt")},
                  key=lambda r: r[0])
    reviewed = "never" if not mine else "since_push" if any(oid == head for _, oid, _ in mine) else "before_push"
    last = mine[-1] if mine else None
    new = new_commits(pr, head, last)
    if requested:
        why = "asked you" if direct or not teams else "asked %s" % team
    elif assigned:
        why = "assigned to you"
    else:
        # Only a review you started and never submitted (GitHub's search counts it as reviewed by you).
        why = MY_REVIEW.get(last[2] or "", "you reviewed it") if last else "you started a review"
    turn = "yours" if requested or not last or new else "author"
    events = [e.get("createdAt") for e in _nodes(pr.get("timelineItems")) if e.get("createdAt")]
    commit = (_nodes(pr.get("commits")) or [{}])[0].get("commit") or {}
    # The tile's age: since your turn came (asked, assigned, or the author's latest push), or since your review.
    since = events + ([commit["committedDate"]] if new and commit.get("committedDate") else [])
    at = (max(since) if since else pr.get("updatedAt")) if turn == "yours" else last[0]
    rollup = ((commit.get("statusCheckRollup") or {}).get("state") or "").upper()
    checks = {"SUCCESS": "passing", "FAILURE": "failing", "ERROR": "failing", "PENDING": "pending",
              "EXPECTED": "pending"}.get(rollup, "none")
    return {"key": key_of(repo, pr.get("number")), "repo": repo, "number": pr.get("number"), "title": pr.get("title"),
            "url": pr.get("url"), "author": (pr.get("author") or {}).get("login"), "updated": pr.get("updatedAt"),
            "created": pr.get("createdAt"), "draft": bool(pr.get("isDraft")), "why": why, "team": team,
            "files": pr.get("changedFiles"), "additions": pr.get("additions"), "deletions": pr.get("deletions"),
            "checks": checks, "labels": [l.get("name") for l in _nodes(pr.get("labels")) if l.get("name")],
            "reviewed": reviewed, "re_requested": bool(requested and mine), "new_commits": new, "turn": turn,
            "requested_at": at, "head": head, "card": None, "sso": pr.get("sso")}


def new_commits(pr, head, last):
    """How many commits the author pushed after your latest review (`last`: (submittedAt, commit oid, state)): those
    after the commit you reviewed, else (a force-push, or more than the last 30) those committed after you
    submitted it, and at least one when the head is not what you reviewed."""
    if not last or not head or last[1] == head:
        return 0
    recent = [(n.get("commit") or {}) for n in _nodes(pr.get("recent"))]
    oids = [c.get("oid") for c in recent]
    if last[1] and last[1] in oids:
        return len(oids) - 1 - oids.index(last[1])
    return max(1, sum(1 for c in recent if (c.get("committedDate") or "") > (last[0] or "")))


def yours(data, alone=None):
    """Your own open PRs that wait on you: {url (lowercased): {key, url, waiting, changes_requested}}. `waiting` counts
    the unresolved review threads where someone other than you has the last word, as `flow address` lists them (on a
    repository only you can push to, by `alone(owner/name)`, also the ones you started and nobody answered); `threads`
    holds their keys (`<thread id>-<last comment id>`, as `flow address` keys them), for Inbox.get to leave out the
    ones you skipped."""
    me = (((data or {}).get("viewer") or {}).get("login") or "").lower()
    out = {}
    for pr in _nodes((data or {}).get("mine")):
        if not pr.get("url"):
            continue
        threads, repo, only = [], (pr.get("repository") or {}).get("nameWithOwner") or "", None
        for th in _nodes(pr.get("reviewThreads")):
            last = (_nodes(th.get("comments")) or [{}])[-1]
            who = ((last.get("author") or {}).get("login") or "ghost").lower()
            if th.get("isResolved") or not last:
                continue
            if who == me:
                # Asked once per PR, and only when one of its threads is yours alone.
                if (th.get("comments") or {}).get("totalCount") != 1 or not alone or "/" not in repo:
                    continue
                if only is None:
                    only = bool(alone(repo))
                if not only:
                    continue
            threads.append("%s-%s" % (th.get("id"), last.get("databaseId")) if th.get("id") else None)
        changes = pr.get("reviewDecision") == "CHANGES_REQUESTED"
        if threads or changes:
            out[pr["url"].lower()] = {"key": key_of((pr.get("repository") or {}).get("nameWithOwner") or "",
                                                    pr.get("number")),
                                      "url": pr["url"], "waiting": len(threads), "changes_requested": changes,
                                      "threads": threads}
    return out


def entries(data):
    """Every PR in the query's answer, newest first, each once (asked of you wins over assigned to you, and both over
    reviewed by you). Never your own PR: people assign their PRs to themselves, and GitHub's search (the fallback for
    an organization's PRs behind SAML) cannot leave them out; they are in `mine`, not here."""
    me = ((data or {}).get("viewer") or {}).get("login")
    found = {}
    assigned = {key_of((p.get("repository") or {}).get("nameWithOwner"), p.get("number"))
                for p in _nodes((data or {}).get("assigned"))}
    for kind in ("requested", "assigned", "reviewed"):
        for pr in _nodes((data or {}).get(kind)):
            if not pr.get("number") or not (pr.get("repository") or {}).get("nameWithOwner"):
                continue
            if me and ((pr.get("author") or {}).get("login") or "").lower() == me.lower():
                continue
            k = key_of(pr["repository"]["nameWithOwner"], pr["number"])
            if k not in found:
                found[k] = entry(pr, me, kind == "requested", k in assigned)
    return sorted(found.values(), key=lambda e: e.get("updated") or "", reverse=True), me


def preview(owner, name, number):
    """GET /api/reviews/inbox/<owner>/<name>/<number>: the description, the files changed by path (with their
    folders), the checks, the reviewers and how much has been said - read through gh only."""
    data, errors, problem = gh_graphql(PREVIEW, {"owner": owner, "name": name, "number": int(number)})
    if problem:
        raise InboxError(401 if problem.get("signed_in") is False else 502, problem["error"],
                         "signed_out" if problem.get("signed_in") is False else "gh_failed")
    pr = ((data or {}).get("repository") or {}).get("pullRequest")
    if not isinstance(pr, dict) and any(saml(e) for e in errors):
        raise InboxError(403, "%s uses single sign-on, so gh can't read this PR's details or its diff until you sign "
                              "in there once." % owner, "sso")
    if not isinstance(pr, dict):
        raise InboxError(404, "no PR %s/%s#%s that gh can read" % (owner, name, number) + (
            ": %s" % org_errors(errors)[0]["error"] if errors else ""), "not_found")
    files = [{"path": f.get("path"), "additions": f.get("additions"), "deletions": f.get("deletions")}
             for f in _nodes(pr.get("files")) if f.get("path")]
    commit = (_nodes(pr.get("commits")) or [{}])[0].get("commit") or {}
    rollup = commit.get("statusCheckRollup") or {}
    checks = []
    for c in _nodes(rollup.get("contexts")):
        if c.get("__typename") == "CheckRun":
            state = (c.get("conclusion") or c.get("status") or "").lower()
            checks.append({"name": c.get("name"), "state": state, "url": c.get("detailsUrl")})
        elif c.get("context"):
            checks.append({"name": c.get("context"), "state": (c.get("state") or "").lower(), "url": c.get("targetUrl")})
    reviewers = [{"login": (n.get("requestedReviewer") or {}).get("login") or (n.get("requestedReviewer") or {}).get(
        "name"), "team": (n.get("requestedReviewer") or {}).get("__typename") == "Team", "state": "requested"}
        for n in _nodes(pr.get("reviewRequests"))]
    reviewers += [{"login": (r.get("author") or {}).get("login"), "team": False, "state": (r.get("state") or "").lower(),
                   "at": r.get("submittedAt")} for r in _nodes(pr.get("latestReviews"))]
    return {"key": key_of("%s/%s" % (owner, name), pr.get("number")), "repo": "%s/%s" % (owner, name),
            "number": pr.get("number"), "title": pr.get("title"), "url": pr.get("url"), "body": pr.get("body") or "",
            "head": pr.get("headRefOid"),
            "author": (pr.get("author") or {}).get("login"), "draft": bool(pr.get("isDraft")),
            "state": (pr.get("state") or "").lower(), "updated": pr.get("updatedAt"),
            "additions": pr.get("additions"), "deletions": pr.get("deletions"),
            "files_total": (pr.get("files") or {}).get("totalCount") or pr.get("changedFiles") or len(files),
            "files": files, "areas": areas(files),
            "checks": checks, "checks_state": (rollup.get("state") or "").lower() or None, "reviewers": reviewers,
            "conversation": ((pr.get("comments") or {}).get("totalCount") or 0)
            + ((pr.get("reviewThreads") or {}).get("totalCount") or 0)}


def areas(files):
    """The folders a PR touches, most changed first: [{area, files, changed}]; a file at the top level is its own
    area ("(top level)"). Two levels deep, as a reader groups a codebase."""
    by = {}
    for f in files:
        parts = (f.get("path") or "").split("/")
        area = "/".join(parts[:2]) + "/" if len(parts) > 2 else (parts[0] + "/" if len(parts) == 2 else "(top level)")
        a = by.setdefault(area, {"area": area, "files": 0, "changed": 0})
        a["files"] += 1
        a["changed"] += (f.get("additions") or 0) + (f.get("deletions") or 0)
    return sorted(by.values(), key=lambda a: (-a["changed"], a["area"]))


class Inbox:
    """The inbox of one flow home: the last answer, the background refresh, `seq`, and the hidden PRs (`state`, a
    JSON file of this machine's). `cards()` gives {pr url (lowercased): task} for the review cards that exist;
    `skipped()`, the keys of the review threads on your own PRs that you chose to skip (Reviewers said), which `mine`
    stops counting until the reviewer writes again (a new comment is a new key); `alone(owner/name)`,
    whether only you can push to that repository (yours())."""

    def __init__(self, state, cards, ask=None, every=EVERY, glances=None, skipped=None, alone=None, on_mine=None,
                 repeats=None):
        self.state = Path(state)
        # Called after each refresh with your PRs that wait on you (yours()), to handle their comments.
        self.on_mine = on_mine
        self.skipped = skipped or (lambda: set())
        # {thread key: the thread it asks the same as} (Reviewers said's `same_as`): one thing to address counts once.
        self.repeats = repeats or (lambda: {})
        self.alone = alone
        self.glances = glances
        self.cards = cards
        self.ask = ask or ask_github
        self.every = every
        self.seq = 0
        # Which answer this is, in the order they were put together (get): the app shows the newest it was given,
        # whichever of its requests brought it. Counts up from the clock, so it goes on across a restart.
        self.rev = int(time.time() * 1000)
        self.answering = threading.Lock()
        self.answer = None
        self.at = 0
        # When the PRs shown were last read well (`checked`), which a problem asking GitHub leaves where it was.
        self.read_at = 0
        self.seen = set()
        self.mine = {}
        self.lock = threading.Lock()
        self.changed = threading.Condition(self.lock)
        self.loop = None

    def hidden(self):
        try:
            data = json.loads(self.state.read_text())
        except (OSError, ValueError):
            return {}
        return {k: v for k, v in (data.get("hidden") or {}).items() if isinstance(v, str)} if isinstance(data, dict) \
            else {}

    def hide(self, key):
        parse_key(key)
        hidden = self.hidden()
        hidden[key] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        self.state.parent.mkdir(parents=True, exist_ok=True)
        self.state.write_text(json.dumps({"hidden": hidden}, indent=1) + "\n")
        return {"hidden": key}

    def refresh(self):
        """Asks GitHub now; moves `seq` when a PR arrives that was not there before. A problem asking (GitHub not
        answering, a timeout) keeps the PRs last read, marked `stale`, with `checked` still when they were read: the
        list only empties when GitHub says so. Signed out is real, and clears it."""
        data, errors, problem = self.ask()
        if problem:
            signed_in = problem.get("signed_in", True)
            with self.lock:
                last = self.answer if signed_in and self.answer and self.answer.get("prs") else None
            answer = dict({"signed_in": signed_in, "error": problem["error"], "fix": problem.get("fix")},
                          prs=list(last["prs"]) if last else [], errors=list(last.get("errors") or []) if last else [],
                          stale=bool(last))
            found, me, mine = list(answer["prs"]), (last or {}).get("login"), None
        else:
            found, me = entries(data)
            mine = yours(data, self.alone)
            answer = {"signed_in": True, "error": None, "fix": None, "errors": org_errors(errors), "prs": found}
        with self.lock:
            # A PR arriving is news when it is your turn: asked, assigned, or pushed to since your review.
            yours_now = {e["key"] for e in found if e.get("turn") != "author"}
            new = yours_now - self.seen
            # A reviewer who comments again on your own PR is news too.
            said = mine is not None and any(m["waiting"] > (self.mine.get(u) or {}).get("waiting", 0)
                                            or (m["changes_requested"] and not (self.mine.get(u) or {}).get(
                                                "changes_requested")) for u, m in mine.items())
            if new or said:
                self.seq += 1
            if mine is not None:
                self.mine = mine
            # Once it is the author's turn, a PR is news again when it comes back to you.
            self.seen = (self.seen | yours_now) - {e["key"] for e in found if e.get("turn") == "author"}
            self.answer = dict(answer, login=me)
            self.at = time.time()
            if not answer.get("stale"):
                self.read_at = self.at
            self.changed.notify_all()
        if mine is not None and self.on_mine:
            try:
                self.on_mine(mine)
            except Exception:  # noqa: BLE001 - the inbox answers whatever happens to the comments' handling
                pass
        # Nothing is read ahead: a PR costs nothing until the person asks what it changes or starts its review.
        return self.answer

    def settle(self, url, live_keys, at=None, gone=()):
        """What a read of one of your PRs' threads newer than the inbox's own (`at`, epoch seconds, now by default)
        found: of the keys the inbox counts for that PR (`mine`), those not in `live_keys` (None: every key the inbox
        has) or in `gone` are no longer waiting on you (answered here or on GitHub, resolved), and go now rather than at
        the next refresh, so the banner agrees with the comments tab. It only ever drops: a key the read has and the
        inbox does not is left to the inbox's own refresh, and a read older than the inbox's last refresh changes
        nothing (that refresh may have seen a newer comment). Moves `seq` and wakes the waiters when it dropped any.
        Returns how many it dropped."""
        at = time.time() if at is None else at
        u = (url or "").lower()
        with self.lock:
            m = self.mine.get(u)
            if not m or at <= self.at:
                return 0
            live = None if live_keys is None else set(live_keys)
            keep = [k for k in m.get("threads") or [] if (live is None or k in live) and k not in set(gone)]
            dropped = len(m.get("threads") or []) - len(keep)
            if not dropped:
                return 0
            self.mine = dict(self.mine, **{u: dict(m, threads=keep, waiting=len(keep))})
            self.seq += 1
            self.changed.notify_all()
            return dropped

    def get(self, fresh=False, after=None, wait=0):
        """The inbox as GET /api/reviews/inbox answers it. `after` and `wait`: wait up to `wait` seconds (WAIT_MAX at
        most) for `seq` to move past `after` before answering."""
        self.start()
        if fresh or self.answer is None or time.time() - self.at > self.every:
            self.refresh()
        if after is not None and wait:
            deadline = time.time() + min(float(wait), WAIT_MAX)
            with self.lock:
                while self.seq <= after and time.time() < deadline:
                    self.changed.wait(max(0.0, deadline - time.time()))
        # One answer is put together at a time, each numbered as it starts (`rev`): a later number never holds an
        # earlier state of the PRs, the cards or what is hidden.
        with self.answering:
            return self.answered()

    def answered(self):
        """The inbox as it is now, numbered (get)."""
        with self.lock:
            answer, seq, at = dict(self.answer), self.seq, (self.read_at if self.answer.get("stale") else self.at)
            self.rev = rev = max(self.rev + 1, int(time.time() * 1000))
        cards = self.cards()
        hidden = self.hidden()
        prs, gone = [], 0
        for e in answer.get("prs") or []:
            e = dict(e, card=cards.get((e.get("url") or "").lower()),
                     underneath=self.glances.flags(e["key"], e.get("head")) if self.glances else None)
            if e["key"] in hidden and (e.get("requested_at") or "") <= hidden[e["key"]]:
                gone += 1
                continue
            prs.append(e)
        with self.lock:
            mine = list(self.mine.values())
        skipped, repeats = self.skipped(), self.repeats()
        # A thread that asks the same as another still waiting is one thing to address with it, never one more.
        mine = [dict({k: v for k, v in m.items() if k != "threads"},
                     waiting=sum(1 for k in m["threads"] if k not in skipped and not (
                         repeats.get(k) and repeats[k] in m["threads"])))
                for m in mine]
        mine = [m for m in mine if m["waiting"] or m["changes_requested"]]
        return dict(answer, prs=prs, hidden=gone, seq=seq, rev=rev,
                    count=sum(1 for e in prs if not e["card"] and e.get("turn") != "author"),
                    checked=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at)), mine=mine)

    def start(self):
        """The background refresh, every `every` seconds from now on."""
        with self.lock:
            if self.loop and self.loop.is_alive():
                return

            def loop():
                while True:
                    time.sleep(self.every)
                    try:
                        self.refresh()
                    except Exception:  # noqa: BLE001 - the next turn asks again
                        pass
            self.loop = threading.Thread(target=loop, daemon=True)
            self.loop.start()


# ---------------------------------------------------------------------------------------------- what it changes
# A PR's glance (GET /api/reviews/inbox/<owner>/<name>/<number>/glance): 2 to 4 plain sentences on what it changes in
# behaviour, from its description and diff (skills/glance-pr, a cheap read-only Claude run), and what it changes
# underneath: the database, the API, config, permissions, dependencies, each "changed" or not. The diff comes through
# `gh api` (DIFF_MAX at most), never a clone; the answer is kept per head commit.

DIFF_MAX = 200000
GLANCE_TIMEOUT = 240
AREAS = ("database", "api", "config", "permissions", "dependencies")
SKILL = Path(__file__).resolve().parent.parent / "skills" / "glance-pr" / "SKILL.md"
DEFAULTS = Path(__file__).resolve().parent.parent / "config.defaults.json"

_DB_PATH = re.compile(r"(^|/)(migrations?|migrate|alembic|db/migrate)/|\.sql$|(^|/)(schema\.(rb|prisma|sql)|structure\.sql"
                      r"|models?\.py)$|\.prisma$", re.I)
_DB_LINE = [(re.compile(r"\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?[`\"]?([\w.]+)", re.I), "new table %s"),
            (re.compile(r"\balter\s+table\s+(?:if\s+exists\s+)?[`\"]?([\w.]+)", re.I), "changes table %s"),
            (re.compile(r"\bdrop\s+table\s+(?:if\s+exists\s+)?[`\"]?([\w.]+)", re.I), "drops table %s"),
            (re.compile(r"\bcreate\s+(?:unique\s+)?index\s+(?:if\s+not\s+exists\s+)?[`\"]?([\w.]+)", re.I), "new index %s"),
            (re.compile(r"\bcreate_table\s*\(?\s*[:\"']([\w.]+)"), "new table %s"),
            (re.compile(r"\badd_column\s*\(?\s*[:\"']([\w.]+)[\"']?\s*,\s*[:\"']([\w.]+)"), "new column %s.%s"),
            (re.compile(r"\bop\.create_table\(\s*[\"']([\w.]+)"), "new table %s"),
            (re.compile(r"\bop\.add_column\(\s*[\"']([\w.]+)[\"']\s*,\s*sa\.Column\(\s*[\"']([\w.]+)"), "new column %s.%s")]
_ROUTE = [re.compile(r"\b(?:app|router|route|routes|api|server|r)\.(get|post|put|patch|delete)\(\s*['\"`]([^'\"`]+)", re.I),
          re.compile(r"@\w+\.(get|post|put|patch|delete|route)\(\s*['\"]([^'\"]+)"),
          re.compile(r"@(Get|Post|Put|Patch|Delete|Request)Mapping\(\s*(?:value\s*=\s*|path\s*=\s*)?\"([^\"]+)\""),
          re.compile(r"@(Get|Post|Put|Patch|Delete)\(\s*['\"]([^'\"]*)['\"]"),
          re.compile(r"^\s*(get|post|put|patch|delete)\s+['\"](/[^'\"]*)['\"]"),
          re.compile(r"\.(GET|POST|PUT|PATCH|DELETE|HandleFunc)\(\s*\"(/[^\"]*)\""),
          re.compile(r"\b(re_path|path)\(\s*r?['\"]([^'\"]+/[^'\"]*)['\"]")]
_API_PATH = re.compile(r"(^|/)(openapi|swagger)[^/]*\.(ya?ml|json)$|\.proto$|(^|/)schema\.graphql$", re.I)
_CONFIG_PATH = re.compile(r"(^|/)\.env(\.[\w-]+)?$|(^|/)(config|settings)(/|\.(py|ya?ml|json|toml|ts|js)$)|(^|/)("
                          r"docker-compose[\w.-]*\.ya?ml|Dockerfile|values[\w.-]*\.ya?ml)$|\.tf$", re.I)
_ENV_READ = re.compile(r"process\.env\.([A-Z][A-Z0-9_]+)|process\.env\[['\"]([A-Z][A-Z0-9_]+)|os\.environ(?:\.get)?\(?\[?\s*"
                       r"['\"]([A-Z][A-Z0-9_]+)|os\.getenv\(\s*['\"]([A-Z][A-Z0-9_]+)|ENV\[\s*['\"]([A-Z][A-Z0-9_]+)"
                       r"|\benv\(\s*['\"]([A-Z][A-Z0-9_]+)")
_PERM_PATH = re.compile(r"(^|/)[^/]*(permission|polic(y|ies)|rbac|acl|authori[sz])[^/]*$", re.I)
_PERM_LINE = re.compile(r"\b(permissions?|authori[sz]e[ds]?|rbac|is_?admin|require_?role|has_?role|hasPermission|"
                        r"@PreAuthorize|login_required|can\?)\b", re.I)
_DEP_FILES = re.compile(r"(^|/)(package\.json|requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|go\.mod|Gemfile|Cargo\.toml"
                        r"|pom\.xml|build\.gradle(\.kts)?|composer\.json|mix\.exs)$")
_LOCK_FILES = re.compile(r"(^|/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|poetry\.lock|Pipfile\.lock|Gemfile\.lock|"
                         r"go\.sum|Cargo\.lock|composer\.lock|mix\.lock)$")
_DEP_LINE = re.compile(r"^\s*\"(@?[\w.@/-]+)\"\s*:\s*\"([~^<>=]*\s*\d[\w.+-]*)\"")
_REQ_LINE = re.compile(r"^\s*([A-Za-z0-9_.-]+)\s*(?:==|>=|~=)\s*([\w.+-]+)")


def fetch_diff(owner, name, number, limit=DIFF_MAX, timeout=GH_TIMEOUT):
    """(text, truncated, error): the PR's diff through `gh api` (the diff media type), at most `limit` bytes."""
    args = ["gh", "api", "-H", "Accept: application/vnd.github.v3.diff", "repos/%s/%s/pulls/%d" % (owner, name, number)]
    try:
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                             env=dict(os.environ, GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1"))
    except FileNotFoundError:
        return "", False, "GitHub's command line tool (gh) is not installed."
    out, truncated, deadline = b"", False, time.time() + timeout
    try:
        while time.time() < deadline:
            chunk = p.stdout.read1(65536) if hasattr(p.stdout, "read1") else p.stdout.read(65536)
            if not chunk:
                break
            out += chunk
            if len(out) > limit:
                out, truncated = out[:limit], True
                break
        else:
            truncated = True
    finally:
        if p.poll() is None:
            p.kill()
        err = p.stderr.read().decode("utf-8", "replace") if p.stderr else ""
        p.wait()
    if not out and p.returncode:
        return "", False, last_line(err) or "gh exited %d" % p.returncode
    return out.decode("utf-8", "replace"), truncated, None


def parse_diff(text):
    """{path: {"plus": [lines], "minus": [lines]}} from a unified diff."""
    files, cur = {}, None
    for line in (text or "").splitlines():
        if line.startswith("diff --git "):
            m = re.match(r"diff --git a/(.+?) b/(.+)$", line)
            cur = files.setdefault(m.group(2) if m else line[11:], {"plus": [], "minus": []})
        elif cur is None or line.startswith("+++ ") or line.startswith("--- "):
            continue
        elif line.startswith("+"):
            cur["plus"].append(line[1:])
        elif line.startswith("-"):
            cur["minus"].append(line[1:])
    return files


def _routes(lines):
    out = set()
    for line in lines:
        for rx in _ROUTE:
            m = rx.search(line)
            if m:
                method = m.group(1).upper()
                out.add(("ANY" if method in ("ROUTE", "REQUEST", "HANDLEFUNC", "PATH", "RE_PATH") else method,
                         m.group(2)))
                break
    return out


def underneath(paths, parsed):
    """What a PR changes underneath, read from its paths and diff: {area: {changed, what: [short lines]}} for the
    database, the API, config, permissions and dependencies. Conservative: a line names what it found."""
    found = {a: [] for a in AREAS}

    def add(area, what):
        if what not in found[area] and len(found[area]) < 6:
            found[area].append(what)
    for path in paths:
        d = parsed.get(path) or {"plus": [], "minus": []}
        if _DB_PATH.search(path):
            hits = 0
            for line in d["plus"]:
                for rx, words in _DB_LINE:
                    m = rx.search(line)
                    if m:
                        add("database", words % m.groups())
                        hits += 1
            if not hits or re.search(r"migrat", path, re.I):
                add("database", "%s %s" % ("migration" if re.search(r"migrat|alembic", path, re.I) else "schema",
                                           path.rsplit("/", 1)[-1]))
        plus, minus = _routes(d["plus"]), _routes(d["minus"])
        for method, route in sorted(plus - minus):
            add("api", "%s %s added" % (method, route))
        for method, route in sorted(minus - plus):
            add("api", "%s %s removed" % (method, route))
        if _API_PATH.search(path):
            add("api", "%s changed" % path.rsplit("/", 1)[-1])
        if _CONFIG_PATH.search(path):
            add("config", "%s changed" % path.rsplit("/", 1)[-1])
        reads = lambda lines: {next(g for g in m.groups() if g) for l in lines for m in _ENV_READ.finditer(l)}
        for var in sorted(reads(d["plus"]) - reads(d["minus"])):
            add("config", "reads %s" % var)
        if _PERM_PATH.search(path) or any(_PERM_LINE.search(l) for l in d["plus"] + d["minus"]):
            add("permissions", "permission checks in %s" % path)
        if _LOCK_FILES.search(path):
            continue
        if _DEP_FILES.search(path):
            rx = _DEP_LINE if path.endswith(".json") else _REQ_LINE
            new = {m.group(1): m.group(2) for m in (rx.match(l) for l in d["plus"]) if m}
            old = {m.group(1): m.group(2) for m in (rx.match(l) for l in d["minus"]) if m}
            for dep in sorted(set(new) | set(old)):
                if dep in ("version", "name"):
                    continue
                if dep in new and dep in old and new[dep] != old[dep]:
                    add("dependencies", "%s %s → %s" % (dep, old[dep].lstrip("^~=<> "), new[dep].lstrip("^~=<> ")))
                elif dep in new and dep not in old:
                    add("dependencies", "adds %s %s" % (dep, new[dep].lstrip("^~=<> ")))
                elif dep in old and dep not in new:
                    add("dependencies", "removes %s" % dep)
            if not new and not old and not path.endswith("package.json"):
                add("dependencies", "%s changed" % path.rsplit("/", 1)[-1])
    return {a: {"changed": bool(found[a]), "what": found[a]} for a in AREAS}


def model_args(config_dir=None, label="glance-pr"):
    """--model and --effort for the glance, from `claude_models` (config.defaults.json, then the user's config.json),
    matched as bin/flow matches a stage's label."""
    models = {}
    for f in (DEFAULTS, Path(config_dir) / "config.json" if config_dir else None):
        try:
            models.update(json.loads(Path(f).read_text()).get("claude_models") or {}) if f else None
        except (OSError, ValueError, AttributeError):
            pass
    key = label if label in models else max((k for k in models if label.startswith(k)), key=len, default=None)
    spec = models.get(key) or {}
    return (["--model", spec["model"]] if spec.get("model") else []) + (
        ["--effort", spec["effort"]] if spec.get("effort") else [])


def glance_runner(config_dir=None):
    """The tool the glance runs on when the person chose one other than Claude for it (lib/flowrunners.py, the
    glance being a Default step), with its model; None for Claude, which runs as it always has."""
    settings = {}
    for f in (DEFAULTS,) + ((Path(config_dir) / "config.json", Path(config_dir) / "machine.json") if config_dir else ()):
        try:
            data = json.loads(Path(f).read_text())
            settings.update(data if isinstance(data, dict) else {})
        except (OSError, ValueError):
            pass
    import sys
    lib = str(Path(__file__).resolve().parent)
    if lib not in sys.path:
        sys.path.insert(0, lib)
    import flowrunners
    choice = flowrunners.resolve(settings, "glance-pr")
    return None if choice.runner == "claude" else choice


def agent_answer(text):
    """The JSON object at the end of the agent's final message (a ```json block, or the last {...})."""
    text = text or ""
    blocks = re.findall(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.S)
    if not blocks and "{" in text:
        blocks = [text[text.find("{"):text.rfind("}") + 1]]
    for raw in reversed(blocks):
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                return data
        except ValueError:
            continue
    return None


class Glances:
    """Each PR's glance, kept in `folder` per head commit. `get()` gives the one there is, and starts one only when the
    person asks (Read what it changes): nothing is read ahead, so a PR that is not for them costs nothing."""

    def __init__(self, folder, config_dir=None, claude=None):
        self.folder = Path(folder)
        self.config_dir = config_dir
        self.claude = claude or os.environ.get("FLOW_CLAUDE_BIN", "claude")
        self.lock = threading.Lock()
        self.running = {}
        # Each running glance's progress (lib/flowprogress.py), for the preview's line while it reads.
        self.progress = {}

    def path(self, key, head):
        owner, name, number = parse_key(key)
        return self.folder / ("%s__%s__%d__%s.json" % (owner, name, number, re.sub(r"[^0-9a-f]", "", head or "")[:40]))

    def cached(self, key, head):
        if not head:
            return None
        try:
            data = json.loads(self.path(key, head).read_text())
        except (OSError, ValueError):
            return None
        return data if isinstance(data, dict) else None

    def flags(self, key, head):
        """{area: true|false} for a tile, when its glance is done for this head; else None."""
        g = self.cached(key, head)
        if not g or g.get("state") != "ready":
            return None
        return {a: bool((g.get("underneath") or {}).get(a, {}).get("changed")) for a in AREAS}

    def get(self, key, head=None, start=True):
        """The glance for the PR's head (read from GitHub when not given): ready, running, or failed with why."""
        owner, name, number = parse_key(key)
        if head is None:
            head = preview(owner, name, number).get("head")
        g = self.cached(key, head)
        if g and (g.get("state") == "ready" or not start):
            return g
        with self.lock:
            if key in self.running:
                return {"state": "running", "head": self.running[key], "key": key, "working": self.working(key)}
            if g and g.get("state") == "failed" and time.time() - g.get("at_s", 0) < 60:
                return g
            if not start:
                return {"state": "none", "head": head, "key": key}
            self.running[key] = head
        threading.Thread(target=self._run, args=(key, head), daemon=True).start()
        return {"state": "running", "head": head, "key": key, "working": self.working(key)}

    def working(self, key):
        """The running glance's progress, as status says it (flowprogress.judge), or None."""
        import flowprogress
        p = self.progress.get(key)
        return flowprogress.judge(p.event()) if p else None

    def _run(self, key, head):
        import flowprogress
        progress = self.progress[key] = flowprogress.Progress("glance", flowprogress.STEPS["glance"])
        try:
            g = self.make(key, head)
            progress.end("done")
        except Exception as e:  # noqa: BLE001 - kept as failed, with why, and tried again later
            progress.end("failed")
            g = {"state": "failed", "error": str(e) or type(e).__name__}
        g = dict(g, key=key, head=head, at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), at_s=time.time())
        try:
            self.folder.mkdir(parents=True, exist_ok=True)
            self.path(key, head).write_text(json.dumps(g, indent=1) + "\n")
        finally:
            with self.lock:
                self.running.pop(key, None)
                self.progress.pop(key, None)

    def make(self, key, head):
        """Reads the PR and its diff from GitHub, finds what changes underneath, then asks the glance-pr skill for the
        sentences (the flags it adds join those found here)."""
        owner, name, number = parse_key(key)
        pr = preview(owner, name, number)
        diff, truncated, error = fetch_diff(owner, name, number)
        parsed = parse_diff(diff)
        paths = list(parsed) or [f["path"] for f in pr.get("files") or []]
        found = underneath(paths, parsed)
        work = self.folder / "runs" / ("%s__%s__%d" % (owner, name, number))
        work.mkdir(parents=True, exist_ok=True)
        (work / "pr.json").write_text(json.dumps({
            "repo": pr["repo"], "number": number, "title": pr.get("title"), "author": pr.get("author"),
            "description": pr.get("body") or "", "files": pr.get("files"), "files_total": pr.get("files_total"),
            "diff_truncated": truncated, "diff_error": error, "underneath_found": found}, indent=1) + "\n")
        (work / "pr.diff").write_text(diff)
        if self.progress.get(key):
            self.progress[key].step(2)
        prompt = ("You are running unattended for flow's Review inbox. Nobody will answer questions.\n\n"
                  "Read and follow this skill: %s\n\nThe PR: %s (its title, description, files and what flow found "
                  "underneath). Its diff: %s%s. Your final message ends with the JSON block the skill describes."
                  % (SKILL, work / "pr.json", work / "pr.diff",
                     " (cut at %d bytes)" % DIFF_MAX if truncated else " (unavailable: %s)" % error if error else ""))
        choice = glance_runner(self.config_dir)
        if choice is None:
            # The PR's text is someone else's words, read before anyone looked at it: the run gets the three tools
            # that read files and no MCP server (the person's own connect to mail, chat and trackers, a way out for
            # what an injected instruction finds on disk).
            cmd = [self.claude, "-p"] + model_args(self.config_dir) + [
                "--tools", "Read,Grep,Glob", "--strict-mcp-config", "--disallowedTools", "Bash,Edit,Write,MultiEdit,NotebookEdit,WebFetch,WebSearch,Task",
                "--dangerously-skip-permissions", "--output-format", "text", prompt]
            stdin, env, answer_file = None, None, None
        else:
            # Another tool (the person's Default role, lib/flowrunners.py), read-only, its final message kept in a file.
            import flowrunners
            answer_file = work / "answer.md"
            if answer_file.exists():
                answer_file.unlink()
            command = flowrunners.runner(choice.runner).command(flowrunners.Run(
                prompt, work, model=choice["model"], effort=choice["effort"], mode="result", out_file=answer_file,
                read_only=True, scratch=work))
            cmd, stdin, env = command.argv, command.stdin, dict(os.environ, **command.env)
        try:
            r = subprocess.run(cmd, cwd=str(work), capture_output=True, text=True, timeout=GLANCE_TIMEOUT,
                               input=stdin, env=env, **({} if stdin is not None else {"stdin": subprocess.DEVNULL}))
        except FileNotFoundError:
            raise InboxError(502, "%s is not installed on this machine." % (
                "Claude" if choice is None else flowrunners.runner(choice.runner).title), "no_claude")
        except subprocess.TimeoutExpired:
            raise InboxError(504, "Reading the diff took longer than %d seconds." % GLANCE_TIMEOUT, "timeout")
        said = r.stdout if answer_file is None else (answer_file.read_text() if answer_file.exists() else "")
        answer = agent_answer(said) if r.returncode == 0 else None
        if not answer or not isinstance(answer.get("summary"), list):
            raise InboxError(502, "The glance did not answer%s." % (
                ": " + last_line(r.stderr or r.stdout) if r.returncode else " in the expected form"), "glance_failed")
        said = answer.get("underneath") if isinstance(answer.get("underneath"), dict) else {}
        out = {}
        for a in AREAS:
            s = said.get(a) if isinstance(said.get(a), dict) else {}
            what = [str(w)[:160] for w in (s.get("what") or []) if str(w).strip()][:6] if isinstance(
                s.get("what"), list) else []
            out[a] = {"changed": bool(found[a]["changed"] or s.get("changed")),
                      "what": what or found[a]["what"]}
        # A model's reading of the description and diff before anyone reviewed it: never checked against the code, and
        # the app says so beside it.
        return {"state": "ready", "summary": [str(x).strip()[:400] for x in answer["summary"] if str(x).strip()][:4],
                "underneath": out, "truncated": truncated, "diff_error": error, "verified": "unchecked"}
