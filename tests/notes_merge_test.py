#!/usr/bin/python3
"""Notes merged, not locked (lib/flownotes.py): the three-way merge of a turn's staged notes with the person's
decisions made meanwhile, row by row: python3 tests/notes_merge_test.py

Runs in a temp folder with invented notes; nothing outside it is read or written."""
import json
import os
import shutil
import sys
import tempfile
import threading
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
TMP = Path(tempfile.mkdtemp(prefix="flow-notes-"))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flownotes as fn  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def notes(prose, points):
    return fn.join(prose, {"discuss": "notes", "points": points})


def points_of(text):
    return fn.split(text)[1].get("points") or []


def by(points, key):
    return next((p for p in points if p.get("finding") == key or p.get("id") == key), None)


P1 = {"id": "D1", "finding": "bugs:orders-total", "decision": "change", "note": "fix the total", "status": "pending"}
P2 = {"id": "D2", "decision": "keep", "note": "the cart stays as is"}


def table_test():
    base = notes("# Discussion notes", [P1, P2])
    # Changed only by the turn: the turn's version.
    turn = notes("# Discussion notes", [dict(P1, status="applied"), P2])
    merged = points_of(fn.merge_text(base, turn, base))
    check(by(merged, "bugs:orders-total")["status"] == "applied", "changed only by the turn: the turn's version")
    # Changed only by the person since staging: theirs kept.
    ours = notes("# Discussion notes", [P1, dict(P2, note="the cart stays, said the person")])
    merged = points_of(fn.merge_text(base, base, ours))
    check(by(merged, "D2")["note"] == "the cart stays, said the person", "changed only by the person: kept")
    # Changed by both: the person's wins, the turn's kept as turn_said.
    turn = notes("# Discussion notes", [dict(P1, note="fix the total with tax"), P2])
    ours = notes("# Discussion notes", [dict(P1, decision="drop", note="not worth it"), P2])
    merged = points_of(fn.merge_text(base, turn, ours))
    got = by(merged, "bugs:orders-total")
    check(got["decision"] == "drop" and got["note"] == "not worth it", "changed by both: the person's version wins")
    check((got.get("turn_said") or {}).get("note") == "fix the total with tax", "and the turn's is kept as turn_said")
    # New on both sides: both kept; the same D<n> id renumbered on the turn's.
    turn = notes("# Discussion notes", [P1, P2, {"id": "D3", "decision": "keep", "note": "keep the old endpoint"}])
    ours = notes("# Discussion notes", [P1, P2, {"id": "D3", "finding": "security:login", "decision": "drop",
                                                 "note": "a known gap"}])
    merged = points_of(fn.merge_text(base, turn, ours))
    ids = sorted(p["id"] for p in merged)
    check(len(merged) == 4 and ids == ["D1", "D2", "D3", "D4"], "new on both sides: both kept (%s)" % ids)
    check(by(merged, "security:login")["id"] == "D3" and by(merged, "D4")["note"] == "keep the old endpoint",
          "the turn's new point takes the next free number; the person's keeps its own")
    # Removed by the turn, untouched by the person: removed.
    turn = notes("# Discussion notes", [P1])
    check(by(points_of(fn.merge_text(base, turn, base)), "D2") is None, "removed by the turn: removed")
    # Removed by the turn, changed by the person: the person's stays.
    ours = notes("# Discussion notes", [P1, dict(P2, note="keep it, really")])
    check(by(points_of(fn.merge_text(base, turn, ours)), "D2")["note"] == "keep it, really",
          "removed by the turn but changed by the person: the person's stays")


def prose_test():
    base = notes("# Discussion notes\n\n## D1\n\nThe total.", [P1])
    turn = notes("# Discussion notes\n\n## D1\n\nThe total, with tax.\n\n## D2\n\nThe cart.", [P1, P2])
    ours = notes("# Discussion notes\n\n## D1\n\nThe total.\n\n## D3 (decided in the app)\n\nDropped.",
                 [P1, {"id": "D3", "finding": "security:login", "decision": "drop", "note": "x"}])
    prose = fn.split(fn.merge_text(base, turn, ours))[0]
    check("The total, with tax." in prose and "## D2" in prose, "prose: the turn's text")
    check(prose.index("## D3 (decided in the app)") > prose.index("## D2"), "then the person's section, appended")


