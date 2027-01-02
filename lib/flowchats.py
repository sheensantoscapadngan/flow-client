"""Chats: conversations a person has with Flow on a card, and about repositories before there is a card
(app/docs/design.md section 38).

A card's own conversations are its plan's and its discussion's (the app shows the plan's as the chat Plan, a review's
discussion as the review's own chat, and a change's discussion as Flow's own work, What Flow did; app/docs/design.md
section 37). A person opens chats on the card, each its own agent session with its own history: they are kept in the
task folder's chats.json (one file, so the service's status stamp sees every change), their transcripts in
conversations/chat-<session>.jsonl beside the main chat's. Ids are c1, c2, ... per card. Every chat the app shows
closes and reopens alike, the card's own conversations too: of those, chats.json keeps only whether each is closed
(CARD_CONVERSATIONS).

A repository chat has no card: it lives in the work folder's .chats/<id>/ (chat.json, conversations/, logs/,
attachments/, and read/ for the worktrees it reads chosen branches from), never in the private folder. Ids are
rc-<8 hex digits>. chat.json also keeps the changes the chat settled to build, each of which becomes its own card
(below, "the changes a repository chat settled"; app/docs/design.md section 38, "Several changes"). .chats/.starts/
holds each start's own copy of the conversation until its card has it.

Each chat has a folder of its own for the files its agent makes for the person to look at (a page, a demo, an image, a
chart), outside every repository: a card's chats in the task folder's chat-files/<id>/ (the main chat's is
chat-files/main/), a repository chat's in its own folder's files/. The app shows them beside the chat (design.md
section 37); flow home serves them from that folder only (chat_file).

This module reads and writes those files and nothing else: bin/flow runs the turns (`flow chat`, `flow repo-chat`)
and lib/flowapi.py serves them. Every read tolerates a missing or corrupt file, and listing never starts an agent.
"""
import contextlib
import fcntl
import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path

import flowres

CARD_FILE = "chats.json"
CARD_LOCK = ".chats.lock"
REPO_DIR = ".chats"
REPO_FILE = "chat.json"
CONVERSATIONS = "conversations"
# The lock a turn of a card chat holds (one per chat), and a repository chat's (in its folder). A card chat that may
# edit also holds the discussion's lock, so only one turn that can edit runs on a card.
CARD_TURN_LOCK = ".lock-chat-%s"
REPO_TURN_LOCK = ".lock-chat"
# Each chat's own folder for the files its agent makes: <task>/chat-files/<id>/ (the main chat's id is "main"), and a
# repository chat's .chats/<id>/files/.
CARD_FILES = "chat-files"
REPO_FILES = "files"
# A repository chat's own detached worktrees, one per repository it reads at a chosen branch or a pull request:
# .chats/<id>/read/<key>/.
REPO_READ = "read"
# How far getting a repository chat's code ready is (bin/flow repo_chat_ready), for a turn that waits for it.
REPO_READY = "ready.json"
MAIN = "main"
TITLE_MAX = 60
CARD_ID = re.compile(r"^c[1-9][0-9]{0,5}$")
# The card's own conversations the app shows as chats, by the id the app gives each, with their sessions: on a change
# the plan's (Plan, while the plan is open), on a review the review's own chat (its discussion). Each closes and
# reopens as any chat does, and a turn in it reopens it (talked); it is set aside, never deleted, its session and
# transcript staying its stage's. chats.json keeps {id: {closed, closed_at}} of them under "conversations".
CARD_CONVERSATIONS = {"build": {"plan": "plan"}, "review": {"review": "discuss"}}
REPO_ID = re.compile(r"^rc-[0-9a-f]{8}$")
# A repository chat spans one repository, or up to three (a card across repositories).
REPO_MAX = 3
# The newest turns the pass that drafts changes reads, and how much of each of Flow's older replies: the newest WHOLE
# replies are read whole, so a list at the end of a long answer is never cut off.
TURNS = 16
REPLY = 2000
WHOLE = 4
# A change a chat settled on (section 38, "Several changes"): ids are ch1, ch2, ... per chat, never reused.
CHANGE_ID = re.compile(r"^ch[1-9][0-9]{0,5}$")
# The most changes a chat offers at a time: its rows that have not started.
CHANGE_MAX = 12
OFFERED, ASIDE, STARTING, STARTED = "offered", "aside", "starting", "started"
LINE_MAX = 200
WAITS_MAX = 80
# Where each start keeps its own copy of the conversation until its card has it, outside every chat's folder (so
# deleting the chat meanwhile loses nothing): .chats/.starts/.
STARTS = ".starts"


class ChatError(Exception):
    def __init__(self, message, code=400, reason=None):
        super().__init__(message)
        self.code, self.reason = code, reason


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def title_from(text):
    """A chat's title from its first message: the first line with words, cut to about TITLE_MAX characters. A message
    that is only text highlighted in another app ("From Notes:", then "> " lines, as app/src/shared/overlay.ts
    withQuotes writes it) is titled by that text."""
    lines = [" ".join(l.split()) for l in str(text or "").splitlines()]
    lines = [l for l in lines if l.strip("> ")]
    if len(lines) > 1 and re.match(r"(From .+|Highlighted text):$", lines[0]) and lines[1].startswith(">"):
        lines = lines[1:]
    line = lines[0].lstrip("> ") if lines else ""
    if len(line) <= TITLE_MAX:
        return line
    cut = line[:TITLE_MAX + 1].rsplit(" ", 1)[0] if " " in line[:TITLE_MAX + 1] else line[:TITLE_MAX]
    return cut.rstrip(" ,.;:-") + "…"


