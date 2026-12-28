"""A change's base branch, found in one place (app/docs/design.md section 36).

A card's base is the branch it was made on. It is kept on the card as the card is made (`start`, state.json's `base`:
{ref, commit}; a linked repository's on its link, `base_ref` and `base_commit`), and everything that asks which branch
a change is compared with, brought up to date with or opened into asks `of`. It answers with the first of these that is
in the repository here:

1. the base of the pull request the card is about: a review's (`review.base_ref`), or the one GitHub has for the card's
   own PR where the caller knows it (`pr`);
2. the one kept on the card, else, once that branch is gone, the one the person's settings name;
3. with nothing kept, the settings' `base_branches` where the person set them; on a card from before bases were kept,
   the branch Flow made its worktree from, as git's own log of the branch says, then `base_branches` as Flow ships it,
   which is what those cards were always compared with; then the remote's default branch, then main or master, then
   what git says the branch was made from.

A kept branch that is no longer there (deleted or renamed on the remote, then pruned here) never stops a read: the
change is measured from the commit where it last met that branch, and what needs the branch itself (Update, opening
the PR) says it is gone (`words`).

`named` is the only code that reads `base_branches` (tests/unit_test.py base_one_place_test).
"""
import collections
import json
import re
from pathlib import Path

# state.json's key for the card's own base, {ref, commit}: null when nothing said which branch it is.
KEY = "base"
DEFAULTS = Path(__file__).resolve().parent.parent / "config.defaults.json"

# What `of` answers. `ref`: the branch as git has it here (origin/main). `commit`: what to measure from in its place when
# it is None. `gone`: the kept branch that is not there any more, while nothing the person said replaces it. `listed`:
# the refs that may be the same base, `ref` among them, there or not (refs): a local main beside origin/main.
Base = collections.namedtuple("Base", "ref commit gone listed")


def git(args, cwd):
    """A question to git, answered once per status build (flowrepos.looked_up). One that times out raises: it is not
    known then whether a branch is there, and a base is never guessed from that."""
    import flowrepos
    return flowrepos.looked_up(["git"] + args, cwd=str(cwd), capture_output=True, text=True, timeout=60)


def there(worktree, ref):
    return bool(ref) and git(["rev-parse", "--verify", "-q", "--end-of-options", ref + "^{commit}"],
                             worktree).returncode == 0


def first(worktree, refs):
    return next((r for r in refs or [] if isinstance(r, str) and there(worktree, r)), None)


def named(settings):
    """(the settings' `base_branches`, whether the person set them): in the repository's own repo.json (`_own`, the keys
    it sets), or in their shared settings when those say something other than what Flow ships."""
    value = (settings or {}).get("base_branches")
    value = [b for b in value if isinstance(b, str) and b] if isinstance(value, list) else []
    if value and "base_branches" in settings.get("_own", ()):
        return value, True
    return value, bool(value) and value != json.loads(DEFAULTS.read_text()).get("base_branches")


def plain(ref):
    """The branch as people name it: release/4.2, not origin/release/4.2."""
    return re.sub(r"^origin/", "", ref) if ref else None


def default(worktree, settings=None, branch=None):
    """The base of a change nothing else is known about: the settings' where the person set them, else the remote's
    default branch, else main or master, else what git says `branch` was made from. None when none of them is there."""
    branches, theirs = named(settings)
    found = first(worktree, branches) if theirs else None
    if not found:
        head = git(["rev-parse", "--verify", "-q", "--symbolic-full-name", "refs/remotes/origin/HEAD"], worktree)
        head = re.sub(r"^refs/remotes/", "", head.stdout.strip()) if head.returncode == 0 else None
        found = first(worktree, ([head] if head else []) + ["origin/main", "origin/master", "main", "master"])
    return found or made_from(worktree, branch)


def made_from(worktree, branch):
    """The branch git says `branch` was made from: its log's first line, "branch: Created from origin/release/4.2",
    which `git branch`, `git switch -c` and `git worktree add -b` write and a push leaves as it is (unlike
    branch.<name>.merge, which a push points at the branch itself). None when it was made from HEAD, a commit or its own
    copy on the remote (a branch that was there first), when that branch is gone, or when git no longer keeps the
    line."""
    if not branch:
        return None
    log = git(["log", "-g", "--format=%gs", "refs/heads/" + branch, "--"], worktree)
    m = re.match(r"^branch: Created from (?:refs/(?:heads|remotes)/)?(\S+)$",
                 (log.stdout.strip().splitlines() or [""])[-1]) if log.returncode == 0 else None
    ref = m.group(1) if m else None
    if not ref or branch in (ref, plain(ref)):
        return None
    return ref if any(there(worktree, "refs/%s/%s" % (kind, ref)) for kind in ("remotes", "heads")) else None