def address_test():
    """The same merge serves address-notes.md (decisions by thread key) and replies.md (replies by key)."""
    base = fn.join("# Address notes", {"address": "comments", "decisions": [
        {"key": "t1", "thread": "TH1", "decision": "reply"}]})
    turn = fn.join("# Address notes", {"address": "comments", "decisions": [
        {"key": "t1", "thread": "TH1", "decision": "reply"}, {"key": "t2", "thread": "TH2", "decision": "fix"}]})
    ours = fn.join("# Address notes", {"address": "comments", "decisions": [
        {"key": "t1", "thread": "TH1", "decision": "skip"}]})
    got = {d["key"]: d["decision"] for d in fn.split(fn.merge_text(base, turn, ours))[1]["decisions"]}
    check(got == {"t1": "skip", "t2": "fix"}, "address decisions: the person's Skip and the session's new one (%s)" % got)
    base = fn.join("# Replies", {"replies": []})
    turn = fn.join("# Replies", {"replies": [{"key": "t2", "text": "Fixed in the next commit."}]})
    ours = fn.join("# Replies", {"replies": [{"key": "t1", "text": "Thanks, left as is."}]})
    got = sorted(r["key"] for r in fn.split(fn.merge_text(base, turn, ours))[1]["replies"])
    check(got == ["t1", "t2"], "replies from both sides are kept")


def files_test():
    """stage, a decision written meanwhile, finish: both are in the file."""
    d = TMP / "shop-orders"
    d.mkdir()
    path = d / "discuss-notes.md"
    path.write_text(notes("# Discussion notes", [P1]))
    staged = fn.stage(path, "turn-1")
    check(staged.exists() and staged != path, "a turn gets its own copy of the notes")
    # The agent rewrites its copy; the person decides on the real file meanwhile, at once.
    staged.write_text(notes("# Discussion notes\n\n## D2\n\nThe cart.", [P1, P2]))
    fn.update(path, lambda o: dict(o, points=o["points"] + [{"id": "D2", "finding": "bugs:cart-empty",
                                                             "decision": "drop", "note": "not worth it"}]))
    check(len(points_of(path.read_text())) == 2, "the person's decision is in the file at once, during the turn")
    fn.finish(path, "turn-1")
    merged = points_of(path.read_text())
    check(by(merged, "bugs:cart-empty") and by(merged, "bugs:cart-empty")["decision"] == "drop",
          "after the turn the person's decision is still there")
    check(any(p.get("note") == "the cart stays as is" for p in merged), "and the turn's point is too")
    check(len({p["id"] for p in merged}) == len(merged), "with no two points sharing an id")
    check(not staged.exists() and not fn.pending_turns(path), "the staged copy is gone")
    # A turn that changed nothing leaves the file as it is.
    before = path.read_text()
    fn.stage(path, "turn-2")
    fn.finish(path, "turn-2")
    check(path.read_text() == before, "a turn that changed nothing changes nothing")
    # A turn stopped while it was being staged leaves only its base: it is listed, and finishing it clears it.
    fn.stage(path, "turn-3")
    fn.staged_path(path, "turn-3").unlink()
    check(fn.pending_turns(path) == ["turn-3"], "a base left alone is listed as a turn to finish")
    fn.finish(path, "turn-3")
    check(not fn.pending_turns(path) and path.read_text() == before and not fn.base_path(path, "turn-3").exists(),
          "and finishing it removes the base and changes nothing")


def commits_test():
    """A turn on a review: what it adds is kept with the commit its place is of, whatever the agent writes."""
    d = TMP / "shop-commits"
    d.mkdir()
    path = d / "discuss-notes.md"
    path.write_text(notes("# Discussion notes", [{"id": "D1", "file": "a.js", "line": 2, "note": "one", "commit": "c1"},
                                                 {"id": "D2", "file": "a.js", "line": 3, "note": "two"},
                                                 {"id": "D3", "file": "a.js", "line": 4, "note": "three", "commit": "c1"}]))
    staged = fn.stage(path, "turn-1", {"": "c2", "D6": "c0"})
    # The agent writes the file whole: a commit dropped, one made up, one point moved, two added.
    staged.write_text(notes("# Discussion notes", [{"id": "D1", "file": "a.js", "line": 2, "note": "one, said better"},
                                                   {"id": "D2", "file": "a.js", "line": 3, "note": "two", "commit": "zz"},
                                                   {"id": "D3", "file": "a.js", "line": 40, "note": "three", "commit": "c1"},
                                                   {"id": "D5", "note": "in general"},
                                                   {"id": "D6", "file": "b.js", "line": 1, "note": "six"}]))
    fn.finish(path, "turn-1")
    got = {p["id"]: p.get("commit") for p in points_of(path.read_text())}
    check(got == {"D1": "c1", "D2": None, "D3": "c2", "D5": "c2", "D6": "c0"},
          "a point left in its place keeps its commit, one moved or added takes the turn's (%r)" % got)
    check(not list((d / fn.STAGED).iterdir()), "and nothing of the turn is left beside the notes")
    # A turn that died is merged later, with the commit it started on.
    fn.stage(path, "turn-2", {"": "c3"}).write_text(path.read_text().replace("in general", "in general, twice"))
    check(fn.pending_turns(path) == ["turn-2"], "its commits are no turn of their own")
    fn.finish(path, "turn-2")
    check([p["commit"] for p in points_of(path.read_text()) if p["id"] == "D5"] == ["c2"], "and keep a point's own")


