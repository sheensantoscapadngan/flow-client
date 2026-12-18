#!/usr/bin/python3
"""Tests drafting the record from a conversation (skills/draft-record, lib/flowdraft.py): python3 tests/draft_test.py

A cheap read-only pass reads one of a card's conversations and proposes what it settled - a decision, a finding on a
review card, evidence - for the person to confirm in one click; flow drops a proposal whose quote the person did not
say. The unit part runs lib/flowdraft.py on a hand-made task folder; the cli part runs `flow record --draft` and the
API's POST /api/tasks/<task>/record/draft on a real card, with tests/fake_agent.py answering the pass as FAKE_DRAFT
says (and tests/record_test.py's home, card and conflict-check stand-in).
"""
import json
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowapi  # noqa: E402
import flowdraft as fd  # noqa: E402
import flowops  # noqa: E402

check = rt.check


def transcript(task, name, turns):
    """A transcript as flow keeps it: each turn the person's words (turn_start), then Claude's reply."""
    os.makedirs(os.path.join(task, "conversations"), exist_ok=True)
    with open(os.path.join(task, "conversations", "%s.jsonl" % name), "w") as f:
        for said, reply in turns:
            f.write(json.dumps({"type": "flow", "event": "turn_start", "text": said}) + "\n")
            f.write(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": reply}]}}) + "\n")
            f.write(json.dumps({"type": "flow", "event": "turn_end", "code": 0}) + "\n")


def unit_test():
    print("== draft: the pass's input, and its proposals checked against what the person said")
    d = os.path.join(rt.TMP, "draft-unit")
    os.makedirs(os.path.join(d, "threads"))
    json.dump({"session_id": "th1"}, open(os.path.join(d, "threads", "rules_R1.json"), "w"))
    transcript(d, "thread-th1", [("How long should links last?", "7 or 30 days are usual."),
                                 ("Let's say 7 days, people forward them outside the org", "Noted.")])
    state = {"kind": "build", "title": "Share links", "stages": {}}
    record = {"behaviours": [{"id": "A1", "question": "rules", "statement": "A link expires"}],
              "decisions": [{"id": "plan:Q1", "question": "Expire?", "chosen": "yes", "status": "current"},
                            {"id": "rec:1", "question": "Old", "chosen": "no", "status": "superseded"}]}
    given = fd.draft_input(d, state, record, "thread:rules:R1")
    check(given["conversation"] == "thread-th1" and [t["turn"] for t in given["turns"]] == [1, 2]
          and given["turns"][1]["claude"] == "Noted." and given["kinds"] == ["decision", "evidence"]
          and [x["id"] for x in given["decisions"]] == ["plan:Q1"] and fd.last_turn(given) == 2,
          "a thread's transcript is read turn by turn, with the card's behaviours and current decisions")
    said = "Let's say 7 days, people forward them outside the org"
    out = fd.parse({"proposals": [
        {"kind": "decision", "question": "Link lifetime", "chosen": "7 days", "why": "forwarded", "about": ["A1", "Z9"],
         "supersedes": "rec:1", "settles": "rules", "quote": "say 7 days, people forward them", "turn": 1},
        {"kind": "decision", "question": "Link lifetime", "chosen": "forever", "quote": "make them last forever"},
        {"kind": "decision", "question": "Expire?", "chosen": "Yes", "quote": said},
        {"kind": "finding", "title": "x", "quote": said}]}, given)
    check(len(out) == 1 and out[0]["id"] == "p1" and out[0]["about"] == ["A1"] and out[0]["supersedes"] is None
          and out[0]["turn"] == 2 and out[0]["from"] == {"conversation": "thread-th1", "turn": 2,
                                                         "quote": "say 7 days, people forward them"},
          "a decision keeps only the card's behaviours, a live decision to supersede, and the turn the person said it "
          "in; one quoting words never said, one repeating a current decision, and a finding on a build card are dropped")
    check(fd.parse({"proposals": [{"kind": "decision", "question": "Q", "chosen": "c", "quote": "go with 30 days"}]},
                   dict(given, said="Yes, go with 7 days")) == [] and fd.parse(
        {"proposals": [{"kind": "decision", "question": "Q", "chosen": "c", "quote": "go with 7 days", "turn": 9}]},
        dict(given, said="Yes, go with 7 days"))[0]["from"] == {"conversation": None, "turn": None,
                                                              "quote": "go with 7 days"},
        "words typed into Record a decision count as the person's, with no turn")
    review = fd.draft_input(d, dict(state, kind="review"), record, "thread:rules:R1",
                            findings=[{"key": "BUG-1@aa", "title": "off by one"}])
    out = fd.parse({"proposals": [{"kind": "finding", "title": "Links never expire", "severity": "huge",
                                   "quote": "people forward them outside the org"},
                                  {"kind": "evidence", "about": "A1", "shows": "The email says 7 days", "holds": True},
                                  {"kind": "evidence", "about": ["Z9"], "shows": "nothing it is about"}]}, review)
    check([p["kind"] for p in out] == ["finding", "evidence"] and out[0]["severity"] == "medium"
          and out[1]["result"] == "holds" and out[1]["about"] == ["A1"] and review["findings"][0]["key"] == "BUG-1@aa",
          "a review card takes findings; evidence names a behaviour of the card, else it is dropped")
    for bad in ("decide", "thread:", None):
        try:
            fd.draft_input(d, state, record, bad)
            check(False, "a session that names no conversation (%r) is refused" % bad)
        except fd.DraftError:
            pass
    check(fd.transcript_name(d, state, "discuss") is None and fd.draft_input(d, state, record, "discuss")["turns"] == [],
          "a conversation that has not started has no turns")
    check(flowops.API_LEVEL >= 2, "the routes' level is raised for the app's draft route")

    print("== draft: what could go on the pull request, and a message that changes the plan")
    approved = dict(state, stages={"approve": {"status": "done"}})
    check(fd.draft_input(d, state, record, "discuss")["kinds"] == ["decision", "evidence", "pull_request", "update_base"]
          and fd.draft_input(d, state, record, "discuss", approved=True)["kinds"]
          == ["decision", "evidence", "pull_request", "update_base", "plan_change"]
          and fd.draft_input(d, dict(approved, replan={"open": True}), record, "discuss", approved=True)["kinds"]
          == ["decision", "evidence", "pull_request", "update_base"]
          and fd.draft_input(d, state, record, "thread:rules:R1", approved=True)["kinds"]
          == ["decision", "evidence", "plan_change"]
          and fd.draft_input(d, state, record, "thread:rules:R1")["kinds"] == ["decision", "evidence"]
          and "pull_request" not in fd.draft_input(d, dict(state, kind="review"), record, "discuss")["kinds"],
          "the change's own chat may propose pull request text, and a plan change once the plan is approved and "
          "not already open; a thread only the plan change; a review neither")
    check(fd.build_kinds(state, "chat:c1", approved=True)
          == ["decision", "evidence", "pull_request", "update_base", "plan_change"]
          and fd.build_kinds(state, "chat:c1") == ["decision", "evidence", "pull_request", "update_base"]
          and fd.build_kinds(dict(state, replan={"open": True}), "chat:c1", approved=True)
          == ["decision", "evidence", "pull_request", "update_base"]
          and fd.build_kinds(state, "plan", approved=True) == ["decision", "evidence", "pull_request", "update_base"],
          "every chat on the change is the change's own: pull request text, the base branch, and once approved a "
          "change in what it does (the plan's own chat never: it is the plan)")
    given = fd.draft_input(d, state, record, "thread:rules:R1")
    given["kinds"] = ["pull_request", "plan_change"]
    out = fd.parse({"proposals": [
        {"kind": "pull_request", "where": "description", "body": "Links expire after 7 days.\n\nThanks @sam and @ghost.",
         "why": "a caveat"},
        {"kind": "pull_request", "where": "nowhere", "body": "Replying to the reviewer."},
        {"kind": "pull_request", "body": "  "},
        {"kind": "plan_change", "summary": "Keep links for 7 days only", "quote": "say 7 days", "turn": 2},
        {"kind": "plan_change", "summary": "Invented", "quote": "drop v2 entirely"}]},
        dict(given, said="ask @sam about it"))
    check([p["kind"] for p in out] == ["pull_request", "pull_request", "plan_change"]
          and out[0]["where"] == "description" and out[0]["body"] == "Links expire after 7 days.\n\nThanks @sam and ghost."
          and out[1]["where"] == "comment" and out[2]["summary"] == "Keep links for 7 days only"
          and out[2]["from"] == {"conversation": "thread-th1", "turn": 2, "quote": "say 7 days"},
          "pull request text keeps its lines and only the @mentions the person typed; a plan change quotes the "
          "person's own words, and one they never said is dropped")
    given["kinds"] = ["update_base"]
    out = fd.parse({"proposals": [
        {"kind": "update_base", "quote": "update this against main", "turn": 2},
        {"kind": "update_base", "quote": "update this against main", "turn": 2},
        {"kind": "update_base", "quote": "rebase everything"}]},
        dict(given, said="can you update this against main"))
    check([p["kind"] for p in out] == ["update_base"] and out[0]["quote"] == "update this against main",
          "bringing in the base branch is offered once, and only when the person asked for it in their own words")


def cli_test():
    print("== draft: `flow record --draft` and POST /api/tasks/<task>/record/draft on a card")
    e = rt.Env("draft")
    rt.new_card(e, "TEST-60")
    task = os.path.join(e.work, "TEST-60")
    os.makedirs(os.path.join(task, "threads"), exist_ok=True)
    json.dump({"session_id": "th1"}, open(os.path.join(task, "threads", "rules_R1.json"), "w"))
    turns = [("How long should a download link last?", "Seven days or thirty are the usual choices.")]
    transcript(task, "thread-th1", turns)
    out = e.json("record", "--draft", "TEST-60", "--session", "thread:rules:R1", "--json", cwd=rt.TMP)
    check(out == {"proposals": [], "from_turn": 1, "conversation": "thread-th1"} and e.n("draft-record") == 1
          and "--model sonnet" in open(e.count + "/draft-record-args").read(),
          "a conversation that settled nothing proposes nothing, from one pass on the cheap model, from any folder")
    check("--tools Read,Grep,Glob --strict-mcp-config" in open(e.count + "/draft-record-args").read(),
          "the draft pass gets only the tools that read files and no MCP server")
    given = json.load(open(e.count + "/draft-record-given.json"))
    check(given["turns"][0]["person"] == turns[0][0] and {"A1", "A2"} <= {b["id"] for b in given["behaviours"]}
          and given["plan"].endswith("plan.md") and given["card"]["kind"] == "build",
          "the pass is given the conversation, the card's behaviours and its plan")
    e.json("record", "--draft", "TEST-60", "--session", "thread:rules:R1", "--json", cwd=rt.TMP)
    check(e.n("draft-record") == 1, "an unchanged conversation is not drafted again")

    said = "Let's make download links expire after 7 days, people forward them outside the org"
    turns.append((said, "Got it: 7 days."))
    transcript(task, "thread-th1", turns)
    out = e.json("record", "--draft", "TEST-60", "--session", "thread:rules:R1", "--json", env={"FAKE_DRAFT": "decision"})
    p = (out.get("proposals") or [{}])[0]
    check(out.get("from_turn") == 2 and p.get("kind") == "decision" and p.get("chosen") == "Links expire after 7 days"
          and p.get("quote") == said and p.get("turn") == 2 and p["from"]["conversation"] == "thread-th1"
          and p.get("about") == ["A1"] and p.get("id") == "2-p1",
          "after a turn that settles it, one decision quoting the person's words, about the card's behaviour, kept under its turn")
    plain = e.run("record", "--draft", "TEST-60", "--session", "thread:rules:R1", env={"FAKE_DRAFT": "decision"}).stdout
    check("Decision: How long a download link lasts -> Links expire after 7 days" in plain and said in plain,
          "without --json it prints the proposal and the words it comes from")
    out = e.json("record", "--draft", "TEST-60", "--session", "thread:rules:R1", "--hint", "never mind", "--json",
                 env={"FAKE_DRAFT": "invented"})
    check(out.get("proposals") == [], "a proposal quoting words the person never said is dropped")
    r = e.run("record", "--draft", "TEST-60", "--session", "nowhere", "--json", expect=1)
    check("no nowhere conversation" in r.stderr, "a session that names no conversation is refused")

    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})
    # Accepting it goes through the record's route, so the conflict check runs as for any recorded decision.
    checks = e.n("check-decision")
    code, stored = api.route("POST", "/api/decisions", {}, {
        "task": "TEST-60", "question": p["question"], "chosen": p["chosen"], "why": p["why"],
        "options": p["alternatives"] + [p["chosen"]], "about": p["about"], "settles": p["settles"], "who": "user",
        "from": p["from"]})
    check(code == 200 and stored.get("id") == "rec:1" and stored["from"]["quote"] == said
          and e.n("check-decision") == checks + 1, "recording the proposal keeps its quote and checks it for conflicts")
    api.env["FAKE_DRAFT"] = "supersede"
    code, out = api.route("POST", "/api/tasks/TEST-60/record/draft", {}, {
        "session": "thread:rules:R1", "hint": "make it 30 days", "proposal": p})
    q = (out.get("proposals") or [{}])[0]
    check(code == 200 and q.get("chosen") == "Links expire after 30 days" and q.get("supersedes") == "rec:1"
          and q.get("quote") == "make it 30 days" and q.get("turn") is None,
          "a hint changes the proposal, which then replaces the decision recorded before it")
    given = json.load(open(e.count + "/draft-record-given.json"))
    check(given["hint"] == "make it 30 days" and given["proposal"]["chosen"] == p["chosen"]
          and "rec:1" in [d["id"] for d in given["decisions"]], "the pass is given the hint and the proposal it changes")
    api.env["FAKE_DRAFT"] = "decision"
    code, out = api.route("POST", "/api/tasks/TEST-60/record/draft", {}, {
        "session": "discuss", "said": "Links expire after 14 days because they get forwarded"})
    q = (out.get("proposals") or [{}])[0]
    check(q.get("quote") == "Links expire after 14 days because they get forwarded" and q["from"]["turn"] is None,
          "words typed into Record a decision become a proposal, with no conversation behind them")
    api.env["FAKE_DRAFT"] = "evidence"
    code, out = api.route("POST", "/api/tasks/TEST-60/record/draft", {}, {
        "session": "discuss", "item": {"observed": "Email to ana@acme.test: Your link expires in 7 days",
                                       "source": "mock:email"}})
    q = (out.get("proposals") or [{}])[0]
    check(q.get("kind") == "evidence" and q.get("about") == ["A1"] and q.get("result") == "holds"
          and q.get("source") == "mock:email", "what a mock received becomes evidence for the behaviour it shows")
    refused = []
    for body in ({}, {"session": "nowhere"}, {"session": "discuss", "hint": 7}):
        try:
            api.route("POST", "/api/tasks/TEST-60/record/draft", {}, body)
        except flowapi.ApiError as x:
            refused.append(x.code)
    check(refused == [400, 400, 400], "no session, an unknown one, or a hint that is not text is a 400")


