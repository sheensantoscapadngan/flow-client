#!/usr/bin/python3
"""Tests lib/flowitems.py (the walkthrough's items for the app's Behaviour view): python3 tests/items_test.py

Finding an item by its key or a quote, where in the diff it is about, and a file of the task's worktree at a commit.
A walkthrough.json and a git repository written by hand in a throwaway folder; no agents.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-items-tests-")))
os.environ.update(HOME=str(TMP / "home"), GIT_CONFIG_NOSYSTEM="1")
(TMP / "home").mkdir()
(TMP / "home" / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "lib"))
import flowitems  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def raises(fn, code=None):
    try:
        fn()
    except flowitems.ItemError as e:
        return code is None or e.code == code
    return False


RAISE = """- **Breaks existing clients:** a member who invited people before now gets 403.
  Ask: should existing invites keep working?
  `api/invites/router.ts:42`
- **Changes what people rely on:** invites now expire after 7 days. Ask: is 7 the right number? `api/invites/service.ts:88`
"""
RULES = """2 new, 1 changed: invites now expire after 7 days.

### Who can do what

Only admins can invite.

> **Disputed:** Codex says members can still invite. Claude: the router checks the role first, `api/invites/router.ts:40`.

<details>
<summary>Where this is in the code</summary>

- Invites expire after seven days: `api/invites/service.ts:88`

</details>
"""
DATA = {"sections": [{"id": "rules", "title": "Rules", "md": RULES, "data": {"part": "rules", "rules": [
            {"id": "R1", "kind": "permission", "statement": "Only admins can invite members.",
             "evidence": {"scenarios": ["T3"], "refs": ["api/invites/router.ts:42"]}},
            {"id": "R2", "kind": "limit", "statement": "An invite expires after 7 days.", "evidence": {"refs": []}}]}},
                     {"id": "raise", "title": "Worth raising", "md": RAISE, "data": None}],
        "chapters": [{"id": "G1", "title": "Invites", "md": "Chapter text about `api/invites/router.ts:12`.\n"}]}


def resolve_test():
    print("== an item by its key, its id, or a quote from the page")
    r = flowitems.resolve(DATA, "raise:1")
    check(r["kind"] == "raise" and r["title"] == "Breaks existing clients:" and "Ask: should" in r["text"]
          and r["refs"] == [("", "api/invites/router.ts", 42)], "raise:N is the Nth Worth raising point, with its reference")
    check(flowitems.resolve(DATA, "raise:2")["refs"] == [("", "api/invites/service.ts", 88)]
          and raises(lambda: flowitems.resolve(DATA, "raise:3")), "a point past the last one names nothing")
    d = flowitems.resolve(DATA, "disputed:rules:1")
    check(d["kind"] == "disputed" and d["title"] == "Only admins can invite." and "Codex says" in d["text"]
          and d["refs"] == [("", "api/invites/router.ts", 40)], "disputed:<part>:N is the Nth disputed claim, with the claim it disputes")
    i = flowitems.resolve(DATA, {"part": "rules", "id": "R1"})
    check(i["key"] == "rules:R1" and i["title"] == "Only admins can invite members." and i["item"]["kind"] == "permission"
          and i["refs"] == [("", "api/invites/router.ts", 42)], "<part>:<id> is the item of the part's JSON block, with its references")
    check(raises(lambda: flowitems.resolve(DATA, "rules:R9")) and raises(lambda: flowitems.resolve(DATA, "nonsense"), 400)
          and raises(lambda: flowitems.resolve(None, "raise:1")), "an unknown id, a malformed key, or no walkthrough names nothing")
    q = flowitems.resolve(DATA, {"quote": "Only admins   can invite"})
    check(q["part"] == "rules" and q["refs"] == [], "a quote finds its passage, ignoring spacing")
    q = flowitems.resolve(DATA, {"quote": "invites now expire after 7 days", "part": "rules"})
    check(q["refs"] == [("", "api/invites/service.ts", 88)],
          "a passage with no reference takes the code list item that shares its words")
    check(flowitems.resolve(DATA, {"quote": "Chapter text about"})["part"] == "G1"
          and raises(lambda: flowitems.resolve(DATA, {"quote": "not on the page"})), "quotes reach chapters too")
    check(flowitems.is_item_key("raise:2") and flowitems.is_item_key("disputed:G1:1") and flowitems.is_item_key("feel:FW1")
          and not flowitems.is_item_key("SEC-1@abc123") and not flowitems.is_item_key("rules:r1"),
          "item keys are told apart from finding keys")


def listing_test():
    print("== every item of the page with its key, for the app")
    items = flowitems.listing(DATA)
    check([i["key"] for i in items] == ["raise:1", "raise:2", "disputed:rules:1", "rules:R1", "rules:R2"],
          "the listing names Worth raising's points, each part's disputed claims, and the items of the JSON blocks")
    check(all(flowitems.resolve(DATA, i["key"])["title"] == i["title"] for i in items)
          and items[0]["quote"].startswith("- **Breaks existing clients:**")
          and items[2]["quote"].startswith("> **Disputed:** Codex says") and items[2]["claim"] == "Only admins can invite.",
          "each listed key resolves to the same item, and carries its text on the page")
    check(flowitems.listing({"sections": []}) == [], "a page with nothing to raise lists nothing")
    older = dict(DATA, overview="> **Disputed:** Codex says x. Claude: y.\n", testing="1. Do it.\n")
    check(flowitems.listing(older) == items,
          "an older walkthrough's overview and manual tests, which Flow no longer writes, list nothing")


def risk_page(md, decide=None, raw=False):
    """A page whose Risks part is `md` (its "Needs a decision" table) and a JSON block of `decide` rows, held as the
    part's `data` or, for a part written before flow lifted it out (`raw`), at the end of its Markdown."""
    block = {"part": "risk", "decide": decide} if decide is not None else None
    section = {"id": "risk", "title": "Platform risk", "md": md, "data": None if raw else block}
    if raw and block:
        section["raw"] = md + "\n```json\n%s\n```\n" % json.dumps(block)
    return {"sections": [section]}


