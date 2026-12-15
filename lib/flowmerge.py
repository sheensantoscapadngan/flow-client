"""Merge: a card's PRs merged from the app (app/docs/design.md section 23, `flow merge`).

`readiness(prs)` says whether every open PR of the card can be merged now by the person, as GitHub has it: approved,
checks green, no conflicts, not a draft, nothing a branch rule still waits for (mergeStateStatus CLEAN or HAS_HOOKS),
and the person can write to the repository. Being able to merge as an admin is not enough: an admin merge bypasses
the branch rules, and flow never does that. When one thing is missing, `why` says it in one plain line.

`merge(...)` merges them one at a time with the person's own gh, by a method the repository allows (its own default,
GitHub's viewerDefaultMergeMethod, unless the person picks another), each pinned to the head commit that was checked
(`--match-head-commit`), never with `--admin` or `--auto`. A card across repositories merges its other repositories'
PRs first, in the order they were added, then its own: the card's own repository is the one that uses what the others
add. The first failure stops it, and the answer says which PRs merged and which did not.

Nothing here runs unless the person confirmed (the app's confirm, or `--yes`); tests replace gh (PATH).
"""
import json
import re
import subprocess

import flowrepos

QUERY = """query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    nameWithOwner viewerPermission squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed viewerDefaultMergeMethod
    pullRequest(number: $number) {
      number url title state isDraft mergeable mergeStateStatus reviewDecision headRefOid baseRefName
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
    }
  }
}"""
METHODS = {"SQUASH": "squash", "MERGE": "merge", "REBASE": "rebase"}
FLAGS = {"squash": "--squash", "merge": "--merge", "rebase": "--rebase"}
WRITERS = ("ADMIN", "MAINTAIN", "WRITE")
PR_URL = re.compile(r"^https://github\.com/([^/\s]+)/([^/\s]+)/pull/(\d+)")


class MergeError(Exception):
    def __init__(self, message, reason=None):
        Exception.__init__(self, message)
        self.reason = reason


def gh(args, timeout=60):
    try:
        return flowrepos.gh(args, timeout=timeout)
    except flowrepos.RepoError as e:
        raise MergeError(str(e), e.reason)


def look(url):
    """One PR and its repository's merge settings, as GitHub has them now."""
    m = PR_URL.match(url or "")
    if not m:
        raise MergeError("%r is not a GitHub PR" % url, "bad_pr")
    r = gh(["api", "graphql", "-f", "query=%s" % QUERY, "-f", "owner=%s" % m.group(1), "-f", "name=%s" % m.group(2),
            "-F", "number=%s" % m.group(3)])
    try:
        body = json.loads(r.stdout or "null")
    except ValueError:
        body = None
    repo = ((body or {}).get("data") or {}).get("repository") if isinstance(body, dict) else None
    if r.returncode != 0 or not isinstance(repo, dict) or not isinstance(repo.get("pullRequest"), dict):
        said = flowrepos.gh_problem(r) if r.returncode != 0 else "GitHub has no such PR"
        raise MergeError("could not read %s: %s" % (url, said), "gh_failed")
    return repo


def check(repo):
    """{ready, why, can_merge, methods, method, ...} for one PR from look(): `why` names the first thing missing."""
    pr = repo["pullRequest"]
    methods = [m for m, allowed in (("squash", repo.get("squashMergeAllowed")), ("merge", repo.get("mergeCommitAllowed")),
                                    ("rebase", repo.get("rebaseMergeAllowed"))) if allowed]
    default = METHODS.get(repo.get("viewerDefaultMergeMethod") or "")
    rollup = (((((pr.get("commits") or {}).get("nodes") or [{}])[0] or {}).get("commit") or {}).get(
        "statusCheckRollup") or {}).get("state")
    state, merge_state = (pr.get("state") or "").upper(), (pr.get("mergeStateStatus") or "").upper()
    can_merge = (repo.get("viewerPermission") or "").upper() in WRITERS
    base = pr.get("baseRefName") or "the base branch"
    if state == "MERGED":
        why = None
    elif state == "CLOSED":
        why = "It is closed"
    elif not can_merge:
        why = "You can't merge in %s" % repo.get("nameWithOwner")
    elif pr.get("isDraft") or merge_state == "DRAFT":
        why = "It is still a draft"
    elif pr.get("mergeable") == "CONFLICTING" or merge_state == "DIRTY":
        why = "It has conflicts with %s" % base
    elif pr.get("reviewDecision") == "CHANGES_REQUESTED":
        why = "A reviewer asked for changes"
    elif pr.get("reviewDecision") != "APPROVED":
        why = "It is waiting for an approval"
    elif rollup in ("FAILURE", "ERROR"):
        why = "Its checks are failing"
    elif rollup in ("PENDING", "EXPECTED"):
        why = "Its checks are still running"
    elif merge_state == "BEHIND":
        why = "It is behind %s; update its branch first" % base
    elif merge_state == "BLOCKED":
        why = "A branch rule still blocks it"
    elif pr.get("mergeable") != "MERGEABLE" or merge_state not in ("CLEAN", "HAS_HOOKS"):
        why = "GitHub is still working out whether it can merge; try again in a moment"
    elif not methods:
        why = "%s allows no merge method" % repo.get("nameWithOwner")
    else:
        why = None
    return {"repo": repo.get("nameWithOwner"), "number": pr.get("number"), "url": pr.get("url"),
            "title": pr.get("title"), "state": state.lower(), "ready": why is None and state == "OPEN",
            "why": why, "can_merge": can_merge, "methods": methods,
            "method": default if default in methods else (methods[0] if methods else None),
            "head": pr.get("headRefOid"), "base": pr.get("baseRefName")}