def clean_title(title):
    title = " ".join(str(title or "").split()) if isinstance(title, str) else ""
    if not title or len(title) > 200:
        raise ChatError("a chat's title is 1 to 200 characters")
    return title


def lock_pid(folder, name):
    """The pid of the live entry in `folder` going by the named lock's name (CARD_TURN_LOCK, REPO_TURN_LOCK: the
    chat's conversation, lib/flowres.py named), while it runs; else None."""
    holder = flowres.named(folder, flowres.lock_name(name))
    return int(holder["pid"]) if holder else None


def read_json(path, default=None):
    try:
        data = json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return default
    return data


def write_json(path, data):
    path = Path(path)
    tmp = path.with_name("%s.%d.tmp" % (path.name, os.getpid()))
    tmp.write_text(json.dumps(data, indent=1) + "\n")
    os.replace(str(tmp), str(path))


@contextlib.contextmanager
def locked(folder, name):
    """An exclusive lock on `folder`/`name`, opened without truncating, so taking it changes no file's time."""
    fd = os.open(str(Path(folder) / name), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)


def transcript_path(folder, session_id):
    return Path(folder) / CONVERSATIONS / ("chat-%s.jsonl" % session_id)


def lines(folder, session_id):
    """Every line kept in a chat's transcript, as GET /sessions/<kind> returns them."""
    out = []
    if not session_id:
        return out
    try:
        with open(str(transcript_path(folder, session_id))) as f:
            for raw in f:
                try:
                    line = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(line, dict):
                    out.append(line)
    except OSError:
        pass
    return out


def turns(folder, session_id, limit=None, reply=REPLY, whole=0):
    """[{turn, person, flow}] of a chat, oldest first: a turn starts at flow's turn_start (the person's words), and
    the reply is the text of the agent's messages after it. Replies longer than `reply` are cut, but for the newest
    `whole` turns, which are given in full."""
    out = []
    for line in lines(folder, session_id):
        if line.get("type") == "flow" and line.get("event") == "turn_start":
            out.append({"turn": len(out) + 1, "person": str(line.get("text") or "").strip(), "flow": ""})
        elif line.get("type") == "assistant" and out:
            content = (line.get("message") or {}).get("content") or []
            text = "".join(b.get("text") or "" for b in content if isinstance(b, dict) and b.get("type") == "text")
            if text.strip():
                out[-1]["flow"] = (out[-1]["flow"] + "\n\n" + text.strip()).strip()
    if reply:
        for t in out[:max(0, len(out) - whole)]:
            if len(t["flow"]) > reply:
                t["flow"] = t["flow"][:reply] + "..."
    return out[-limit:] if limit else out


def transcript_markdown(title, folder, session_id):
    """The whole conversation as plain text, each turn in full: what a card's planning reads when it starts from a
    chat."""
    parts = ["# Chat: %s" % title, ""]
    for t in turns(folder, session_id, reply=None):
        parts += ["## Turn %d" % t["turn"], "", "**The person:**", "", t["person"] or "(attachments only)", "",
                  "**Flow:**", "", t["flow"] or "(no reply)", ""]
    return "\n".join(parts)


# ------------------------------------------------------------------------------------------------- a chat's files

def card_files(task_dir, cid):
    """The folder of a card chat's files: `cid` is one of its chats (c1, c2, ...) or MAIN, its main chat."""
    if not isinstance(cid, str) or not (cid == MAIN or CARD_ID.match(cid)):
        raise ChatError("no chat %s on this card" % cid, 404, "no_chat")
    return Path(task_dir) / CARD_FILES / cid


def repo_files(work, cid):
    return repo_folder(work, cid) / REPO_FILES


def chat_file(folder, rel):
    """The file `rel` names inside a chat's `folder`, or None: a relative path that climbs nowhere, to a regular file
    whose real path (any link followed) is still inside the folder's real path."""
    if not isinstance(rel, str) or not rel or "\0" in rel or "\\" in rel or rel.startswith("/"):
        return None
    if any(part in ("", ".", "..") for part in rel.split("/")):
        return None
    try:
        root = Path(folder).resolve(strict=True)
        target = (root / rel).resolve(strict=True)
    except (OSError, RuntimeError):
        return None
    if root not in target.parents or not target.is_file():
        return None
    return target


def files_line(folder):
    """What a chat's agent is told about its folder: what goes there, how the person sees it, and what a page in it
    can reach (the app's content security policy, app/src/main/chat-files.ts)."""
    return ("Files for the user to look at: this chat has its own folder, %(f)s, outside every repository. Put the "
            "pages, demos, diagrams, images, charts, PDFs and write-ups you make for the user there, not in the "
            "repository, unless they ask for a file in the repository. Name each file you made by its full path in "
            "your reply (for example %(f)s/demo.html): the app shows it under your reply, and the user opens it in "
            "one click, beside the chat. An image shown with Markdown (![chart](%(f)s/chart.png)) appears in the "
            "reply. A page there can load scripts, styles and fonts from cdn.jsdelivr.net, unpkg.com, "
            "cdnjs.cloudflare.com, esm.sh and Google Fonts, and everything in this folder by a relative path; it "
            "cannot reach any other address, so put the data and images it needs in the folder." % {"f": folder})