def risk_table(*rows):
    return "### Needs a decision\n\n| Risk | Level | What happens |\n|---|---|---|\n" + "".join(
        "| %s | Needs attention | %s |\n" % r for r in rows)


def risk_items_test():
    print("== each risk to decide by one key, for the listing, a thread and the record alike")
    row = lambda i, r, w: {"id": i, "risk": r, "level": "Needs attention", "what": w}  # noqa: E731
    keyed = risk_page(risk_table(("Slow imports on **large** shops", "The import stops."),
                                 ("[Full access](https://example.com/scopes) reaches beyond the shop", "Orders leak.")),
                      [row("RK2", "Full access reaches beyond the shop", "Orders leak."),
                       row("RK1", "Slow imports on large shops", "The import stops.")])
    check([(r["key"], r["risk"]) for r in flowitems.risk_items(keyed)]
          == [("risk:RK1", "Slow imports on **large** shops"),
              ("risk:RK2", "[Full access](https://example.com/scopes) reaches beyond the shop")],
          "each row of the table takes its block's key by its words, Markdown aside, in the table's order")
    # An edit changed the table and not the block: the row the block has no words for is known by its place.
    edited = risk_page(risk_table(("Slow imports on large shops", "The import stops."),
                                  ("Refunds over the limit email the wrong team", "Nobody sees them."),
                                  ("Full access reaches beyond the shop", "Orders leak.")),
                       [row("RK1", "Slow imports on large shops", "The import stops."),
                        row("RK2", "Full access reaches beyond the shop", "Orders leak.")])
    got = flowitems.risk_items(edited)
    check([r["key"] for r in got] == ["risk:RK1", "risk:2", "risk:RK2"] and got[1]["row"] is None,
          "a table row the block does not name is risk:N by its place, the others keep their keys (%r)"
          % [r["key"] for r in got])
    reworded = risk_page(risk_table(("Imports slow down on big shops", "The import stops."),
                                    ("Access goes beyond the shop", "Orders leak.")),
                         [row("RK1", "Slow imports on large shops", "x"), row("RK2", "Full access", "y")])
    check([r["key"] for r in flowitems.risk_items(reworded)] == ["risk:RK1", "risk:RK2"],
          "reworded rows, as many as the block's, take its keys by place")
    twice = risk_page(risk_table(("Slow imports", "a"), ("Full access", "b"), ("Refunds", "c")),
                      [row("RK1", "Slow imports", "a"), row("RK1", "Full access", "b"), row("rk3", "Refunds", "c")])
    check([r["key"] for r in flowitems.risk_items(twice)] == ["risk:RK1", "risk:2", "risk:3"],
          "an id given twice names its first risk only, and a malformed one none")
    block_only = risk_page("### Needs a decision\n\nSee below.\n", [row("RK4", "Slow imports", "a")], raw=True)
    table_only = risk_page(risk_table(("Slow imports", "a"), ("Full access", "b")))
    check([r["key"] for r in flowitems.risk_items(block_only)] == ["risk:RK4"]
          and [r["key"] for r in flowitems.risk_items(table_only)] == ["risk:1", "risk:2"]
          and flowitems.risk_items(risk_page("None need a decision.\n")) == [] and flowitems.risk_items({}) == [],
          "a part that is its block alone lists the block's rows; a table with no block, each row by its place")
    for page, name in ((keyed, "keyed"), (edited, "edited"), (twice, "twice"), (table_only, "table only")):
        listed = [i for i in flowitems.listing(page) if i["part"] == "risk"]
        check([i["key"] for i in listed] == [r["key"] for r in flowitems.risk_items(page)]
              and all(flowitems.is_item_key(i["key"]) and flowitems.resolve(page, i["key"])["title"] == i["title"]
                      == i["quote"] for i in listed),
              "every risk the listing names (%s) is an item key that resolves to the same risk" % name)
    check(flowitems.resolve(edited, "risk:RK2")["item"]["id"] == "RK2"
          and json.loads(flowitems.resolve(edited, "risk:2")["text"])["risk"] == "Refunds over the limit email the wrong team",
          "a keyed risk resolves to its block's row; one by place to its row as the table shows it")
    check(raises(lambda: flowitems.resolve(edited, "risk:RK9"), 404) and raises(lambda: flowitems.resolve(edited, "risk:4"), 404)
          and not flowitems.is_item_key("risk:0") and not flowitems.is_item_key("risk:x")
          and raises(lambda: flowitems.resolve(edited, "risk:x"), 400),
          "a risk the part does not ask is not found, and a key of no risk's shape is no item key")


