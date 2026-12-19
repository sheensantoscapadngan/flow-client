#!/usr/bin/python3
"""Tests search inside the cards (design.md section 44): lib/flowsearch.py and GET /api/search, on invented task
folders in a throwaway work folder: python3 tests/search_test.py

The route reads the cards' own files (the record, the plan, the walkthrough, every chat's transcript) and the statuses
flow home already built; it never runs a command, keeps what it read until a file changes, and caps what it answers.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "lib"))
import flowapi  # noqa: E402
import flowsearch as fs  # noqa: E402

TMP = tempfile.mkdtemp(prefix="flow-search-")
WORK = os.path.join(TMP, "work")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(data if isinstance(data, str) else json.dumps(data))


def lines(path, items):
    write(path, "".join(json.dumps(x) + "\n" for x in items))


def exchange(question, answer, tool=False):
    """One turn as a transcript keeps it: the person's words, maybe a tool call, then the answer."""
    out = [{"type": "flow", "event": "turn_start", "text": question}]
    if tool:
        out += [{"type": "assistant", "message": {"content": [{"type": "text", "text": "Let me look at the export."},
                                                            {"type": "tool_use", "id": "t1", "name": "Read"}]}}]
    return out + [{"type": "assistant", "message": {"content": [{"type": "text", "text": answer}]}},
                  {"type": "flow", "event": "turn_end", "code": 0}]


PLAN = """# Export shop orders

Shop owners download their orders as a file.

```json
{"acceptance_criteria": [{"id": "A1", "text": "An owner downloads every order of the shop as a CSV file"},
                         {"id": "A2", "text": "An empty shop gets a file with only the header row"}],
 "open_decisions": [{"id": "Q1", "question": "Which columns come first?", "options": ["Date first", "Total first"],
                     "recommended": "Date first"}]}
```
"""


def make_card(name, title, worktree, kind="build"):
    """An invented card: its state, plan, a recorded decision, the plan's chat, two chats (one closed), and a
    walkthrough chapter."""
    d = os.path.join(WORK, name)
    write(os.path.join(d, "state.json"), {"kind": kind, "title": title, "branch": "feature/" + name,
                                         "worktree": worktree,
                                         "stages": {"plan": {"session_id": "s-plan"}}})
    write(os.path.join(d, "plan.md"), PLAN)
    write(os.path.join(d, "record.json"), {"decisions": [{"id": "rec:1", "question": "Where does the export button go?",
                                                          "chosen": "Beside the orders filter", "why":
                                                          "Owners look there first", "who": "user",
                                                          "source": "recorded"}]})
    write(os.path.join(d, "walkthrough.json"), {"chapters": [{"id": "ch-export", "title": "The export stream",
                                                              "md": "Rows are **streamed** as they are read, so a "
                                                                    "large shop never waits on a spinner."}]})
    write(os.path.join(d, "chats.json"), {"chats": [
        {"id": "c1", "title": "Will a big export time out?", "session_id": "s-c1"},
        {"id": "c2", "title": "Column order", "session_id": "s-c2", "closed": True}]})
    conv = os.path.join(d, "conversations")
    lines(os.path.join(conv, "plan-s-plan.jsonl"), exchange("Can an owner pick the date range?",
                                                            "Not in this change: it exports every order."))
    lines(os.path.join(conv, "chat-s-c1.jsonl"), exchange("Will a big export time out?",
                                                          "No. It streams rows as it reads them.", tool=True))
    lines(os.path.join(conv, "chat-s-c2.jsonl"), exchange("Which order are the columns in?",
                                                          "Date, customer, then total, the same order as the orders "
                                                          "table on screen."))
    return d