# ------------------------------------------------------------------------------------------------- card chats

def card_data(task_dir):
    """chats.json as kept: {} when it is missing or cannot be read."""
    data = read_json(Path(task_dir) / CARD_FILE, {})
    return data if isinstance(data, dict) else {}


def card_load(task_dir, data=None):
    """The card's chats as kept, oldest first; [] when there are none or the file cannot be read."""
    chats = (card_data(task_dir) if data is None else data).get("chats")
    return [c for c in chats if isinstance(c, dict) and CARD_ID.match(str(c.get("id") or ""))] \
        if isinstance(chats, list) else []


def card_running(task_dir, cid):
    return lock_pid(Path(task_dir), CARD_TURN_LOCK % cid) is not None


def card_public(task_dir, c):
    # `edits`: a turn of it could edit the code, so its Done discussing has edits to check (the app shows it then).
    return {"id": c["id"], "title": c.get("title") or "New chat", "created": c.get("created"),
            "updated": c.get("updated"), "turns": int(c.get("turns") or 0), "closed": bool(c.get("closed")),
            "running": card_running(task_dir, c["id"]), "edits": bool(c.get("edits"))}


def card_list(task_dir, data=None):
    """The person's chats on the card, open and closed, oldest first (`flow chat --list`)."""
    return [card_public(task_dir, c) for c in card_load(task_dir, data)]


def card_shown(task_dir, kind):
    """Every chat the app shows on a card of `kind`, open and closed (GET /api/tasks/<task>/chats, `flow status
    --json`'s `chats`): the person's, then the card's own conversations, each {id, session, closed}."""
    data = card_data(task_dir)
    return card_list(task_dir, data) + [conversation_public(data, cid, session)
                                        for cid, session in conversations(kind).items()]


def conversations(kind):
    """{id: session} of the card's own conversations the app shows as chats on a card of `kind` (none: a change)."""
    return CARD_CONVERSATIONS.get(kind or "build", {})


def conversation_public(data, cid, session):
    # Only whether it is closed: its title, turns and work are its conversation's, which the app reads there.
    kept = data.get("conversations") if isinstance(data.get("conversations"), dict) else {}
    return {"id": cid, "session": session, "closed": bool((kept.get(cid) or {}).get("closed"))}


def conversation_set(task_dir, kind, cid, closed):
    """Closes (or reopens) one of the card's own conversations shown as a chat, as a chat of the person's closes: set
    aside, nothing of it deleted. Returns it as listed."""
    session = conversations(kind).get(cid) if isinstance(cid, str) else None
    if not session:
        raise ChatError("no chat %s on this card" % cid, 404, "no_chat")
    task_dir = Path(task_dir)
    with locked(task_dir, CARD_LOCK):
        data = card_data(task_dir)
        kept = dict(data.get("conversations")) if isinstance(data.get("conversations"), dict) else {}
        kept[cid] = {"closed": bool(closed), "closed_at": now() if closed else None}
        data["conversations"] = kept
        write_json(task_dir / CARD_FILE, data)
    return conversation_public(data, cid, session)


def talked(task_dir, kind, session):
    """A turn the person sends to the card's own conversation `session` (plan, discuss): one the app shows as a chat
    and that was closed is open again, as sending to a closed chat of theirs reopens it (bin/flow chat_turn). Writes
    nothing otherwise."""
    data = card_data(task_dir)
    for cid, own in conversations(kind).items():
        if own == session and conversation_public(data, cid, own)["closed"]:
            conversation_set(task_dir, kind, cid, False)


def card_get(task_dir, cid):
    found = next((c for c in card_load(task_dir) if c["id"] == cid), None) if isinstance(cid, str) else None
    if not found:
        raise ChatError("no chat %s on this card" % cid, 404, "no_chat")
    return found


def card_update(task_dir, cid=None, change=None, new=None):
    """Changes one chat under the card's chats lock: change(chat) edits it in place; `new` adds a chat (its id is the
    next free one). Returns the chat as kept."""
    task_dir = Path(task_dir)
    with locked(task_dir, CARD_LOCK):
        data = card_data(task_dir)
        chats = data.get("chats") if isinstance(data.get("chats"), list) else []
        if new is not None:
            used = [int(c["id"][1:]) for c in chats if isinstance(c, dict) and CARD_ID.match(str(c.get("id") or ""))]
            chat = dict(new, id="c%d" % (max(used + [0]) + 1))
            chats.append(chat)
        else:
            chat = next((c for c in chats if isinstance(c, dict) and c.get("id") == cid), None)
            if chat is None:
                raise ChatError("no chat %s on this card" % cid, 404, "no_chat")
            change(chat)
        data["chats"] = chats
        write_json(task_dir / CARD_FILE, data)
    return chat