def undecided_test():
    """A chat's turn never decides a finding by writing it: the decision comes through Flow, the turn's copy says how
    the fix went (lib/flownotes.py undecided)."""
    d = TMP / "shop-chat"
    d.mkdir()
    path = d / "discuss-notes.md"
    dropped = {"id": "D2", "finding": "bugs:cart-empty", "decision": "drop", "note": "nobody sends one"}
    turns = iter(range(1, 99))

    def turn(points, before=(P1, dropped), meanwhile=None, settles=()):
        """The file after a turn that left `points` in its copy, with `meanwhile(points)` done to the file by Flow, and
        what the merge said it left out."""
        path.write_text(notes("# Discussion notes", [dict(p) for p in before]))
        name, out = "turn-%d" % next(turns), []
        staged = fn.stage(path, name, settles=settles)
        staged.write_text(notes("# Discussion notes", points))
        if meanwhile:
            fn.update(path, lambda o: dict(o, points=meanwhile(o["points"])))
        fn.finish(path, name, left_out=out)
        check(not list((d / fn.STAGED).iterdir()), "nothing of the turn is left beside the notes")
        return points_of(path.read_text()), out

    new = {"id": "D3", "finding": "bugs:refund-twice", "decision": "change", "status": "applied", "summary": "refunds once"}
    got, out = turn([P1, dropped, new])
    check(by(got, "bugs:refund-twice") is None and out == ["bugs:refund-twice"] and len(got) == 2,
          "a decision the turn wrote itself is left out, and said")
    got, out = turn([dict(P1, decision="drop", note="not worth it"), dropped])
    check(by(got, "bugs:orders-total") == P1 and not out, "one it changed stays as the person made it")
    got, _ = turn([dict(P1, status="applied", summary="the total has tax", note="reworded"), dropped])
    one = by(got, "bugs:orders-total")
    check(one["status"] == "applied" and one["summary"] == "the total has tax" and one["note"] == P1["note"],
          "how a decided fix went is the turn's to say; the decision's own words are not")
    got, _ = turn([P1])
    check(by(got, "bugs:cart-empty") == dropped, "one it took out is still there")
    mine = {"id": "D3", "finding": "bugs:refund-twice", "decision": "change", "note": "fix it", "status": "pending", "source": "app"}
    got, out = turn([P1, dropped, new, {"id": "D4", "decision": "note", "note": "faster exports later"}],
                    meanwhile=lambda ps: ps + [mine])
    check(by(got, "bugs:refund-twice") == dict(mine, status="applied", summary="refunds once") and not out,
          "one recorded through the tool in the same turn takes how its fix went")
    check(by(got, "D4") and len({p["id"] for p in got}) == len(got), "and the turn's other points join as ever")
    got, _ = turn([P1, dropped, {"id": "D3", "decision": "note", "note": "faster exports later"}],
                  meanwhile=lambda ps: ps + [mine])
    check({p["id"]: p.get("finding") for p in got if p["id"] in ("D3", "D4")} == {"D3": "bugs:refund-twice", "D4": None},
          "with no two points sharing an id")
    applied = dict(P1, status="applied", summary="the total has tax")
    got, _ = turn([dict(applied), dropped], before=(applied, dropped),
                  meanwhile=lambda ps: [dict(p, status="pending") if p["id"] == "D1" else p for p in ps])
    check(by(got, "bugs:orders-total")["status"] == "pending", "a fix asked for again meanwhile is not made by an old word")
    walked = {"id": "D3", "finding": "walk:SEC-1", "decision": "change", "status": "applied", "summary": "checks the role"}
    got, out = turn([P1, dropped, walked], settles=["walk:SEC-1"])
    check(by(got, "walk:SEC-1") == walked and not out, "a fix decided in the walk is recorded as made")
    path.write_text(notes("# Discussion notes", [P1]))
    staged = fn.stage(path, "turn-dead", settles=())
    staged.write_text(notes("# Discussion notes", [P1, new]))
    check(fn.pending_turns(path) == ["turn-dead"], "what it may settle is no turn of its own")
    fn.finish(path, "turn-dead")
    check(by(points_of(path.read_text()), "bugs:refund-twice") is None, "a turn that died is held to it too")


def concurrent_test():
    """20 writers at once through update(): no decision is lost."""
    d = TMP / "shop-many"
    d.mkdir()
    path = d / "discuss-notes.md"
    path.write_text(notes("# Discussion notes", []))

    def add(i):
        fn.update(path, lambda o: dict(o, points=o["points"] + [{"id": "D%d" % i, "finding": "f%d" % i}]))

    ts = [threading.Thread(target=add, args=(i,)) for i in range(20)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    check(len(points_of(path.read_text())) == 20, "20 decisions written at once: none lost")


try:
    for suite in (table_test, prose_test, address_test, files_test, commits_test, undecided_test, concurrent_test):
        suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