def pr_additions_test():
    print("== draft: what the person adds for the pull request waits for `flow pr`, then goes on it once")
    e = rt.Env("pr-additions")
    rt.new_card(e, "TEST-61", origin=True)
    task = os.path.join(e.work, "TEST-61")
    e.run("approve")
    transcript(task, "discuss-dx", [("Reviewers will ask why 7 days", "Worth saying in the description.")])
    st = json.load(open(os.path.join(task, "state.json")))
    st["stages"].setdefault("discuss", {})["session_id"] = "dx"
    json.dump(st, open(os.path.join(task, "state.json"), "w"))
    out = e.json("record", "--draft", "TEST-61", "--session", "discuss", "--json", cwd=rt.TMP,
                 env={"FAKE_DRAFT": "pull_request"})
    p = (out.get("proposals") or [{}])[0]
    given = json.load(open(e.count + "/draft-record-given.json"))
    check(len(out.get("proposals") or []) == 1 and p.get("kind") == "pull_request" and p.get("where") == "description"
          and "@sam" not in p.get("body", "") and "plan_change" in given["kinds"] and given["pr"] is None,
          "after a turn, the chat may propose text for the pull request, never pinging anyone the person did not name; "
          "one with no text is dropped")
    transcript(task, "discuss-dx", [("Reviewers will ask why 7 days", "Worth saying in the description."),
                                    ("Let's drop v2 and keep v1 only", "This changes the plan: drop the v2 half.")])
    out = e.json("record", "--draft", "TEST-61", "--session", "discuss", "--json", cwd=rt.TMP,
                 env={"FAKE_DRAFT": "plan_change"})
    q = (out.get("proposals") or [{}])[0]
    check(q.get("kind") == "plan_change" and q.get("summary") == "Drop the v2 half and keep v1 only"
          and q.get("quote") == "Let's drop v2 and keep v1 only", "a message that changes the plan is proposed as such")

    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})
    code, a = api.route("POST", "/api/tasks/TEST-61/pr-additions", {}, {"where": "description", "body": p["body"]})
    code2, b = api.route("POST", "/api/tasks/TEST-61/pr-additions", {}, {"where": "comment", "body": "Why 7 days: forwarded links."})
    code3, c = api.route("POST", "/api/tasks/TEST-61/pr-additions", {}, {"where": "comment", "body": "never mind"})
    check((code, code2, a["id"], b["id"], a["where"]) == (200, 200, "N1", "N2", "description"),
          "Add keeps it for the pull request, by where it goes")
    api.route("DELETE", "/api/tasks/TEST-61/pr-additions/%s" % c["id"], {}, None)
    s = e.json("status", "--json")
    check([x["id"] for x in s.get("pr_additions") or []] == ["N1", "N2"] and not os.path.exists(e.count + "/gh-pr-comments"),
          "the status lists what waits; one dropped is gone, and nothing has reached GitHub")
    plain = e.run("pr", "--additions").stdout
    check("N1 (description): Links now expire after 7 days." in plain and "N2 (comment)" in plain,
          "`flow pr --additions` lists them in the terminal")
    refused = []
    for body in ({"where": "elsewhere", "body": "x"}, {"where": "comment", "body": ""}, {"where": "comment"}):
        try:
            api.route("POST", "/api/tasks/TEST-61/pr-additions", {}, body)
        except flowapi.ApiError as x:
            refused.append(x.code)
    check(refused == [400, 400, 400], "an addition needs where it goes and its text")

    print("== draft: a proposal waits with its conversation until it is answered")
    code, waiting = api.route("POST", "/api/tasks/TEST-61/record/draft", {}, {"session": "discuss", "pending": True})
    kinds = [x["kind"] for x in waiting["proposals"]]
    check(code == 200 and kinds == ["pull_request", "plan_change"] and waiting["from_turn"] == 2
          and all(x["id"] in (p["id"], q["id"]) for x in waiting["proposals"]),
          "leaving the change and coming back (or a restart) finds what was proposed and not answered (%s)" % kinds)
    drafts = e.n("draft-record")
    again = e.json("record", "--draft", "TEST-61", "--session", "discuss", "--json", cwd=rt.TMP,
                   env={"FAKE_DRAFT": "plan_change"})
    check(e.n("draft-record") == drafts and [x["id"] for x in again["proposals"]] == [q["id"]],
          "the same conversation drafted again answers from what was kept, under the same id")
    api.route("POST", "/api/tasks/TEST-61/record/draft", {}, {"session": "discuss", "answered": q["id"], "answer": "dismissed"})
    code, waiting = api.route("POST", "/api/tasks/TEST-61/record/draft", {}, {"session": "discuss", "pending": True})
    again = e.json("record", "--draft", "TEST-61", "--session", "discuss", "--json", cwd=rt.TMP,
                   env={"FAKE_DRAFT": "plan_change"})
    check([x["kind"] for x in waiting["proposals"]] == ["pull_request"] and again["proposals"] == [],
          "an answered proposal is gone for good, even when the conversation is drafted again")
    code, other = api.route("POST", "/api/tasks/TEST-61/record/draft", {}, {"session": "plan", "pending": True})
    check(other["proposals"] == [], "each conversation keeps its own")

    e.run("finish")
    body = open(os.path.join(task, "pr-body.md")).read()
    posted = [json.loads(x) for x in open(e.count + "/gh-pr-comments")] if os.path.exists(e.count + "/gh-pr-comments") else []
    check("Links now expire after 7 days." in body and [x["body"].strip() for x in posted] == ["Why 7 days: forwarded links."]
          and posted[0]["url"].endswith("/pull/42"),
          "opening the pull request puts the description line in its description and posts the comment")
    check(e.json("status", "--json").get("pr_additions") == [], "once posted, nothing waits")