def lib_test():
    print("== lib/flowsearch.py: the matching rule, snippets, markdown and turns")
    check(fs.normal("  Orders   TABLE ") == "orders table", "the query is matched as its words in order, any case, "
          "any run of spaces")
    text = "Date, customer, then total, the same order as the orders table on screen, for every shop owner who asks."
    s = fs.snippet(text, text.index("orders table"), len("orders table"), radius=20)
    check(s["match"] == "orders table" and s["before"].startswith("…") and s["after"].endswith("…")
          and not s["before"][1:].startswith(" "), "a snippet cuts at words around the match, with … where it goes on")
    whole = fs.snippet("A short line", 2, 5)
    check(whole == {"before": "A ", "match": "short", "after": " line"}, "a short text is its own snippet, whole")
    check(fs.read_text("**Rows** are `streamed`, see [the docs](https://example.com).\n\n- one\n- two") ==
          "Rows are streamed, see the docs. one two", "markdown reads as its words on one line")
    turns = fs.turns(exchange("Will it time out?", "No, it streams.", tool=True)
                     + [{"type": "flow", "event": "turn_start", "text": "Thanks"}])
    check(turns == [{"you": "Will it time out?", "flow": "No, it streams."}, {"you": "Thanks", "flow": ""}],
          "a turn is what the person said and the answer after the last tool call, as the chat shows it")
    again = fs.turns([{"type": "user_message", "text": "Hi"}, {"type": "flow", "event": "turn_start", "text": "Hi"},
                      {"type": "assistant", "message": {"content": [{"type": "text", "text": "Hello"}]}}])
    check(again == [{"you": "Hi", "flow": "Hello"}], "the person's words recorded again as the turn starts are one turn")
    check(fs.flows_own("Make the fixes I decided now, then tell me") and not fs.flows_own("Does it start on Monday?"),
          "Flow's own messages to the discussion are not the person's Earlier discussion")


def api(env_cmd=None):
    return flowapi.Api([sys.executable, os.path.join(ROOT, "bin", "flow")], WORK, "token", "test")