def card_new(task_dir, title=None):
    return card_update(task_dir, new={"title": clean_title(title) if title else None, "titled": bool(title),
                                      "created": now(), "updated": None, "turns": 0, "closed": False,
                                      "session_id": None})


# ------------------------------------------------------------------------------------------------- repository chats

def repo_root(work):
    return Path(work) / REPO_DIR


def repo_folder(work, cid):
    if not isinstance(cid, str) or not REPO_ID.match(cid):
        raise ChatError("no chat %s" % cid, 404, "no_chat")
    return repo_root(work) / cid


def repo_load(work, cid):
    folder = repo_folder(work, cid)
    data = read_json(folder / REPO_FILE)
    if not isinstance(data, dict) or data.get("id") != cid:
        raise ChatError("no chat %s" % cid, 404, "no_chat")
    changes(data)
    return data


def repo_running(work, cid):
    return lock_pid(repo_folder(work, cid), REPO_TURN_LOCK) is not None


def repo_read_path(work, cid, entry):
    """Where a repository chat keeps its own worktree of `entry` (one of its repositories) while it reads a branch or a
    pull request of it: .chats/<id>/read/<owner-name, or the checkout's folder name>."""
    key = entry.get("github") or os.path.basename(str(entry.get("repo") or "").rstrip("/")) or entry.get("name") or "repo"
    return repo_folder(work, cid) / REPO_READ / (re.sub(r"[^A-Za-z0-9._-]+", "-", key).strip("-.") or "repo")


def pull_public(pr):
    """A chat's PR as the app shows it: {number, url, title, state, head, base, fork, head_owner, author, build:
    {base, why}}, all but the number and url null until GitHub has said (lib/flowbranches.py build_base)."""
    if not isinstance(pr, dict) or not pr.get("number"):
        return None
    import flowbranches
    base, why = flowbranches.build_base(pr)
    return dict({k: pr.get(k) for k in ("number", "url", "title", "state", "head", "base", "fork", "head_owner",
                                        "author")}, build={"base": base, "why": why})


def build_base(entry):
    """The branch a change built from the chat starts from in this repository: the branch the chat read, or what a
    change from its PR starts from (lib/flowbranches.py build_base); None: the default branch."""
    if entry.get("pr"):
        import flowbranches
        return flowbranches.build_base(entry["pr"])[0]
    return entry.get("branch")


# ------------------------------------------------------------------------------- the changes a repository chat settled
# A chat can settle on several changes; each becomes its own card. chat.json keeps them in `changes`, in the chat's
# order, each {id, title, line, notes, repos: [keys], after, waits, state, draft?, row?, turn, card?, failed?,
# mark?}:
#   state   offered (can be started; "waiting" when `waits` says what for), aside (Not yet), starting (a start holds
#           it: `mark` {pid, token, at}), started (`card` {task, title, at}).
#   draft   the one change Build this at the top drafted while nothing was offered: never a row, until it is started
#           or the talk settles it.
#   row     for a started change, whether it still shows above the message box (rows_leave).
# The pass that drafts them (bin/flow repo_chat_draft, skills/draft-build) gets the list and answers it updated
# (merge); a start marks its changes under the chat's lock before any branch is made (start_take), and the step that
# saves the card adds it to the chat under the same lock (start_done), so a change never gets two cards.

def repo_key(entry):
    """The name a chat's repository goes by wherever a change or a request names it: its GitHub name, else its
    checkout's path."""
    return entry.get("github") or entry.get("repo")


def changes(chat):
    """The chat's list of changes, kept in `chat`. A chat an older version kept, with one proposal, reads as a list:
    each card it started is a started change, a proposal set aside is aside, its proposal is offered."""
    have = chat.get("changes")
    if isinstance(have, list):
        return have
    have, seq = [], 0
    keys = [repo_key(r) for r in chat.get("repos") or [] if isinstance(r, dict) and repo_key(r)]

    def add(title, notes, **more):
        nonlocal seq
        seq += 1
        have.append(dict({"id": "ch%d" % seq, "title": str(title or ""), "line": "", "notes": str(notes or ""),
                          "repos": list(keys), "after": None, "waits": None, "turn": 0}, **more))
        return have[-1]
    cards = [c for c in chat.get("cards") or [] if isinstance(c, dict) and c.get("task")]
    for c in cards:
        made = add(c.get("title") or c["task"], "", state=STARTED, row=False,
                   card={"task": c["task"], "title": c.get("title") or c["task"], "at": c.get("at")})
        c.setdefault("change", made["id"])
    aside, offered = chat.get("dismissed"), chat.get("proposal")
    if isinstance(aside, dict) and aside.get("title") and not (
            isinstance(offered, dict) and offered.get("title") == aside.get("title")):
        add(aside.get("title"), aside.get("notes"), state=ASIDE)
    if isinstance(offered, dict) and offered.get("title"):
        add(offered.get("title"), offered.get("notes"), state=OFFERED)
    chat["changes"], chat["change_seq"] = have, seq
    for old in ("proposal", "dismissed", "dismissed_all"):
        chat.pop(old, None)
    return have


