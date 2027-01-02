#!/usr/bin/python3
"""Tests chats (lib/flowchats.py, app/docs/design.md section 37):
python3 tests/chats_test.py [unit|card|build|browser|repo]

More chats on a card beside its main one, each with its own history: read-only while the card plans, a discussion of
its own once the plan is approved (its edits checked by Done discussing, one editing turn at a time), and on a
review read-only. While the build holds the card, every chat on it, the main one too, answers at once, reading only,
and a findings check that fails never fails a turn (the build part). And chats about repositories before there is a card: read-only in the repository's checkout, a
cheap pass after each turn that proposes a build card, and Build this making the card as New change does, its
planning started from the chat. The unit part runs lib/flowchats.py on bare folders; the card and repo parts run
flow itself and the API's routes with the stand-in agents (tests/fake_agent.py) and a throwaway HOME, as
tests/record_test.py does. (tests/run.py has a suite named chat_test, about one conversation's turns; this file is
chats_test.)
"""
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowapi  # noqa: E402
import flowchats as fc  # noqa: E402

check = rt.check


def ndjson(text):
    out = []
    for raw in (text or "").splitlines():
        try:
            out.append(json.loads(raw))
        except ValueError:
            continue
    return out


def events(lines, name):
    return [x for x in lines if x.get("type") == "flow" and x.get("event") == name]


def api_for(e):
    return flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test",
                       env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})


def refused(api, method, path, body=None):
    try:
        code, out = api.route(method, path, {}, body)
    except flowapi.ApiError as x:
        return x.code, str(x)
    return code, out


def stream(api, path, body):
    code, lines = api.route("POST", path, {}, body)
    return code, list(lines)


def confirm_running(folder):
    """Whether a background check of the findings holds the card's .confirm.lock (bin/flow confirm_running)."""
    import fcntl
    try:
        with open(os.path.join(folder, ".confirm.lock"), "w") as held:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return True
    return False


def prompts(e, kind):
    path = os.path.join(e.count, "%s-turn-prompts" % kind)
    return [json.loads(l) for l in open(path)] if os.path.exists(path) else []


class Holder:
    """A process standing in for a flow command that holds one of a folder's locks."""

    def __init__(self, folder, lock, command):
        self.proc = subprocess.Popen(["sleep", "60"])
        self.path = os.path.join(folder, lock)
        open(self.path, "w").write("%d %s" % (self.proc.pid, command))

    def end(self):
        self.proc.kill()
        self.proc.wait()
        if os.path.exists(self.path):
            os.remove(self.path)


def unit_test():
    print("== chats: titles, ids, and lists that tolerate missing or corrupt files")
    d = Path(rt.TMP) / "chats-unit"
    d.mkdir()
    check(fc.title_from("\n  How does   the cache expire?\nmore") == "How does the cache expire?",
          "a chat's title is its first message's first line")
    check(fc.title_from("Is this right?\n\nFrom Notes:\n\n> Orders ship free.") == "Is this right?",
          "a message with a quote is titled by the person's words")
    check(fc.title_from("Why does this fail:\n\n> Orders ship free.") == "Why does this fail:",
          "a question before a quote of the person's own titles the chat")
    check(fc.title_from("From Notes:\n\n>\n> Orders ship free.\n> Always.") == "Orders ship free.",
          "a message that is only a quote is titled by what it quotes")
    check(fc.title_from(" \n> ") == "", "a message with no words gives no title")
    long = fc.title_from("word " * 30)
    check(len(long) <= fc.TITLE_MAX + 1 and long.endswith("…"), "a long first line is cut to about 60 characters")
    check(fc.card_list(d) == [], "a card with no chats lists none")
    (d / "chats.json").write_text("{not json")
    check(fc.card_list(d) == [], "a corrupt chats file lists none, and does not fail")
    (d / "chats.json").write_text(json.dumps({"chats": [{"id": "c1", "title": "x"}, "junk", {"id": "../x"}]}))
    check([c["id"] for c in fc.card_list(d)] == ["c1"], "entries that are not chats are left out")
    c2 = fc.card_new(d, "Edge cases")
    c3 = fc.card_new(d)
    check(c2["id"] == "c2" and c3["id"] == "c3" and c2["title"] == "Edge cases" and c3["title"] is None,
          "new chats take the next id, c1, c2, ...")
    listed = fc.card_list(d)
    check([c["id"] for c in listed] == ["c1", "c2", "c3"] and set(listed[1]) == {
        "id", "title", "created", "updated", "turns", "closed", "running", "edits"} and listed[2]["title"] == "New chat"
        and listed[1]["edits"] is False,
        "the list is oldest first, in the contract's shape")
    sleeper = Holder(str(d), ".lock-chat-c2", "chat")
    check(fc.card_list(d)[1]["running"] and not fc.card_list(d)[2]["running"], "a chat whose turn runs says so")
    sleeper.end()
    try:
        fc.card_get(d, "c9")
        missing = None
    except fc.ChatError as x:
        missing = x.code
    check(missing == 404, "an unknown chat is a 404")

    print("== the card's own conversations shown as chats close and reopen as any chat does")
    shown = fc.card_shown(d, "review")
    check([c["id"] for c in shown] == ["c1", "c2", "c3", "review"]
          and shown[-1] == {"id": "review", "session": "discuss", "closed": False},
          "a review lists every chat it shows: the person's, then its own chat (its discussion), open")
    check(fc.card_shown(d, "build")[-1] == {"id": "plan", "session": "plan", "closed": False}
          and fc.card_shown(d, None)[-1]["id"] == "plan" and fc.card_shown(d, "fixes") == fc.card_list(d),
          "a change lists its Plan; a card that is neither shows only the person's chats")
    out = fc.conversation_set(d, "review", "review", True)
    kept = json.loads((d / "chats.json").read_text())
    check(out == {"id": "review", "session": "discuss", "closed": True} and fc.card_shown(d, "review")[-1]["closed"]
          and kept["conversations"]["review"]["closed_at"] and [c["id"] for c in fc.card_list(d)] == ["c1", "c2", "c3"],
          "closing a review's own chat keeps only that it is closed, beside the person's chats")
    fc.card_update(d, "c1", lambda c: c.update(closed=True))
    fc.card_new(d)
    check(fc.card_shown(d, "review")[-1]["closed"] and fc.card_get(d, "c1")["closed"],
          "changing or adding a chat of the person's keeps it closed")
    stamp = (d / "chats.json").stat().st_mtime_ns
    fc.talked(d, "review", "plan")
    fc.talked(d, "build", "discuss")
    check((d / "chats.json").stat().st_mtime_ns == stamp and fc.card_shown(d, "review")[-1]["closed"],
          "a turn of another conversation leaves it closed and writes nothing")
    fc.talked(d, "review", "discuss")
    check(not fc.card_shown(d, "review")[-1]["closed"], "a turn the person sends to it opens it again")
    stamp = (d / "chats.json").stat().st_mtime_ns
    fc.talked(d, "review", "discuss")
    check((d / "chats.json").stat().st_mtime_ns == stamp, "a turn of it while it is open writes nothing")
    check(fc.conversation_set(d, "build", "plan", True)["closed"] and not fc.conversation_set(d, "build", "plan", False)["closed"],
          "a change's Plan closes and reopens")
    for kind, cid in (("build", "review"), ("review", "plan"), ("review", "c1"), ("review", None)):
        try:
            fc.conversation_set(d, kind, cid, True)
            wrong = None
        except fc.ChatError as x:
            wrong = x.code
        check(wrong == 404, "no such conversation on a %s card: %r is a 404" % (kind, cid))

    print("== a chat's own folder of files, and nothing outside it")
    check(fc.card_files(d, "main") == d / "chat-files" / "main" and fc.card_files(d, "c2") == d / "chat-files" / "c2",
          "a card's chats keep their files in the task folder, the main chat's under main")
    for bad in ("../c1", "c0", "x", "", None):
        try:
            fc.card_files(d, bad)
            refused_id = False
        except fc.ChatError:
            refused_id = True
        check(refused_id, "a chat id that is not one names no folder (%r)" % bad)
    folder = fc.card_files(d, "c2")
    (folder / "pages").mkdir(parents=True)
    (folder / "pages" / "demo.html").write_text("<p>hi</p>")
    (d / "plan.md").write_text("secret plan")
    (folder / "plan.md").symlink_to(d / "plan.md")
    (folder / "inside.html").symlink_to(folder / "pages" / "demo.html")
    real = (folder / "pages" / "demo.html").resolve()
    check(fc.chat_file(folder, "pages/demo.html") == real and fc.chat_file(folder, "inside.html") == real,
          "a file in the folder is found, through a link that stays inside it too")
    for bad in ("../plan.md", "pages/../../plan.md", "/etc/hosts", "plan.md", "pages", "missing.html", "",
                "pages//demo.html", "./pages/demo.html", "a\\b", None):
        check(fc.chat_file(folder, bad) is None, "a path out of the folder, to a folder, or to nothing is refused (%r)" % bad)
    check(fc.chat_file(d / "chat-files" / "c9", "demo.html") is None, "a chat with no folder yet has no files")
    check("%s/demo.html" % folder in fc.files_line(folder) and "unless they ask for a file in the repository"
          in fc.files_line(folder), "the agent is told where its files go, and that the repository is not the place")

    work = Path(rt.TMP) / "chats-unit-work"
    check(fc.repo_list(work) == [], "no repository chats when the folder is missing")
    a = fc.repo_new(work, [{"name": "app", "repo": "/x/app", "github": "acme/app"}])
    time.sleep(1.1)
    b = fc.repo_new(work, [{"name": "api", "repo": None, "github": "acme/api"}], title="Rate limits")
    (work / ".chats" / "rc-0000beef").mkdir()
    (work / ".chats" / "rc-0000beef" / "chat.json").write_text("[]")
    (work / ".chats" / "notachat").mkdir()
    listed = fc.repo_list(work)
    check([c["id"] for c in listed] == [b["id"], a["id"]] and listed[0]["title"] == "Rate limits"
          and listed[1]["title"] == "app" and set(listed[0]) == {"id", "title", "repos", "created", "updated",
                                                                   "turns", "running", "closed", "cards", "proposal",
                                                                   "changes", "asked", "drafting"}
          and listed[0]["changes"] == [] and listed[0]["asked"] is None and listed[0]["drafting"] is False,
          "repository chats list newest first, skip corrupt folders, and are in the contract's shape")
    check(fc.REPO_ID.match(a["id"]) and str(fc.repo_folder(work, a["id"])).startswith(str(work / ".chats")),
          "a repository chat lives in the work folder's .chats")
    check(fc.repo_files(work, a["id"]) == work / ".chats" / a["id"] / "files",
          "its files are in its own folder, so deleting the chat deletes them")
    try:
        fc.repo_folder(work, "../../etc")
        bad = None
    except fc.ChatError as x:
        bad = x.code
    check(bad == 404, "an id that is not a chat's never names a folder")
    try:
        fc.repo_new(work, [{"name": str(i)} for i in range(4)])
        many = None
    except fc.ChatError as x:
        many = x.code
    check(many == 400, "a chat is about at most three repositories")


