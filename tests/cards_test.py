#!/usr/bin/python3
"""Tests that a card's helper folders are never cards (lib/flowres.py cards, shown_on; lib/flowapi.py Api.cards):
python3 tests/cards_test.py

A follow-up round's review (`review-<branch>-since-<sha>`), a `flow address` task and a check of fixes each have a task
folder of their own beside their card's. Everything that lists cards goes through one definition, so a PR with any
number of rounds is one card on the boards, in search, in the record and for the inbox; helper folders left without
their card are one card for the change; and a request that names a helper folder means its card. Task folders are
invented and written by hand in a throwaway work folder.
"""
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(os.path.dirname(os.path.abspath(__file__))).parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowres as fr  # noqa: E402

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-cards-tests-")))
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def folder(work, name, kind, branch, repo="/repos/shop/.git", created="2026-01-01T10:00:00", **more):
    d = work / name
    d.mkdir(parents=True)
    state = dict({"kind": kind, "branch": branch, "repo": repo, "worktree": str(TMP / "trees" / branch),
                  "created": created, "stages": {}}, **more)
    (d / "state.json").write_text(json.dumps(state))
    return d


def review(work, name, branch, number, created="2026-01-01T10:00:00", since=None, **more):
    pr = {"url": "https://github.com/acme/shop/pull/%d" % number, "number": number, "title": "Export the orders"}
    return folder(work, name, "review", branch, created=created,
                  review=dict({"pr": pr}, **({"since": since} if since else {})), **more)


def chapter(d, words):
    (d / "walkthrough.json").write_text(json.dumps({"chapters": [{"id": "ch-1", "title": "The export", "md": words}]}))


SHA = [c * 40 for c in "abcd"]


def make(work):
    """A work folder: one reviewed PR with three follow-up rounds, one change with its address and fixes tasks, one PR
    whose only folders are two rounds, and cards that are named like helpers but are not."""
    out = {}
    out["review"] = review(work, "review-orders-export", "orders-export", 42)
    out["rounds"] = [review(work, "review-orders-export-since-" + sha, "orders-export", 42,
                            created="2026-01-0%dT10:00:00" % (i + 2), since=sha) for i, sha in enumerate(SHA[:3])]
    out["build"] = folder(work, "cart-totals", "build", "cart-totals",
                          stages={"pr": {"url": "https://github.com/acme/shop/pull/7"}})
    out["address"] = folder(work, "address-cart-totals", "address", "cart-totals")
    out["fixes"] = [folder(work, "fixes-cart-totals-%s" % sha[:12], "fixes", "cart-totals") for sha in SHA[:2]]
    # Only the rounds are left of this PR: the review's own folder is gone.
    out["lone"] = [review(work, "review-refunds-since-" + SHA[0], "refunds", 43, created="2026-01-02T10:00:00",
                          since=SHA[0]),
                   review(work, "review-refunds-since-" + SHA[1], "refunds", 43, created="2026-01-05T10:00:00",
                          since=SHA[1])]
    # A build card whose branch is named like an address task's folder, beside the card that name would point at.
    out["labels"] = folder(work, "labels", "build", "labels")
    out["named"] = folder(work, "address-labels", "build", "address-labels")
    # An address task whose name points at another repository's card of the same branch name.
    out["other"] = folder(work, "invoices", "build", "invoices", repo="/repos/cli/.git")
    out["stray"] = folder(work, "address-invoices", "address", "invoices")
    return out


def lib_test():
    print("== one definition of a card's folders")
    work = TMP / "lib-work"
    f = make(work)
    cards = fr.cards(work)
    check(sorted(cards[f["review"]]) == sorted(f["rounds"]),
          "a reviewed PR with three follow-up rounds is one card, the rounds its helper folders")
    check(sorted(cards[f["build"]]) == sorted([f["address"]] + f["fixes"]),
          "a change with its `flow address` task and two checks of fixes is one card")
    check(all(fr.shown_on(r) == f["review"] for r in f["rounds"]) and fr.shown_on(f["review"]) == f["review"],
          "each round is shown on its PR's review card")
    check(f["lone"][1] in cards and cards[f["lone"][1]] == [f["lone"][0]] and f["lone"][0] not in cards,
          "rounds left without their review are one card for the PR: the newest round, the others its helpers")
    check(fr.card_of(f["lone"][0]) == f["lone"][0],
          "and each still keeps its own resources (card_of), as before")
    check(f["named"] in cards and f["labels"] in cards and cards[f["labels"]] == [],
          "a build card whose branch is named like an address folder is a card of its own")
    check(fr.card_of(f["stray"]) == f["stray"] and f["stray"] in cards and cards[f["other"]] == [],
          "a helper is never another repository's card's, though the names match")
    check(len(cards) == 7 and set(cards) == {f["review"], f["build"], f["lone"][1], f["labels"], f["named"],
                                              f["other"], f["stray"]},
          "every folder is a card or belongs to one (%d cards)" % len(cards))
    check(fr.is_helper(f["rounds"][0]) and fr.is_helper(f["stray"]) and not fr.is_helper(f["named"])
          and not fr.is_helper(f["review"]), "a helper folder is told by its name and its state together")
    plain = review(work, "review-mail-since-abc1234", "mail-since-abc1234", 44)
    check(fr.shown_on(plain) == plain and not fr.is_helper(plain),
          "a review of a branch whose name ends like a round's is a card of its own")
    check(fr.cards(TMP / "nowhere") == {}, "no work folder, no cards")