def change_new(chat, **fields):
    """A new change of the chat, with the next id; the caller places it in the list."""
    changes(chat)
    chat["change_seq"] = int(chat.get("change_seq") or 0) + 1
    return dict({"id": "ch%d" % chat["change_seq"], "title": "", "line": "", "notes": "", "repos": [], "after": None,
                 "waits": None, "state": OFFERED, "turn": 0}, **fields)


def change_get(chat, chid):
    return next((c for c in changes(chat) if c.get("id") == chid), None)


def is_row(c):
    """Whether a change shows above the message box: one offered or starting does, one set aside or only drafted by
    Build this does not, and a started one does until rows_leave says otherwise."""
    if c.get("state") == STARTED:
        return c.get("row") is not False
    return c.get("state") == STARTING or (c.get("state") == OFFERED and not c.get("draft"))


def to_build(chat):
    """The chat's rows that have not started: what the limit of CHANGE_MAX counts."""
    return [c for c in changes(chat) if c.get("state") in (OFFERED, STARTING) and is_row(c)]


def rows_leave(chat):
    """The person sent a message: started changes leave the space above the message box once no other change is
    offered or starting. Until then they stay, so the person sees what was started beside what is left. One rule,
    for one change and for several; the links at the top of the chat (`cards`) stay."""
    if not to_build(chat):
        for c in changes(chat):
            if c.get("state") == STARTED:
                c["row"] = False


def change_repos(chat, c):
    """The chat's repositories a change covers, by key, in the chat's order: the ones it names that the chat still
    has, else every one (a change kept before the chat had a repository)."""
    keys = [repo_key(r) for r in chat.get("repos") or [] if isinstance(r, dict) and repo_key(r)]
    named = {str(k).lower() for k in c.get("repos") or []}
    return [k for k in keys if k.lower() in named] or keys


def change_public(chat, c):
    """A change as the app is given it (app/docs/design.md section 38, "Several changes")."""
    ids = {x.get("id") for x in changes(chat)}
    card, failed = c.get("card"), c.get("failed")
    return {"id": c.get("id"), "title": c.get("title") or "", "line": c.get("line") or "",
            "notes": c.get("notes") or "", "repos": change_repos(chat, c), "state": c.get("state") or OFFERED,
            "draft": bool(c.get("draft")) and c.get("state") == OFFERED, "row": is_row(c),
            "waits": {"id": c.get("after") if c.get("after") in ids else None, "words": c["waits"]}
            if c.get("waits") and c.get("state") != STARTED else None,
            "card": {"task": card.get("task"), "title": card.get("title")} if isinstance(card, dict) else None,
            "failed": {"message": failed.get("message") or "", "reason": failed.get("reason")}
            if isinstance(failed, dict) and c.get("state") == OFFERED else None}


def proposal_of(chat):
    """The one change an older app is offered (the old single proposal): the first offered row that waits for
    nothing, else the first offered row; None when there is none."""
    rows = [c for c in changes(chat) if c.get("state") == OFFERED and not c.get("draft")]
    return next((c for c in rows if not c.get("waits")), rows[0] if rows else None)


def offer(chat):
    """What Build this at the top of the chat offers without drafting anything: the ready changes; with none ready
    the waiting ones; with none waiting the ones set aside; [] when the chat has none of those (the kept draft is
    next, bin/flow repo_chat_brief)."""
    rows = [c for c in changes(chat) if c.get("state") == OFFERED and not c.get("draft")]
    return [c for c in rows if not c.get("waits")] or rows or [c for c in changes(chat) if c.get("state") == ASIDE]


def draft_of(chat):
    """The draft Build this at the top keeps for the chat, until it is started: at most one."""
    return next((c for c in changes(chat) if c.get("draft") and c.get("state") == OFFERED), None)


def pass_state(c):
    return "draft" if c.get("draft") and c.get("state") == OFFERED else c.get("state")


def pass_given(chat):
    """The list as the drafting pass is given it: each change with its id, its words, the repositories it covers (by
    name) and where it stands (offered, aside, starting, started, or draft)."""
    names = {str(repo_key(r)).lower(): r.get("name") for r in chat.get("repos") or [] if isinstance(r, dict)}
    return [{"id": c["id"], "title": c.get("title"), "line": c.get("line"), "notes": c.get("notes"),
             "repos": [names.get(k.lower(), k) for k in change_repos(chat, c)], "after": c.get("after"),
             "waits": c.get("waits"), "state": pass_state(c)} for c in changes(chat)]


def _one_line(text, most):
    return " ".join(str(text or "").split())[:most]


def change_words(chat, raw, title_max):
    """What the pass wrote for one change, cleaned: {title, line, notes, repos, after, waits}; None when it has no
    title or no notes."""
    if not isinstance(raw, dict):
        return None
    title, notes = _one_line(raw.get("title"), title_max), str(raw.get("notes") or "").strip()
    if not title or not notes:
        return None
    known = {}
    for r in chat.get("repos") or []:
        if isinstance(r, dict) and repo_key(r):
            for name in (r.get("name"), r.get("github"), r.get("repo")):
                if name:
                    known[str(name).lower()] = repo_key(r)
    named = [known[str(x).lower()] for x in raw.get("repos") or [] if str(x).lower() in known] \
        if isinstance(raw.get("repos"), list) else []
    after = raw.get("after") if isinstance(raw.get("after"), str) else None
    return {"title": title, "line": _one_line(raw.get("line"), LINE_MAX), "notes": notes,
            "repos": list(dict.fromkeys(named)), "after": after, "waits": _one_line(raw.get("waits"), WAITS_MAX) or None}