def route_test():
    print("== GET /api/search: every card's rows and chats, from its files, never a command")
    tree = os.path.join(TMP, "tree")
    os.makedirs(tree, exist_ok=True)
    make_card("shop-export", "Export shop orders", tree)
    make_card("shop-review", "Review the invoice page", tree, kind="review")
    a = api()
    ran = []
    real_run, real_popen = subprocess.run, subprocess.Popen

    def refuse(*args, **kwargs):
        ran.append(args[0] if args else kwargs.get("args"))
        raise AssertionError("search ran a command: %r" % (args[:1],))
    subprocess.run, subprocess.Popen = refuse, refuse
    try:
        t0 = time.time()
        found = a.route("GET", "/api/search", {"q": ["orders TABLE"]}, None)[1]
        cold = time.time() - t0
        t0 = time.time()
        again = a.route("GET", "/api/search", {"q": ["orders TABLE"]}, None)[1]
        warm = time.time() - t0
        everything = a.route("GET", "/api/search", {"q": ["the"], "limit": ["3"]}, None)[1]
        plan = a.route("GET", "/api/search", {"q": ["header row"]}, None)[1]
        decided = a.route("GET", "/api/search", {"q": ["beside the orders filter"]}, None)[1]
        chapter = a.route("GET", "/api/search", {"q": ["never waits on a spinner"]}, None)[1]
        planned = a.route("GET", "/api/search", {"q": ["pick the date range"]}, None)[1]
        tool_words = a.route("GET", "/api/search", {"q": ["let me look at the export"]}, None)[1]
    finally:
        subprocess.run, subprocess.Popen = real_run, real_popen
    check(not ran, "search runs no command: no agent, no git, no flow status")
    hit = next((h for h in found["hits"] if h["card"] == "shop-export"), None)
    check(hit is not None and hit["place"] == {"tab": "conversation", "chat": "c2", "turn": 0}
          and hit["chat"] == "Column order" and hit["title"] == "Export shop orders" and hit["kind"] == "build"
          and hit["label"] == "Flow" and hit["snippet"]["match"] == "orders table",
          "a closed chat's answer is found, with its card, its chat and turn, and the words as written: %r" % (hit,))
    check(any(h["card"] == "shop-review" and h["kind"] == "review" for h in found["hits"]),
          "every card is searched, reviews too")
    check(again == found, "asked again, the same answer")
    check(warm < max(cold, 0.05), "asked again, it answers from what it kept (cold %.1f ms, warm %.1f ms)"
          % (cold * 1000, warm * 1000))
    check(len(everything["hits"]) == 3 and everything["more"] is True, "the answer is capped, saying there is more")
    p = next((h for h in plan["hits"] if h["card"] == "shop-export"), None)
    check(p is not None and p["place"] == {"tab": "behaviour", "entity": "page:item:A2"}
          and p["snippet"]["after"] == "",
          "a plan's behaviour is found on Behaviour from the plan alone, at its line of the page (never seen running), "
          "its words once: %r" % (p,))
    dd = next((h for h in decided["hits"] if h["card"] == "shop-export"), None)
    # Nothing anyone could see shows it, so the app lists it on How it's built (shared/built.ts aboutCode).
    check(dd is not None and dd["place"] == {"tab": "built", "entity": "rec:1"},
          "a decision the person recorded is found at its row, on the tab the app shows it on: %r" % (dd,))
    ch = next((h for h in chapter["hits"] if h["card"] == "shop-export"), None)
    check(ch is not None and ch["place"] == {"tab": "built", "chapter": "ch-export"} and "streamed" in
          ch["snippet"]["before"] + ch["snippet"]["match"] + ch["snippet"]["after"] or (ch and "**" not in json.dumps(ch)),
          "a chapter of How it's built is found, its markdown read as words: %r" % (ch,))
    pl = next((h for h in planned["hits"] if h["card"] == "shop-export"), None)
    check(pl is not None and pl["place"]["chat"] == "plan" and pl["chat"] == "Plan" and pl["label"] == "You",
          "what the person said in the plan's chat is found: %r" % (pl,))
    check(not tool_words["hits"], "the work before a tool call, folded in the chat, is not what a turn answered")

    # A changed file is read again; the rest stays as kept.
    conv = os.path.join(WORK, "shop-export", "conversations", "chat-s-c1.jsonl")
    time.sleep(0.01)
    lines(conv, exchange("Will a big export time out?", "It streams rows to a gzip file now."))
    later = a.route("GET", "/api/search", {"q": ["gzip"]}, None)[1]
    check([h["place"].get("chat") for h in later["hits"]] == ["c1"], "a chat that changed is read again")

    # The status flow home already built is used for the record, the findings and the tests.
    # (The card's owner keeps it: lib/flowowner.py, as (stamp, status, when built).)
    a.owner.card("shop-export").status = ("stamp", {
        "task": {"title": "Export shop orders"},
        "record": {"behaviours": [{"id": "A1", "statement": "An owner downloads every order", "after":
                                   "A file named orders-42.csv", "origin": "intended", "status": "built"}],
                   "decisions": [], "evidence": []},
        "findings": {"open": [{"key": "BUG-1", "title": "A refund row is counted twice",
                               "failure_scenario": "An owner with a refunded order sees it twice in the file"}]},
        "test": {"scenarios": [{"id": "T1", "name": "Download with three orders", "expected": "three rows"}]}},
        time.time())
    status = a.route("GET", "/api/search", {"q": ["refunded order"]}, None)[1]
    f = next((h for h in status["hits"] if h["card"] == "shop-export"), None)
    check(f is not None and f["place"] == {"tab": "decisions", "entity": "BUG-1"},
          "a finding the status lists is found on Decisions, at its row: %r" % (f,))
    after = a.route("GET", "/api/search", {"q": ["orders-42.csv"]}, None)[1]
    check(any(h["place"] == {"tab": "behaviour", "entity": "A1"} for h in after["hits"]),
          "a behaviour's before and after, as the status's record has them, are found")
    test = a.route("GET", "/api/search", {"q": ["three rows"]}, None)[1]
    check(any(h["place"] == {"tab": "behaviour", "entity": "test:T1"} for h in test["hits"]), "a test is found")

    for q, why in (([""], "no words"), (["x" * 201], "too long")):
        try:
            a.route("GET", "/api/search", {"q": q}, None)
            check(False, "a query with %s is refused" % why)
        except flowapi.ApiError as e:
            check(e.code == 400, "a query with %s is refused" % why)
    shutil.rmtree(os.path.join(WORK, "shop-review"))
    gone = a.route("GET", "/api/search", {"q": ["orders table"]}, None)[1]
    check(all(h["card"] != "shop-review" for h in gone["hits"]), "a card deleted is no longer found")


def scale_test():
    print("== many cards: cold and warm")
    tree = os.path.join(TMP, "tree")
    for i in range(40):
        make_card("shop-%02d" % i, "Shop change %d" % i, tree)
    a = api()
    t0 = time.time()
    a.route("GET", "/api/search", {"q": ["orders table"]}, None)
    cold = time.time() - t0
    t0 = time.time()
    r = a.route("GET", "/api/search", {"q": ["orders table"]}, None)[1]
    warm = time.time() - t0
    print("   42 cards: cold %.0f ms, warm %.0f ms" % (cold * 1000, warm * 1000))
    check(len(r["hits"]) <= fs.LIMIT and r["more"] is False or len(r["hits"]) == fs.LIMIT, "at most 50 hits")
    check(warm < 0.25, "warm, 42 cards answer in under 250 ms (%.0f ms)" % (warm * 1000))


if __name__ == "__main__":
    try:
        lib_test()
        route_test()
        scale_test()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%d FAILED" % len(failures) if failures else "\nALL PASSED")
    sys.exit(1 if failures else 0)