def card_test():
    print("== chats on a card: read-only while planning, a discussion of its own once approved, checked by Done "
          "discussing, one editing turn at a time")
    e = rt.Env("chats-card")
    rt.new_card(e, "TEST-80")
    task = os.path.join(e.work, "TEST-80")
    api = api_for(e)

    out = e.json("chat", "--new", "--json")
    check(out.get("id") == "c1" and out.get("turns") == 0 and not out.get("closed"), "flow chat --new opens c1")
    r = e.run("chat", "c1", "--turn", "--message", "How does average handle negatives?\nAnd zero?")
    lines = ndjson(r.stdout)
    res = events(lines, "result")
    check(r.returncode == 0 and events(lines, "turn_start")[0]["text"].startswith("How does average")
          and any(x.get("type") == "assistant" for x in lines) and res and res[-1]["can_edit"] is False,
          "a chat's turn streams like the main chat's, and says it cannot edit while planning")
    check(res and res[-1]["chat"]["running"] is False, "the turn's result says the chat is no longer running")
    first = prompts(e, "chat")[0]["prompt"]
    check("several chats on this change" in first and os.path.join(task, "plan.md") in first
          and "Do not edit any file, the plan included" in first and "say it in the Plan chat" in first
          and "main chat" not in first and first.rstrip().endswith("And zero?"),
          "its first turn gets the card's context, what it may not do (the plan changes in the Plan chat), and that "
          "there can be several chats; no chat is the main one")
    files = os.path.join(task, "chat-files", "c1")
    args = open(e.count + "/chat-turn-args").read()
    env = json.load(open(e.count + "/chat-turn-cwd"))
    check("--disallowedTools NotebookEdit" in args and "Edit,Write" not in args and env["FLOW_EDIT_ONLY"] == files,
          "while planning, a chat's agent keeps its file tools only for its own folder (the guard holds them there)")
    check(first.startswith("Files for the user to look at: this chat has its own folder, %s," % files)
          and "not in the repository, unless they ask for a file in the repository" in first
          and os.path.isdir(files), "its first turn names the chat's own folder of files, made outside the repository")
    chats = e.json("status", "--json").get("chats") or []
    check(len(chats) == 2 and chats[0]["id"] == "c1" and chats[0]["title"] == "How does average handle negatives?"
          and chats[0]["turns"] == 1 and chats[0]["updated"] and not chats[0]["running"]
          and chats[1] == {"id": "plan", "session": "plan", "closed": False},
          "flow status --json lists the chat, titled by its first message's first line, then Plan")
    sid = json.load(open(os.path.join(task, "chats.json")))["chats"][0]["session_id"]
    check(os.path.exists(os.path.join(task, "conversations", "chat-%s.jsonl" % sid)),
          "its transcript is kept beside the main chat's")
    r = e.run("chat", "c1", "--turn", "--message", "thanks")
    check(prompts(e, "chat")[-1]["resume"] and prompts(e, "chat")[-1]["prompt"] == "thanks",
          "a later turn resumes the chat's own session with only the person's words (the folder was named once)")
    open(os.path.join(files, "demo.html"), "w").write("<h1>demo</h1>")
    os.symlink(os.path.join(task, "plan.md"), os.path.join(files, "plan.md"))
    import flowhome
    check(flowhome.chat_file(e.work, "TEST-80", "c1", "demo.html") == Path(files, "demo.html").resolve()
          and flowhome.chat_file(e.work, "TEST-80", "c1", "plan.md") is None
          and flowhome.chat_file(e.work, "TEST-80", "c1", "../../plan.md") is None
          and flowhome.chat_file(e.work, "TEST-80", "c2", "demo.html") is None
          and flowhome.chat_file(e.work, "../TEST-80", "c1", "demo.html") is None,
          "flow home serves a chat's file from its own folder only: no climbing out, no link out, no other chat's")

    closed = e.json("chat", "c1", "--close", "--json")
    check(closed.get("closed") is True and e.json("chat", "--list", "--json")["chats"][0]["closed"],
          "a closed chat stays listed")
    turns = e.json("chat", "c1", "--json")["turns"]
    e.run("chat", "c1", "--turn", "--message", "more")
    after = e.json("chat", "c1", "--json")
    check(after["closed"] is False and after["turns"] == turns + 1 and prompts(e, "chat")[-1]["prompt"] == "more",
          "sending to a closed chat reopens it and sends the message, never refused (0.4.3)")
    e.json("chat", "c1", "--close", "--json")
    check(e.json("chat", "c1", "--reopen", "--json").get("closed") is False, "and it can be reopened by itself")
    renamed = e.json("chat", "c1", "--rename", "Negatives", "--json")
    check(renamed.get("title") == "Negatives", "a chat can be renamed")

    # Plan, the plan's conversation shown as a chat while the plan is open, closes and reopens as any chat does, and
    # a message sent to it opens it again, its conversation carrying on.
    plan_sid = json.load(open(os.path.join(task, "state.json")))["stages"]["plan"]["session_id"]
    out = e.json("chat", "plan", "--close", "--json")
    check(out == {"id": "plan", "session": "plan", "closed": True}
          and e.json("status", "--json")["chats"][-1]["closed"], "flow chat plan --close sets Plan aside")
    check(e.json("chat", "plan", "--reopen", "--json")["closed"] is False, "and --reopen brings it back")
    for argv in (["chat", "plan"], ["chat", "plan", "--turn", "--message", "hi"], ["chat", "plan", "--rename", "x"],
                 ["chat", "review", "--close"]):
        check(e.run(*argv, expect=1).returncode == 1, "flow %s is refused" % " ".join(argv))
    e.json("chat", "plan", "--close", "--json")
    # (The stand-in agent never saw this card's planning session, made in a terminal: its reply fails, the turn not.)
    r = e.run("plan", "--turn", "--message", "Keep the old behaviour for an empty list.", expect=None)
    start = events(ndjson(r.stdout), "turn_start")
    check(start and start[0]["session"] == plan_sid and start[0]["first"] is False
          and not e.json("status", "--json")["chats"][-1]["closed"],
          "a message sent to Plan set aside opens it again, and its conversation carries on")

    draft = e.json("record", "--draft", "TEST-80", "--session", "chat:c1", "--json", env={"FAKE_DRAFT": "decision"})
    check(draft.get("conversation") == "chat-%s" % sid and draft.get("proposals")
          and draft["proposals"][0]["quote"] == "more",
          "the record is drafted from a chat as from the main chat (chat:<id>)")
    check(e.run("record", "--draft", "TEST-80", "--session", "chat:c9", "--json", expect=1).returncode == 1,
          "an unknown chat has nothing to draft from")

    # Not signed in on this machine: the turn says so, and which tool, never only "exited with code 1".
    r = e.run("chat", "c1", "--turn", "--message", "again?", env={"FAKE_AUTH": "claude-signed-out"}, expect=None)
    err = events(ndjson(r.stdout), "error")
    check(err and err[-1].get("signin") == "claude" and "Claude isn't signed in on this machine" in err[-1]["message"]
          and "Not logged in" in (err[-1].get("line") or "") and "exited with code" not in err[-1]["message"],
          "a turn refused because Claude is not signed in says so plainly, with the tool (%r)" % err[-1:])
    kept = open(err[-1]["log"]).read() if err and err[-1].get("log") else ""
    check("--- its result ---\nNot logged in" in kept,
          "the agent's own words for why it stopped are kept in the turn's log, which the app opens under Details")

    # The API's routes, on the same card.
    code, out = api.route("GET", "/api/tasks/TEST-80/chats", {}, None)
    check(code == 200 and [c["id"] for c in out["chats"]] == ["c1", "plan"], "GET /chats lists the card's chats")
    code, made = api.route("POST", "/api/tasks/TEST-80/chats", {}, {"title": "Edge cases"})
    check(code == 201 and made["id"] == "c2" and made["title"] == "Edge cases" and made["turns"] == 0,
          "POST /chats opens an empty chat, with the title given")
    code, lines = stream(api, "/api/tasks/TEST-80/chats/c2/turn", {"message": "What about an empty list?"})
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0 and events(lines, "result")
          and events(lines, "result")[-1]["chat"]["title"] == "Edge cases",
          "POST /chats/<id>/turn streams a turn; a chat given a title keeps it")
    code, got = api.route("GET", "/api/tasks/TEST-80/chats/c2", {}, None)
    check(code == 200 and got["chat"]["turns"] == 1 and events(got["lines"], "turn_start"),
          "GET /chats/<id> gives the chat and its transcript's lines")
    for path, want in (("/api/tasks/TEST-80/chats/c2/close", True), ("/api/tasks/TEST-80/chats/c2/reopen", False)):
        code, got = api.route("POST", path, {}, {})
        check(code == 200 and got["closed"] is want, "POST %s" % path.rsplit("/", 1)[1])
    api.route("POST", "/api/tasks/TEST-80/chats/c2/close", {}, {})
    code, lines = stream(api, "/api/tasks/TEST-80/chats/c2/turn", {"message": "and a list of one?"})
    _, got = api.route("GET", "/api/tasks/TEST-80/chats/c2", {}, None)
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0 and not got["chat"]["closed"]
          and got["chat"]["turns"] == 2, "POST /chats/<id>/turn on a closed chat reopens it and sends, no 409")
    code, got = api.route("POST", "/api/tasks/TEST-80/chats/c2/rename", {}, {"title": "Empty lists"})
    check(code == 200 and got["title"] == "Empty lists", "POST /chats/<id>/rename")
    check(refused(api, "POST", "/api/tasks/TEST-80/chats/c9/turn", {"message": "x"})[0] == 404
          and refused(api, "GET", "/api/tasks/TEST-80/chats/..", None)[0] == 404, "an unknown chat is a 404")
    for path, want in (("/api/tasks/TEST-80/chats/plan/close", True), ("/api/tasks/TEST-80/chats/plan/reopen", False)):
        code, got = api.route("POST", path, {}, {})
        check(code == 200 and got == {"id": "plan", "session": "plan", "closed": want}, "POST plan/%s"
              % path.rsplit("/", 1)[1])
    check(refused(api, "POST", "/api/tasks/TEST-80/chats/review/close", {})[0] == 404
          and refused(api, "POST", "/api/tasks/TEST-80/chats/plan/turn", {"message": "x"})[0] == 404
          and refused(api, "POST", "/api/tasks/TEST-80/chats/--reopen/close", {})[0] == 404,
          "a change has no review chat, Plan is talked to as the plan, and an id that is no chat is a 404")
    code, out = api.route("POST", "/api/tasks/TEST-80/chats/c2/stop", {}, {})
    check(code == 200 and out == {"stopped": False}, "stopping a chat with no turn running stops nothing")
    holder = Holder(task, ".lock-chat-c2", "chat")
    got = {}
    second = threading.Thread(target=lambda: got.update(r=stream(api, "/api/tasks/TEST-80/chats/c2/turn",
                                                                 {"message": "again"})))
    second.start()
    import flowres
    waited = rt.wait_for(lambda: [h for h in flowres.holders(task) if h.get("waits")], 60)
    holder.end()
    second.join(180)
    code, lines = got.get("r") or (None, [])
    check(waited and code == 200 and events(lines, "exit")[-1]["code"] == 0,
          "a second turn of the same chat waits for the first to end, then runs, never refused")
    holder = Holder(task, ".lock-discuss", "discuss")
    code, lines = stream(api, "/api/tasks/TEST-80/chats/c2/turn", {"message": "still planning?"})
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0,
          "while planning, a chat edits nothing, so a discussion turn does not hold it up")
    holder.end()
    code, s = api.route("GET", "/api/tasks/TEST-80", {}, None)
    check(code == 200 and [c["id"] for c in s.get("chats") or []] == ["c1", "c2", "plan"],
          "the card's status in the API carries its chats")
    code, d = api.route("POST", "/api/tasks/TEST-80/record/draft", {}, {"session": "chat:c2"})
    check(code == 200 and d["conversation"].startswith("chat-"), "POST /record/draft takes chat:<id>")

    # Approved: a chat may edit, its edits checked with the discussion's.
    e.run("approve")
    calc = open(os.path.join(e.repo, "calc.js")).read()
    out = e.json("chat", "--new", "--json")
    reviews = e.n("review-security")
    r = e.run("chat", out["id"], "--turn", "--message", "Rename the helper", env={"FAKE_CHAT_EDIT": "1"})
    lines = ndjson(r.stdout)
    res = events(lines, "result")[-1] if events(lines, "result") else {}
    check(r.returncode == 0 and res.get("can_edit") is True and res.get("edited") is True and res.get("check_due")
          and res.get("points", 0) >= 1 and not events(lines, "warning"),
          "after approval, a chat edits the branch, records its point in the discussion's notes, and owes the check")
    check("Edit," not in open(e.count + "/chat-turn-args").read()
          and "chat edit" in open(os.path.join(e.repo, "calc.js")).read() != calc
          and json.load(open(e.count + "/chat-turn-cwd"))["FLOW_EDIT_ONLY"] is None,
          "its agent may use the editing tools")
    listed = {c["id"]: c for c in e.json("chat", "--list", "--json")["chats"]}
    check(listed[out["id"]]["edits"] is True and listed["c1"]["edits"] is False,
          "the list says which chats have edited, so the app offers their Done discussing")
    edit_prompt = prompts(e, "chat")[-1]["prompt"]
    check("discuss-change/SKILL.md" in edit_prompt and "click Done discussing, just above this chat's message box"
          in edit_prompt and "Check the edits" not in edit_prompt
          and re.search(re.escape(os.path.join(task, ".pending", "discuss-notes.")) + r"p\d+-\d+\.md", edit_prompt)
          and "several chats on this change" in edit_prompt
          and "main chat" not in edit_prompt and "main discussion" not in edit_prompt,
          "its first turn is the discussion's opening, with the Done discussing above this chat's own box "
          "and the discussion's notes, as this "
          "turn's own copy (merged into the same notes file when it ends)")
    state = json.load(open(os.path.join(task, "state.json")))
    check(state.get("fix_check"), "the check of the fixes is owed")
    r = e.run("chat", "c1", "--turn", "--message", "now that it is approved?")
    moved = prompts(e, "chat")[-1]["prompt"]
    check(r.returncode == 0 and "moved on" in moved and "discuss-change/SKILL.md" in moved
          and moved.rstrip().endswith("now that it is approved?"),
          "a chat from planning is told, on its next turn, that it may now edit and how")
    holder = Holder(task, ".lock-discuss", "discuss")
    code, lines = stream(api, "/api/tasks/TEST-80/chats/%s/turn" % out["id"], {"message": "what login can I use?"})
    res = events(lines, "result")[-1] if events(lines, "result") else {}
    busy_prompt = prompts(e, "chat")[-1]["prompt"]
    check(code == 200 and res.get("can_edit") is False and "--disallowedTools" not in open(e.count + "/chat-turn-args").read()
          and "Something else is changing this code right now" in busy_prompt
          and "mcp__decide__edit_later" in busy_prompt and "Never ask them to ask again" in busy_prompt,
          "while something else holds the card's code, a chat still answers, leaves the code alone, and keeps an edit "
          "asked for (flow#5)")
    holder.end()
    r = e.run("discuss", "--done")
    done = events(ndjson(r.stdout), "done")
    state = json.load(open(os.path.join(task, "state.json")))
    check(r.returncode == 0 and done and done[-1]["outcome"] == "checked" and e.n("review-security") > reviews
          and not state.get("fix_check"),
          "Done discussing checks the chat's edits, with no main discussion started")
    r = e.run("chat", out["id"], "--turn", "--message", "one more", env={"FAKE_CHAT_EDIT": "1"})
    reviews = e.n("review-security")
    code, lines = stream(api, "/api/tasks/TEST-80/chats/%s/done" % out["id"], {})
    check(code == 200 and events(lines, "done") and events(lines, "done")[-1]["outcome"] == "checked"
          and e.n("review-security") > reviews, "POST /chats/<id>/done runs the same check from the chat")
    # A change made in a chat is checked as a decided fix is: once the check ends well, the run picks up again as after
    # Fix it (`flow next --resume`: the reviews the edits left stale and the scoped retest), started on its own.
    resumed = [p for p in api._procs.values() if "--resume" in (p[0].args if isinstance(p[0].args, list) else [])]
    check(events(lines, "exit")[-1].get("resumed") is True and resumed,
          "Done discussing in a chat, once its check ends well, picks the run up again as Fix it does")
    for p, _ in resumed:
        p.wait(timeout=600)
    r = e.run("chat", "c2", "--done", expect=1)
    check("nothing of it to check" in r.stderr, "a chat that never edited has nothing to check")

    # The test logins the person saves for the card's repository (flow#6): kept, cleaned, read back.
    code, got = api.route("GET", "/api/tasks/TEST-80/logins", {}, None)
    check(code == 200 and got.get("logins") == [] and got.get("repo"), "a repository starts with no saved logins (%r)" % got)
    code, got = api.route("POST", "/api/tasks/TEST-80/logins", {}, {"logins": [
        {"where": "http://localhost:8080/login", "user": " tester@example.com ", "password": "hunter22", "note": "admin"},
        {"user": "", "password": "no user"}]})
    code2, again = api.route("GET", "/api/tasks/TEST-80/logins", {}, None)
    check(code == 200 and again["logins"] == got["logins"] == [{"where": "http://localhost:8080/login",
                                                                "user": "tester@example.com", "password": "hunter22",
                                                                "note": "admin"}],
          "Save keeps each login with a user, trimmed, and reads it back (%r)" % again)
    check("tester@example.com" in e.run("logins").stdout, "flow logins lists them in the card's worktree")
    code, why = refused(api, "POST", "/api/tasks/TEST-80/logins", {"logins": "nope"})
    check(code == 400, "anything but a list is refused")

    # Done: the chats go, their transcripts stay.
    import flowdone
    cleanup = flowdone.Cleanup(Path(task), [sys.executable, rt.FLOW], ["true"], env=e.env)
    cleanup.rec = {}
    cleanup.step_scratch({})
    check(not os.path.exists(os.path.join(task, "chats.json"))
          and os.path.exists(os.path.join(task, "conversations", "chat-%s.jsonl" % sid))
          and fc.card_list(task) == [], "Done's cleanup removes the card's chats and keeps their transcripts")