def merge(chat, began, out, turn, repeats, title_max):
    """Merges what the drafting pass answered into the chat's list as it is now, under the chat's lock: the pass ran
    outside it, so a start or a Not yet may have landed meanwhile. `began` {id: state} is the list as the pass was
    given it (pass_state), `out` its answer {changes: [{id, title, line, notes, repos, after, waits, start}],
    dropped: [id]}, `repeats(words, started)` says whether a new change only repeats a started one.

    The pass may change the words, order and presence only of changes that were offered when it began and are still
    offered. One that is starting, has started or was set aside meanwhile keeps its words and its state. Two things
    it may bring back, when the talk asks: a change that was aside all along, and the kept draft (never once it is
    starting), which then becomes a row under its id. A change leaves only when the pass says the talk dropped it;
    one it does not mention stays as it is. New changes are added while the chat has room (CHANGE_MAX rows not
    started), unless one repeats a started change; one that repeats the kept draft is that draft, settled. An id the
    pass was not given is its own label for a new change. Returns the ids the pass touched or added."""
    have = changes(chat)
    by = {c["id"]: c for c in have}

    def may(c):
        was = began.get(c["id"])
        if c.get("state") in (STARTING, STARTED) or c.get("mark"):
            return False
        if c.get("draft"):
            return was == "draft"
        return was == c.get("state") and was in (OFFERED, ASIDE)

    touched, fresh, asked = [], [], []
    for raw in out.get("changes") if isinstance(out.get("changes"), list) else []:
        words = change_words(chat, raw, title_max)
        if not words:
            continue
        # An id the pass was not given is a label of its own for a new change, also when a change made meanwhile
        # (a draft by Build this) happens to have it.
        c = by.get(raw.get("id")) if raw.get("id") in began else None
        if c is None:
            fresh.append((raw.get("id"), words, bool(raw.get("start"))))
        elif may(c) and not is_row(c) and len(to_build(chat)) >= CHANGE_MAX:
            continue  # set aside or only drafted, and the rows are full: it stays as it is
        elif may(c):
            c.update(words, state=OFFERED, turn=turn)
            c.pop("draft", None)
            touched.append(c["id"])
            if raw.get("start"):
                asked.append(c["id"])
        elif raw.get("start") and c.get("state") == OFFERED and not c.get("draft"):
            asked.append(c["id"])
    for chid in out.get("dropped") if isinstance(out.get("dropped"), list) else []:
        c = by.get(chid)
        if c is not None and may(c) and chid not in touched:
            have.remove(c)
            by.pop(chid)
    # The changes the pass reworded keep the places they had, in the order it now gives them.
    places = sorted(i for i, c in enumerate(have) if c["id"] in touched)
    for i, chid in zip(places, touched):
        have[i] = by[chid]
    started = [c for c in have if c.get("state") in (STARTING, STARTED)]
    labels, added = {}, []
    for label, words, start in fresh:
        if any(repeats(words, s) for s in started) or len(to_build(chat)) >= CHANGE_MAX:
            continue
        draft = draft_of(chat)
        if draft is not None and not draft.get("mark") and repeats(words, draft):
            # The talk settled what the kept draft says, and the pass wrote it as a new change: it is the draft, which
            # becomes the row under its id, also when Build this drafted it while this pass ran. A second change
            # beside it could be started as well (a sheet still open on the draft), and the change would get two
            # cards.
            c = draft
            c.update(words, state=OFFERED, turn=turn)
            c.pop("draft", None)
        else:
            c = change_new(chat, turn=turn, **words)
            have.append(c)
            by[c["id"]] = c
        added.append(c["id"])
        if isinstance(label, str):
            labels[label] = c["id"]
        if start:
            asked.append(c["id"])
    for chid in touched + added:
        c = by[chid]
        c["after"] = labels.get(c.get("after"), c.get("after"))
        if c["after"] not in by or c["after"] == chid:
            c["after"] = None
        if c["after"] and not c.get("waits"):
            c["waits"] = _one_line("After %s" % by[c["after"]].get("title"), WAITS_MAX)
    chat["asked"] = {"turn": turn, "ids": list(dict.fromkeys(asked))} if asked else None
    return touched + added


# How much later than its mark a process may seem to have started and still be the one that made it: `ps` tells a
# process's age to the second.
MARK_SLACK_S = 5


def mark_new(pid, token):
    """A mark a process takes (a start's on a change, a draft's on the chat): who holds it and since when."""
    return {"pid": pid, "token": token, "at": now(), "t": time.time()}


def mark_held(mark):
    """Whether the process that took a mark (a start's on a change, a draft's on the chat) still runs. A pid is used
    again once its process is gone (after the machine restarts, say), so a process that started after the mark was
    made is not the one that made it: the mark then holds nothing, and never keeps a change starting for good."""
    import flowpid
    if not isinstance(mark, dict) or not flowpid.alive(mark.get("pid")):
        return False
    made = mark.get("t")
    if not isinstance(made, (int, float)) or isinstance(made, bool):
        return True
    born = flowpid.born(mark.get("pid"))
    return born is None or born <= made + MARK_SLACK_S