def adjacent_disputes_test():
    print("== Disputed notes back to back each dispute the claim before them, not each other")
    data = {"sections": [{"id": "rules", "title": "Rules", "data": None, "md":
            "Only admins can invite.\n\n> **Disputed:** Codex says members can invite. Claude: the role is checked.\n\n"
            "> **Disputed:** Codex says owners cannot. Claude: they can, `api/invites/router.ts:40`.\n\n"
            "Invites expire after 7 days.\n\n> **Disputed:** Codex says 30. Claude: 7.\n"}]}
    second = flowitems.resolve(data, "disputed:rules:2")
    check(second["title"] == "Only admins can invite." and "Codex says owners cannot" in second["text"]
          and "members can invite" not in second["text"] and second["refs"] == [("", "api/invites/router.ts", 40)],
          "the second of two adjacent notes disputes the claim before both, and carries only its own text")
    check([i.get("claim") for i in flowitems.listing(data)]
          == ["Only admins can invite.", "Only admins can invite.", "Invites expire after 7 days."]
          and flowitems.resolve(data, "disputed:rules:3")["title"] == "Invites expire after 7 days.",
          "the listing names the same claims, and a later note takes the claim nearest before it")
    lone = {"sections": [{"id": "risk", "title": "Risks", "data": None,
                          "md": "> **Disputed:** Codex says nothing. Claude: fine.\n"}]}
    check(flowitems.resolve(lone, "disputed:risk:1")["title"] == "", "a note with no claim before it has none")


