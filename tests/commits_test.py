#!/usr/bin/python3
"""Which commit each part of a review is at (lib/flowcommits.py): how far it has read, and what each finding was found on,
on cards Flow keeps them for and on ones from before it did: python3 tests/commits_test.py

Reads and writes nothing; every commit and card is invented."""
import copy
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowcommits as fc  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def card(head="c1", rounds=(), stages=None, **review):
    """A review card as an older Flow left it: `rounds` as (from, to, at)."""
    review.update(head=head)
    if rounds:
        review["followup"] = {"round": len(rounds), "rounds": [
            {"round": n, "from": a, "to": b, "at": at} for n, (a, b, at) in enumerate(rounds, 1)]}
    return {"review": review, "stages": stages or {}}


def lane(commit=None, started="2026-01-01T09:00:00", **more):
    return dict({"status": "done", "findings": 1, "started": started}, **dict({"code": {"head": commit}} if commit else {}, **more))


def kept_test():
    print("== a review, a round, the review again, and the round set aside")
    t = card()
    del t["review"]["head"]
    check(fc.reads(t) == [] and fc.read_to(t) is None and fc.read_at(t, "2026-01-01T10:00:00") is None,
          "a card no review started on has read nothing")
    fc.review_starts(t, "c1", "2026-01-01T09:00:00")
    t["stages"]["review-bugs"] = lane("c1")
    fc.note_read(t, "c2", "2026-01-02T09:00:00", 1)
    check(fc.read_to(t) == "c2" and fc.report_commit(t, "review-bugs") == "c1" and t["review"]["head"] == "c1",
          "a round moves how far the review has read, and no finding's commit")
    check([fc.read_at(t, at) for at in ("2026-01-01T12:00:00", "2026-01-02T09:00:00", "2025-12-01T00:00:00", None)]
          == ["c1", "c2", "c1", "c2"], "what was made at a time was made on what had been read by then")
    fc.review_starts(t, "c3", "2026-01-03T09:00:00")
    check(fc.read_to(t) == "c3" and fc.report_commit(t, "review-bugs") == "c1",
          "the review running again leaves the reports on the card at the commit each was written on")
    fc.forget_round(t, 1)
    check([r["commit"] for r in fc.reads(t)] == ["c1", "c3"], "a round set aside is no longer read; the rest is")
    fc.review_starts(t, "c3", "2026-01-04T09:00:00")
    check(len(fc.reads(t)) == 2, "running again on the same commit reads nothing new")
    fc.note_read(t, "c3", "2026-01-05T09:00:00", 1)
    check(fc.read_to(t) == "c3" and fc.reads(t)[-1].get("round") == 1,
          "a round for a linked PR's commits alone is what read last, at the same commit of this one")


def older_test():
    print("== a card from before Flow kept what it had read")
    one = [("c1", "c2", "2026-01-02T09:00:00")]
    check(fc.read_to(card()) == "c1" and fc.read_to(card(rounds=one)) == "c2",
          "it has read to its last round, or to its review's commit")
    check(fc.read_to(card("c2", one, {"review-bugs": lane("c1")})) == "c2"
          and fc.read_at(card("c2", one), "2026-01-01T10:00:00") == "c1",
          "a test pass that moved its head after the round changes neither")
    again = card("c3", one, {"review-bugs": lane("c1", "2026-01-03T09:00:00")})
    check(fc.read_to(again) == "c3" and fc.report_commit(again, "review-bugs") == "c1",
          "the whole review started again after the round has read further, its earlier report where it was")
    check(fc.read_to(card("c3", one, {"review-bugs": lane("c1")}, current={"head": "c3", "lanes": []})) == "c3"
          and fc.read_to(card("c1", one, {"review-bugs": lane("c1")}, current={"head": "c2", "lanes": []})) == "c2",
          "and so has one whose reviews were all current then, which started none")
    bare = card("c1", stages={"review-bugs": lane(), "review-impact": lane("c1"), "triage": {"status": "done"}})
    fc.review_starts(bare, "c4", "2026-01-05T09:00:00")
    check(fc.report_commit(bare, "review-bugs") == "c1" and "code" not in bare["stages"]["triage"],
          "a report that kept no commit takes the review's before the review starts on another")


def rewritten_test():
    print("== the author rewrites the branch with the same change")
    t = card(rounds=[("c1", "c2", "2026-01-02T09:00:00")])
    was = copy.deepcopy(t)
    check(fc.standing(t, "c2") == "c2", "a commit stands for itself until then")
    fc.note_same_code(t, ["c2"], "d2")
    check(fc.standing(t, "c2") == "d2" and fc.standing(t, "c1") == "c1", "what was found on it stands on the new one")
    fc.note_same_code(t, ["d2"], "e2")
    check(fc.standing(t, "c2") == fc.standing(t, "d2") == "e2" and "d2" in fc.known_commits(was, ["d2"]),
          "and on the next, rewritten twice")
    fc.note_same_code(t, ["e2"], "c2")
    check(fc.standing(t, "c2") == "c2" and fc.standing(t, "d2") == fc.standing(t, "e2") == "c2",
          "and back where it was, when the author puts the first back")


for suite in (kept_test, older_test, rewritten_test):
    suite()
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