def start_take(chat, picks, pid, bases=None):
    """Marks each picked change as starting, under the chat's lock, before any branch is made. `picks` [{id, title,
    notes, repos?}] carry the words the sheet held. Returns {id: {token}} for each change taken and {id: {reason,
    message, card?}} for each refused: one that has started, or that another start still holds. The change keeps
    the words it is started with, and stops being a draft.

    It keeps the base branches it is started from as well (`bases`, {repository: branch}, as the request named
    them), until it has started or is set aside: a start that names none (None: Try again on its row) goes from
    the ones its last start named, so a start that failed is tried again from the branches the person picked."""
    out = {}
    for pick in picks:
        c = change_get(chat, pick["id"])
        if c is None:
            out[pick["id"]] = {"reason": "no_change", "message": "this chat has no change %s" % pick["id"]}
        elif c.get("state") == STARTED:
            card = c.get("card") or {}
            out[c["id"]] = {"reason": "already_started", "message": "this change has already started",
                            "card": {"task": card.get("task"), "title": card.get("title")}}
        elif c.get("state") == STARTING and mark_held(c.get("mark")):
            out[c["id"]] = {"reason": "starting", "message": "this change is already starting"}
        else:
            token = uuid.uuid4().hex
            c.update(title=pick["title"], notes=pick["notes"], state=STARTING, row=True,
                     mark=mark_new(pid, token))
            if pick.get("repos"):
                c["repos"] = list(pick["repos"])
            if bases is not None:
                c["bases"] = dict(bases)
            c.pop("draft", None)
            c.pop("failed", None)
            out[c["id"]] = {"token": token}
    chat["asked"] = None
    return out


def set_aside(chat, chid):
    """Not yet: the change is set aside, with its failure reason gone; the others stay. One that has started, or
    that a start holds, is refused."""
    c = change_get(chat, chid)
    if c is None:
        raise ChatError("this chat has no change %s" % chid, 404, "no_change")
    if c.get("state") == STARTED:
        raise ChatError("this change has already started", 409, "already_started")
    if c.get("state") == STARTING and mark_held(c.get("mark")):
        raise ChatError("this change is already starting", 409, "starting")
    c["state"] = ASIDE
    for gone in ("failed", "mark", "draft", "bases"):
        c.pop(gone, None)
    chat["asked"] = None


def start_failed(chat, chid, token, message, reason=None):
    """A start made no card: its change is offered again, with why, until the next try or Not yet. Only the start
    that still holds the change says so; True when it did."""
    c = change_get(chat, chid)
    if c is None or c.get("state") != STARTING or (c.get("mark") or {}).get("token") != token:
        return False
    c.update(state=OFFERED, failed={"message": str(message), "reason": reason, "at": now()})
    c.pop("mark", None)
    return True


def start_done(chat, chid, task, title):
    """The card `task` exists: its change has started, and the chat lists the card. Called under the chat's lock by
    the step that saves the card, which has just checked there that the change has no card yet (start_check)."""
    cards = chat.setdefault("cards", [])
    if not any(isinstance(x, dict) and x.get("task") == task for x in cards):
        cards.append({"task": task, "title": title, "at": now(), "change": chid})
    c = change_get(chat, chid)
    if c is not None:
        c.update(state=STARTED, row=True, title=title, card={"task": task, "title": title, "at": now()})
        for gone in ("mark", "failed", "draft", "bases"):
            c.pop(gone, None)


def start_check(chat, chid):
    """The card a change already has, or None: a change never gets two."""
    c = change_get(chat, chid)
    return c.get("card") if c is not None and c.get("state") == STARTED else None


def card_from(work, cid, chid):
    """The card on this machine that says it was made from change `chid` of chat `cid` (its state's `from_chat`), as
    (task, title), or None: how the chat finds a card again when Flow stopped between saving the card and noting
    it on the chat."""
    for folder in sorted(flowres.cards(work)):
        state = read_json(Path(folder) / "state.json")
        came = state.get("from_chat") if isinstance(state, dict) else None
        if isinstance(came, dict) and came.get("chat") == cid and came.get("change") == chid:
            return Path(folder).name, state.get("title") or Path(folder).name
    return None


def unsettled(chat):
    """Whether the chat holds a mark whose process is gone: a start that never said how it ended, or a draft."""
    return any(c.get("state") == STARTING and not mark_held(c.get("mark")) for c in changes(chat)) \
        or bool(chat.get("drafting") and not mark_held(chat.get("drafting")))


STOPPED = "Flow stopped before it made the card."


def settle(work, chat):
    """Ends every mark whose process is gone, under the chat's lock: a starting change whose card was made is
    started (card_from); one with no card is offered again and says that Flow stopped; a draft pass that died no
    longer holds the chat."""
    for c in changes(chat):
        if c.get("state") == STARTING and not mark_held(c.get("mark")):
            found = card_from(work, chat["id"], c["id"])
            if found:
                start_done(chat, c["id"], *found)
            else:
                start_failed(chat, c["id"], (c.get("mark") or {}).get("token"), STOPPED, "stopped")
    if chat.get("drafting") and not mark_held(chat.get("drafting")):
        chat["drafting"] = None


