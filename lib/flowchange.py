"""Changes proposed on anything a card shows about the person's own change (app/docs/design.md section 49): a behavior, a
choice, an API's request and response, a table, a diagram, any passage of Behavior or How it's built.

Change on an item, or a change the person settles on while they ask about it, is worked out in the item's own
conversation. Its agent hands Flow the change with the propose_change tool (lib/flowdecidemcp.py), never in words Flow
would have to read: what will hold, the item as it is and as it would be, what else changes with it, what stays. Flow
keeps it here and shows it under the reply; nothing is made until the person says Make this change (bin/flow
thread_change), which makes it a decision once the change is built, and part of the plan before.

Two places in the card's folder, so a status read stays one small file however many changes were talked through:
- changes.json: {"changes": [{id, key, state, summary, turn, conversation, at, ...}]}, a line's worth each;
- changes/<id>.json, the whole proposal, and changes/<id>.md, the same for the agent that makes it.

A change's state:
  open       waiting for the person
  waits      said yes to while the first build was being written: made once it is
  plan       to go into the plan, which its conversation takes in (`told`: it was told, `before`: the plan then)
  planned    the plan says it
  decision   a decision Flow makes (`decision`, its id): how it goes is that decision's (its fix, its check)
  dismissed  Not now, or replaced by a newer proposal in the same conversation
Where a yes goes is worked out from the card each time it is acted on (bin/flow change_put), one command at a time
(`making`), and a change is a decision only once that decision is recorded: a command that stops part-way leaves it as
it was, to be made again, never lost and never made twice.

Stdlib only.
"""
import contextlib
import fcntl
import json
import os
import re
import tempfile
import time
import uuid
from pathlib import Path

FILE = "changes.json"
FOLDER = "changes"
LOCK = ".changes.lock"
MAKING = ".changes.making.lock"
ID = re.compile(r"^ch-[0-9a-f]{10}$")
# What the card keeps: every change still to be answered or made, and the newest settled ones.
KEEP_SETTLED = 60
# Shown on the item: what waits, what is being made, and what was made. The newest one put aside is listed too, so its
# conversation knows it was answered; its row says nothing of it.
SHOWN = ("open", "decision", "waits", "plan", "planned")
STATES = SHOWN + ("dismissed",)
# The fields a status carries for each (never the item's own words, which its conversation has).
PUBLIC = ("id", "key", "state", "summary", "decision", "at", "told")


class ChangeError(Exception):
    pass


def now():
    return time.strftime("%Y-%m-%dT%H:%M:%S")


def load(task_dir):
    """The card's changes, oldest first."""
    try:
        data = json.loads((Path(task_dir) / FILE).read_text())
    except (OSError, ValueError):
        return []
    items = data.get("changes") if isinstance(data, dict) else None
    # A status read lists them, so one it cannot read is left out rather than losing the card.
    return [c for c in (items if isinstance(items, list) else []) if isinstance(c, dict) and ID.match(str(c.get("id")))
            and isinstance(c.get("key"), str) and c["key"] and c.get("state") in STATES
            and isinstance(c.get("summary"), str)]


def _write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".%s-" % path.name, dir=str(path.parent))
    with os.fdopen(fd, "w") as f:
        f.write(text)
    os.replace(tmp, str(path))


