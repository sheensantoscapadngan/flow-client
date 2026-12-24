#!/usr/bin/env python3
"""A thread's way to record what the person chose there: a tiny MCP server (stdio, JSON-RPC, one JSON object per line)
with one tool, so the choice reaches the card as a structured call the thread agent makes, never by reading the
agent's words for it.

bin/flow (cmd_thread, decide_asking) writes a spec in the card's threads/decide folder and adds this server to the
thread's turns as `decide` (Claude through --mcp-config, another tool through its own MCP settings,
lib/flowrunners.py; bin/flow decide_args). The spec:
{"file": <where calls are appended, a JSON object a line>, "noun": "question" | "finding",
 "items": [{"key", "title", "options": [...], "fixed": <only the options>, "why": <what `why` holds>}],
 "asking": {<key>: <when the turn about it started, epoch seconds>}, "several": <the items are named by title>}
A decision's own thread and a finding's own thread have one item. A pass's group session (bin/flow pass_turn: one
agent for several findings, kept between turns) lists each finding a turn was about, and `asking` says which ones a
turn is about now, so a call records only what the person's message is about. The spec is read again on every call:
the session's server outlives a turn, and may start before the first turn writes it (a pass group's agent started
early), so `--about` gives what holds before then: {"noun", "several", "options", "fixed", "why"}.

Tool:
- record_decision(choice, why[, about]): the person has made the choice in this conversation: what they chose, why
  in their own words, and in a pass's session which finding, by its title.

Each call is appended to the file: {"key", "choice", "why", "at"}. After a turn, bin/flow records the item's last call
made since the turn started (calls) as the person's decision, through the path its row's buttons take.

A conversation about anything else on the person's own change (a behavior, a contract, a diagram, any passage: noun
"change", bin/flow thread_tool) has the other tool instead:
- propose_change(summary, form, before, after, ...): the change the person asked for there, or settled on, worked out:
  the item as it is and as it would be, in the item's own form. Appended as {"key", "change", "at"}; after the turn
  bin/flow keeps the newest (changes, lib/flowchange.py) and the app shows it under the reply. It makes nothing.

A chat on the person's own change (noun "chat", bin/flow chat_tool) reaches everything Flow keeps of it through Flow's
own ways, and nothing of it any other: record_decision on any open question, finding or current decision, named by its
title; propose_change for the change itself; and
- offer_step(step): one of Flow's own steps (pushing, the pull request, the base branch, the tests, the check of the
  chat's edits), put under the reply as its button. Appended as {"key", "step", "at"}. It starts nothing.
- edit_later(edit), while Flow is working on the code (`held`): the edit the person asked for, kept and made by itself
  in this chat once the code is free. Appended as {"key", "edit", "at"}.
Its spec says what can be offered now (`steps`: {step: why not, or ""}), and `filling` while bin/flow still writes its
items, which a call waits for a moment.
"""
import json
import os
import re
import sys
import time

VERSION = "2025-06-18"
CHOICE_MAX = 300
WHY_MAX = 1000
TITLE_MAX = 300
# propose_change: the item as it is or would be, long enough for an API's request and response or a diagram, and short
# enough to read under a reply.
SHAPE_MAX = 8000
SHAPE_LINES = 200
LINE_MAX = 240
LINES_MOST = 6
FORMS = ("text", "code", "diagram")
EDIT_MAX = 2000
FILLING_S = 20


def load_spec(path, about=None):
    """The spec at `path` over `about` (what holds before the first turn writes it), its items each with their
    options."""
    try:
        with open(path) as f:
            spec = json.load(f)
    except (OSError, ValueError):
        spec = {}
    spec = dict(about or {}, **(spec if isinstance(spec, dict) else {}))
    spec["items"] = [dict(it, options=[str(o) for o in it.get("options") or [] if str(o).strip()])
                     for it in spec.get("items") or [] if isinstance(it, dict) and it.get("key")]
    spec["asking"] = spec.get("asking") if isinstance(spec.get("asking"), dict) else {}
    return spec