def repo_current(work, cid):
    """A repository chat as it stands now: as kept, with any mark left by a process that is gone ended first
    (settle). Everything that shows or acts on a chat reads it this way."""
    chat = repo_load(work, cid)
    return repo_update(work, cid, lambda c: settle(work, c)) if unsettled(chat) else chat


def repo_public(work, c):
    # `branch`: the branch the chat reads of that repository, or null for its checkout as it is; `pr`: the pull request
    # it reads instead, at its head (section 38). `changes`: what the chat settled to build, each with where it stands
    # (change_public); `proposal` is the one of them an older app is offered; `asked`: the changes the person asked
    # to start in the newest answer; `drafting`: a Build this draft is being written.
    repos = [{"name": r.get("name"), "repo": r.get("repo"), "github": r.get("github"), "branch": r.get("branch"),
              "pr": pull_public(r.get("pr"))}
             for r in c.get("repos") or [] if isinstance(r, dict)]
    have = changes(c)
    proposal, asked = proposal_of(c), c.get("asked")
    return {"id": c["id"], "title": c.get("title") or ", ".join(r["name"] or "" for r in repos) or "New chat",
            "repos": repos, "created": c.get("created"), "updated": c.get("updated"),
            "turns": int(c.get("turns") or 0), "running": repo_running(work, c["id"]),
            "closed": bool(c.get("closed")),
            "cards": [{"task": x.get("task"), "title": x.get("title"), "change": x.get("change")}
                      for x in c.get("cards") or [] if isinstance(x, dict)],
            "proposal": {"title": proposal.get("title"), "notes": proposal.get("notes")} if proposal else None,
            "changes": [change_public(c, x) for x in have],
            "asked": {"turn": asked.get("turn"), "ids": list(asked.get("ids") or [])}
            if isinstance(asked, dict) and asked.get("ids") else None,
            "drafting": mark_held(c.get("drafting"))}


def repo_list(work):
    """GET /api/chats: every repository chat, the most recently active first. A folder whose chat.json is missing or
    unreadable is left out."""
    root = repo_root(work)
    out = []
    try:
        names = sorted(os.listdir(str(root)))
    except OSError:
        names = []
    for name in names:
        if not REPO_ID.match(name):
            continue
        try:
            out.append(repo_public(work, repo_current(work, name)))
        except ChatError:
            continue
    out.sort(key=lambda c: c.get("updated") or c.get("created") or "", reverse=True)
    return out


REPO_LOCK = ".chat.lock"


@contextlib.contextmanager
def repo_locked(work, cid):
    """The chat's lock. A chat removed meanwhile (repo_remove) is no chat, never an error of the file system."""
    folder = repo_folder(work, cid)
    try:
        lock = locked(folder, REPO_LOCK)
        lock.__enter__()
    except FileNotFoundError:
        raise ChatError("no chat %s" % cid, 404, "no_chat")
    try:
        yield folder
    finally:
        lock.__exit__(None, None, None)


def repo_update(work, cid, change):
    """Changes a repository chat under its lock: change(chat) edits it in place. Returns the chat as kept."""
    folder = repo_folder(work, cid)
    if not folder.is_dir():
        raise ChatError("no chat %s" % cid, 404, "no_chat")
    with repo_locked(work, cid):
        chat = repo_load(work, cid)
        change(chat)
        write_json(folder / REPO_FILE, chat)
    return chat


def repo_remove(work, cid):
    """Removes a repository chat's folder, under its lock: whoever changes the chat at that moment (a card being
    saved from one of its changes, a pass's answer landing) finishes first, and whoever comes after finds no chat. The
    folder leaves its place in one step, so nothing is ever written into a chat half removed and the chat never comes
    back."""
    folder = repo_folder(work, cid)
    gone = repo_root(work) / (".gone-%s-%s" % (cid, uuid.uuid4().hex[:8]))
    with repo_locked(work, cid):
        os.rename(str(folder), str(gone))
    shutil.rmtree(str(gone), ignore_errors=True)


def repo_new(work, repos, title=None):
    """A new repository chat over `repos` [{name, repo, github}] (none to REPO_MAX: a chat may start before the person
    knows which repository it is about, and add them later). Returns it as kept."""
    if not isinstance(repos, list) or len(repos) > REPO_MAX:
        raise ChatError("a chat is about up to %d repositories" % REPO_MAX, 400, "bad_repo")
    root = repo_root(work)
    root.mkdir(parents=True, exist_ok=True)
    for _ in range(20):
        cid = "rc-%s" % uuid.uuid4().hex[:8]
        folder = root / cid
        try:
            folder.mkdir()
        except FileExistsError:
            continue
        chat = {"id": cid, "title": clean_title(title) if title else None, "titled": bool(title),
                "repos": repos, "created": now(), "updated": None, "turns": 0, "closed": False,
                "session_id": None, "cards": [], "changes": [], "change_seq": 0}
        write_json(folder / REPO_FILE, chat)
        return chat
    raise ChatError("could not pick a free id for the chat", 500)