def build_test():
    print("== chats on a card while it builds: they answer at once, reading only, and a findings check that fails "
          "never fails a turn")
    e = rt.Env("chats-build")
    rt.new_card(e, "TEST-81")
    task = os.path.join(e.work, "TEST-81")
    # The build (approving runs it here) stops with a finding its review-fix round left undecided: one still to talk
    # about.
    e.run("approve", env={"FAKE_AUTOFIX": "bad"}, expect=None)
    findings = os.path.join(task, "findings.md")
    check(os.path.exists(findings) and e.n("confirm-findings") > 0, "the build left findings to talk about")
    # New candidates the build's next round of reviews raised, not yet checked against the code: a turn that may edit
    # would have them confirmed first (an agent, minutes).
    for path in Path(task, "finding-confirmations").glob("*.md"):
        path.unlink()
    calc, kept = open(os.path.join(e.repo, "calc.js")).read(), open(findings).read()
    confirmations = e.n("confirm-findings")
    state = lambda: json.load(open(os.path.join(task, "state.json")))  # noqa: E731
    owed = state().get("fix_check")

    build = Holder(task, ".lock", "run")
    try:
        out = e.json("chat", "--new", "--json")
        r = e.run("chat", out["id"], "--turn", "--message", "Does the empty list case still return 0?")
        lines = ndjson(r.stdout)
        res = events(lines, "result")[-1] if events(lines, "result") else {}
        told = prompts(e, "chat")[-1]["prompt"] if prompts(e, "chat") else ""
        check(r.returncode == 0 and any(x.get("type") == "assistant" for x in lines) and res.get("can_edit") is False
              and not events(lines, "warning"),
              "while the build holds the card, a chat answers at once, with no wait for a findings check")
        check(e.n("confirm-findings") == confirmations and open(findings).read() == kept,
              "it starts no confirmation of the findings and leaves findings.md to the build")
        # Everything but the change's code is open to it: the guard keeps it off that (hooks/guard.py held_code).
        marks = json.load(open(e.count + "/chat-turn-cwd"))
        check("--disallowedTools" not in open(e.count + "/chat-turn-args").read()
              and (marks["FLOW_EDIT_ONLY"], marks["FLOW_CHAT"], marks["FLOW_CODE_HELD"]) == (None, "1", "1")
              and "Flow building the change or fixing what its reviews found" in told
              and "discuss-change/SKILL.md" not in told,
              "it is kept off the change's code, told the build is changing it")
        check(open(os.path.join(e.repo, "calc.js")).read() == calc and state().get("fix_check") == owed
              and not os.path.exists(os.path.join(task, ".lock-discuss")),
              "it makes no edits, owes no check, and leaves the discussion free")

        r = e.run("discuss", "--turn", "--message", "Is the empty list case covered?")
        lines = ndjson(r.stdout)
        main = prompts(e, "other")[-1]["prompt"] if prompts(e, "other") else ""
        check(r.returncode == 0 and any(x.get("type") == "assistant" for x in lines) and events(lines, "result")
              and not events(lines, "warning") and e.n("confirm-findings") == confirmations,
              "the main chat answers at once too, starting no confirmation")
        marks = json.load(open(e.count + "/other-turn-cwd"))
        check("--disallowedTools" not in open(e.count + "/other-turn-args").read()
              and (marks["FLOW_CHAT"], marks["FLOW_CODE_HELD"]) == ("1", "1") and "Right now that is `flow run`" in main and "discuss-change/SKILL.md" not in main
              and main.rstrip().endswith("Is the empty list case covered?"),
              "it is kept off the code too, told which command holds the card")
        check(open(os.path.join(e.repo, "calc.js")).read() == calc and open(findings).read() == kept
              and state().get("fix_check") == owed, "and it makes no edits and leaves findings.md alone")
    finally:
        build.end()

    # The build is done: the chat may edit again. Its turn never waits for the findings check: that runs in the
    # background once the turn ends, and one that fails touches no turn.
    r = e.run("chat", out["id"], "--turn", "--message", "Now rename the helper", env={"FAKE_CONFIRM_FAIL": "1"})
    lines = ndjson(r.stdout)
    res = events(lines, "result")[-1] if events(lines, "result") else {}
    moved = prompts(e, "chat")[-1]["prompt"]
    check(r.returncode == 0 and res.get("can_edit") is True and "moved on" in moved
          and "discuss-change/SKILL.md" in moved, "once the build ends, the chat's next turn has its edit powers back")
    check(open(os.path.join(e.count, "turn-confirms")).read().split()[-1] == str(confirmations)
          and "still being checked against the code" in moved and not events(lines, "warning")
          and any(x.get("type") == "assistant" for x in lines) and not events(lines, "error"),
          "it answers at once, told the findings are still being checked, with no check before it")
    started = time.time()
    while e.n("confirm-findings") == confirmations and time.time() - started < 20:
        time.sleep(0.1)
    while confirm_running(task) and time.time() - started < 20:
        time.sleep(0.1)
    check(e.n("confirm-findings") > confirmations, "the check started in the background once the turn ended")
    r = e.run("discuss", "--turn", "--message", "And the other one?", env={"FAKE_CONFIRM_FAIL": "1"})
    lines = ndjson(r.stdout)
    back = prompts(e, "other")[-1]
    check(r.returncode == 0 and any(x.get("type") == "assistant" for x in lines) and not events(lines, "warning"),
          "the main chat's turn answers too after that check failed")
    check(back["resume"] and "may change the code again" in back["prompt"] and "discuss-change/SKILL.md" in back["prompt"]
          and "And the other one?" in back["prompt"] and "busy" not in state()["stages"]["discuss"],
          "the main chat opened during the build gets the discussion's whole opening once it ends")
    r = e.run("discuss", "--turn", "--message", "thanks")
    check(r.returncode == 0 and "may change the code again" not in prompts(e, "other")[-1]["prompt"],
          "and only once")


