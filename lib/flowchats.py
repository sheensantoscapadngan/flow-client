"""Chats: conversations a person has with Flow on a card, and about repositories before there is a card
(app/docs/design.md section 38).

A card's own conversations are its plan's and its discussion's (the app shows the plan's as the chat Plan, and the
discussion as Flow's own work, What Flow did; app/docs/design.md section 37). A person opens chats on the card,
each its own agent session with its own history: they are kept in the task folder's chats.json (one file, so the
service's status stamp sees every change), their transcripts in conversations/chat-<session>.jsonl beside the main
chat's. Ids are c1, c2, ... per card.

A repository chat has no card: it lives in the work folder's .chats/<id>/ (chat.json, conversations/, logs/,
attachments/, and read/ for the worktrees it reads chosen branches from), never in the private folder. Ids are
rc-<8 hex digits>.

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
import time
import uuid
from pathlib import Path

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
# A repository chat's own detached worktrees, one per repository it reads at a chosen branch: .chats/<id>/read/<key>/.
REPO_READ = "read"
MAIN = "main"
TITLE_MAX = 60
CARD_ID = re.compile(r"^c[1-9][0-9]{0,5}$")
REPO_ID = re.compile(r"^rc-[0-9a-f]{8}$")
# A repository chat spans one repository, or up to three (a card across repositories).
REPO_MAX = 3
# The newest turns the proposal pass reads, and how much of each of Flow's replies.
TURNS = 16
REPLY = 2000


class ChatError(Exception):
    def __init__(self, message, code=400, reason=None):
        super().__init__(message)
        self.code, self.reason = code, reason


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def title_from(text):
    """A chat's title from its first message: the first line with words, cut to about TITLE_MAX characters."""
    line = next((" ".join(l.split()) for l in str(text or "").splitlines() if l.strip()), "")
    if len(line) <= TITLE_MAX:
        return line
    cut = line[:TITLE_MAX + 1].rsplit(" ", 1)[0] if " " in line[:TITLE_MAX + 1] else line[:TITLE_MAX]
    return cut.rstrip(" ,.;:-") + "…"


def clean_title(title):
    title = " ".join(str(title or "").split()) if isinstance(title, str) else ""
    if not title or len(title) > 200:
        raise ChatError("a chat's title is 1 to 200 characters")
    return title


def lock_pid(path):
    """The pid holding a lock file ("<pid> <command> ..."), while it runs; else None."""
    try:
        pid = int(Path(path).read_text().split()[0])
    except (OSError, ValueError, IndexError):
        return None
    try:
        os.kill(pid, 0)
    except PermissionError:
        return pid
    except OSError:
        return None
    return pid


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


def turns(folder, session_id, limit=None, reply=REPLY):
    """[{turn, person, flow}] of a chat, oldest first: a turn starts at flow's turn_start (the person's words), and
    the reply is the text of the agent's messages after it."""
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
        for t in out:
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

def card_load(task_dir):
    """The card's chats as kept, oldest first; [] when there are none or the file cannot be read."""
    data = read_json(Path(task_dir) / CARD_FILE, {})
    chats = data.get("chats") if isinstance(data, dict) else None
    return [c for c in chats if isinstance(c, dict) and CARD_ID.match(str(c.get("id") or ""))] \
        if isinstance(chats, list) else []


def card_running(task_dir, cid):
    return lock_pid(Path(task_dir) / (CARD_TURN_LOCK % cid)) is not None


def card_public(task_dir, c):
    # `edits`: a turn of it could edit the code, so its Done discussing has edits to check (the app shows it then).
    return {"id": c["id"], "title": c.get("title") or "New chat", "created": c.get("created"),
            "updated": c.get("updated"), "turns": int(c.get("turns") or 0), "closed": bool(c.get("closed")),
            "running": card_running(task_dir, c["id"]), "edits": bool(c.get("edits"))}


def card_list(task_dir):
    """GET /api/tasks/<task>/chats and `flow status --json`'s `chats`: every chat, open and closed, oldest first."""
    return [card_public(task_dir, c) for c in card_load(task_dir)]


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
        data = read_json(task_dir / CARD_FILE, {})
        chats = data.get("chats") if isinstance(data, dict) and isinstance(data.get("chats"), list) else []
        if new is not None:
            used = [int(c["id"][1:]) for c in chats if isinstance(c, dict) and CARD_ID.match(str(c.get("id") or ""))]
            chat = dict(new, id="c%d" % (max(used + [0]) + 1))
            chats.append(chat)
        else:
            chat = next((c for c in chats if isinstance(c, dict) and c.get("id") == cid), None)
            if chat is None:
                raise ChatError("no chat %s on this card" % cid, 404, "no_chat")
            change(chat)
        write_json(task_dir / CARD_FILE, {"chats": chats})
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
    return data


def repo_running(work, cid):
    return lock_pid(repo_folder(work, cid) / REPO_TURN_LOCK) is not None


def repo_read_path(work, cid, entry):
    """Where a repository chat keeps its own worktree of `entry` (one of its repositories) while it reads a branch of
    it: .chats/<id>/read/<owner-name, or the checkout's folder name>."""
    key = entry.get("github") or os.path.basename(str(entry.get("repo") or "").rstrip("/")) or entry.get("name") or "repo"
    return repo_folder(work, cid) / REPO_READ / (re.sub(r"[^A-Za-z0-9._-]+", "-", key).strip("-.") or "repo")


def repo_public(work, c):
    # `branch`: the branch the chat reads of that repository, or null for its checkout as it is (section 38).
    repos = [{"name": r.get("name"), "repo": r.get("repo"), "github": r.get("github"), "branch": r.get("branch")}
             for r in c.get("repos") or [] if isinstance(r, dict)]
    proposal = c.get("proposal") if isinstance(c.get("proposal"), dict) else None
    return {"id": c["id"], "title": c.get("title") or ", ".join(r["name"] or "" for r in repos) or "New chat",
            "repos": repos, "created": c.get("created"), "updated": c.get("updated"),
            "turns": int(c.get("turns") or 0), "running": repo_running(work, c["id"]),
            "closed": bool(c.get("closed")),
            "cards": [{"task": x.get("task"), "title": x.get("title")} for x in c.get("cards") or []
                      if isinstance(x, dict)],
            "proposal": {"title": proposal.get("title"), "notes": proposal.get("notes")} if proposal else None}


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
            out.append(repo_public(work, repo_load(work, name)))
        except ChatError:
            continue
    out.sort(key=lambda c: c.get("updated") or c.get("created") or "", reverse=True)
    return out


def repo_update(work, cid, change):
    """Changes a repository chat under its lock: change(chat) edits it in place. Returns the chat as kept."""
    folder = repo_folder(work, cid)
    if not folder.is_dir():
        raise ChatError("no chat %s" % cid, 404, "no_chat")
    with locked(folder, ".chat.lock"):
        chat = repo_load(work, cid)
        change(chat)
        write_json(folder / REPO_FILE, chat)
    return chat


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
                "session_id": None, "cards": [], "proposal": None}
        write_json(folder / REPO_FILE, chat)
        return chat
    raise ChatError("could not pick a free id for the chat", 500)
