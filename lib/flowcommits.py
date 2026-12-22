"""Which commit each part of a review of someone else's PR is at (design.md section 31, "Two commits, never one").

Two questions, and the answer to one never stands in for the other:

  how far has the review read?       the newest commit a review or a follow-up round of the card went up to (read_to):
                                     what new commits are counted from, and where the next round starts
  what was this finding found on?    the commit its report was written on (report_commit): what its file and line are
                                     of, so where its comment goes up and its link opens

The card's state keeps `review.reads`, [{commit, at, round?}], oldest first: a review as it starts on a commit, a
follow-up round (`round`) once it is done. Each report keeps the code it read (its stage's `code`). `review.head` is the
commit the card's own review last started on; it says neither, and stands in only where a report kept nothing. A card
from before `reads` has them worked out from its rounds.

Standard library only."""


def _review(state):
    review = (state or {}).get("review")
    return review if isinstance(review, dict) else {}


def reads(state):
    """[{commit, at, round?}], oldest first: each commit the review has read up to, and when."""
    review = _review(state)
    if isinstance(review.get("reads"), list) and review["reads"]:
        return [r for r in review["reads"] if isinstance(r, dict) and r.get("commit")]
    rounds = [r for r in (review.get("followup") or {}).get("rounds") or [] if isinstance(r, dict) and r.get("to")]
    head = review.get("head")
    # The first round started from the commit the review ran on; `head` can have moved since.
    first = (rounds[0].get("from") if rounds else None) or head
    out = [{"commit": first, "at": ""}] if first else []
    out += [{"commit": r["to"], "at": r.get("at") or "", "round": r.get("round")} for r in rounds]
    if rounds and head and head != out[-1]["commit"]:
        # The whole review ran again after the last round: its reviews started since, or it left them current for
        # another commit than the round did.
        started = max([str(st.get("started") or "") for st in (state.get("stages") or {}).values()
                       if isinstance(st, dict) and "findings" in st] or [""])
        current = (review.get("current") or {}).get("head")
        if started > out[-1]["at"] or (current and current != out[-1]["commit"]):
            out.append({"commit": head, "at": started})
    return out


def read_to(state):
    """How far the review has read: the newest commit a review or a follow-up round went up to, or None."""
    known = reads(state)
    return known[-1]["commit"] if known else None


def read_at(state, when):
    """How far the review had read at `when` (as Flow writes a time), or None: what something that kept only its time
    was made on. With no time, what it has read now."""
    known = reads(state)
    if not when:
        return read_to(state)
    before = [r for r in known if (r.get("at") or "") <= str(when)]
    return (before or known)[-1 if before else 0]["commit"] if known else None


def note_read(state, commit, at, number=None):
    """Records that the review has read up to `commit`; `number`: by that follow-up round, which is kept also when only
    a linked PR had moved and the commit is the one read before."""
    known = reads(state)
    if not known or known[-1]["commit"] != commit or number not in (None, known[-1].get("round")):
        known.append(dict({"commit": commit, "at": at}, **({"round": number} if number is not None else {})))
    state["review"]["reads"] = known


def forget_round(state, number):
    """A follow-up round set aside to run again: the review has not read what only that round did."""
    state["review"]["reads"] = [r for r in reads(state) if r.get("round") != number]


def review_starts(state, commit, at):
    """The card's own review starts on `commit`. The reports on the card stay the ones of the code each read until new
    ones land: one from before Flow kept that takes the commit the last review started on, before `head` moves."""
    review = state["review"]
    was = review.get("head")
    if was and was != commit:
        for st in (state.get("stages") or {}).values():
            if isinstance(st, dict) and "findings" in st and st.get("status") == "done" \
                    and not (st.get("code") or {}).get("head"):
                st["code"] = dict(st.get("code") or {}, head=was)
    note_read(state, commit, at)
    review["head"] = commit


def report_commit(state, stage):
    """The commit the report on the card of review `stage` was written on, or None."""
    st = ((state or {}).get("stages") or {}).get(stage) or {}
    return (st.get("code") or {}).get("head") or _review(state).get("head")


def known_commits(state, more=()):
    """Every commit something on the card was found on: the ones read, each report's and each test result's, the ones
    `same_code` leads to, and `more` (the points' own)."""
    stages = [st for st in ((state or {}).get("stages") or {}).values() if isinstance(st, dict)]
    codes = [st.get("code") for st in stages] + [c for st in stages for c in (st.get("scenario_code") or {}).values()]
    found = [r["commit"] for r in reads(state)] + [c.get("head") for c in codes if isinstance(c, dict)] + \
        list((_review(state).get("same_code") or {}).values()) + list(more)
    return list(dict.fromkeys(c for c in found if isinstance(c, str) and c))


def note_same_code(state, commits, head):
    """The author rewrote the branch and its change is the same at `head` as it was on `commits` (a rebase, a reworded
    message): what was found on them stands at `head`, where the PR now has it (standing)."""
    review = state["review"]
    same = {k: head if v in commits else v for k, v in (review.get("same_code") or {}).items()}
    same.update({c: head for c in commits})
    review["same_code"] = {k: v for k, v in same.items() if k != v}


def standing(state, commit):
    """`commit`, or the PR's commit with the same change once the author rewrote the branch (note_same_code)."""
    return (_review(state).get("same_code") or {}).get(commit, commit)
