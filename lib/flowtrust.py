"""Whether Flow runs the code of a PR it reviews (app/docs/design.md section 6, "Whose code Flow runs").

Flow runs someone else's PR (its test pass, its app in a slot, the setup of how it runs) only when GitHub lists the
PR's author as the repository's OWNER, MEMBER or COLLABORATOR (the PR's `author_association`), or when the person
allowed it once for that card (`flow review --run-code`, the app's Run their code). Anyone else's code, and code whose
author Flow could not look up, is read and reviewed but not run. A review of a branch with no PR, and every build
card, runs as before. A card across repositories needs every PR on it to pass.
"""

TRUSTED = ("OWNER", "MEMBER", "COLLABORATOR")
SKIPPED = "untrusted_author"


def prs(state):
    """The PRs of a review card's state: its own, then each linked repository's, each a dict with `author` and
    `association` when Flow looked them up."""
    review = state.get("review") or {}
    out = [review["pr"]] if isinstance(review.get("pr"), dict) else []
    out += [l["pr"] for l in state.get("linked") or [] if isinstance(l, dict) and isinstance(l.get("pr"), dict)]
    return out


def verdict(state):
    """{allowed, by, authors, why} for a task's state: `by` is "member" (every author is trusted), "you" (the person
    allowed it), "no_pr" or "build"; `authors` the logins Flow does not trust; `why` the sentence that says why Flow
    has not run the code, None when it may."""
    state = state if isinstance(state, dict) else {}
    if (state.get("kind") or "build") != "review":
        return {"allowed": True, "by": "build", "authors": [], "why": None}
    review = state.get("review") or {}
    found = prs(state)
    untrusted = [p for p in found if p.get("association") not in TRUSTED]
    names = list(dict.fromkeys(p.get("author") or "The PR's author" for p in untrusted))
    if review.get("run_code"):
        return {"allowed": True, "by": "you", "authors": names, "why": None}
    if not found:
        return {"allowed": True, "by": "no_pr", "authors": [], "why": None}
    if not untrusted:
        return {"allowed": True, "by": "member", "authors": [], "why": None}
    return {"allowed": False, "by": None, "authors": names, "why": why(untrusted, names)}


def why(untrusted, names):
    """"<author> isn't a member of this repository, so Flow hasn't run their code.", or what Flow could not tell."""
    if len(names) > 1:
        return "%s aren't all members of these repositories, so Flow hasn't run their code." % (
            ", ".join(names[:-1]) + " and " + names[-1])
    if all(p.get("association") for p in untrusted):
        return "%s isn't a member of this repository, so Flow hasn't run their code." % names[0]
    return "Flow couldn't tell whether %s is a member of this repository, so it hasn't run their code." % names[0]