@contextlib.contextmanager
def _changing(task_dir):
    """The card's changes, changed in place under the card's lock and written whole when it ends."""
    task_dir = Path(task_dir)
    with open(str(task_dir / LOCK), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        items = load(task_dir)
        was = json.dumps(items)
        yield items
        if json.dumps(items) == was:
            return
        settled = [c for c in items if c.get("state") in ("dismissed", "planned", "decision")]
        gone = {c["id"] for c in settled[:-KEEP_SETTLED]}
        for c in items:
            if c["id"] in gone:
                for name in ("%s.json" % c["id"], "%s.md" % c["id"]):
                    try:
                        (task_dir / FOLDER / name).unlink()
                    except OSError:
                        pass
        _write(task_dir / FILE, json.dumps({"changes": [c for c in items if c["id"] not in gone]}, indent=1) + "\n")


class making:
    """`with making(task_dir) as m`: one command at a time says yes to a change, takes one back or makes one, from
    reading where it stands to keeping what became of it, so two of them never both make it. It ends with the command
    however that ends. `m.release()` ends it early: once the decision is recorded, before its check."""

    def __init__(self, task_dir):
        self.path, self.file = Path(task_dir) / MAKING, None

    def __enter__(self):
        self.file = open(str(self.path), "w")
        fcntl.flock(self.file, fcntl.LOCK_EX)
        return self

    def release(self):
        if self.file:
            self.file.close()
            self.file = None

    def __exit__(self, *exc):
        self.release()


def propose(task_dir, key, proposal, turn=None, conversation=None):
    """Keeps a change the conversation about `key` worked out. One proposed there before and not answered yet is
    replaced: the newest is the whole change as it stands. Returns {id, ...the proposal}."""
    cid = "ch-%s" % uuid.uuid4().hex[:10]
    whole = dict(proposal, id=cid)
    _write(Path(task_dir) / FOLDER / ("%s.json" % cid), json.dumps(whole, indent=1) + "\n")
    with _changing(task_dir) as items:
        for c in items:
            if c["key"] == key and c["state"] == "open":
                c.update(state="dismissed", replaced=cid)
        items.append({"id": cid, "key": key, "state": "open", "summary": proposal["summary"], "turn": turn,
                      "conversation": conversation, "at": now()})
    return whole


def find(task_dir, cid):
    """One change by its id, as the card's list has it, or None."""
    return next((c for c in load(task_dir) if c["id"] == cid), None) if ID.match(str(cid)) else None


def whole(task_dir, cid):
    """The whole proposal, as the conversation gave it; {} when its file is gone."""
    try:
        data = json.loads((Path(task_dir) / FOLDER / ("%s.json" % cid)).read_text()) if ID.match(str(cid)) else {}
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def settle(task_dir, cid, state, was=None, **fields):
    """Moves a change to `state`, only while it is in one of `was` when given: two clicks, or a click and a newer
    proposal, never both count. Returns the change as it stands after, and whether this call moved it."""
    out, moved = None, False
    with _changing(task_dir) as items:
        for c in items:
            if c["id"] != cid:
                continue
            if was is None or c["state"] in was:
                c.update(dict(fields, state=state, settled=now()))
                moved = True
            out = dict(c)
    if out is None:
        raise ChangeError("this change is no longer on the card")
    return out, moved


def shown(task_dir):
    """{conversation's key: [change]} for the app's rows (a status read: one small file), newest last."""
    out, items = {}, load(task_dir)
    newest = {c["key"]: c["id"] for c in items}
    for c in items:
        if c.get("state") in SHOWN or newest[c["key"]] == c["id"]:
            out.setdefault(c["key"], []).append({k: c[k] for k in PUBLIC if c.get(k) not in (None, "")})
    return out


def answers(task_dir):
    """What the person answered about the changes proposed, as the record's draft reads it (lib/flowcarry.py
    draft_standing): a change made, waiting or put aside is never proposed again as a decision of its own."""
    how = {"dismissed": "dismissed", "open": "pending"}
    return [{"kind": "draft", "draft": "decision", "id": c["id"], "question": "", "answer": c.get("summary") or "",
             "about": [], "how": how.get(c["state"], "accepted"), "at": c.get("at")}
            for c in load(task_dir) if not c.get("replaced")]


def proposed_since(task_dir, key, turn):
    """Whether the conversation about `key` proposed a change in turn `turn` or later."""
    return any(c["key"] == key and (c.get("turn") or 0) >= turn for c in load(task_dir) if c.get("turn"))


# ------------------------------------------------------------------------------------- what an agent is told

def _block(p, side):
    text = str(p.get(side) or "").strip("\n")
    if p.get("form") == "text" or not text:
        return text or "(nothing: it is new)"
    fence = "````" if "```" in text else "```"
    lang = "mermaid" if p.get("form") == "diagram" else p.get("language") or ""
    return "%s%s\n%s\n%s" % (fence, lang, text, fence)


def as_markdown(p, item=""):
    """The whole change for the agent that makes it: exactly what the person was shown."""
    out = ["# %s" % p["summary"]]
    if item:
        out.append("What it is about, as the user saw it on their card:\n\n%s" % item)
    out += ["## As it is\n\n%s" % _block(p, "before"), "## As it will be\n\n%s" % _block(p, "after")]
    for key, title in (("also", "Also changes with it"), ("stays", "Stays the same")):
        if p.get(key):
            out.append("## %s\n\n%s" % (title, "\n".join("- %s" % x for x in p[key])))
    if p.get("breaks"):
        out.append("## Who it affects\n\n%s" % p["breaks"])
    if p.get("expect"):
        out.append("## What someone sees once it is made\n\n%s" % p["expect"])
    return "\n\n".join(out) + "\n"


def write_for_agent(task_dir, cid, item=""):
    """changes/<id>.md, for the agent that makes the change. Returns its path in the card's folder."""
    p = whole(task_dir, cid)
    if not p:
        raise ChangeError("this change's details are gone; ask for it again")
    rel = "%s/%s.md" % (FOLDER, cid)
    _write(Path(task_dir) / rel, as_markdown(p, item))
    return rel


def unmade(task_dir):
    """The changes the person said yes to that nothing says yet, oldest first: waiting for the first build, or to go
    into a plan that was approved without them. Once the change is built, each is a decision."""
    return [c for c in load(task_dir) if c["state"] in ("waits", "plan")]


def for_plan(task_dir):
    """The changes to go into the plan that its conversation was not told yet, oldest first. One waiting for the first
    build is among them: the plan was opened to change before that build was done."""
    return [c for c in unmade(task_dir) if not c.get("told")]


def plan_told(task_dir, ids, plan):
    """The plan's conversation is told these, the plan being `plan` (its hash) before it first was."""
    with _changing(task_dir) as items:
        for c in items:
            if c["id"] in ids and c["state"] in ("plan", "waits"):
                c.update(state="plan", told=True, before=c.get("before") or plan)


def plan_heard(task_dir, ids, plan, whole):
    """The turn that told them ended, the plan being `plan` now. Each is in the plan once that differs from before it
    was first told: a turn that was stopped after it wrote the plan counts once the next one ends. `whole`: the turn
    ended by itself; one that failed or was stopped is told them again."""
    with _changing(task_dir) as items:
        for c in items:
            if c["id"] not in ids or c["state"] != "plan" or not c.get("told"):
                continue
            if whole and plan != c.get("before"):
                c.update(state="planned", settled=now())
            elif not whole:
                c.update(told=False)


def plan_kept(task_dir, since):
    """The old plan was kept (`flow plan --keep`), so what went into the one opened at `since`, or was on its way
    there, is in no plan: each is an offer again."""
    with _changing(task_dir) as items:
        for c in items:
            if c["state"] == "plan" or c["state"] == "planned" and str(c.get("settled") or "") >= str(since or ""):
                c.update(state="open", told=False, before=None)