def order(prs):
    """The card's PRs in the order they merge: its other repositories' first, in the order they were added, then
    its own."""
    return [p for p in prs if not p.get("primary")] + [p for p in prs if p.get("primary")]


def readiness(prs, looker=look):
    """Whether the card's PRs can be merged now: {ready, why, can_merge, method, methods, prs: [check()...]}, `prs`
    in merge order, without the merged ones. `why` is the first missing thing, naming the PR on a card with
    several; `can_merge` is false when the person can't merge one of them (a review card then never offers it)."""
    rows = []
    for p in order([p for p in prs if p.get("url")]):
        try:
            rows.append(dict(check(looker(p["url"])), name=p.get("name")))
        except MergeError as e:
            rows.append({"repo": p.get("repo"), "number": p.get("number"), "url": p["url"], "name": p.get("name"),
                         "state": p.get("state"), "ready": False, "why": "GitHub didn't answer: %s" % e,
                         "can_merge": False, "methods": [], "method": None, "head": None})
    left = [r for r in rows if r["state"] != "merged"]
    if not left:
        return {"ready": False, "why": "It is merged" if rows else "This card has no PR yet", "can_merge": bool(rows),
                "method": None, "methods": [], "prs": []}
    first = next((r for r in left if not r["ready"]), None)
    many = len(left) > 1
    methods = [m for m in ("squash", "merge", "rebase") if all(m in r["methods"] for r in left)]
    method = left[-1]["method"] if left[-1]["method"] in methods else (methods[0] if methods else None)
    why = None
    if first:
        why = ("%s#%s: %s" % (first["repo"], first["number"], first["why"][0].lower() + first["why"][1:])
               if many else first["why"])
    elif not methods:
        why = "These repositories allow no merge method in common"
    return {"ready": not why, "why": why, "can_merge": all(r["can_merge"] for r in left), "method": method,
            "methods": methods, "prs": left}


def merge(prs, method=None, put=lambda line: None, looker=look):
    """Merges the card's open PRs in order with the person's gh. Each is checked again just before (the state can
    change between the confirm and the merge) and merged at the head that was checked. Answers {merged: [url],
    failed: {url, error} or None, left: [url]}; the first failure stops it."""
    ready = readiness(prs, looker)
    if method and method not in FLAGS:
        raise MergeError("the merge method is squash, merge or rebase", "bad_method")
    merged, left = [], [r["url"] for r in ready["prs"]]
    for row in ready["prs"]:
        fresh = dict(check(looker(row["url"])), name=row.get("name"))
        how = method or fresh["method"]
        if not fresh["ready"] or how not in fresh["methods"]:
            why = fresh["why"] or "%s does not allow %s merges" % (fresh["repo"], how)
            return {"merged": merged, "failed": {"url": row["url"], "error": why}, "left": left}
        put({"type": "flow", "event": "merging", "url": row["url"], "repo": fresh["repo"], "number": fresh["number"],
             "method": how})
        r = gh(["pr", "merge", row["url"], FLAGS[how], "--match-head-commit", fresh["head"]], timeout=300)
        if r.returncode != 0:
            return {"merged": merged, "failed": {"url": row["url"], "error": flowrepos.gh_problem(r)}, "left": left}
        merged.append(row["url"])
        left.remove(row["url"])
        put({"type": "flow", "event": "merged", "url": row["url"], "repo": fresh["repo"], "number": fresh["number"]})
    return {"merged": merged, "failed": None, "left": left}
