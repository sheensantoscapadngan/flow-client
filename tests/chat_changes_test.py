#!/usr/bin/python3
"""Tests starting several changes from one chat (lib/flowchats.py "the changes a repository chat settled",
app/docs/design.md section 38 "Several changes"): python3 tests/chat_changes_test.py [unit|rows|start|repos|safe|draft|restart]

A chat that settles on several changes keeps each one in a list, under an id that stays while its words change. The
pass after each answer updates the list and is merged under the chat's lock into the list as it is then; one request
starts every picked change, each as its own card over only the repositories it needs; a change never gets two cards,
and the chat never loses the link to a card it started.

The unit part runs lib/flowchats.py and the repeat check on plain data. The others run flow itself and the service's
routes with the stand-in agents (tests/fake_agent.py) and a throwaway HOME, as tests/chats_test.py does. The restart
part runs the service's routes in a process of its own and ends that process by its pid.
"""
import json
import os
import subprocess
import sys
import threading
import time

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import chats_test as ct  # noqa: E402

rt, fc, flowapi = ct.rt, ct.fc, ct.flowapi
check, events, stream, refused = rt.check, ct.events, ct.stream, ct.refused

THREE = ("Changes to build:\n1. Invoice PDFs: Each invoice can be downloaded as a PDF.\n"
         "2. Export orders as CSV: People download their orders as a CSV file.\n"
         "3. Weekly summary email: A weekly email sums up the exports. (after 2)")


# ------------------------------------------------------------------------------------------------------------- helpers

def repo_at(path, branches=()):
    """A throwaway repository at `path` with one commit, and each of `branches` beside main."""
    os.makedirs(path, exist_ok=True)
    git = lambda *a: subprocess.run(["git"] + list(a), cwd=path, capture_output=True, text=True, check=True)  # noqa: E731
    git("init", "-q", "-b", "main")
    open(os.path.join(path, "calc.js"), "w").write("orig\n")
    git("add", ".")
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    for b in branches:
        git("branch", b)
    return os.path.realpath(path)


def env_for(name, repos=("repo",), branches=()):
    """A test environment with its repositories (the first is the Env's own), and the service's routes for it."""
    e = rt.Env(name)
    paths = [repo_at(e.repo if r == "repo" else os.path.join(os.path.dirname(e.repo), r), branches) for r in repos]
    return e, ct.api_for(e), paths


def new_chat(api, repos):
    code, chat = api.route("POST", "/api/chats", {}, {"repos": repos})
    assert code == 201, chat
    return chat["id"]


def script(e, answer=None):
    """What the drafting pass answers next: `answer` as it is, or the stand-in's own reading (None)."""
    path = os.path.join(e.count, "draft-build-answer.json")
    if answer is None:
        if os.path.exists(path):
            os.unlink(path)
    else:
        json.dump(answer, open(path, "w"))


def say(e, api, cid, message, reply=None, answer=None):
    """One turn of the chat: the person's `message`, Flow's `reply` added to the stand-in's, and what the pass after it
    answers. Returns the stream's lines."""
    script(e, answer)
    if reply is not None:
        api.env["FAKE_TURN_SAYS"] = reply
    try:
        code, lines = stream(api, "/api/chats/%s/turn" % cid, {"message": message})
    finally:
        api.env.pop("FAKE_TURN_SAYS", None)
        script(e, None)
    assert code == 200, lines
    return lines


def chat_of(api, cid):
    return api.route("GET", "/api/chats/%s" % cid, {}, None)[1]["chat"]


def by_title(chat, title):
    return next(c for c in chat["changes"] if c["title"] == title)


def pick(c, **over):
    return dict({"id": c["id"], "title": c["title"], "notes": c["notes"]}, **over)


def start(api, cid, picks, **more):
    code, lines = stream(api, "/api/chats/%s/build" % cid, dict({"changes": picks}, **more))
    assert code == 200, lines
    return lines


def fc_load(e, cid):
    """The chat as flow keeps it (chat.json)."""
    return json.load(open(os.path.join(e.work, ".chats", cid, "chat.json")))


def branches_of(repo):
    out = subprocess.run(["git", "branch", "--format=%(refname:short)"], cwd=repo, capture_output=True, text=True)
    return sorted(b for b in out.stdout.split() if b != "main")


def state_of(e, task):
    return json.load(open(os.path.join(e.work, task, "state.json")))


def three_rows(e, api, repos=None):
    cid = new_chat(api, repos or [{"repo": e.repo}])
    say(e, api, cid, "What should we build?", reply=THREE)
    return cid


# ---------------------------------------------------------------------------------------------------------------- unit

def refused_chat(call):
    """Whether `call` is refused as a chat that is not there."""
    try:
        call()
    except fc.ChatError as x:
        return x.reason == "no_chat"
    return False


def load_flow():
    """bin/flow as a module, for the functions a test calls directly; with a throwaway home, as it reads its settings
    when it loads."""
    import importlib.machinery
    import importlib.util
    home = os.path.join(rt.TMP, "flow-unit-home")
    os.makedirs(os.path.join(home, "config"), exist_ok=True)
    os.environ.update(HOME=home, FLOW_CONFIG_DIR=os.path.join(home, "config"))
    loader = importlib.machinery.SourceFileLoader("flow_changes_under_test", rt.FLOW)
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(mod)
    return mod