def flow_made(worktree, branch):
    """Whether Flow made this worktree for `branch` (lib/flowapi.py card_target): the branch's log then says the base
    the person picked. In a worktree of their own, it says only what they happened to branch from."""
    p = Path(worktree)
    return bool(branch) and p.parent.name.endswith("-worktrees") and p.name == branch.replace("/", "-")


def start(worktree, settings, branch=None, made=None, pr=None):
    """What a card made now keeps: {ref, commit}, or None when nothing says which branch its base is. `made`: the ref
    its worktree was just made from. `pr`: the base branch of the pull request it already has."""
    ref = first(worktree, [made if made != "HEAD" else None] + of_pr(pr)) \
        or (made_from(worktree, branch) if flow_made(worktree, branch) else None) or default(worktree, settings, branch)
    return {"ref": ref, "commit": met(worktree, ref)} if ref else None


def met(worktree, ref):
    """The commit where the worktree's branch last met `ref`."""
    r = git(["merge-base", "HEAD", ref], worktree)
    return r.stdout.strip() or None if r.returncode == 0 else None


def of_pr(branch):
    return ["origin/" + branch, branch] if branch else []


def kept(state, worktree, card=None):
    """The base kept on the card, {ref, commit}, or None. An older card across repositories has it in its folder's
    .repos.json, with no commit."""
    if (state or {}).get(KEY):
        return state[KEY]
    if card and KEY not in (state or {}):
        import flowmulti
        listed = (flowmulti.read_json(Path(card) / flowmulti.REPOS_FILE, {}) or {}).get("repos") or []
        ref = next((r.get("base") for r in listed if isinstance(r, dict) and r.get("worktree") == str(worktree)), None)
        if ref and ref != "HEAD":
            return {"ref": ref, "commit": None}
    return None


def of(state, worktree, settings, card=None, pr=None, branch=None):
    """The base of the change in `worktree`, a Base. `state`: the card's (None: no card), `card` its folder. A linked
    repository's is asked for with its link's (of_link)."""
    state = state or {}
    about = (state.get("review") or {}).get("base_ref") or (state.get("fixes") or {}).get("base_ref")
    ref = first(worktree, [about] + of_pr(pr))
    if ref:
        return found(ref)
    branches, theirs = named(settings)
    mine, gone = kept(state, worktree, card), None
    if mine:
        # A local branch was kept because the remote had none of that name; once it has, that is the base.
        ref = mine["ref"]
        local = not ref.startswith("origin/") and not (theirs and ref in branches)
        ref = first(worktree, (["origin/" + ref] if local else []) + [ref])
        if ref:
            return found(ref)
        gone = mine["ref"]
    ref = first(worktree, branches) if theirs else None
    if ref:
        return found(ref, branches)
    if gone and there(worktree, mine.get("commit")):
        return Base(None, mine["commit"], gone, [])
    branch = state.get("branch") or branch
    if state and KEY not in state:
        ref = made_from(worktree, branch) if flow_made(worktree, branch) else None
        if ref:
            return found(ref, gone=gone)
        ref = first(worktree, branches)
        if ref:
            return found(ref, branches, gone)
    ref = default(worktree, settings, branch)
    return found(ref, gone=gone) if ref else Base(None, None, gone, [])


def found(ref, listed=None, gone=None):
    return Base(ref, None, gone, listed or [ref] + [r for r in of_pr(plain(ref)) if r != ref])


def refs(base, worktree):
    """Every ref here that is this base: a merge from any of them is a merge from the base branch."""
    return [r for r in base.listed if there(worktree, r)]


def of_link(link, settings):
    """The base of a linked repository, from its entry on the card (bin/flow link_worktree)."""
    return of({KEY: {"ref": link["base_ref"], "commit": link.get("base_commit")}}, link["worktree"], settings)


def words(base, name=None):
    """Why what needs the base branch can't go on, in a sentence or two. `name`: the repository's, where the card has
    several."""
    where = " (%s)" % name if name else ""
    if base.gone:
        return ("%s, the branch this change was made on%s, isn't there any more: it was deleted or renamed. Put it back, "
                "or set base_branches in the repository's settings to the branch the change goes into now."
                % (plain(base.gone), where))
    return ("Flow can't tell which branch %s is based on. Set base_branches in %s settings."
            % (name or "this change", "its repository's" if name else "the repository's"))