def upload_path_test():
    print("== an upload's answer says where the file was kept on the card's machine, for a terminal there (API 29)")
    e = rt.Env("upload-path")
    rt.new_card(e, "TEST-81")
    task = os.path.join(e.work, "TEST-81")
    api = api_for(e)
    from fake_agent_png import png
    shot = png(24, 16)
    code, att = api.route("POST", "/api/tasks/TEST-81/attachments", {}, {"raw": shot, "filename": "image.png"})
    where = att.get("path") or ""
    check(code == 201 and os.path.isabs(where) and os.path.isfile(where) and open(where, "rb").read() == shot
          and os.path.realpath(where) == os.path.realpath(os.path.join(task, "attachments", att["id"]))
          and set(att) == {"id", "name", "kind", "size", "path"} and att["kind"] == "image",
          "POST /api/tasks/<task>/attachments answers with `path`: the kept file, absolute, on this machine")
    code, att = api.route("POST", "/api/tasks/TEST-81/attachments", {}, {"raw": shot, "filename": "screen"})
    check(code == 201 and att["path"].endswith("-screen.png") and os.path.isfile(att["path"]),
          "a picture named without an image's suffix is kept under its own, and the path says so")
    code, out = refused(api, "POST", "/api/tasks/TEST-81/attachments", {"raw": b"PK\x03\x04", "filename": "logs.zip"})
    check(code == 415, "a chat's upload still refuses a kind of file it can't give the agent (%s)" % out)
    code, att = api.route("POST", "/api/tasks/TEST-81/attachments", {},
                          {"raw": b"PK\x03\x04", "filename": "logs.zip", "any_kind": True})
    check(code == 201 and att["kind"] == "file" and att["path"].endswith("-logs.zip") and os.path.isfile(att["path"]),
          "a terminal's paste (any_kind) keeps a file of any kind")
    for name, data in (("huge.png", shot + b"\0" * (5 * 2 ** 20)), ("fake.png", b"plain words")):
        code, out = refused(api, "POST", "/api/tasks/TEST-81/attachments", {"raw": data, "filename": name, "any_kind": True})
        check(code in (413, 415), "a terminal's paste keeps a picture's rules: %s is refused (%s)" % (name, out))