def unit_test():
    print("== the list of changes: ids, what the pass may change, the strict repeat check, an older chat")
    repos = [{"name": "app", "repo": "/w/app", "github": "acme/app"}, {"name": "api", "repo": "/w/api", "github": "acme/api"}]
    chat = {"id": "rc-00000001", "repos": repos, "cards": [], "changes": [], "change_seq": 0}
    never = lambda new, started: False  # noqa: E731
    words = lambda title, **more: dict({"title": title, "line": title + ".", "notes": "Build " + title, "repos": ["app"]}, **more)  # noqa: E731

    # A pass adds three changes: ids in order, the third waiting for the second by the pass's own label.
    out = {"changes": [words("Invoice PDFs", id="new-1"), words("Export orders as CSV", id="new-2", repos=["app", "api"]),
                       words("Weekly summary email", id="new-3", after="new-2", waits="After the export")], "dropped": []}
    fc.merge(chat, {}, out, 1, never, 120)
    have = fc.changes(chat)
    public = [fc.change_public(chat, c) for c in have]
    check([c["id"] for c in have] == ["ch1", "ch2", "ch3"] and public[2]["waits"] == {"id": "ch2", "words": "After the export"}
          and public[1]["repos"] == ["acme/app", "acme/api"] and public[0]["repos"] == ["acme/app"]
          and all(c["state"] == "offered" and c["row"] for c in public),
          "new changes get ids in the chat's order, the repositories they need by key, and what they wait for")

    # A reworded change keeps its id and its place; one the pass does not mention stays; one it drops goes.
    began = {c["id"]: fc.pass_state(c) for c in have}
    out = {"changes": [words("Export orders as a CSV file", id="ch2"), words("Refund emails", id="new-9")], "dropped": ["ch3"]}
    touched = fc.merge(chat, began, out, 2, never, 120)
    check([(c["id"], c["title"]) for c in fc.changes(chat)] == [("ch1", "Invoice PDFs"), ("ch2", "Export orders as a CSV file"),
                                                                 ("ch4", "Refund emails")] and touched == ["ch2", "ch4"],
          "a renamed change keeps its id, an untouched one its words, a dropped one goes, a new one is added")

    # What a pass may not change: a change that is starting or started, or that was set aside while the pass ran.
    began = {c["id"]: fc.pass_state(c) for c in fc.changes(chat)}
    took = fc.start_take(chat, [{"id": "ch1", "title": "Invoice PDFs as started", "notes": "edited"}], os.getpid())
    fc.set_aside(chat, "ch4")
    out = {"changes": [words("Invoices, renamed by the pass", id="ch1"), words("Refunds, renamed by the pass", id="ch4")],
           "dropped": ["ch1", "ch2"]}
    fc.merge(chat, began, out, 3, never, 120)
    c1, c4 = fc.change_get(chat, "ch1"), fc.change_get(chat, "ch4")
    check(c1["title"] == "Invoice PDFs as started" and c1["state"] == "starting" and c4["state"] == "aside"
          and c4["title"] == "Refund emails" and fc.change_get(chat, "ch2") is None and "token" in took["ch1"],
          "a pass that overlaps a start or a Not yet leaves those changes their words and state")
    fc.start_done(chat, "ch1", "invoice-pdfs", "Invoice PDFs as started")
    began = {c["id"]: fc.pass_state(c) for c in fc.changes(chat)}
    fc.merge(chat, began, {"changes": [words("Invoices again", id="ch1")], "dropped": ["ch1"]}, 4, never, 120)
    check(fc.change_get(chat, "ch1")["title"] == "Invoice PDFs as started" and fc.change_get(chat, "ch1")["state"] == "started"
          and chat["cards"][0]["task"] == "invoice-pdfs" and chat["cards"][0]["change"] == "ch1",
          "a started change is never reworded or dropped, and the chat lists its card with the change it came from")
    # A change that was aside all along comes back when the pass returns it.
    fc.merge(chat, began, {"changes": [words("Refund emails", id="ch4", start=True)]}, 5, never, 120)
    check(fc.change_get(chat, "ch4")["state"] == "offered" and chat["asked"] == {"turn": 5, "ids": ["ch4"]},
          "a change set aside comes back once the pass returns it, and the pass says which ones were asked for")

    # A failure reason stays when the pass rewords its change; Not yet and the next start clear it.
    took = fc.start_take(chat, [{"id": "ch4", "title": "Refund emails", "notes": "n"}], os.getpid())
    fc.start_failed(chat, "ch4", took["ch4"]["token"], "main has no branch gone.", "no_base")
    began = {c["id"]: fc.pass_state(c) for c in fc.changes(chat)}
    fc.merge(chat, began, {"changes": [words("Refund emails, reworded", id="ch4")]}, 6, never, 120)
    c4 = fc.change_public(chat, fc.change_get(chat, "ch4"))
    check(c4["title"] == "Refund emails, reworded" and c4["failed"] == {"message": "main has no branch gone.", "reason": "no_base"}
          and c4["state"] == "offered",
          "a change that could not start is offered again with why, also after the pass rewords it")
    check(not fc.start_failed(chat, "ch4", "another-token", "late", None) and "token" in fc.start_take(
        chat, [{"id": "ch4", "title": "Refund emails", "notes": "n"}], os.getpid())["ch4"]
        and fc.change_public(chat, fc.change_get(chat, "ch4"))["failed"] is None,
        "only the start that holds a change says it failed, and the next try clears the reason")
    again = fc.start_take(chat, [{"id": "ch4", "title": "x", "notes": "n"}, {"id": "ch1", "title": "x", "notes": "n"}], os.getpid())
    check(again["ch4"]["reason"] == "starting" and again["ch1"]["reason"] == "already_started"
          and again["ch1"]["card"]["task"] == "invoice-pdfs",
          "a second start is refused while the first holds the change, and for good once it has started")
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()
    fc.change_get(chat, "ch4")["mark"]["pid"] = dead.pid
    check(fc.unsettled(chat) and "token" in fc.start_take(chat, [{"id": "ch4", "title": "x", "notes": "n"}], os.getpid())["ch4"],
          "a mark whose process is gone no longer holds its change")

    # The limit counts rows that have not started.
    full = {"id": "rc-00000002", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
    fc.merge(full, {}, {"changes": [words("Change %d" % n, id="new-%d" % n) for n in range(1, 15)]}, 1, never, 120)
    check(len(fc.changes(full)) == 12 and fc.changes(full)[-1]["title"] == "Change 12", "a chat offers the first 12 changes")
    for chid in ("ch1", "ch2"):
        fc.start_take(full, [{"id": chid, "title": "t", "notes": "n"}], os.getpid())
        fc.start_done(full, chid, "task-" + chid, "t")
    fc.merge(full, {c["id"]: fc.pass_state(c) for c in fc.changes(full)},
             {"changes": [words("Late %d" % n, id="late-%d" % n) for n in range(1, 4)]}, 2, never, 120)
    check(len(fc.to_build(full)) == 12 and len(fc.changes(full)) == 14 and fc.changes(full)[-1]["title"] == "Late 2",
          "started changes do not use up the limit: two more are offered after two start")

    # When started rows leave: they stay while another change is offered or starting, then until the next message.
    rows = {"id": "rc-00000003", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
    fc.merge(rows, {}, {"changes": [words("One", id="a"), words("Two", id="b")]}, 1, never, 120)
    fc.start_take(rows, [{"id": "ch1", "title": "One", "notes": "n"}], os.getpid())
    fc.start_done(rows, "ch1", "one", "One")
    fc.rows_leave(rows)
    stay = fc.is_row(fc.change_get(rows, "ch1"))
    fc.start_take(rows, [{"id": "ch2", "title": "Two", "notes": "n"}], os.getpid())
    fc.rows_leave(rows)
    held = fc.is_row(fc.change_get(rows, "ch1"))
    fc.start_done(rows, "ch2", "two", "Two")
    shown = [fc.is_row(c) for c in fc.changes(rows)]
    fc.rows_leave(rows)
    check(stay and held and shown == [True, True] and [fc.is_row(c) for c in fc.changes(rows)] == [False, False]
          and len(fc.repo_public("/nowhere", rows)["cards"]) == 2,
          "started rows stay beside an offered or starting change, then leave at the next message; the cards stay")

    # The strict repeat check (bin/flow repo_chat_repeat), on lib/flowcarry.py's words.
    flow = load_flow()
    started = {"title": "Export orders as CSV", "notes": "People download their orders as a CSV file."}
    same = flow.repo_chat_repeat
    check(same({"title": "Export the orders as CSV", "notes": "Written anew."}, started)
          and same({"title": "CSV download", "notes": "People download their orders as a CSV file!"}, started)
          and not same({"title": "Export orders as PDF", "notes": "Another file type."}, started)
          and not same({"title": "Export 30 orders as CSV", "notes": "Only some."}, started)
          and not same({"title": "Do not export orders as CSV", "notes": "The opposite."}, started)
          and not same({"title": "Export orders as CSV for admins", "notes": "More words."}, started),
          "a new change repeats a started one only when the titles share all their words or the notes are the same text")
    ships = {"title": "Email customers before the order ships", "notes": "Before."}
    check(not same({"title": "Email customers after the order ships", "notes": "After."}, ships)
          and not same({"title": "Sync orders into the shop", "notes": "In."}, {"title": "Sync orders from the shop", "notes": "Out."})
          and not same({"title": "Export all orders as CSV", "notes": "Every one."}, started)
          and same({"title": "Export the orders to a CSV", "notes": "Written anew."}, started),
          "titles that differ by a word that tells two changes apart (before and after, from and into, all) are two "
          "changes; only words such as the, a and to may differ")

    # The newest replies are read whole, also in a chat with fewer turns than twice that many.
    folder = os.path.join(rt.TMP, "turns-whole")
    os.makedirs(os.path.join(folder, fc.CONVERSATIONS))
    with open(str(fc.transcript_path(folder, "s")), "w") as f:
        for n in range(3):
            f.write(json.dumps({"type": "flow", "event": "turn_start", "text": "q%d" % n, "message": "q%d" % n}) + "\n")
            f.write(json.dumps({"type": "assistant", "message": {"content": [{"type": "text", "text": "x" * 5000}]}}) + "\n")
    check([len(t["flow"]) for t in fc.turns(folder, "s", limit=fc.TURNS, whole=fc.WHOLE)] == [5000] * 3
          and [len(t["flow"]) for t in fc.turns(folder, "s", limit=fc.TURNS, whole=1)] == [fc.REPLY + 3] * 2 + [5000],
          "T27: the newest answers are read whole in a chat of three turns too; older ones are shortened")

    # What the pass names with an id it was not given is a new change, also when a change made meanwhile has that id.
    late = {"id": "rc-00000005", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
    fc.changes(late).append(fc.change_new(late, draft=True, title="Refund emails", notes="A draft made while the pass ran."))
    fc.merge(late, {}, {"changes": [words("Invoice PDFs", id="ch1")]}, 1, same, 120)
    check([(c["id"], c["title"], bool(c.get("draft"))) for c in fc.changes(late)]
          == [("ch1", "Refund emails", True), ("ch2", "Invoice PDFs", False)],
          "a new change the pass names with an id taken meanwhile is still added, and the other change keeps its words")

    # The kept draft, once the talk settles it, is the row under its id, also when the pass wrote it as a new change.
    kept = {"id": "rc-00000006", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
    fc.changes(kept).append(fc.change_new(kept, draft=True, title="Export orders as CSV", notes="Open: which columns."))
    touched = fc.merge(kept, {c["id"]: fc.pass_state(c) for c in fc.changes(kept)},
                       {"changes": [words("Export the orders as CSV", id="new-1"), words("Export orders as PDF", id="new-2")]},
                       2, same, 120)
    check([(c["id"], c["title"], bool(c.get("draft")), fc.is_row(c)) for c in fc.changes(kept)]
          == [("ch1", "Export the orders as CSV", False, True), ("ch2", "Export orders as PDF", False, True)]
          and touched == ["ch1", "ch2"],
          "T44: a new change that says what the kept draft says is that draft, now a row under its id; another change "
          "beside it is added")
    fresh = {"id": "rc-00000009", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
    fc.changes(fresh).append(fc.change_new(fresh, draft=True, title="Export orders as CSV", notes="Drafted while the pass ran."))
    fc.merge(fresh, {}, {"changes": [words("Export the orders as CSV", id="new-1")]}, 2, same, 120)
    check([(c["id"], bool(c.get("draft")), fc.is_row(c)) for c in fc.changes(fresh)] == [("ch1", False, True)],
          "T38: a draft that Build this wrote while the pass ran is the same change too: one row, under the draft's id")

    # A change set aside does not come back past the limit.
    brim = {"id": "rc-00000007", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
    fc.merge(brim, {}, {"changes": [words("Change %d" % n, id="new-%d" % n) for n in range(1, 13)]}, 1, never, 120)
    fc.set_aside(brim, "ch1")
    fc.merge(brim, {c["id"]: fc.pass_state(c) for c in fc.changes(brim)}, {"changes": [words("Change 13", id="new-13")]}, 2, never, 120)
    fc.merge(brim, {c["id"]: fc.pass_state(c) for c in fc.changes(brim)}, {"changes": [words("Change 1", id="ch1")]}, 3, never, 120)
    check(len(fc.to_build(brim)) == 12 and fc.change_get(brim, "ch1")["state"] == "aside",
          "T43: with 12 rows to build, a change set aside stays set aside when the pass brings it back")

    # A mark is held by the process that made it, not by whichever process has its pid now.
    other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
    try:
        before = dict(fc.mark_new(other.pid, "t"), t=time.time() - 600)  # made by an earlier process with this pid
        stale = {"id": "rc-00000008", "repos": repos[:1], "cards": [], "changes": [], "change_seq": 0}
        fc.merge(stale, {}, {"changes": [words("One", id="a")]}, 1, never, 120)
        fc.change_get(stale, "ch1").update(state="starting", mark=before)
        check(fc.mark_held(fc.mark_new(other.pid, "t")) and fc.mark_held({"pid": other.pid, "token": "t", "at": "x"})
              and not fc.mark_held(before) and fc.unsettled(stale)
              and "token" in fc.start_take(stale, [{"id": "ch1", "title": "One", "notes": "n"}], os.getpid())["ch1"],
              "a mark made before the process that now has its pid was started holds nothing: a pid used again never "
              "keeps a change starting")
    finally:
        other.kill()
        other.wait()

    # Removing a chat takes its lock: whoever changes it then finishes first or finds no chat, and it never comes back.
    work = os.path.join(rt.TMP, "remove-work")
    cid = "rc-0000000a"
    os.makedirs(os.path.join(work, ".chats", cid))
    fc.write_json(os.path.join(work, ".chats", cid, fc.REPO_FILE), {"id": cid, "repos": [], "changes": [], "change_seq": 0, "n": 0})
    odd, wrote, stop = [], [], threading.Event()

    def writer():
        while not stop.is_set():
            try:
                fc.repo_update(work, cid, lambda c: c.update(n=c["n"] + 1))
                wrote.append(1)
            except fc.ChatError:
                return
            except Exception as x:  # noqa: BLE001 - anything but "no chat" is the fault this guards against
                odd.append(repr(x))
                return
    writers = [threading.Thread(target=writer) for _ in range(6)]
    for w in writers:
        w.start()
    rt.wait_for(lambda: len(wrote) > 20, 30)
    fc.repo_remove(work, cid)
    for w in writers:
        w.join(30)
    stop.set()
    check(not odd and wrote and os.listdir(os.path.join(work, ".chats")) == []
          and refused_chat(lambda: fc.repo_update(work, cid, lambda c: None)),
          "a chat removed while it is being changed is gone in one step: every writer finished or found no chat (%s), "
          "and nothing of it is left" % (odd[:1] or "none failed"))

    # A chat an older version kept, with one proposal, reads as a list.
    old = {"id": "rc-00000004", "repos": repos[:1], "cards": [{"task": "t1", "title": "Earlier card", "at": "x"}],
           "proposal": {"title": "Expire links", "notes": "After 7 days."}, "dismissed": {"title": "Audit log", "notes": "Later."}}
    public = fc.repo_public("/nowhere", old)
    check([(c["id"], c["state"], c["title"]) for c in public["changes"]] == [
              ("ch1", "started", "Earlier card"), ("ch2", "aside", "Audit log"), ("ch3", "offered", "Expire links")]
          and public["proposal"] == {"title": "Expire links", "notes": "After 7 days."}
          and public["cards"] == [{"task": "t1", "title": "Earlier card", "change": "ch1"}],
          "a chat kept with one proposal reads as a list of one, its cards as started changes")


# ---------------------------------------------------------------------------------------------------------------- rows

def rows_test():
    print("== rows: several settled changes, kept in step with the talk")
    e, api, (repo,) = env_for("changes-rows")
    cid = new_chat(api, [{"repo": repo}])
    lines = say(e, api, cid, "What should we build?", reply=THREE)
    listed = events(lines, "changes")
    chat = chat_of(api, cid)
    rows = chat["changes"]
    check(listed and [c["title"] for c in rows] == ["Invoice PDFs", "Export orders as CSV", "Weekly summary email"]
          and [c["id"] for c in rows] == ["ch1", "ch2", "ch3"] and all(c["state"] == "offered" and c["row"] for c in rows)
          and rows[0]["line"] == "Each invoice can be downloaded as a PDF." and rows[2]["waits"]["id"] == "ch2"
          and rows[2]["waits"]["words"] and rows[0]["waits"] is None and listed[-1]["changes"] == rows
          and listed[-1]["asked"] is None,
          "T1: three settled changes are three rows in the chat's order, each with a title and a line, the third waiting")
    check(chat["proposal"] == {"title": "Invoice PDFs", "notes": rows[0]["notes"]} and events(lines, "proposal"),
          "an older app is still offered one proposal: the first ready change")
    kinds = [x.get("event") for x in lines if x.get("type") == "flow"]
    check(kinds.index("changes") < kinds.index("result") and events(lines, "result")[-1]["chat"]["changes"] == rows,
          "the list comes in the turn's stream before its result, and in the result's chat")

    # T5: saying which to start opens nothing by itself: the pass names them, and nothing starts.
    lines = say(e, api, cid, "start 1 and 2")
    asked = events(lines, "changes")[-1]["asked"]
    chat = chat_of(api, cid)
    check(asked == {"turn": 2, "ids": ["ch1", "ch2"]} and chat["asked"] == asked
          and all(c["state"] == "offered" for c in chat["changes"]) and not chat["cards"] and not branches_of(repo)
          and not os.path.isdir(os.path.join(os.path.dirname(repo), "repo-worktrees")),
          "T5: \"start 1 and 2\" names those two changes for the sheet, and no card or branch exists")
    told = ct.prompts(e, "repochat")[-1]["prompt"]
    check("1. Invoice PDFs" in told and "3. Weekly summary email" in told and "never say that you started" in told
          and told.rstrip().endswith("start 1 and 2"),
          "the chat's agent is told which changes the rows show, and that the person starts them there")
    lines = say(e, api, cid, "And what about refunds?")
    check("rows above the message box" not in ct.prompts(e, "repochat")[-1]["prompt"]
          and events(lines, "changes")[-1]["asked"] is None and chat_of(api, cid)["asked"] is None,
          "it is told once per list, and what was asked for ends with the next message")

    # T8: the rows change with the talk.
    before = chat_of(api, cid)["changes"]
    say(e, api, cid, "Call the first one Invoice downloads, forget the export, and add refund emails.", answer={
        "changes": [{"id": "ch1", "title": "Invoice downloads", "line": "Each invoice downloads as a PDF.",
                     "notes": "Renamed.", "repos": ["repo"]},
                    {"id": "new-1", "title": "Refund emails", "line": "A refund sends an email.", "notes": "New.",
                     "repos": ["repo"]}], "dropped": ["ch2"]})
    after = chat_of(api, cid)["changes"]
    check([(c["id"], c["title"]) for c in after] == [("ch1", "Invoice downloads"), ("ch3", "Weekly summary email"),
                                                      ("ch4", "Refund emails")]
          and after[1]["notes"] == before[2]["notes"] and after[1]["line"] == before[2]["line"],
          "T8: a renamed row has its new title under its id, a dropped row is gone, a new row shows, an untouched "
          "row keeps its words")
    given = json.load(open(e.count + "/draft-build-given.json"))
    check(given["mode"] == "propose" and [c["id"] for c in given["changes"]] == ["ch1", "ch2", "ch3"]
          and given["changes"][0]["state"] == "offered" and given["changes"][0]["repos"] == ["repo"] and given["room"] == 9,
          "the pass is given the list as it stands, each change with its id and where it stands")

    # T9: a drafting failure keeps the rows.
    open(os.path.join(e.count, "draft-build-fail"), "w").write("1")
    lines = say(e, api, cid, "Anything else?")
    os.unlink(os.path.join(e.count, "draft-build-fail"))
    check(events(lines, "exit")[-1]["code"] == 0 and any(x.get("type") == "assistant" for x in lines)
          and not events(lines, "changes") and chat_of(api, cid)["changes"] == after,
          "T9: when the pass fails the answer still arrives and the rows stay as they were")

    # T11: Not yet sets one change aside; it stays away, and returns once asked for.
    code, chat = api.route("POST", "/api/chats/%s/changes/ch4/dismiss" % cid, {}, {})
    check(code == 200 and by_title(chat, "Refund emails")["state"] == "aside" and not by_title(chat, "Refund emails")["row"]
          and [c["title"] for c in chat["changes"] if c["row"]] == ["Invoice downloads", "Weekly summary email"],
          "T11: Not yet sets that change aside at once, and the other rows stay")
    say(e, api, cid, "Unrelated: how are totals rounded?")
    aside = by_title(chat_of(api, cid), "Refund emails")["state"]
    say(e, api, cid, "OK, build it now")
    back = by_title(chat_of(api, cid), "Refund emails")
    check(aside == "aside" and back["state"] == "offered" and back["row"] and back["id"] == "ch4",
          "T11: it stays away after an unrelated message and returns, under its id, once asked for")
    check(refused(api, "POST", "/api/chats/%s/changes/ch9/dismiss" % cid, {})[0] == 404,
          "Not yet on a change the chat does not have is refused")

    # T27: a list at the end of a long answer is found whole; 14 listed give the first 12.
    cid = new_chat(api, [{"repo": repo}])
    seven = "Changes to build:\n" + "\n".join("%d. Change %d: It does thing %d." % (n, n, n) for n in range(1, 8))
    say(e, api, cid, "List everything", reply="x" * 60 + ("\n" + "Some long explanation. " * 20) * 12 + "\n\n" + seven)
    given = json.load(open(e.count + "/draft-build-given.json"))
    check(len(given["turns"][-1]["flow"]) > 5500 and len(chat_of(api, cid)["changes"]) == 7,
          "T27: the newest answer is read whole (%d characters), so a list at its end gives seven rows"
          % len(given["turns"][-1]["flow"]))
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "List everything", reply="Changes to build:\n" + "\n".join(
        "%d. Item %d: It does thing %d." % (n, n, n) for n in range(1, 15)))
    rows = chat_of(api, cid)["changes"]
    check(len(rows) == 12 and rows[-1]["title"] == "Item 12", "T27: a chat that lists 14 changes offers the first 12")

    # T43: started changes do not use up the limit.
    lines = start(api, cid, [pick(rows[0]), pick(rows[1])])
    say(e, api, cid, "Two more", answer={"changes": [
        {"id": "new-1", "title": "Item 13", "line": "L.", "notes": "N.", "repos": ["repo"]},
        {"id": "new-2", "title": "Item 14", "line": "L.", "notes": "N.", "repos": ["repo"]},
        {"id": "new-3", "title": "Item 15", "line": "L.", "notes": "N.", "repos": ["repo"]}]})
    rows = chat_of(api, cid)["changes"]
    to_build = [c for c in rows if c["row"] and c["state"] in ("offered", "starting")]
    check(len(events(lines, "change_card")) == 2 and len(to_build) == 12
          and [c["title"] for c in to_build][-2:] == ["Item 13", "Item 14"] and len(rows) == 14,
          "T43: after two of 12 start, two more are offered: 12 changes to build, started ones not counted")

    # T28: a chat kept by the previous version, with one proposal, shows it as today and starts it the old way.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "How is average computed?")
    path = os.path.join(e.work, ".chats", cid, "chat.json")
    kept = json.load(open(path))
    kept.pop("changes"), kept.pop("change_seq")
    kept.update(proposal={"title": "Expire download links", "notes": "After 7 days."})
    json.dump(kept, open(path, "w"))
    chat = chat_of(api, cid)
    check(chat["proposal"] == {"title": "Expire download links", "notes": "After 7 days."}
          and [(c["id"], c["state"], c["row"]) for c in chat["changes"]] == [("ch1", "offered", True)],
          "T28: a chat kept with one proposal shows it as a list of one")
    code, lines = stream(api, "/api/chats/%s/build" % cid, {"title": "Expire download links", "notes": "After 7 days."})
    chat = chat_of(api, cid)
    ready = events(lines, "card_ready")
    check(code == 200 and events(lines, "card_created") and ready and ready[0]["task"] and events(lines, "exit")[-1]["code"] == 0
          and chat["changes"][0]["state"] == "started" and chat["cards"] == [
              {"task": ready[0]["task"], "title": "Expire download links", "change": "ch1"}] and chat["proposal"] is None,
          "T28: the older request {title, notes} starts that one change, with the same stream as before")
    code, why = refused(api, "POST", "/api/chats/%s/build" % cid, {"title": "Expire download links", "notes": "After 7 days."})
    check(code == 409 and why == "this change has already started" and len(chat_of(api, cid)["cards"]) == 1,
          "T24: the older request sent again with the words a change has started with makes no second card")
    code, lines = stream(api, "/api/chats/%s/build" % cid, {"title": "Expire upload links", "notes": "After 30 days."})
    check(code == 200 and events(lines, "card_ready") and len(chat_of(api, cid)["cards"]) == 2,
          "the older request with nothing offered and other words builds from the words given, as before")
    # Two windows of an older app, three changes on offer: the second request is the same change, never the next one.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    old = {"title": rows[0]["title"], "notes": rows[0]["notes"]}
    got = together(lambda: post_build(api, cid, old), lambda: post_build(ct.api_for(e), cid, old))
    chat = chat_of(api, cid)
    check(sorted(code for code, _ in got) == [200, 409] and len(chat["cards"]) == 1
          and [(c["state"], c["title"]) for c in chat["changes"]] == [
              ("started", rows[0]["title"]), ("offered", rows[1]["title"]), ("offered", rows[2]["title"])],
          "T24: the older request sent twice at the same moment starts that one change once, and leaves the next "
          "change on offer as it was (%s)" % [x[1][0].get("reason") for x in got if x[0] == 409])


# --------------------------------------------------------------------------------------------------------------- start

def start_test():
    print("== starting: one change, several in one request, each its own card over its own repositories")
    e, api, (repo,) = env_for("changes-start")
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]

    # T2: one row starts one card, with the title as edited in the sheet.
    lines = start(api, cid, [pick(rows[1], title="Export orders to CSV")])
    card = events(lines, "change_card")
    chat = chat_of(api, cid)
    task = card[0]["task"] if card else None
    kinds = [x.get("event") for x in lines if x.get("type") == "flow"]
    check(len(card) == 1 and card[0]["change"] == "ch2" and card[0]["title"] == "Export orders to CSV"
          and kinds[0] == "change_starting" and kinds.index("card_created") < kinds.index("change_card")
          < kinds.index("turn_start") < kinds.index("card_ready") and events(lines, "exit")[-1]["code"] == 0
          and state_of(e, task)["title"] == "Export orders to CSV",
          "T2: Build this on one row makes one card, titled as edited, linked before its planning starts")
    check([(c["id"], c["state"]) for c in chat["changes"]] == [("ch1", "offered"), ("ch2", "started"), ("ch3", "offered")]
          and by_title(chat, "Export orders to CSV")["card"] == {"task": task, "title": "Export orders to CSV"}
          and chat["cards"] == [{"task": task, "title": "Export orders to CSV", "change": "ch2"}]
          and card[0]["snapshot"]["changes"][1]["state"] == "started" and branches_of(repo) == [state_of(e, task)["branch"]],
          "T2: the other two rows are still offered, and the started one links to its card")

    # T7: each card is told its own part, and what the chat's other changes cover.
    came = state_of(e, task)["from_chat"]
    prompt = ct.prompts(e, "plan")[-1]["prompt"]
    kept = os.path.join(e.work, task, "from-chat.md")
    check(came["chat"] == cid and came["change"] == "ch2" and "What should we build?" in open(kept).read()
          and kept in prompt and "This card's part is \"Export orders to CSV\"" in prompt and rows[1]["notes"] in prompt
          and "- Invoice PDFs: Each invoice can be downloaded as a PDF." in prompt and "- Weekly summary email" in prompt
          and "Plan none of them" in prompt and "background only" in prompt,
          "T7: the card keeps its chat and change, the whole conversation, its own part, and the others as covered "
          "elsewhere")
    check(not os.listdir(os.path.join(e.work, ".chats", ".starts")),
          "the start's own copy of the conversation is gone once the card has it")

    # T10: a started change is not offered again: the pass is told it, with its words.
    say(e, api, cid, "We should also let people download their orders as a spreadsheet file.")
    given = json.load(open(e.count + "/draft-build-given.json"))
    told = next(c for c in given["changes"] if c["id"] == "ch2")
    chat = chat_of(api, cid)
    check(told["state"] == "started" and told["title"] == "Export orders to CSV" and told["notes"] == rows[1]["notes"]
          and [c["id"] for c in chat["changes"]] == ["ch1", "ch2", "ch3"] and chat["changes"][1]["card"]["task"] == task,
          "T10: the pass is given the started change with its id, title and notes, and its row still links to its card")

    # T39: a started change that comes back under a new id is not offered; a really different one is.
    say(e, api, cid, "again", answer={"changes": [
        {"id": "new-1", "title": "Export the orders to CSV", "line": "L.", "notes": "Newly written notes.", "repos": ["repo"]},
        {"id": "new-2", "title": "Spreadsheet download", "line": "L.", "notes": rows[1]["notes"], "repos": ["repo"]}]})
    same = [c["title"] for c in chat_of(api, cid)["changes"]]
    say(e, api, cid, "and a PDF one", answer={"changes": [
        {"id": "new-1", "title": "Export orders to PDF", "line": "L.", "notes": "As a PDF file.", "repos": ["repo"]}]})
    chat = chat_of(api, cid)
    check(same == ["Invoice PDFs", "Export orders to CSV", "Weekly summary email"]
          and [c["title"] for c in chat["changes"]][-1] == "Export orders to PDF" and chat["changes"][-1]["state"] == "offered",
          "T39: the same title with new notes, or a new title with the same notes, adds no row; the PDF export gets "
          "its own")

    # T3: every ready change starts in one request, with the words the sheet holds; the waiting row has no card.
    api.route("POST", "/api/chats/%s/changes/ch4/dismiss" % cid, {}, {})
    e2, api2, (repo2,) = env_for("changes-start-all")
    cid2 = three_rows(e2, api2)
    rows = chat_of(api2, cid2)["changes"]
    ready = [c for c in rows if c["state"] == "offered" and not c["waits"]]
    lines = start(api2, cid2, [pick(ready[0], title="Invoices as PDF"), pick(ready[1], notes="Export with a header row.")])
    chat = chat_of(api2, cid2)
    cards = {x["change"]: x["task"] for x in events(lines, "change_card")}
    plans = [p["prompt"] for p in ct.prompts(e2, "plan")]
    check([c["id"] for c in ready] == ["ch1", "ch2"] and sorted(cards) == ["ch1", "ch2"]
          and state_of(e2, cards["ch1"])["title"] == "Invoices as PDF"
          and "Export with a header row." in state_of(e2, cards["ch2"])["request"]
          and any("Export with a header row." in p for p in plans) and len(plans) == 2
          and [c["state"] for c in chat["changes"]] == ["started", "started", "offered"] and chat["changes"][2]["card"] is None
          and len(branches_of(repo2)) == 2 and len(events(lines, "change_starting")) == 2
          and [x["title"] for x in chat["cards"]] == ["Invoices as PDF", "Export orders as CSV"],
          "T3: two ready changes start in one request, one with a new title and one planned from new notes; the "
          "waiting row has no card")
    first = [x.get("change") for x in lines if x.get("type") == "flow" and x.get("event") in ("change_starting", "card_created")]
    check(first[:2] == ["ch1", "ch2"] and first.index("ch1", 2) < first.index("ch2", 2),
          "every change says Starting first, and their branches are made one after another, in the order asked")

    # T12 and T42, as the chat has it: the started rows stay while another is offered, then until the next message.
    say(e2, api2, cid2, "Thanks")
    stay = [c["row"] for c in chat_of(api2, cid2)["changes"]]
    # T20: a waiting change can be started anyway.
    lines = start(api2, cid2, [pick(rows[2])])
    shown = [c["row"] for c in chat_of(api2, cid2)["changes"]]
    say(e2, api2, cid2, "Great")
    chat = chat_of(api2, cid2)
    check(events(lines, "change_card") and events(lines, "exit")[-1]["code"] == 0 and chat["changes"][2]["state"] == "started",
          "T20: a row that waits for another starts when asked; nothing blocks it")
    check(stay == [True, True, True] and shown == [True, True, True] and [c["row"] for c in chat["changes"]] == [False] * 3
          and len(chat["cards"]) == 3 and [x["title"] for x in chat["cards"]][-1] == "Weekly summary email",
          "T42: started rows stay beside an offered one, leave at the message after the last start, and the cards "
          "stay listed, newest last")

    # T25: similar titles get their own branches.
    e3, api3, (repo3,) = env_for("changes-similar")
    cid3 = new_chat(api3, [{"repo": repo3}])
    long = "Let people export every order of a customer as a file, "
    say(e3, api3, cid3, "two", reply="Changes to build:\n1. %sCSV: One.\n2. %sPDF: Two." % (long, long))
    rows = chat_of(api3, cid3)["changes"]
    lines = start(api3, cid3, [pick(rows[0]), pick(rows[1])])
    made = [x["branch"] for x in events(lines, "card_created")]
    check(len(set(made)) == 2 and made[1] == made[0] + "-2" and len(events(lines, "change_card")) == 2
          and events(lines, "exit")[-1]["code"] == 0 and branches_of(repo3) == sorted(made),
          "T25: two changes whose titles share their first 40 characters get two branches, and neither fails (%s)" % made)

    # T26: a start with missing words is refused, and one for a change the chat does not have.
    e4, api4, (repo4,) = env_for("changes-refused")
    cid4 = three_rows(e4, api4)
    rows = chat_of(api4, cid4)["changes"]
    bad = [refused(api4, "POST", "/api/chats/%s/build" % cid4, body) for body in (
        {"changes": [pick(rows[0], title=" ")]}, {"changes": [pick(rows[0], notes="  ")]},
        {"changes": [{"id": "ch9", "title": "Nope", "notes": "x"}]}, {"changes": []},
        {"changes": [pick(rows[0]), pick(rows[0])]}, {"changes": [pick(rows[0], repos=["acme/web"])]},
        {"changes": [pick(rows[0])], "bases": {repo4: "not a branch"}})]
    chat = chat_of(api4, cid4)
    check([b[0] for b in bad] == [400, 400, 404, 400, 400, 400, 400] and "no change ch9" in bad[2][1]
          and "title is text" in bad[0][1] and "notes say what to build" in bad[1][1]
          and all(c["state"] == "offered" for c in chat["changes"]) and not branches_of(repo4) and not chat["cards"],
          "T26: a start with no title, no notes, or for a change that is not in the chat is refused with a clear "
          "message, and no card or branch is made (%s)" % [b[0] for b in bad])

    # T29: building by number in a terminal. `flow repo-chat --build` asks this machine's flow home, so one runs.
    import socket
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    machine = os.path.join(rt.CONFIG, "machine.json")
    before = open(machine).read()
    json.dump(dict(json.loads(before), home_port=port), open(machine, "w"))
    try:
        e4.run("home", "start", "--json")
        r = e4.run("repo-chat", cid4, "--build")
        check(r.returncode == 0 and "1. Invoice PDFs" in r.stdout and "3. Weekly summary email (after change 2)" in r.stdout
              and "--build N" in r.stdout and not branches_of(repo4),
              "T29: with three changes and no number, the terminal lists them and makes nothing")
        r = e4.run("repo-chat", cid4, "--build", "9", expect=1)
        check(r.returncode == 1 and "this chat has no change 9" in r.stderr and not branches_of(repo4),
              "T29: a number the chat does not have is refused (%s)" % r.stderr.strip()[-60:])
        r = e4.run("repo-chat", cid4, "--build", "2", expect=None)
        chat = e4.json("repo-chat", cid4, "--json")
        made = [c["title"] for c in chat.get("changes") or [] if c["state"] == "started"]
        check(r.returncode == 0 and made == ["Export orders as CSV"] and "Made card" in r.stdout
              and len(branches_of(repo4)) == 1,
              "T29: --build 2 makes the second change's card (%s)" % (r.stdout + r.stderr).strip()[-160:])
        r = e4.run("repo-chat", cid4, "--dismiss", "1", "--json")
        chat = e4.json("repo-chat", cid4, "--json")
        check([c["state"] for c in chat["changes"]] == ["aside", "started", "offered"],
              "in a terminal, --dismiss N sets that change aside")
        r = e4.run("repo-chat", cid4, "--build", "--base", "main", expect=None)
        chat = e4.json("repo-chat", cid4, "--json")
        check(r.returncode == 0 and [c["state"] for c in chat["changes"]] == ["aside", "started", "started"],
              "with one change left to build, --build builds it, from the base given for its first repository")
    finally:
        e4.run("home", "stop", expect=None)
        open(machine, "w").write(before)


def repos_test():
    print("== repositories and base branches: each card covers only what its change needs, each repository its own base")
    e, api, (app, svc) = env_for("changes-repos", repos=("repo", "api"), branches=("release-2", "next"))
    cid = new_chat(api, [{"repo": app, "branch": "release-2"}, {"repo": svc, "branch": "next"}])
    say(e, api, cid, "two", answer={"changes": [
        {"id": "new-1", "title": "Invoice PDFs", "line": "L.", "notes": "App only.", "repos": ["repo"]},
        {"id": "new-2", "title": "Export orders as CSV", "line": "L.", "notes": "Both.", "repos": ["repo", "api"]},
        {"id": "new-3", "title": "Rate limit the API", "line": "L.", "notes": "API only.", "repos": ["api"]},
        {"id": "new-4", "title": "Audit log", "line": "L.", "notes": "Both, corrected to one.", "repos": ["repo", "api"]}]})
    rows = chat_of(api, cid)["changes"]
    check([c["repos"] for c in rows] == [[app], [app, svc], [svc], [app, svc]],
          "each change says which of the chat's repositories it needs")

    # T21 and T40: a change for the second repository only starts there, from the branch the chat read of it.
    lines = start(api, cid, [pick(rows[2])])
    made = events(lines, "card_created")[0]
    check(os.path.realpath(made["repo"]) == svc and made["base"] == "next" and "repos" not in made
          and branches_of(app) == ["next", "release-2"],
          "T40: a change for the second repository only gets its card there, from the branch the chat read of it (%s)"
          % made.get("base"))
    # Two changes at once: one for the app only, one for both, with another base picked for the second repository.
    lines = start(api, cid, [pick(rows[0]), pick(rows[1]), pick(rows[3], repos=[app])], bases={svc: "main"})
    made = {x["change"]: x for x in events(lines, "card_created")}
    spans = {r["name"]: r for r in made["ch2"].get("repos") or []}
    check(os.path.realpath(made["ch1"]["repo"]) == app and "repos" not in made["ch1"] and made["ch1"]["base"] == "release-2"
          and len(spans) == 2 and made["ch2"]["base"] == "release-2"
          and [r["base"] for r in made["ch2"]["repos"] if not r.get("primary")] == ["main"],
          "T21, T40: one card has a branch in the app only, one in each repository, and the base picked for a "
          "repository is used for every change that covers it (%s)" % {k: v.get("base") for k, v in made.items()})
    check(os.path.realpath(made["ch4"]["repo"]) == app and "repos" not in made["ch4"]
          and chat_of(api, cid)["changes"][3]["repos"] == [app],
          "T21: the repositories corrected in the sheet are the ones used")
    check(len(events(lines, "change_card")) == 3 and events(lines, "exit")[-1]["code"] == 0, "all three cards are made")

    # T22: each change starts from the branch the chat read, as one change does today; the older `base` is for the
    # chat's first repository.
    cid = new_chat(api, [{"repo": app, "branch": "release-2"}, {"repo": svc, "branch": "next"}])
    say(e, api, cid, "one", answer={"changes": [
        {"id": "new-1", "title": "Legacy start", "line": "L.", "notes": "Both.", "repos": ["repo", "api"]}]})
    code, lines = stream(api, "/api/chats/%s/build" % cid, {"title": "Legacy start", "notes": "Both.", "base": "next"})
    made = events(lines, "card_created")[0]
    check(made["base"] == "next" and [r["base"] for r in made["repos"] if not r.get("primary")] == ["next"],
          "T22: a base sent by an older app is for the chat's first repository; the second starts from the branch "
          "the chat read")

    # T23: a chat with no repository is asked once, and both cards are made in the one picked.
    cid = new_chat(api, [])
    say(e, api, cid, "two", reply="Changes to build:\n1. First thing: One.\n2. Second thing: Two.")
    rows = chat_of(api, cid)["changes"]
    code, why = refused(api, "POST", "/api/chats/%s/build" % cid, {"changes": [pick(rows[0]), pick(rows[1])]})
    api.route("POST", "/api/chats/%s/repos" % cid, {}, {"repos": [{"repo": app}]})
    lines = start(api, cid, [pick(rows[0]), pick(rows[1])])
    check(code == 409 and "pick the repository" in why and [c["repos"] for c in rows] == [[], []]
          and [os.path.realpath(x["repo"]) for x in events(lines, "card_created")] == [app, app]
          and len(events(lines, "change_card")) == 2,
          "T23: with no repository the start asks for one; once it is added, both cards are made in it")

    # T18: one change cannot start and the other does; Try again makes its card once the repository is back.
    e, api, (app, svc) = env_for("changes-fail", repos=("repo", "api"))
    cid = new_chat(api, [{"repo": app}, {"repo": svc}])
    say(e, api, cid, "two", answer={"changes": [
        {"id": "new-1", "title": "Invoice PDFs", "line": "L.", "notes": "App only.", "repos": ["repo"]},
        {"id": "new-2", "title": "Rate limit the API", "line": "L.", "notes": "API only.", "repos": ["api"]}]})
    rows = chat_of(api, cid)["changes"]
    os.rename(svc, svc + ".away")
    lines = start(api, cid, [pick(rows[0]), pick(rows[1])])
    chat = chat_of(api, cid)
    failed = events(lines, "change_failed")
    check(len(events(lines, "change_card")) == 1 and chat["changes"][0]["state"] == "started"
          and len(failed) == 1 and failed[0]["change"] == "ch2" and failed[0]["reason"] == "bad_repo"
          and chat["changes"][1]["state"] == "offered" and chat["changes"][1]["failed"]["reason"] == "bad_repo"
          and "no longer on this machine" in chat["changes"][1]["failed"]["message"]
          and events(lines, "exit")[-1] ["code"] == 1 and events(lines, "exit")[-1]["failed"] == ["ch2"],
          "T18: the first card is made; the second row says why it did not start and is offered again")
    os.rename(svc + ".away", svc)
    lines = start(api, cid, [pick(rows[1])])
    chat = chat_of(api, cid)
    check(len(events(lines, "change_card")) == 1 and chat["changes"][1]["state"] == "started"
          and chat["changes"][1]["failed"] is None and len(chat["cards"]) == 2,
          "T18: Try again makes its card once the repository is back, and the reason goes")

    # T34: the base branch is gone: the reason stays with the change, across reads, until the next try.
    cid = new_chat(api, [{"repo": app}])
    say(e, api, cid, "one", reply="Changes to build:\n1. Tidy the footer: One.")
    row = chat_of(api, cid)["changes"][0]
    lines = start(api, cid, [pick(row)], bases={app: "gone-branch"})
    first = chat_of(api, cid)["changes"][0]
    again = ct.api_for(e).route("GET", "/api/chats/%s" % cid, {}, None)[1]["chat"]["changes"][0]
    listed = next(c for c in api.route("GET", "/api/chats", {}, None)[1]["chats"] if c["id"] == cid)["changes"][0]
    check(events(lines, "change_failed")[0]["reason"] == "no_base" and first["state"] == "offered" and first["row"]
          and first["failed"]["reason"] == "no_base" and "gone-branch" in first["failed"]["message"]
          and again["failed"] == first["failed"] and listed["failed"] == first["failed"] and not branches_of(app)[1:],
          "T34: a start from a branch that is gone keeps the prompt and says why, also when the chat is read again "
          "(%s)" % first["failed"]["message"])
    lines = start(api, cid, [pick(row)], bases={app: "main"})
    done = chat_of(api, cid)["changes"][0]
    check(events(lines, "change_card") and done["state"] == "started" and done["failed"] is None,
          "T34: the second start, from another base, makes the card, and the reason goes away")

    # Try again goes from the base the person picked: a change keeps the bases its start named until it has started,
    # so a start that names none (the row's Try again, after a reload too) uses them; `bases: {}` names none.
    e, api, (app, svc) = env_for("changes-again", repos=("repo", "api"), branches=("release-2",))
    cid = new_chat(api, [{"repo": app}, {"repo": svc}])
    say(e, api, cid, "two", answer={"changes": [
        {"id": "new-1", "title": "Export orders as CSV", "line": "L.", "notes": "Both.", "repos": ["repo", "api"]},
        {"id": "new-2", "title": "Rate limit the API", "line": "L.", "notes": "API only.", "repos": ["api"]}]})
    rows = chat_of(api, cid)["changes"]
    os.rename(app, app + ".away")
    lines = start(api, cid, [pick(rows[0])], bases={svc: "release-2"})
    os.rename(app + ".away", app)
    check(events(lines, "change_failed")[0]["reason"] == "bad_repo" and chat_of(api, cid)["changes"][0]["failed"],
          "a start with a base picked for the second repository fails for another reason")
    lines = start(ct.api_for(e), cid, [pick(rows[0])])
    made = events(lines, "card_created")[0]
    check([r["base"] for r in made["repos"] if not r.get("primary")] == ["release-2"] and made["base"] == "main"
          and "bases" not in fc_load(e, cid)["changes"][0],
          "Try again, which names no base, starts from the base the failed start named, also when the service was "
          "read anew; a started change keeps none (%s)" % [r.get("base") for r in made.get("repos") or []])
    os.rename(svc, svc + ".away")
    start(api, cid, [pick(rows[1])], bases={svc: "release-2"})
    os.rename(svc + ".away", svc)
    lines = start(api, cid, [pick(rows[1])], bases={})
    made = events(lines, "card_created")[0]
    check(made["base"] == "main", "a start whose sheet names no base starts from the default branch, whatever the "
          "failed start named (%s)" % made["base"])
    cid = new_chat(api, [{"repo": svc}])
    say(e, api, cid, "one", reply="Changes to build:\n1. Tidy the footer: One.")
    row = chat_of(api, cid)["changes"][0]
    start(api, cid, [pick(row)], bases={svc: "gone-branch"})
    kept = fc_load(e, cid)["changes"][0].get("bases")
    api.route("POST", "/api/chats/%s/changes/%s/dismiss" % (cid, row["id"]), {}, {})
    check(kept == {svc: "gone-branch"} and "bases" not in fc_load(e, cid)["changes"][0],
          "Not yet forgets the bases a failed start named")


# ---------------------------------------------------------------------------------------------------------------- safe

def together(*calls):
    """Runs the calls at the same moment, each in a thread; their results in order."""
    out, gate = [None] * len(calls), threading.Barrier(len(calls))

    def run(i, call):
        gate.wait()
        try:
            out[i] = call()
        except Exception as x:  # noqa: BLE001 - a refusal is a result here
            out[i] = x
    threads = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return out


def post_build(api, cid, body):
    try:
        code, lines = api.route("POST", "/api/chats/%s/build" % cid, {}, body)
    except flowapi.ApiError as x:
        return x.code, [{"type": "flow", "event": "refused", "error": str(x), "reason": x.reason}]
    return code, list(lines)


def safe_test():
    print("== a change never gets two cards; a message never alters a started change; planning that fails keeps the link")
    e, api, (repo,) = env_for("changes-safe")
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    other = ct.api_for(e)  # a second window: another client of the same chat

    # T24: the same change started twice at the same moment makes one card and one branch.
    got = together(lambda: post_build(api, cid, {"changes": [pick(rows[0])]}),
                   lambda: post_build(other, cid, {"changes": [pick(rows[0])]}))
    cards = [x for _, lines in got for x in events(lines, "change_card")]
    refusals = [x for _, lines in got for x in events(lines, "change_failed")]
    chat = chat_of(api, cid)
    check(len(cards) == 1 and len(refusals) == 1 and refusals[0]["reason"] in ("starting", "already_started")
          and len(chat["cards"]) == 1 and len(branches_of(repo)) == 1 and chat["changes"][0]["state"] == "started",
          "T24: two starts of one change at the same moment make one card and one branch (%s)" % refusals[0]["reason"])
    code, lines = post_build(api, cid, {"changes": [pick(rows[0])]})
    again = events(lines, "change_failed")
    check(again and again[0]["reason"] == "already_started" and again[0]["error"] == "this change has already started"
          and again[0]["card"]["task"] == cards[0]["task"] and events(lines, "exit")[-1]["code"] == 1
          and len(chat_of(api, cid)["cards"]) == 1 and len(branches_of(repo)) == 1,
          "T24: a click once the card exists makes nothing and says that the change has already started")
    # Two direct requests for the other two changes, each named in both: each change still gets one card.
    got = together(lambda: post_build(api, cid, {"changes": [pick(rows[1]), pick(rows[2])]}),
                   lambda: post_build(other, cid, {"changes": [pick(rows[2]), pick(rows[1])]}))
    cards = [x["change"] for _, lines in got for x in events(lines, "change_card")]
    chat = chat_of(api, cid)
    check(sorted(cards) == ["ch2", "ch3"] and len(chat["cards"]) == 3 and len(branches_of(repo)) == 3
          and len(os.listdir(os.path.join(os.path.dirname(repo), "repo-worktrees"))) == 3,
          "T24: two requests that each name the same two changes make one card for each (%s)" % cards)

    # The step that saves the card checks once more under the chat's lock: a start whose change got a card meanwhile
    # stops there, and leaves no second branch.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "one", reply="Changes to build:\n1. Tidy the header: One.")
    row = chat_of(api, cid)["changes"][0]
    before = set(branches_of(repo))
    api._chat_starting.acquire()
    box = {}
    held = threading.Thread(target=lambda: box.update(got=post_build(api, cid, {"changes": [pick(row)]})))
    held.start()
    rt.wait_for(lambda: chat_of(api, cid)["changes"][0]["state"] == "starting", 30)
    # Meanwhile another process made a card for the same change and noted it on the chat.
    fc.repo_update(e.work, cid, lambda c: fc.start_done(c, "ch1", "made-elsewhere", "Tidy the header"))
    api._chat_starting.release()
    held.join(120)
    lines = box["got"][1]
    lost = events(lines, "change_failed")
    chat = chat_of(api, cid)
    check(lost and lost[0]["reason"] == "already_started" and lost[0]["card"]["task"] == "made-elsewhere"
          and not events(lines, "change_card") and set(branches_of(repo)) == before
          and [c["task"] for c in chat["cards"]] == ["made-elsewhere"] and chat["changes"][0]["card"]["task"] == "made-elsewhere",
          "T19 (rule A19): the step that saves the card finds the change already has one, stops, and removes its "
          "branch")

    # T41: a message that overlaps a start never alters or removes a started change.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    api._chat_starting.acquire()
    box = {}
    going = threading.Thread(target=lambda: box.update(got=post_build(api, cid, {"changes": [
        pick(rows[0], title="Invoices, as started"), pick(rows[1])]})))
    going.start()
    rt.wait_for(lambda: [c["state"] for c in chat_of(api, cid)["changes"]][:2] == ["starting", "starting"], 30)
    open(os.path.join(e.count, "draft-build-hold"), "w").write("1")
    turn = threading.Thread(target=lambda: box.update(turn=say(e, api, cid, "Rename the first and forget the second.", answer={
        "changes": [{"id": "ch1", "title": "Renamed by the talk", "line": "L.", "notes": "N.", "repos": ["repo"]},
                    {"id": "ch3", "title": "Summary, reworded by the talk", "line": "L.", "notes": "N.", "repos": ["repo"]}],
        "dropped": ["ch2"]})))
    turn.start()
    rt.wait_for(lambda: e.n("draft-build") >= 2 and os.path.exists(e.count + "/draft-build-given.json")
                and json.load(open(e.count + "/draft-build-given.json"))["turns"][-1]["person"].startswith("Rename"), 60)
    given = json.load(open(e.count + "/draft-build-given.json"))
    api.route("POST", "/api/chats/%s/changes/ch3/dismiss" % cid, {}, {})
    api._chat_starting.release()
    going.join(120)
    os.unlink(os.path.join(e.count, "draft-build-hold"))
    turn.join(120)
    chat = chat_of(api, cid)
    check([c["state"] for c in given["changes"]] == ["starting", "starting", "offered"]
          and [(c["id"], c["state"], c["title"]) for c in chat["changes"]] == [
              ("ch1", "started", "Invoices, as started"), ("ch2", "started", "Export orders as CSV"),
              ("ch3", "aside", "Weekly summary email")]
          and all(c["card"] for c in chat["changes"][:2]) and len(chat["cards"]) == 2,
          "T41: both started rows end linked to their cards with the titles they were started with, and the third "
          "stays set aside (%s)" % [(c["state"], c["title"]) for c in chat["changes"]])

    # T30, T17: the link is there while planning has not answered, and after the chat is read again.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    open(os.path.join(e.count, "plan-turn-hold"), "w").write("1")
    box = {}
    going = threading.Thread(target=lambda: box.update(got=post_build(api, cid, {"changes": [
        pick(rows[0], title="Invoices, edited in the sheet"), pick(rows[1])]})))
    going.start()
    linked = rt.wait_for(lambda: [c["state"] for c in chat_of(api, cid)["changes"]][:2] == ["started", "started"], 60)
    chat = ct.api_for(e).route("GET", "/api/chats/%s" % cid, {}, None)[1]["chat"]
    planning = going.is_alive()
    plans = [json.load(open(os.path.join(e.work, c["card"]["task"], "state.json"))) for c in chat["changes"][:2]]
    unplanned = all(not os.path.exists(os.path.join(e.work, c["card"]["task"], "plan.md")) for c in chat["changes"][:2])
    os.unlink(os.path.join(e.count, "plan-turn-hold"))
    going.join(120)
    check(linked and planning and chat["changes"][0]["card"]["title"] == "Invoices, edited in the sheet" and unplanned
          and all(p["from_chat"]["chat"] == cid for p in plans) and [x["title"] for x in chat["cards"]][0]
          == "Invoices, edited in the sheet",
          "T30, T17: each row links to its card, titled as edited, while planning has not answered, and still does "
          "when the chat is read again")
    kinds = [(x.get("event"), x.get("change")) for x in box["got"][1] if x.get("type") == "flow"]
    check(kinds.index(("change_card", "ch1")) < kinds.index(("turn_end", "ch1"))
          and kinds.index(("change_card", "ch2")) < kinds.index(("turn_end", "ch1")),
          "planning runs side by side: the second card exists before the first one's planning answers")

    # T31: planning fails, or is stopped, after the card is made: the chat keeps its link.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    open(os.path.join(e.count, "plan-turn-fail"), "w").write("1")
    code, lines = post_build(api, cid, {"changes": [pick(rows[0])]})
    os.unlink(os.path.join(e.count, "plan-turn-fail"))
    chat = chat_of(api, cid)
    check(events(lines, "change_card") and events(lines, "card_ready") and not events(lines, "change_failed")
          and chat["changes"][0]["state"] == "started" and chat["changes"][0]["card"]["task"] == events(lines, "change_card")[0]["task"]
          and chat["proposal"] == {"title": rows[1]["title"], "notes": rows[1]["notes"]},
          "T31: when the card's first planning turn fails, the chat still links the card, and it is not offered again")
    open(os.path.join(e.count, "plan-turn-hold"), "w").write("1")
    box = {}
    going = threading.Thread(target=lambda: box.update(got=post_build(api, cid, {"changes": [pick(rows[1])]})))
    going.start()
    rt.wait_for(lambda: chat_of(api, cid)["changes"][1]["state"] == "started", 60)
    task = chat_of(api, cid)["changes"][1]["card"]["task"]
    stopped = refused(api, "POST", "/api/tasks/%s/sessions/plan/stop" % task, {})
    os.unlink(os.path.join(e.count, "plan-turn-hold"))
    going.join(120)
    chat = chat_of(api, cid)
    check(chat["changes"][1]["state"] == "started" and chat["changes"][1]["card"]["task"] == task
          and not events(box["got"][1], "change_failed"),
          "T31: when the person stops the planning turn, the chat still links the card (stop answered %s)" % stopped[0])

    # T36: the chat is deleted while its cards are being made: both are made, each from the whole conversation.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    api._chat_starting.acquire()
    box = {}
    going = threading.Thread(target=lambda: box.update(got=post_build(api, cid, {"changes": [pick(rows[0]), pick(rows[1])]})))
    going.start()
    rt.wait_for(lambda: len(os.listdir(os.path.join(e.work, ".chats", ".starts"))) == 4, 30)
    code, gone = api.route("DELETE", "/api/chats/%s" % cid, {}, None)
    api._chat_starting.release()
    going.join(120)
    lines = box["got"][1]
    cards = events(lines, "change_card")
    kept = [os.path.join(e.work, c["task"], "from-chat.md") for c in cards]
    check(code == 200 and len(cards) == 2 and all("What should we build?" in open(k).read() for k in kept)
          and not events(lines, "change_failed") and events(lines, "exit")[-1]["code"] == 0
          and not os.path.isdir(os.path.join(e.work, ".chats", cid)) and not os.listdir(os.path.join(e.work, ".chats", ".starts"))
          and len([p for p in ct.prompts(e, "plan") if "Invoice PDFs" in p["prompt"]]) >= 2,
          "T36: deleting the chat while two cards are being made loses nothing: both are made and planned from the "
          "whole conversation, and the chat does not come back")

    # A start that cannot keep its copy of the conversation frees its change: it never stays starting.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    starts = os.path.join(e.work, ".chats", ".starts")
    os.rmdir(starts)
    open(starts, "w").write("in the way\n")
    code, lines = post_build(api, cid, {"changes": [pick(rows[0])]})
    c = chat_of(api, cid)["changes"][0]
    os.unlink(starts)
    again = start(api, cid, [pick(rows[0])])
    check(code == 200 and events(lines, "change_failed") and c["state"] == "offered" and c["failed"]
          and "conversation" in c["failed"]["message"] and len(events(again, "change_card")) == 1
          and chat_of(api, cid)["changes"][0]["failed"] is None,
          "T16: a start that cannot write its copy of the conversation says why on its row and can be tried again; "
          "the change does not stay starting")


# --------------------------------------------------------------------------------------------------------------- draft

def brief(api, cid):
    return api.route("POST", "/api/chats/%s/brief" % cid, {}, {"changes": True})[1]


def draft_test():
    print("== Build this at the top: what it offers, and the one draft a chat keeps")
    e, api, (repo,) = env_for("changes-draft")

    # T13, T10: the ready changes; with none ready the waiting ones.
    cid = three_rows(e, api)
    passes = e.n("draft-build")
    offer = brief(api, cid)
    check([c["id"] for c in offer["changes"]] == ["ch1", "ch2"] and not offer["all_started"] and e.n("draft-build") == passes
          and offer["title"] == "Invoice PDFs" and api.route("POST", "/api/chats/%s/brief" % cid, {}, {})[1]
          == {"title": "Invoice PDFs", "notes": offer["changes"][0]["notes"]},
          "T13: Build this at the top of a chat with two ready rows and one waiting offers the two ready ones, with "
          "no pass; an older app gets the first")
    for chid in ("ch1", "ch2"):
        api.route("POST", "/api/chats/%s/changes/%s/dismiss" % (cid, chid), {}, {})
    offer = brief(api, cid)
    check([c["id"] for c in offer["changes"]] == ["ch3"] and offer["changes"][0]["waits"],
          "T13: with every remaining row waiting, it offers the waiting ones")
    # T37: with nothing offered, the ones set aside.
    api.route("POST", "/api/chats/%s/changes/ch3/dismiss" % cid, {}, {})
    offer = brief(api, cid)
    check([c["id"] for c in offer["changes"]] == ["ch1", "ch2", "ch3"] and all(c["state"] == "aside" for c in offer["changes"])
          and e.n("draft-build") == passes,
          "T37: in a chat whose changes were all set aside, the sheet holds the ones set aside")
    lines = start(api, cid, [pick(c) for c in offer["changes"]])
    check(len(events(lines, "change_card")) == 3, "a change set aside starts from the sheet")

    # T37: every change has started: the button says so, links to the cards, and makes nothing.
    script(e, {"draft": None})
    offer = brief(api, cid)
    again = brief(api, cid)
    script(e, None)
    given = json.load(open(e.count + "/draft-build-given.json"))
    code, why = refused(api, "POST", "/api/chats/%s/brief" % cid, {})
    check(offer["changes"] == [] and offer["all_started"] and [c["title"] for c in offer["cards"]] == [
              "Invoice PDFs", "Export orders as CSV", "Weekly summary email"] and offer["title"] == ""
          and given["mode"] == "brief" and all(c["state"] == "started" for c in given["changes"])
          and again == offer and e.n("draft-build") == passes + 1 and len(chat_of(api, cid)["cards"]) == 3
          and code == 409 and "already started" in why,
          "T37: when everything settled has started, Build this says so with the cards, makes nothing, and asks the "
          "pass once")
    # Then something new is talked about without agreeing to it: the button drafts only the new change.
    say(e, api, cid, "Maybe we should also email refunds, not sure yet.")
    script(e, {"draft": {"title": "Refund emails", "line": "A refund sends an email.", "notes": "Open: wording.",
                         "repos": ["repo"]}})
    offer = brief(api, cid)
    script(e, None)
    chat = chat_of(api, cid)
    check([c["title"] for c in offer["changes"]] == ["Refund emails"] and offer["changes"][0]["draft"]
          and offer["changes"][0]["id"] == "ch4" and not offer["changes"][0]["row"]
          and chat["proposal"] is None and [c["row"] for c in chat["changes"]][-1] is False,
          "T37: after a newer turn, Build this drafts only the new change; the draft is no row and no proposal")

    # T13: a chat with nothing proposed drafts from the conversation first, as today.
    cid = new_chat(api, [{"repo": repo}])
    code, why = refused(api, "POST", "/api/chats/%s/brief" % cid, {"changes": True})
    say(e, api, cid, "How is average computed?")
    passes = e.n("draft-build")
    offer = brief(api, cid)
    again = brief(api, cid)
    check(code == 409 and "nothing has been said" in why and len(offer["changes"]) == 1 and offer["changes"][0]["draft"]
          and offer["changes"][0]["title"] == "Average of an empty list is 0" and again == offer
          and e.n("draft-build") == passes + 1 and chat_of(api, cid)["changes"][0]["id"] == offer["changes"][0]["id"],
          "T13, T44: with nothing proposed, Build this drafts from the conversation; pressed again with no newer "
          "turn, it shows the same draft with no pass")

    # T44: a closed draft follows the conversation: corrected, it comes back under the same id.
    draft_id = offer["changes"][0]["id"]
    say(e, api, cid, "Actually return null, not 0. Still thinking.")
    chat = chat_of(api, cid)
    offer = brief(api, cid)
    check(chat["changes"][0]["draft"] and not chat["changes"][0]["row"] and chat["proposal"] is None
          and len(offer["changes"]) == 1 and offer["changes"][0]["id"] == draft_id
          and "Actually return null" in offer["changes"][0]["notes"] and len(chat_of(api, cid)["changes"]) == 1,
          "T44: after a message that corrects the draft without agreeing, the sheet shows the corrected draft, under "
          "the same id, and no row appeared")
    stale = pick(chat["changes"][0])  # the sheet a second window still has open, with the older words
    lines = start(api, cid, [pick(offer["changes"][0])])
    code, late = post_build(ct.api_for(e), cid, {"changes": [stale]})
    chat = chat_of(api, cid)
    check(len(events(lines, "change_card")) == 1 and events(late, "change_failed")[0]["reason"] == "already_started"
          and len(chat["cards"]) == 1 and chat["changes"][0]["state"] == "started" and not chat["changes"][0]["draft"]
          and len(branches_of(repo)) == 4,
          "T44: the chat ends with one card, and the second window is told that the change has already started")

    # T44, the other chat: a message that settles the draft turns it into the row, under the same id.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "How is average computed?")
    draft_id = brief(api, cid)["changes"][0]["id"]
    say(e, api, cid, "Yes, do that", answer={"changes": [
        {"id": draft_id, "title": "Average of an empty list is 0", "line": "An empty list averages to 0.",
         "notes": "Settled.", "repos": ["repo"]}]})
    chat = chat_of(api, cid)
    given = json.load(open(e.count + "/draft-build-given.json"))
    check(given["changes"][0]["state"] == "draft" and [(c["id"], c["draft"], c["row"], c["state"]) for c in chat["changes"]]
          == [(draft_id, False, True, "offered")] and chat["proposal"]["title"] == "Average of an empty list is 0",
          "T44: a message that settles the draft shows it as one Ready to build prompt, under the same id")

    # T38: two windows get one draft, and one card.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "How is average computed?")
    passes = e.n("draft-build")
    other = ct.api_for(e)
    open(os.path.join(e.count, "draft-build-hold"), "w").write("1")
    box = {}
    first = threading.Thread(target=lambda: box.update(a=brief(api, cid)))
    second = threading.Thread(target=lambda: box.update(b=brief(other, cid)))
    first.start()
    rt.wait_for(lambda: chat_of(api, cid)["drafting"], 30)
    drafting = chat_of(api, cid)["drafting"]
    second.start()
    time.sleep(1.5)
    waiting = second.is_alive()
    os.unlink(os.path.join(e.count, "draft-build-hold"))
    first.join(120), second.join(120)
    check(drafting and waiting and box["a"] == box["b"] and len(box["a"]["changes"]) == 1 and e.n("draft-build") == passes + 1
          and not chat_of(api, cid)["drafting"],
          "T38: two presses at the same moment get the same draft from one pass; the second waits for the first")
    one = pick(box["a"]["changes"][0])
    got = together(lambda: post_build(api, cid, {"changes": [one]}), lambda: post_build(other, cid, {"changes": [one]}))
    cards = [x for _, lines in got for x in events(lines, "change_card")]
    refusals = [x for _, lines in got for x in events(lines, "change_failed")]
    check(len(cards) == 1 and len(refusals) == 1 and len(chat_of(api, cid)["cards"]) == 1,
          "T38, T24: Start building in both windows makes one card; the other is told it has already started or is "
          "starting (%s)" % (refusals[0]["reason"] if refusals else None))
    # A draft pass that died no longer holds the chat.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "How is average computed?")
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()
    fc.repo_update(e.work, cid, lambda c: c.update(drafting={"pid": dead.pid, "token": "x", "at": "x"}))
    check(len(brief(api, cid)["changes"]) == 1 and not chat_of(api, cid)["drafting"],
          "a draft whose process is gone no longer holds the chat: the next press drafts")

    # T44: the talk settles the draft and the pass writes it as a new change: still one change, under the draft's id,
    # so the sheet a second window has open on the draft starts the same change.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "How is average computed?")
    open_sheet = pick(brief(api, cid)["changes"][0])
    say(e, api, cid, "Yes, do that", answer={"changes": [
        {"id": "new-1", "title": "The average of an empty list is 0", "line": "An empty list averages to 0.",
         "notes": "Settled.", "repos": ["repo"]}]})
    chat = chat_of(api, cid)
    row = pick(chat["changes"][0])
    got = together(lambda: post_build(api, cid, {"changes": [row]}), lambda: post_build(other, cid, {"changes": [open_sheet]}))
    cards = [x for _, lines in got for x in events(lines, "change_card")]
    check([(c["id"], c["draft"], c["row"]) for c in chat["changes"]] == [(open_sheet["id"], False, True)]
          and len(cards) == 1 and len(chat_of(api, cid)["cards"]) == 1,
          "T44: a draft the talk settled is one row under the draft's id however the pass names it, and starting it "
          "from the row and from the sheet left open on the draft makes one card")

    # T37: a draft that only says a started change again is nothing new: Build this says everything has started.
    say(e, api, cid, "Thanks.", answer={"changes": [], "dropped": []})
    script(e, {"draft": {"title": "Average of an empty list is 0", "line": "An empty list averages to 0.",
                         "notes": "The same change, said again.", "repos": ["repo"]}})
    offer = brief(api, cid)
    script(e, None)
    check(offer["changes"] == [] and offer["all_started"] and len(offer["cards"]) == 1
          and len(chat_of(api, cid)["changes"]) == 1,
          "T37, T39: a draft that says a started change again in the same words is not offered: Build this says that "
          "everything settled has started")

    # A change that comes on offer while Build this writes its draft is what the button offers: no draft beside it.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "How is average computed?")
    open(os.path.join(e.count, "draft-build-hold"), "w").write("1")
    box = {}
    pressing = threading.Thread(target=lambda: box.update(a=brief(api, cid)))
    pressing.start()
    rt.wait_for(lambda: chat_of(api, cid)["drafting"], 30)
    fc.repo_update(e.work, cid, lambda c: fc.merge(c, {}, {"changes": [
        {"id": "new-1", "title": "Average of an empty list is 0", "line": "L.", "notes": "Settled meanwhile.",
         "repos": ["repo"]}]}, 2, lambda new, started: False, 120))
    os.unlink(os.path.join(e.count, "draft-build-hold"))
    pressing.join(120)
    chat = chat_of(api, cid)
    check([(c["id"], c["draft"], c["row"]) for c in chat["changes"]] == [("ch1", False, True)]
          and [c["id"] for c in box["a"]["changes"]] == ["ch1"] and not chat["drafting"],
          "T38: a change that came on offer while the draft was being written is what Build this shows, and the "
          "chat keeps no draft beside it")


# ------------------------------------------------------------------------------------------------------------- restart

SERVICE = r'''
import json, os, sys, time
sys.dont_write_bytecode = True
lib, flow, work, hold, path, body = sys.argv[1:7]
sys.path.insert(0, lib)
import flowapi
env = {k: v for k, v in os.environ.items() if k.startswith(("FLOW_", "FAKE_")) or k == "PATH"}
api = flowapi.Api([sys.executable, flow], work, "t", "test", env=env)
if hold == "1":
    api._chat_starting.acquire()
code, lines = api.route("POST", path, {}, json.loads(body))
for line in lines:
    line.pop("snapshot", None)
    print(json.dumps(line), flush=True)
time.sleep(600)
'''


def service(e, path, body, hold=False):
    """The service's routes in a process of its own, asked one thing: Flow's service, to end by its pid."""
    script_path = os.path.join(rt.TMP, "service_standin.py")
    open(script_path, "w").write(SERVICE)
    return subprocess.Popen([sys.executable, script_path, os.path.join(rt.ROOT, "lib"), rt.FLOW, e.work,
                             "1" if hold else "0", path, json.dumps(body)], env=e.env, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, cwd=e.repo)


def restart_test():
    print("== Flow restarts: the chat keeps its link to a card that was made, and a start that made none can be tried again")
    e, api, (repo,) = env_for("changes-restart")

    # T33: the service ends before the card is made.
    cid = three_rows(e, api)
    rows = chat_of(api, cid)["changes"]
    proc = service(e, "/api/chats/%s/build" % cid, {"changes": [pick(rows[0])]}, hold=True)
    marked = rt.wait_for(lambda: chat_of(api, cid)["changes"][0]["state"] == "starting", 60)
    code, lines = post_build(api, cid, {"changes": [pick(rows[0])]})
    held = events(lines, "change_failed")
    proc.kill()
    proc.wait()
    chat = ct.api_for(e).route("GET", "/api/chats/%s" % cid, {}, None)[1]["chat"]
    c = chat["changes"][0]
    check(marked and held and held[0]["reason"] == "starting" and c["state"] == "offered" and c["row"]
          and c["failed"] == {"message": "Flow stopped before it made the card.", "reason": "stopped"}
          and not chat["cards"] and not branches_of(repo),
          "T33: while a start holds the change a second one is refused; once Flow's service is gone, the prompt is "
          "back and says that Flow stopped before it made the card")
    lines = start(api, cid, [pick(rows[0])])
    chat = chat_of(api, cid)
    check(len(events(lines, "change_card")) == 1 and len(chat["cards"]) == 1 and len(branches_of(repo)) == 1
          and chat["changes"][0]["failed"] is None,
          "T33: Try again makes exactly one card")

    # T32: the service ends once the cards exist, before planning answers; two changes started together.
    open(os.path.join(e.count, "plan-turn-hold"), "w").write("1")
    proc = service(e, "/api/chats/%s/build" % cid, {"changes": [pick(rows[1]), pick(rows[2])]})
    made = rt.wait_for(lambda: [c["state"] for c in chat_of(api, cid)["changes"]] == ["started"] * 3, 90)
    proc.kill()
    proc.wait()
    chat = ct.api_for(e).route("GET", "/api/chats/%s" % cid, {}, None)[1]["chat"]
    code, lines = post_build(api, cid, {"changes": [pick(rows[1]), pick(rows[2])]})
    again = events(lines, "change_failed")
    check(made and [c["state"] for c in chat["changes"]] == ["started"] * 3 and len(chat["cards"]) == 3
          and all(os.path.isfile(os.path.join(e.work, c["task"], "state.json")) for c in chat["cards"])
          and [x["reason"] for x in again] == ["already_started"] * 2 and len(chat_of(api, cid)["cards"]) == 3
          and len(branches_of(repo)) == 3,
          "T32: after a restart during planning the chat links to every card that was made, a new start of the same "
          "change is refused, and no second card appears")
    os.unlink(os.path.join(e.count, "plan-turn-hold"))
    rt.wait_for(lambda: all(os.path.exists(os.path.join(e.work, c["task"], "plan.md")) for c in chat["cards"][1:]), 60)

    # Flow stops between saving the card and noting it on the chat: the chat finds the card by what the card keeps.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "one", reply="Changes to build:\n1. Tidy the sidebar: One.")
    row = chat_of(api, cid)["changes"][0]
    lines = start(api, cid, [pick(row)])
    task = events(lines, "change_card")[0]["task"]
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()

    def forget(c):
        c["cards"] = []
        fc.change_get(c, "ch1").update(state="starting", mark={"pid": dead.pid, "token": "t", "at": "x"})
        fc.change_get(c, "ch1").pop("card")
    fc.repo_update(e.work, cid, forget)
    chat = chat_of(api, cid)
    check(chat["changes"][0]["state"] == "started" and chat["changes"][0]["card"]["task"] == task
          and chat["cards"] == [{"task": task, "title": "Tidy the sidebar", "change": "ch1"}],
          "a card saved just before Flow stopped is found again by the chat and change it keeps, and linked")

    # T32: the service ends once the branch is made, while the command that saves the card still runs. That command
    # goes on without the service, so the chat ends linked to one card, and a new start of the change is refused.
    cid = new_chat(api, [{"repo": repo}])
    say(e, api, cid, "one", reply="Changes to build:\n1. Sort the sidebar: One.")
    row = chat_of(api, cid)["changes"][0]
    had = len(branches_of(repo))
    path = os.path.join(e.work, ".chats", cid, "chat.json")
    proc = service(e, "/api/chats/%s/build" % cid, {"changes": [pick(row)]})
    until = time.time() + 60
    while time.time() < until and '"starting"' not in open(path).read():
        time.sleep(0.005)
    with fc.repo_locked(e.work, cid):
        # The chat's lock is held here, so the card cannot be saved yet: the service ends in that moment.
        made = rt.wait_for(lambda: len(branches_of(repo)) == had + 1, 60)
        time.sleep(2)
        unsaved = json.load(open(path))["changes"][0]["state"] == "starting"
        proc.kill()
        proc.wait()
    seen = set()

    def linked():
        c = ct.api_for(e).route("GET", "/api/chats/%s" % cid, {}, None)[1]["chat"]["changes"][0]
        seen.add((c["state"], (c["failed"] or {}).get("reason")))
        return c["state"] == "started"
    done = rt.wait_for(linked, 90)
    code, lines = post_build(api, cid, {"changes": [pick(row)]})
    chat = chat_of(api, cid)
    check(made and done and seen <= {("offered", "stopped"), ("started", None)}
          and [x["reason"] for x in events(lines, "change_failed")] == ["already_started"]
          and len(chat["cards"]) == 1 and len(branches_of(repo)) == had + 1
          and os.path.isfile(os.path.join(e.work, chat["cards"][0]["task"], "state.json")),
          "T32: when the service ends while the card is being saved, the start goes on by itself: the chat links the "
          "one card, and a new start is refused (%s; the card was unsaved when the service ended: %s)" % (sorted(seen), unsaved))


def main():
    which = sys.argv[1:] or ["unit", "rows", "start", "repos", "safe", "draft", "restart"]
    try:
        if "unit" in which:
            unit_test()
        if set(which) - {"unit"}:
            rt.setup_home()
        if "rows" in which:
            rows_test()
        if "start" in which:
            start_test()
        if "repos" in which:
            repos_test()
        if "safe" in which:
            safe_test()
        if "draft" in which:
            draft_test()
        if "restart" in which:
            restart_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
