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
    """The calls on item `key` made since `since` (epoch seconds): [{key, choice, why, at}], oldest first."""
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
        if isinstance(c, dict) and c.get("key") == key and c.get("choice") and float(c.get("at") or 0) >= since:
            out.append(c)
    return out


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


def tools(spec):
    noun = spec.get("noun") or "question"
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
    if name != "record_decision":
        raise Refused("unknown tool %r" % name)
    items, asking = spec["items"], spec["asking"]
    noun = spec.get("noun") or "question"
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
        spec = load_spec(spec_path, about)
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