def browser_test():
    print("== a card's chat drives the browser in the card's pane: only while the card's app runs, held to its "
          "origins, never on a PR whose code Flow does not run; repository chats have none")
    e = rt.Env("chats-browser")
    rt.new_card(e, "TEST-81")
    task = os.path.join(e.work, "TEST-81")
    api = api_for(e)
    app = "http://slot1.localhost:8201"
    watched = {"FLOW_BROWSER": "cdp-local", "FLOW_CDP_ENDPOINT": "http://127.0.0.1:9333"}

    e.json("chat", "--new", "--json")
    r = e.run("chat", "c1", "--turn", "--message", "Click through checkout and tell me what breaks",
              "--pane-url", app + "/orders/42", env=watched)
    args = open(e.count + "/chat-turn-args").read()
    config = os.path.join(task, "chat-browser-chat-c1.json")
    server = json.load(open(config))["mcpServers"]["browser"] if os.path.exists(config) else {}
    sa = server.get("args") or []
    check(r.returncode == 0 and "--mcp-config %s" % config in args
          and sa[sa.index("--allowed-origins") + 1] == app and sa[sa.index("--cdp-endpoint") + 1] == "http://127.0.0.1:9333"
          and "--isolated" not in sa, "with the card's app running, the chat's turn gets the Playwright MCP on Flow's "
                                     "browser, held to the app's origin (%r)" % sa)
    check("--disallowedTools NotebookEdit,mcp__browser__browser_run_code_unsafe" in args,
          "the chat goes without the tool that runs Playwright code past the allowed origins")
    first = prompts(e, "chat")[0]["prompt"]
    check("What you can do in the app in this chat:" in first and "watches live in the card's pane" in first
          and "at %s/orders/42 and work there" % app in first and "Sign in with test accounts only" in first
          and "never the user's own" in first and first.rstrip().endswith("what breaks"),
          "its first turn says what it can do, to say what it is doing, where the pane is, and which accounts to use")
    # A turn that doesn't need it (bin/flow browser_wanted) starts without it, told so once.
    e.run("chat", "c1", "--turn", "--message", "thanks", "--pane-url", app + "/orders/42", env=watched)
    said = prompts(e, "chat")[-1]["prompt"]
    check("--mcp-config" not in open(e.count + "/chat-turn-args").read() and "Browser: none on this turn" in said
          and said.rstrip().endswith("thanks"), "a turn that doesn't need the browser starts without it, told so")
    e.run("chat", "c1", "--turn", "--message", "ok", "--pane-url", app + "/orders/42", env=watched)
    check(prompts(e, "chat")[-1]["prompt"] == "ok", "a later turn with nothing changed is not told again")
    code, lines = stream(api, "/api/tasks/TEST-81/chats/c1/turn", {"message": "check the settings page",
                                                                   "at": app + "/settings"})
    # The API's commands here have no Flow's browser open, so the chat is told again, of a headless browser of its own.
    said = prompts(e, "chat")[-1]["prompt"]
    check(code == 200 and "at %s/settings" % app in said and "a headless browser of its own" in said,
          "the page the pane shows (the turn's `at`) reaches the chat, and a change of browser is told")
    e.run("chat", "c1", "--turn", "--message", "now open the billing page", "--pane-url", app + "/billing")
    check(prompts(e, "chat")[-1]["prompt"].startswith("The user's pane shows %s/billing now" % app),
          "only the page is told again when only it changed")
    stream(api, "/api/tasks/TEST-81/chats/c1/turn", {"message": "elsewhere?", "at": "https://example.com/x"})
    check("example.com" not in prompts(e, "chat")[-1]["prompt"], "a pane page outside the app's origins is not offered")

    r = e.run("chat", "c1", "--turn", "--message", "Open the admin page", env=dict(watched, FAKE_SLOT_BUSY="1"))
    args = open(e.count + "/chat-turn-args").read()
    said = prompts(e, "chat")[-1]["prompt"]
    check(r.returncode == 0 and "--mcp-config" not in args and "mcp__browser" not in args
          and "isn't running" in said and "Try it" in said,
          "without a running app the chat gets no browser, and is told to say so and offer Try it")

    e.run("approve")
    r = e.run("discuss", "--turn", "--message", "check the new setting is there", env=watched)
    args = open(e.count + "/discuss-turn-args").read()
    check(r.returncode == 0 and "--mcp-config %s" % os.path.join(task, "chat-browser-discuss.json") in args
          and "--disallowedTools mcp__browser__browser_run_code_unsafe" in args
          and "What you can do in the app in this chat:" in prompts(e, "discuss")[-1]["prompt"],
          "the card's main chat drives it too, editing as before")

    out = e.json("repo-chat", "--new", "--repo", e.repo, "--json")
    e.run("repo-chat", out.get("id", ""), "--turn", "--message", "How does it start?", env=watched)
    check("--mcp-config" not in open(e.count + "/repochat-turn-args").read()
          and "What you can do in the app" not in prompts(e, "repochat")[-1]["prompt"],
          "a repository chat has no card and no app: no browser")

    # In-process: the decisions themselves.
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("flow_browser_test", rt.FLOW)
    flow = importlib.util.module_from_spec(importlib.util.spec_from_loader("flow_browser_test", loader))
    loader.exec_module(flow)
    check(flow.origin_of("http://Slot1.localhost:8201/orders?x=1") == "http://slot1.localhost:8201"
          and flow.origin_of("javascript:alert(1)") is None and flow.origin_of("http://x:99999") is None
          and flow.origin_of(None) is None, "an origin is an http(s) scheme, host and port, nothing else")
    slot = {"state": "running", "url": app, "api": "http://localhost:8201", "home": app + "/start",
            "apps": [{"state": "running", "url": "http://slot1.localhost:8301"}, {"state": "stopped", "url": "http://x:1"}],
            "pages": [{"id": "mail", "url": "http://127.0.0.1:8025/"}, {"id": "bad", "url": "file:///etc"}]}
    check(flow.app_origins(slot) == [app, "http://localhost:8201", "http://slot1.localhost:8301", "http://127.0.0.1:8025"]
          and flow.app_origins(dict(slot, state="stopped")) == [] and flow.app_origins(None) == [],
          "the origins are the running app's, its API's, each running repository's app and the stack's pages")

    class Review:
        kind = "review"
        state = {"kind": "review", "review": {"pr": {"author": "someone", "association": "NONE"}}}
    args, record, lines = flow.chat_browser(Review(), "discuss")
    check(args == [] and record == {"state": "untrusted"} and "Run their code" in lines[0],
          "a PR whose code Flow does not run gives its chats no browser, and says how to allow it")
    Review.state = dict(Review.state, review=dict(Review.state["review"], run_code=True))
    flow.card_app_state = lambda t: None
    args, record, lines = flow.chat_browser(Review(), "discuss")
    check(args == [] and record == {"state": "no-app"}, "once its code may run, it is the app's state that decides")