PATCH = """@@ -38,6 +38,8 @@ export function router() {
 a
 b
+c
+d
 e
 f
 g
 h
"""


def anchor_test():
    print("== where in the diff an item is about")
    patches = {"api/invites/router.ts": PATCH, "client:lib/api.py": PATCH}
    check(flowitems.anchor([("", "api/invites/router.ts", 40)], patches) == ("api/invites/router.ts", 40, True),
          "a reference on a line of the diff is the anchor")
    check(flowitems.anchor([("", "api/invites/router.ts", 120)], patches) == ("api/invites/router.ts", 45, False),
          "a line outside the hunks moves to the nearest line GitHub accepts")
    check(flowitems.anchor([("", "other.ts", 3), ("", "router.ts", 39)], patches) == ("api/invites/router.ts", 39, True),
          "a file outside the diff is skipped, and a bare file name finds its path")
    check(flowitems.anchor([("client", "lib/api.py", 41)], patches) == ("client:lib/api.py", 41, True)
          and flowitems.anchor([("", "nowhere.ts", 1)], patches) is None,
          "a linked repository's reference anchors there, and nothing in the diff is None")


def file_test():
    print("== a file of the task's worktree at a commit")
    repo, other, task = TMP / "repo", TMP / "client", TMP / "task"
    for r in (repo, other):
        r.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=str(r), check=True)
    (repo / "src").mkdir()
    (repo / "src" / "a.py").write_text("one\n")
    (repo / "bin.dat").write_bytes(b"\0\1\2")
    subprocess.run(["git", "add", "."], cwd=str(repo), check=True)
    subprocess.run(["git", "commit", "-qm", "first"], cwd=str(repo), check=True)
    first = subprocess.run(["git", "rev-parse", "HEAD"], cwd=str(repo), capture_output=True, text=True).stdout.strip()
    (repo / "src" / "a.py").write_text("two\n")
    subprocess.run(["git", "commit", "-qam", "second"], cwd=str(repo), check=True)
    (repo / "src" / "a.py").write_text("uncommitted\n")
    (other / "c.py").write_text("client\n")
    subprocess.run(["git", "add", "."], cwd=str(other), check=True)
    subprocess.run(["git", "commit", "-qm", "c"], cwd=str(other), check=True)
    task.mkdir()
    (task / "state.json").write_text(json.dumps({"worktree": str(repo), "linked": [{"name": "client", "worktree": str(other)}]}))
    f = flowitems.file_at(task, "src/a.py")
    check(f["text"] == "two\n" and f["rev"] == "HEAD" and len(f["commit"]) == 40 and not f["binary"],
          "the default is the worktree's HEAD, not the uncommitted file")
    check(flowitems.file_at(task, "./src/a.py", rev=first[:10])["text"] == "one\n", "any commit, by a short hash")
    check(flowitems.file_at(task, "c.py", repo="client")["text"] == "client\n", "a linked repository's file, by its name")
    b = flowitems.file_at(task, "bin.dat")
    check(b["binary"] and b["text"] is None and b["size"] == 3, "a binary file is named, not shown")
    check(raises(lambda: flowitems.file_at(task, "../etc/passwd"), 400) and raises(lambda: flowitems.file_at(task, "/etc/passwd"), 400)
          and raises(lambda: flowitems.file_at(task, "src/../../x"), 400) and raises(lambda: flowitems.file_at(task, "src"), 404)
          and raises(lambda: flowitems.file_at(task, "a.py", rev="--output=x"), 400)
          and raises(lambda: flowitems.file_at(task, "a.py", rev="nosuch"), 404)
          and raises(lambda: flowitems.file_at(task, "a.py", repo="elsewhere"), 404),
          "only files inside the task's worktrees, at a real commit")


try:
    for suite in (resolve_test, listing_test, risk_items_test, adjacent_disputes_test, anchor_test, file_test):
        if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
            suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