def calls(spec_path, key, since=0):
    """The calls on item `key` (None: on any) made since `since` (epoch seconds): [{key, choice, why, at}], oldest first."""
    return [c for c in _entries(spec_path, key, since) if c.get("choice")]


def _entries(spec_path, key, since):
    spec = load_spec(spec_path)
    try:
        with open(spec["file"]) as f:
            lines = f.read().splitlines()
    except (OSError, KeyError, TypeError):
        return []
    out = []
    for line in lines:
        try:
            c = json.loads(line)
        except ValueError:
            continue
        if isinstance(c, dict) and (key is None or c.get("key") == key) and float(c.get("at") or 0) >= since:
            out.append(c)
    return out


def changes(spec_path, key, since=0):
    """The changes proposed on item `key` since `since` (epoch seconds), oldest first."""
    return [c["change"] for c in _entries(spec_path, key, since) if isinstance(c.get("change"), dict)]


def steps(spec_path, key, since=0):
    """Flow's own steps offered in a chat since `since`, oldest first, each once."""
    return list(dict.fromkeys(c["step"] for c in _entries(spec_path, key, since) if c.get("step")))


def edits(spec_path, key, since=0):
    """The edits kept in a chat for when the code is free, oldest first, each once."""
    return list(dict.fromkeys(c["edit"] for c in _entries(spec_path, key, since) if c.get("edit")))