def listers_test():
    print("== everything that lists cards lists each PR once")
    work = TMP / "api-work"
    f = make(work)
    chapter(f["review"], "The orders table is read in pages.")
    chapter(f["rounds"][2], "The orders table is read in pages, now with a cursor.")
    api = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], work, "token", "test")
    listed = api.tasks()
    names = sorted(t["name"] for t in listed)
    cards = sorted(d.name for d in (f["review"], f["build"], f["lone"][1], f["labels"], f["named"], f["other"],
                                    f["stray"]))
    check(names == cards, "the board's list has each card once and no helper folder (%r)" % names)
    by_pr = {}
    for t in listed:
        state = json.loads((work / t["name"] / "state.json").read_text())
        url = ((state.get("review") or {}).get("pr") or {}).get("url")
        if url:
            by_pr.setdefault(url, []).append(t["name"])
    check(by_pr == {"https://github.com/acme/shop/pull/42": ["review-orders-export"],
                    "https://github.com/acme/shop/pull/43": [f["lone"][1].name]},
          "a PR with three rounds is one card, and so is a PR with only its rounds left (%r)" % by_pr)
    check(sorted(t["name"] for t in listed if t["kind"] in ("build", "review")).count("cart-totals") == 1
          and not [t for t in listed if t["name"].startswith(("address-cart", "fixes-"))],
          "a change's address and fixes tasks are not listed beside it")
    hits = api.route("GET", "/api/search", {"q": ["orders table"]}, None)[1]["hits"]
    check(hits and {h["card"] for h in hits} == {"review-orders-export"},
          "search finds the words on the PR's card, never on a round's folder (%r)" % [h["card"] for h in hits])
    check(api.review_cards() == {"https://github.com/acme/shop/pull/42": "review-orders-export",
                                 "https://github.com/acme/shop/pull/43": f["lone"][1].name},
          "the inbox's card for a PR is its review, whichever folder was written last")
    check(api.build_cards_by_pr() == {"https://github.com/acme/shop/pull/7": "cart-totals"},
          "a change's own PR names its build card")
    check(api.task_for(TMP / "trees" / "orders-export") == "review-orders-export"
          and api.task_for(TMP / "trees" / "refunds") == f["lone"][1].name,
          "the card of a worktree is the card, not one of its helper folders")
    by_wt = api.apps().preview.tasks_by_worktree()
    check(by_wt[str(TMP / "trees" / "orders-export")]["task"] == "review-orders-export"
          and by_wt[str(TMP / "trees" / "cart-totals")]["task"] == "cart-totals",
          "a worktree's app belongs to the card")
    asked = []

    def status(name, **_kw):
        asked.append(name)
        raise flowapi.ApiError(409, "not read in this test")
    api.status = status
    api.record_sources()
    check(sorted(asked) == cards, "the record reads each card in progress once (%r)" % sorted(asked))


def names_test():
    print("== a request that names a helper folder means its card")
    work = TMP / "names-work"
    f = make(work)
    api = flowapi.Api([sys.executable, str(ROOT / "bin" / "flow")], work, "token", "test")
    check(all(api.card_name(r.name) == "review-orders-export" for r in f["rounds"])
          and api.card_name(f["address"].name) == "cart-totals" and api.card_name(f["fixes"][0].name) == "cart-totals",
          "a round, an address task and a check of fixes each name their card")
    check(api.card_name(f["lone"][0].name) == f["lone"][1].name and api.card_name(f["lone"][1].name) == f["lone"][1].name,
          "a round without its review names the one card shown for its PR")
    check(api.card_name("review-orders-export") == "review-orders-export" and api.card_name("nobody") == "nobody"
          and api.card_name("../x") == "../x", "a card's name, and a name that is no folder, stay as they are")
    (f["review"] / "walkthrough.json").write_text(json.dumps({"title": "The export", "chapters": []}))
    seen = []
    api.status = lambda name, **_kw: seen.append(name) or {"walkthrough": {"json": True}}
    code, got = api.route("GET", "/api/tasks/%s/walkthrough" % f["rounds"][1].name, {}, None)
    check(code == 200 and got["data"]["title"] == "The export" and seen == ["review-orders-export"],
          "a route asked by a round's name answers as the PR's card (%r)" % seen)
    try:
        api.route("GET", "/api/tasks/nobody/progress", {}, None)
        check(False, "a name that is no folder is refused")
    except flowapi.ApiError as e:
        check(e.code == 404, "a name that is no folder is still 404")


if __name__ == "__main__":
    try:
        lib_test()
        listers_test()
        names_test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%d FAILED" % len(failures) if failures else "\nALL PASSED")
    sys.exit(1 if failures else 0)