def repo_test():
    print("== chats about repositories: read-only in the checkout, a build card proposed, Build this, close and "
          "delete")
    e = rt.Env("chats-repo")
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/docker-compose.dev.yml", "w").write("services: {}\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    machine = os.path.join(rt.CONFIG, "machine.json")
    settings = json.load(open(machine))
    json.dump(dict(settings, agents={"build": {"runner": "claude", "model": "planning-model"}}), open(machine, "w"))
    api = api_for(e)
    repo = os.path.realpath(e.repo)

    out = e.json("repo-chat", "--new", "--repo", e.repo, "--json")
    cid = out.get("id", "")
    folder = os.path.join(e.work, ".chats", cid)
    check(fc.REPO_ID.match(cid) and out["repos"] == [{"name": "repo", "repo": repo, "github": None, "branch": None,
                                                           "pr": None}]
          and os.path.isfile(os.path.join(folder, "chat.json"))
          and not os.path.exists(os.path.join(rt.CONFIG, ".chats")),
          "flow repo-chat --new opens a chat in the work folder, never the private folder")
    r = e.run("repo-chat", cid, "--turn", "--message", "How is average computed?")
    lines = ndjson(r.stdout)
    res = events(lines, "result")
    check(r.returncode == 0 and events(lines, "turn_start") and any(x.get("type") == "assistant" for x in lines)
          and res and res[-1]["chat"]["turns"] == 1 and res[-1]["chat"]["title"] == "How is average computed?"
          and not events(lines, "proposal"), "a turn streams; nothing settled, so nothing is proposed")
    first = prompts(e, "repochat")[0]["prompt"]
    check("brainstorming and exploring" in first and "Build this" in first and "Edit nothing" in first
          and repo in first, "its first turn says what the chat is, that Flow can make it a card, and that it edits "
                             "nothing")
    args = open(e.count + "/repochat-turn-args").read()
    where = json.load(open(e.count + "/repochat-turn-cwd"))
    check("--disallowedTools NotebookEdit" in args and "--model planning-model" in args
          and os.path.realpath(where["cwd"]) == repo and where["FLOW_WORKTREE"] == folder
          and where["FLOW_EDIT_ONLY"] == os.path.join(folder, "files"),
          "it runs read-only in the repository's checkout, on the planning model, its file tools only for its own "
          "folder of files")
    check(first.startswith("Files for the user to look at: this chat has its own folder, %s,"
                           % os.path.join(folder, "files")), "its first turn names that folder")
    check(e.n("draft-build") == 1 and "--tools Read,Grep,Glob" in open(e.count + "/draft-build-args").read(),
          "a cheap read-only pass reads the conversation after the turn")

    r = e.run("repo-chat", cid, "--turn", "--message", "Return 0 for an empty list. Build it.")
    lines = ndjson(r.stdout)
    prop = events(lines, "proposal")
    kinds = [x.get("event") for x in lines if x.get("type") == "flow"]
    check(r.returncode == 0 and prop and prop[0]["title"] == "Average of an empty list is 0" and prop[0]["notes"]
          and kinds.index("proposal") < kinds.index("result"),
          "once the conversation settles something to build, a proposal line comes before the result")
    given = json.load(open(e.count + "/draft-build-given.json"))
    check(given["mode"] == "propose" and len(given["turns"]) == 2 and given["repos"][0]["name"] == "repo",
          "the pass is given the turns and the repositories")
    chat = e.json("repo-chat", cid, "--json")
    check(chat["proposal"] == {"title": prop[0]["title"], "notes": prop[0]["notes"]} and chat["transcript"],
          "the chat keeps the proposal")
    chat = e.json("repo-chat", cid, "--dismiss", "--json")
    check(chat["proposal"] is None, "Not yet clears the proposal")
    passes = e.n("draft-build")
    brief = e.json("repo-chat", cid, "--brief", "--json")
    check(brief.get("title") == prop[0]["title"] and brief.get("notes") and e.n("draft-build") == passes
          and [c["state"] for c in brief["changes"]] == ["aside"],
          "Build this then offers what was set aside, with no pass (tests/chat_changes_test.py has the rest)")

    # The API's routes.
    code, out = api.route("GET", "/api/chats", {}, None)
    check(code == 200 and [c["id"] for c in out["chats"]] == [cid], "GET /api/chats lists the chats")
    code, got = api.route("GET", "/api/chats/%s" % cid, {}, None)
    check(code == 200 and got["chat"]["turns"] == 2 and events(got["lines"], "turn_start"),
          "GET /api/chats/<id> gives the chat and its transcript")
    code, got = api.route("POST", "/api/chats/%s/brief" % cid, {}, {})
    check(code == 200 and got["title"] and got["notes"], "POST /api/chats/<id>/brief drafts the brief now")
    code, lines = stream(api, "/api/chats/%s/turn" % cid, {"message": "OK, build it now"})
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0 and events(lines, "proposal"),
          "POST /api/chats/<id>/turn streams a turn and its proposal")
    code, att = api.route("POST", "/api/chats/%s/attachments" % cid, {}, {"raw": b"1, 2, 3\n", "filename": "n.txt"})
    check(code == 201 and att["kind"] == "file" and os.path.isfile(os.path.join(folder, "attachments", att["id"])),
          "POST /api/chats/<id>/attachments keeps a file in the chat's folder")
    code, lines = stream(api, "/api/chats/%s/turn" % cid, {"message": "these numbers", "attachments": [att["id"]]})
    check(code == 200 and events(lines, "turn_start")[0].get("attachments") == [
              {k: v for k, v in att.items() if k != "path"}]
          and os.path.join(folder, "attachments", att["id"]) in prompts(e, "repochat")[-1]["prompt"],
          "a turn sends the chat's attachments")
    code, got = api.route("POST", "/api/chats/%s/proposal/dismiss" % cid, {}, {})
    check(code == 200 and got["proposal"] is None, "POST /api/chats/<id>/proposal/dismiss")
    check(refused(api, "POST", "/api/chats", {"repos": "nope"})[0] == 400
          and refused(api, "POST", "/api/chats", {"repos": [{"repo": "relative/path"}]})[0] == 400
          and refused(api, "POST", "/api/chats", {"repos": [{"repo": "/nope/not/here"}]})[0] == 400
          and refused(api, "GET", "/api/chats/rc-00000000", None)[0] == 404,
          "bad repositories and unknown chats are refused")

    code, lines = stream(api, "/api/chats/%s/build" % cid, {"title": "Empty average is zero",
                                                            "notes": "Make average return 0 for an empty list."})
    ready = events(lines, "card_ready")
    task = ready[0]["task"] if ready else None
    check(code == 200 and events(lines, "card_created") and task, "Build this makes the card, as New change does")
    state = json.load(open(os.path.join(e.work, task, "state.json"))) if task else {}
    plan_prompt = prompts(e, "plan")[0]["prompt"] if prompts(e, "plan") else ""
    kept = os.path.join(e.work, task or "x", "from-chat.md")
    check(state.get("title") == "Empty average is zero" and "Make average return 0" in (state.get("request") or "")
          and os.path.isfile(kept) and "How is average computed?" in open(kept).read()
          and kept in plan_prompt and "starts from a conversation" in plan_prompt,
          "the card is titled and noted from the chat, and its first planning turn is told the chat's transcript")
    chat = e.json("repo-chat", cid, "--json")
    check(chat["cards"] == [{"task": task, "title": "Empty average is zero", "change": chat["changes"][0]["id"]}]
          and chat["proposal"] is None and chat["changes"][0]["state"] == "started",
          "the chat lists the card it started, and its proposal clears")
    check(refused(api, "POST", "/api/chats/%s/build" % cid, {"title": "", "notes": "x"})[0] == 400
          and refused(api, "POST", "/api/cards", {"repo": e.repo, "notes": "x", "from_chat": "rc-00000000"})[0] == 404,
          "a build without a title, or from a chat that is not there, is refused")

    code, got = api.route("POST", "/api/chats/%s/rename" % cid, {}, {"title": "Averages"})
    check(code == 200 and got["title"] == "Averages", "POST /api/chats/<id>/rename")
    code, got = api.route("POST", "/api/chats/%s/close" % cid, {}, {})
    check(code == 200 and got["closed"], "POST /api/chats/<id>/close")
    code, lines = stream(api, "/api/chats/%s/turn" % cid, {"message": "one more thing"})
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0 and not e.json("repo-chat", cid, "--json")["closed"],
          "a message to a closed chat reopens it and is sent, no 409 (0.4.3)")
    api.route("POST", "/api/chats/%s/close" % cid, {}, {})
    code, got = api.route("POST", "/api/chats/%s/reopen" % cid, {}, {})
    check(code == 200 and not got["closed"], "POST /api/chats/<id>/reopen")

    holder = Holder(folder, ".lock-chat", "repo-chat")
    check(e.json("repo-chat", "--list", "--json")["chats"][0]["running"], "a chat whose turn runs says so")
    reaper = threading.Thread(target=holder.proc.wait)
    reaper.start()
    code, _ = refused(api, "DELETE", "/api/chats/%s" % cid)
    reaper.join(30)
    check(code == 200 and holder.proc.poll() is not None and not os.path.isdir(folder),
          "deleting a chat whose turn runs stops the turn, then deletes it")
    holder.end()
    code, made = api.route("POST", "/api/chats", {}, {"repos": [{"repo": e.repo}], "title": "Throwaway"})
    check(code == 201 and made["title"] == "Throwaway" and made["repos"][0]["repo"] == repo,
          "POST /api/chats opens a chat")
    made_files = fc.repo_files(e.work, made["id"])
    made_files.mkdir()
    (made_files / "chart.png").write_bytes(b"\x89PNG")
    import flowhome
    check(flowhome.chat_file(e.work, None, made["id"], "chart.png") == made_files.resolve() / "chart.png"
          and flowhome.chat_file(e.work, None, made["id"], "../chat.json") is None
          and flowhome.chat_file(e.work, None, "rc-nothere", "chart.png") is None,
          "flow home serves a repository chat's file from its folder of files only")
    import flowattach
    sent = flowattach.store(fc.repo_folder(e.work, made["id"]), "Notes.png", b"\x89PNG\r\n\x1a\n")
    note = flowattach.store(fc.repo_folder(e.work, made["id"]), "notes.txt", b"mine")
    check(flowhome.chat_picture(e.work, made["id"], sent["id"]) == Path(sent["path"]).resolve()
          and flowhome.chat_picture(e.work, made["id"], note["id"]) is None
          and flowhome.chat_picture(e.work, made["id"], "../chat.json") is None
          and flowhome.chat_picture(e.work, made["id"], "..") is None
          and flowhome.chat_picture(e.work, "rc-nothere", sent["id"]) is None
          and flowhome.chat_picture(e.work, "..", sent["id"]) is None,
          "flow home serves a picture sent in a repository chat, and no other file of the chat's")
    code, got = api.route("DELETE", "/api/chats/%s" % made["id"], {}, None)
    check(code == 200 and got == {"deleted": made["id"]}
          and not os.path.exists(os.path.join(e.work, ".chats", made["id"])),
          "DELETE /api/chats/<id> removes it, its files with it")
    r = e.run("repo-chat", "--new", "--github", "acme/nothing-here", "--json")
    out = ndjson(r.stdout)
    check(r.returncode == 0 and out and out[-1]["repos"][0] == {"name": "nothing-here", "repo": None,
                                                                "github": "acme/nothing-here", "branch": None,
                                                                "pr": None},
          "a GitHub repository not on this machine is named now and cloned on the first turn")
    check(e.run("repo-chat", "--new", "--repo", "/nope", expect=1).returncode == 1,
          "a folder that is not a checkout is refused")
    # A chat before choosing any repository (flow#7): it talks without code, takes one later, and builds only then.
    code, bare = api.route("POST", "/api/chats", {}, {})
    check(code == 201 and bare["repos"] == [] and bare["title"] == "New chat", "a chat starts with no repository")
    code, lines = stream(api, "/api/chats/%s/turn" % bare["id"], {"message": "Should exports be async?"})
    opening = prompts(e, "repochat")[-1]["prompt"]
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0 and "No repository is attached yet" in opening
          and "Add a repository" in opening and "Edit nothing" in opening,
          "its first turn says no code is attached and how to add it")
    code, why = refused(api, "POST", "/api/chats/%s/build" % bare["id"], {"title": "Async export", "notes": "x"})
    check(code == 409, "Build this asks for a repository first (%r)" % why)
    code, got = api.route("POST", "/api/chats/%s/repos" % bare["id"], {}, {"repos": [{"repo": e.repo}]})
    check(code == 200 and [x["repo"] for x in got["repos"]] == [repo], "a repository is added to the chat")
    check(refused(api, "POST", "/api/chats/%s/repos" % bare["id"], {"repos": []})[0] == 400,
          "adding takes at least one")
    code, lines = stream(api, "/api/chats/%s/turn" % bare["id"], {"message": "Now look at calc.js"})
    told = prompts(e, "repochat")[-1]["prompt"]
    check(code == 200 and events(lines, "exit")[-1]["code"] == 0 and "The user added a repository" in told
          and repo in told and told.rstrip().endswith("Now look at calc.js"),
          "its next turn is told the repository was added, with its checkout")
    code, lines = stream(api, "/api/chats/%s/turn" % bare["id"], {"message": "And again?"})
    check("added a repository" not in prompts(e, "repochat")[-1]["prompt"], "and only once")

    help_text = e.run("repo-chat", "--help").stdout
    check("--build" in help_text and "--brief" in help_text and "flow repo-chat" in e.run("--help").stdout,
          "flow repo-chat is documented in --help")