def comment_talk_test():
    print("== draft: what review comment drafting reads of the person's conversations, bounded")
    d = os.path.join(rt.TMP, "draft-talk")
    os.makedirs(os.path.join(d, "threads"))
    long_reply = "Checked the cart code. " * 40
    turns = [("Turn %d: the order total rounds twice in cart.js." % n, long_reply) for n in range(1, 21)]
    turns[-1] = ("Ask the author whether per-line rounding is on purpose. " + "x" * 3000, "Agreed, a question fits.")
    json.dump({"key": "BUG-1@aaaaaa", "session_id": "s-bug1", "turns": 20},
              open(os.path.join(d, "threads", "BUG-1_aaaaaa.json"), "w"))
    transcript(d, "thread-s-bug1", turns)
    json.dump({"key": "IMP-2@bbbbbb", "session_id": "s-imp2", "turns": 1},
              open(os.path.join(d, "threads", "IMP-2_bbbbbb.json"), "w"))
    transcript(d, "thread-s-imp2", [("Drop this one.", "Fine.")])
    state = {"kind": "review", "stages": {"discuss": {"session_id": "main1"}}}
    transcript(d, "discuss-main1", [("What does SEC-10 mean?", "It is about tokens."),
                                    ("Look at checkout/cart.js again", "It rounds per line."),
                                    ("Unrelated: what is the PR about?", "Discounts."),
                                    ("The Discount applies twice on refunds finding matters most", "Yes."),
                                    ("Thanks", "Sure."), ("One more", "Ok."), ("Last", "Done.")])
    json.dump({"chats": [{"id": "c1", "title": "Side", "session_id": "side1", "turns": 2}]},
              open(os.path.join(d, "chats.json"), "w"))
    transcript(d, "chat-side1", [("Is SEC-1 real?", "Yes, the token leaks."), ("ok", "ok")])
    findings = [{"ids": ["BUG-1"], "key": "BUG-1@aaaaaa", "file": "checkout/cart.js", "title": "Rounds twice"},
                {"ids": ["SEC-1"], "key": "SEC-1@cccccc", "file": "auth/token.js",
                 "title": "Discount applies twice on refunds"}]
    given = fd.comment_conversations(d, state, findings)
    thread = given["threads"][0]
    size = sum(len(t["person"]) + len(t["claude"]) for t in thread["turns"])
    check(len(given["threads"]) == 1 and thread["ids"] == ["BUG-1"] and thread["turns"][-1]["turn"] == 20
          and thread["earlier_turns_left_out"] == 20 - len(thread["turns"]) > 0 and size <= fd.THREAD_CHARS
          and [t["turn"] for t in thread["turns"]] == sorted(t["turn"] for t in thread["turns"]),
          "a long thread keeps its newest turns within the bound, in order, and says how many it left out")
    check(thread["turns"][-1]["person"].endswith("...") and len(thread["turns"][-1]["person"]) <= fd.TURN_CHARS + 3,
          "a very long message is cut")
    check(not any(t["ids"] == ["IMP-2"] for t in given["threads"]),
          "only the findings being drafted have their threads read")
    chat = given["card_chat"]["turns"]
    where = [(t["chat"], t["turn"], t["about"]) for t in chat]
    check(("main", 2, ["BUG-1"]) in where and ("main", 4, ["SEC-1"]) in where and ("c1", 1, ["SEC-1"]) in where
          and not any(w[:2] == ("main", 1) for w in where) and not any(w[:2] == ("main", 3) for w in where)
          and [w[:2] for w in where if not w[2]] == [("main", 5), ("main", 6), ("main", 7)],
          "the card chat gives the turns that name a drafted finding by file, ID or title, in any chat, and the main "
          "chat's last few; SEC-10 is not SEC-1")
    check(fd.comment_conversations(d, {"kind": "review", "stages": {}},
                                   [{"ids": ["NEW-1"], "key": "NEW-1@dddddd", "file": None, "title": None}]) is None,
          "with no conversation about them there is nothing to give")
    check(fd.thread_print(d, "BUG-1@aaaaaa") == "s-bug1:20" and fd.thread_print(d, "NONE-1@x") == ""
          and fd.thread_print(d, None) == "", "a thread's print is its session and its finished turns, from its info file")
    one = fd.thread_turns(d, state, "BUG-1@aaaaaa", limit=200)
    check(one["turns"][-1]["turn"] == 20 and len(one["turns"]) == 1 and one["earlier_turns_left_out"] == 19
          and one["turns"][0]["person"] and one["turns"][0]["claude"] == "Agreed, a question fits.",
          "one finding's thread, as the fix of it reads it: both sides, the newest turn always, and how many were cut")
    check(fd.thread_turns(d, state, "NONE-1@x") is None and fd.thread_turns(d, state, None) is None,
          "a finding with no thread has none to give")
    fd.CHAT_CHARS, was = 60, fd.CHAT_CHARS
    try:
        small = fd.comment_conversations(d, state, findings)["card_chat"]
    finally:
        fd.CHAT_CHARS = was
    check(small["left_out"] > 0 and all(t["about"] for t in small["turns"]),
          "the card chat stays within its bound, keeping the turns that name a finding first")


def main():
    try:
        unit_test()
        comment_talk_test()
        rt.setup_home()
        cli_test()
        pr_additions_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