def append_call(spec, entry):
    """One call, appended whole (one write of one line), so two sessions' servers never mix their lines."""
    fd = os.open(spec["file"], os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        os.write(fd, (json.dumps(entry) + "\n").encode())
    finally:
        os.close(fd)


def _one_line(value, limit):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _same(a, b):
    norm = lambda s: re.sub(r"[\W_]+", " ", str(s or "")).strip().lower()  # noqa: E731
    return bool(norm(a)) and norm(a) == norm(b)


def _listed(words):
    return "; ".join("“%s”" % w for w in words)


CHANGE_TOOL = {
    "name": "propose_change",
    "description": (
        "Give Flow a change to what this conversation is about, worked out and ready for the user to say yes to: Flow "
        "shows it under your reply, as it is now beside as it would be, with Make this change and Not now, and makes it "
        "only once they click. Call it when the user asks for a change (their message starts with \"Change this:\", or "
        "\"make it return the total too\"), and when they settle on one while you talk (\"yes, let's do that\"). Never "
        "while they are asking, weighing or wondering (\"what if it returned the total?\"), and never for an idea of "
        "yours they have not taken up. Read the code or the plan first, so what you show is right. If what they asked "
        "could mean two really different things, ask them which instead. When they adjust it, call it again with the "
        "whole change as it stands now: the newest one replaces the last. It makes nothing by itself, so never say it is "
        "made."),
    "inputSchema": {"type": "object", "additionalProperties": False, "required": ["summary", "form", "before", "after"],
                    "properties": {
        "summary": {"type": "string", "description": (
            "What will be true once it is made, in one plain sentence someone who has not read the code understands "
            "(\"The export leaves out archived orders\"). Not an instruction, no file or function names.")},
        "form": {"type": "string", "enum": list(FORMS), "description": (
            "How the item is shown on the card, which is how the change is shown back: text for a sentence, code for "
            "JSON, a request and response, a table's columns, a command or a type, diagram for a Mermaid diagram.")},
        "language": {"type": "string", "description": "For code: its language, such as json, sql, typescript or bash."},
        "before": {"type": "string", "description": (
            "The item as it is now, in that form: the same sentence, the same JSON, the same diagram's Mermaid, word for "
            "word where it does not change, so only what changes differs. Only the part the change touches when the "
            "item is long. Empty when it is new. No code fences.")},
        "after": {"type": "string", "description": (
            "The same thing as it would be, whole, in the same form and order as `before`. Empty when it goes away. No "
            "code fences.")},
        "also_changes": {"type": "array", "items": {"type": "string"}, "description": (
            "What else changes because of it, one short plain line each (another screen, a test, a stored value). Empty "
            "when nothing does.")},
        "stays_the_same": {"type": "array", "items": {"type": "string"}, "description": (
            "What someone might think changes and does not, one short plain line each. Empty when nothing is worth "
            "saying.")},
        "breaks": {"type": "string", "description": (
            "Only when it breaks something people or programs use today, such as a published API's clients: who, and "
            "what they would have to do. Empty otherwise.")},
        "expect": {"type": "string", "description": (
            "One thing someone sees in the running app, or in a call's response, once it is made and not before: Flow's "
            "tests check it. Empty when nothing can be seen.")}}}}


CHANGE_SHOWN = ("Flow shows it under your reply, before and after, with Make this change and Not now. Say in one or two "
                "sentences what to know before choosing, without repeating what it shows, and never that it is made.")


def _shape(value):
    """An item's own text, as given: without the code fence or the blank lines around it."""
    lines = str(value or "").replace("\r\n", "\n").strip().split("\n") if str(value or "").strip().startswith("```") else None
    if lines and len(lines) > 1 and not lines[-1].strip("`") and len(lines[-1]) >= 3:
        value = "\n".join(lines[1:-1])
    return str(value or "").replace("\r\n", "\n").strip("\n").rstrip()


def _lines(value):
    items = value if isinstance(value, list) else [value] if isinstance(value, str) else []
    return [x for x in (_one_line(i, LINE_MAX) for i in items if isinstance(i, str)) if x][:LINES_MOST]


def change_call(args):
    """A propose_change call's change as Flow keeps it. Raises Refused for one it cannot show, saying what would do."""
    summary = _one_line(args.get("summary"), CHOICE_MAX)
    if not summary:
        raise Refused("say what will be true once it is made in `summary`, in one plain sentence.")
    form = args.get("form") if args.get("form") in FORMS else "text"
    before, after = _shape(args.get("before")), _shape(args.get("after"))
    if not before and not after:
        raise Refused("give the item as it would be in `after`, and as it is now in `before`.")
    if before == after:
        raise Refused("`before` and `after` are the same, so nothing would change: show the change in `after`.")
    if max(len(before), len(after)) > SHAPE_MAX or max(before.count("\n"), after.count("\n")) >= SHAPE_LINES:
        raise Refused("that is too long to read under a reply: give only the part that changes, in `before` and in "
                      "`after`.")
    out = {"summary": summary, "form": form, "before": before, "after": after,
           "also": _lines(args.get("also_changes")), "stays": _lines(args.get("stays_the_same")),
           "breaks": _one_line(args.get("breaks"), WHY_MAX), "expect": _one_line(args.get("expect"), LINE_MAX * 2)}
    if form == "code":
        out["language"] = re.sub(r"[^A-Za-z0-9+#_-]", "", str(args.get("language") or ""))[:20].lower()
    return out


# Flow's own steps a chat can put under its reply, and when each is the one to offer.
STEPS = {
    "push": "pushing this change's commits to its open pull request",
    "open_pr": "opening this change's pull request",
    "update_base": "bringing this change's branch up to date with its base branch",
    "run_tests": "Flow testing the change in the running app",
    "done_discussing": "Flow checking the edits made in this chat, once the user is done",
    "approve_plan": "approving the plan, or sending it for review first"}


def step_tool(names):
    return {"name": "offer_step", "description": (
        "Put one of Flow's own steps under your reply as its real button, for the user to click: %s. Call it when they "
        "ask for one of these (\"push it\", \"open the PR\", \"rebase on main\"), instead of doing it yourself, "
        "and not otherwise. It starts nothing by itself, so never say it is done." % "; ".join(
            "%s for %s" % (n, STEPS[n]) for n in names)),
        "inputSchema": {"type": "object", "additionalProperties": False, "required": ["step"], "properties": {
            "step": {"type": "string", "enum": list(names), "description": "Which step."}}}}


LATER_TOOL = {
    "name": "edit_later",
    "description": (
        "Keep an edit to this change's code that the user asked for, to be made by itself: Flow is working on the code "
        "right now, so you can't edit it, and as soon as it is free Flow has you make this edit in this chat. The user "
        "sees it waiting, with Cancel, and never has to ask again. Call it once for each edit they asked for, after "
        "reading what you need to be sure of it; not for an idea they have not agreed to."),
    "inputSchema": {"type": "object", "additionalProperties": False, "required": ["edit"], "properties": {
        "edit": {"type": "string", "description": (
            "The whole edit, so it can be made without asking them again: first what they asked for, in one plain "
            "sentence they will recognise, then anything you settled with them or found out that it needs.")}}}}


def chat_tools(spec):
    """A chat's tools: the plan's own chat only offers the plan's approval; one on the person's change has them all."""
    if spec.get("plan"):
        return [step_tool(["approve_plan"])]
    record = {
        "name": "record_decision",
        "description": (
            "Record a decision the user made in this chat, on this change's record: their answer to an open question, "
            "what to do about a finding, or a new answer to something decided before. This is the only way a decision is "
            "recorded; the card shows it under your reply and on its row. Call it only once they have decided (\"let's "
            "drop that one\", \"make it 30 days\", \"yes, do that\" to an answer you put to them), once for each "
            "item. Never while they are still weighing or asking, and never for your own recommendation they have not "
            "agreed to. If they change their mind, call it again: the newest counts."),
        "inputSchema": {"type": "object", "additionalProperties": False, "required": ["about", "choice", "why"],
                        "properties": {
            "about": {"type": "string", "description": (
                "What they decided: the question or the finding by its title, word for word as the plan, the findings or "
                "this chat's messages give it (or its key there).")},
            "choice": {"type": "string", "description": (
                "For a finding, what to do about it, word for word one of: Fix it; Drop; Later. For a question, their "
                "answer in a few words (an option's own words when it is one).")},
            "why": {"type": "string", "description": (
                "Why, in the user's own words, in one or two plain sentences; for Fix it, how they want it fixed when "
                "they said how. Empty when they gave none.")}}}}
    return [record, CHANGE_TOOL, step_tool([s for s in STEPS if s != "approve_plan"])] + (
        [LATER_TOOL] if spec.get("held") else [])


def tools(spec):
    noun = spec.get("noun") or "question"
    if noun == "chat":
        return chat_tools(spec)
    if noun == "change":
        return [CHANGE_TOOL]
    items = spec["items"]
    options = items[0]["options"] if items else [str(o) for o in spec.get("options") or []]
    fixed = any(it.get("fixed") for it in items) if items else bool(spec.get("fixed"))
    several = spec.get("several") or len(items) > 1
    if noun == "finding":
        what = ("Record the user's decision on the finding they are asking about, once they have made it here, as "
                "the finding's own buttons in the app would: Flow then shows the finding decided on its row, with this "
                "conversation as where it was decided. Call it only when they have decided (\"Let's drop it\", \"Fix "
                "it\", \"Comment on it\", \"Yes, do that\" to an answer you put to them). Never while they are still "
                "weighing it, asking about it or comparing ways, and never for your own recommendation they have not "
                "agreed to. Call it again if they change their mind later in the conversation: the newest call "
                "counts.")
    else:
        what = ("Record the user's choice on the question this conversation is about, once they have made it here: "
                "Flow then shows it on their card as their decision, with this conversation as its source. Call it "
                "only when they have chosen (\"Let's go with X\", \"Make it X\", \"Yes, do that\" to an answer you put "
                "to them). Never while they are still weighing it, asking about an option or comparing them, and never "
                "for your own recommendation they have not agreed to. Call it again if they change their mind later in "
                "the conversation: the newest call counts.")
    if fixed:
        choice = "The button they chose, word for word one of: %s." % "; ".join(options) if options else \
            "The button they chose, word for word, as this conversation's instructions name the buttons."
    else:
        choice = "What they chose, as a short answer to the question%s." % (
            " (one of: %s, word for word, when it is one of them)" % "; ".join(options) if options else "")
    why = (items[0].get("why") if items else spec.get("why")) or (
        "Why, in the user's own words from this conversation, in one or two plain sentences; empty when they gave no "
        "reason.")
    props = {"choice": {"type": "string", "description": choice}, "why": {"type": "string", "description": why}}
    if several:
        props["about"] = {"type": "string", "description": (
            "Which %s, by its title as the user's message names it (\"The user, about “<title>”: ...\")%s." % (
                noun, ": one of %s" % _listed(it.get("title") or it["key"] for it in items) if items else ""))}
    return [{"name": "record_decision", "description": what,
             "inputSchema": {"type": "object", "additionalProperties": False,
                             "required": ["choice", "why"] + (["about"] if several else []), "properties": props}}]


class Refused(Exception):
    pass


def call(spec, name, args, now=time.time):
    """One tool call against `spec`: (the call to append, the words for the agent). Raises Refused for a call it
    cannot take, saying what would do."""
    args = args if isinstance(args, dict) else {}
    noun = spec.get("noun") or "question"
    if noun == "chat":
        return chat_call(spec, name, args, now)
    if name != ("propose_change" if noun == "change" else "record_decision"):
        raise Refused("unknown tool %r" % name)
    items, asking = spec["items"], spec["asking"]
    if noun == "change":
        if not items:
            raise Refused("there is nothing to change in this conversation yet.")
        return {"key": items[0]["key"], "change": change_call(args), "at": now()}, CHANGE_SHOWN
    if not items:
        raise Refused("there is nothing to record in this conversation yet.")
    about = _one_line(args.get("about"), TITLE_MAX)
    titles = _listed(it.get("title") or it["key"] for it in items)
    if about:
        item = next((it for it in items if it["key"] == about or _same(it.get("title"), about)), None)
        if item is None and len(items) == 1:
            item = items[0]
        if item is None:
            raise Refused("say which %s in `about`, by its title: one of %s." % (noun, titles))
    elif len(items) == 1:
        item = items[0]
    else:
        asked = [it for it in items if it["key"] in asking]
        if len(asked) != 1:
            raise Refused("say which %s in `about`, by its title as the user's message names it: one of %s."
                          % (noun, titles))
        item = asked[0]
    if len(items) > 1 and item["key"] not in asking:
        raise Refused("only the %s the user's message is about is recorded here: they decide “%s” in its own "
                      "conversation or on its row." % (noun, item.get("title") or item["key"]))
    choice = _one_line(args.get("choice"), CHOICE_MAX)
    if not choice:
        raise Refused("say what the user chose.")
    # The option's own words when it is one, whatever its case or spacing.
    match = next((o for o in item["options"] if o.strip().lower() == choice.lower()), None)
    if item.get("fixed") and match is None:
        raise Refused("`choice` is one of the %s's buttons, word for word: %s." % (noun, "; ".join(item["options"])))
    choice = match or choice
    entry = {"key": item["key"], "choice": choice, "why": _one_line(args.get("why"), WHY_MAX), "at": now()}
    return entry, ("Recorded: %s. It shows on the card when this reply ends; tell the user in one line what was "
                   "recorded." % choice)


def chat_call(spec, name, args, now=time.time):
    """One call of a chat's tools (chat_tools): (the call to append, the words for the agent)."""
    key = spec.get("key") or "chat"
    if name not in {t["name"] for t in chat_tools(spec)}:
        raise Refused("unknown tool %r" % name)
    if name == "propose_change":
        return {"key": key, "change": change_call(args), "at": now()}, CHANGE_SHOWN
    if name == "offer_step":
        step = args.get("step")
        if step not in STEPS or spec.get("plan") and step != "approve_plan":
            raise Refused("`step` is one of the steps this tool names.")
        why_not = (spec.get("steps") or {}).get(step)
        if why_not:
            raise Refused("not offered: %s" % why_not)
        return {"key": key, "step": step, "at": now()}, (
            "Its button shows under your reply. Say in one line that they can click it, and never that it is done.")
    if name == "edit_later":
        edit = re.sub(r"[ \t]+", " ", str(args.get("edit") or "")).strip()[:EDIT_MAX]
        if not edit:
            raise Refused("say the whole edit in `edit`.")
        return {"key": key, "edit": edit, "at": now()}, (
            "Kept: you make it in this chat as soon as the code is free. Tell the user in one line that it waits for "
            "that and will be made by itself.")
    about = _one_line(args.get("about"), TITLE_MAX)
    items = spec["items"]
    if not about:
        raise Refused("say what they decided in `about`, by its title.")
    # What is open first: a title that says an open question and an old answer alike is about the open one.
    item = next((it for it in items if it["key"] == about or about in (it.get("ids") or [])), None) or next(
        (it for it in items if any(_same(n, about) for n in _names(it))), None)
    if item is None:
        near = [it for it in items if any(_alike(n, about) for n in _names(it))]
        item = near[0] if len(near) == 1 else None
        if item is None:
            listed = near or [it for it in items if it.get("open")] or items
            raise Refused("nothing on this change is called “%s”. %s" % (about, (
                "Give one of these titles, word for word: %s." % _listed(
                    it.get("title") or it["key"] for it in listed[:20])) if listed else
                "There is nothing on its record to decide; for a change to what it does or how it's built, use "
                "propose_change."))
    choice = _one_line(args.get("choice"), CHOICE_MAX)
    if not choice:
        raise Refused("say what the user chose in `choice`.")
    match = next((o for o in item["options"] if o.strip().lower() == choice.lower()), None)
    if item.get("fixed") and match is None:
        raise Refused("for a finding, `choice` is word for word one of: %s." % "; ".join(item["options"]))
    choice = match or choice
    return {"key": item["key"], "choice": choice, "why": _one_line(args.get("why"), WHY_MAX), "at": now()}, (
        "Recorded on “%s”: %s. The card shows it under your reply; say it in a few words.%s" % (
            item.get("title") or item["key"], choice, (item.get("then") or {}).get(choice, "")))


def _names(item):
    """What an item can be called: its title, and what else it is known by."""
    return [n for n in [item.get("title")] + list(item.get("also") or []) if n]


def _alike(title, about):
    norm = lambda s: re.sub(r"[\W_]+", " ", str(s or "")).strip().lower()  # noqa: E731
    a, b = norm(title), norm(about)
    return bool(a and b) and len(min(a, b, key=len)) >= 8 and (a in b or b in a)


def filled(spec_path, about, name):
    """The spec for one call: a chat's items are still being written as its turn starts (`filling`), so a decision
    waits for them, a moment."""
    until = time.time() + FILLING_S
    while True:
        spec = load_spec(spec_path, about)
        if name == "propose_change" or not spec.get("filling") or time.time() > until:
            return spec
        time.sleep(0.1)


def answer(spec_path, msg, about=None):
    """The reply to one JSON-RPC message, or None for a notification."""
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        asked = (msg.get("params") or {}).get("protocolVersion")
        result = {"protocolVersion": asked or VERSION, "capabilities": {"tools": {}},
                  "serverInfo": {"name": "decide", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": tools(load_spec(spec_path, about))}
    elif method == "tools/call":
        p = msg.get("params") or {}
        spec = filled(spec_path, about, p.get("name"))
        try:
            entry, text = call(spec, p.get("name"), p.get("arguments"))
            append_call(spec, entry)
            result = {"content": [{"type": "text", "text": text}]}
        except Refused as e:
            result = {"content": [{"type": "text", "text": str(e)}], "isError": True}
        except (OSError, KeyError, TypeError) as e:
            result = {"content": [{"type": "text", "text": "Flow could not record it (%s): tell the user it was not "
                                                           "recorded, so they decide it on the card."
                                                           % (getattr(e, "strerror", None) or e)}],
                      "isError": True}
    elif method == "ping":
        result = {}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def serve(spec_path, about=None, stdin=None, stdout=None):
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        if not isinstance(msg, dict):
            continue
        reply = answer(spec_path, msg, about)
        if reply is not None:
            stdout.write(json.dumps(reply) + "\n")
            stdout.flush()


if __name__ == "__main__":
    argv = sys.argv[1:]
    if len(argv) not in (2, 4) or argv[0] != "--spec" or (len(argv) == 4 and argv[2] != "--about"):
        sys.stderr.write("usage: flowdecidemcp.py --spec <spec.json> [--about <json>]\n")
        sys.exit(2)
    try:
        given = json.loads(argv[3]) if len(argv) == 4 else {}
    except ValueError:
        given = {}
    serve(argv[1], given if isinstance(given, dict) else {})