def browser_open_test():
    print("== a chat's turn never waits for Flow's browser to open: opened only for a turn that needs it, in the "
          "background, and a reply that asks for it is carried on with it")
    e = rt.Env("chats-browser-open")
    rt.new_card(e, "TEST-82")
    cache = os.path.join(rt.TMP, "browser-open-cache")
    e.env.update(FLOW_CACHE_DIR=cache, FLOW_AGENT_CHROME=os.path.join(rt.BIN, "chrome"))
    folder = Path(cache) / "agent-browser"
    api = flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test", browser_dir=folder,
                      env={k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"})
    path = "/api/tasks/TEST-82/chats/c1/turn"
    # The service opens Chrome from this process: the stand-in counts here.
    os.environ["FAKE_COUNTER_DIR"] = e.count
    try:
        e.json("chat", "--new", "--json")
        code, lines = stream(api, path, {"message": "What does calc do with an empty list?"})
        check(code == 200 and events(lines, "turn_end") and e.n("chrome") == 0 and not api.browser_status()["running"]
              and not (folder / "starting").exists(), "a turn that doesn't need the browser opens no Chrome")

        open(os.path.join(e.count, "chrome-slow"), "w").write("2")
        began = time.monotonic()
        code, lines = api.route("POST", path, {}, {"message": "Click through checkout and tell me what breaks"})
        took = time.monotonic() - began
        lines = list(lines)
        config = json.load(open(os.path.join(e.work, "TEST-82", "chat-browser-chat-c1.json")))
        sa = config["mcpServers"]["browser"]["args"]
        live = api.browser_status()
        check(code == 200 and took < 1.5 and e.n("chrome") == 1 and live["running"]
              and sa[sa.index("--cdp-endpoint") + 1] == live["endpoint"] and "--isolated" not in sa
              and not (folder / "starting").exists(),
              "a turn that needs it starts at once (%.1fs) while Chrome opens beside it, and the turn waits for it, "
              "then drives Flow's browser (%s)" % (took, sa))

        # A reply that asks for it, on a turn that went without: Flow opens its browser itself and carries on.
        os.unlink(os.path.join(e.count, "chrome-slow"))
        api.browser_stop()
        check(not os.path.exists(os.path.join(e.work, "TEST-82", "browser-use.json")),
              "a turn that had the browser and never drove it leaves no reason for the next to have it")
        api.env["FAKE_TURN_SAYS"] = "I need the browser for that."
        code, lines = stream(api, path, {"message": "does the total look right?"})
        api.env.pop("FAKE_TURN_SAYS")
        timing = [x["browser"] for x in events(lines, "timing")]
        sa = json.load(open(os.path.join(e.work, "TEST-82", "chat-browser-chat-c1.json")))["mcpServers"]["browser"]["args"]
        live = api.browser_status()
        check(code == 200 and timing == [False, True] and len(events(lines, "browser_continue")) == 1
              and e.n("chrome") == 2 and live["running"] and sa[sa.index("--cdp-endpoint") + 1] == live["endpoint"],
              "the reply is carried on in Flow's browser, opened for it, as the pane would (%s)" % timing)
    finally:
        api.browser_stop()
        os.environ.pop("FAKE_COUNTER_DIR", None)


def main():
    which = sys.argv[1:] or ["unit", "card", "build", "browser", "repo"]
    try:
        if "unit" in which:
            unit_test()
        if "card" in which or "build" in which or "repo" in which or "browser" in which:
            rt.setup_home()
            # Never the real Chrome: Flow's browser, wherever a test opens it, is the stand-in.
            os.environ["FLOW_AGENT_CHROME"] = os.path.join(rt.BIN, "chrome")
        if "card" in which:
            upload_path_test()
            card_test()
        if "build" in which:
            build_test()
        if "browser" in which:
            browser_test()
            browser_open_test()
        if "repo" in which:
            repo_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
