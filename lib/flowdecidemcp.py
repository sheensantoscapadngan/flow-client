#!/usr/bin/env python3
"""A decision's own thread's way to record what the person chose there: a tiny MCP server (stdio, JSON-RPC, one JSON
object per line) with one tool, so the choice reaches the card as a structured call the thread agent makes, never by
reading the agent's words for it.

bin/flow (cmd_thread, thread_decide) writes a spec in the card's threads/decide folder and adds this server to the
thread's turn as `decide` (Claude through --mcp-config, another tool through its own MCP settings, lib/flowrunners.py).
The spec:
{"turn": <this turn's token>, "file": <where calls are written>, "question": <what is decided>, "options": [...]}.

Tool:
- record_decision(choice, why): the person has made the choice in this conversation: what they chose, and why in their
  own words.

Each call rewrites the file atomically: {"turn", "calls": [{"choice", "why", "at" (epoch)}]}. After the turn, bin/flow
records the last call as the person's decision on the card, with the conversation as its source (thread_decided).
"""
import json
import os
import re
import sys
import tempfile
import time

VERSION = "2025-06-18"
CHOICE_MAX = 300
WHY_MAX = 1000


def load_spec(path):
    with open(path) as f:
        spec = json.load(f)
    spec["options"] = [str(o) for o in spec.get("options") or [] if str(o).strip()]
    return spec


def read_calls(spec):
    """This turn's calls so far: the file's when it is this turn's (a restarted server continues it), else none."""
    try:
        with open(spec["file"]) as f:
            state = json.load(f)
        if isinstance(state, dict) and state.get("turn") == spec.get("turn") and isinstance(state.get("calls"), list):
            return state
    except (OSError, ValueError, KeyError):
        pass
    return {"turn": spec.get("turn"), "calls": []}


def write_calls(spec, state):
    path = spec["file"]
    fd, tmp = tempfile.mkstemp(prefix=".decided-", dir=os.path.dirname(os.path.abspath(path)))
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(state, f, indent=1)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def calls(spec_path):
    """The calls the turn named by the spec at `spec_path` made: [{choice, why, at}], oldest first; [] for none."""
    try:
        return read_calls(load_spec(spec_path))["calls"]
    except (OSError, ValueError):
        return []


def tools(spec):
    options = "; ".join(spec["options"])
    return [{
        "name": "record_decision",
        "description": (
            "Record the user's choice on the question this conversation is about, once they have made it here: Flow "
            "then shows it on their card as their decision, with this conversation as its source. Call it only when "
            "they have chosen (\"Let's go with X\", \"Make it X\", \"Yes, do that\" to an answer you put to them). "
            "Never while they are still weighing it, asking about an option or comparing them, and never for your own "
            "recommendation they have not agreed to. Call it again if they change their mind later in the "
            "conversation: the newest call counts."),
        "inputSchema": {"type": "object", "additionalProperties": False, "required": ["choice", "why"], "properties": {
            "choice": {"type": "string", "description": "What they chose, as a short answer to the question%s." % (
                " (one of: %s, word for word, when it is one of them)" % options if options else "")},
            "why": {"type": "string", "description": "Why, in the user's own words from this conversation, in one "
                                                     "or two plain sentences; empty when they gave no reason."}}}}]


class Refused(Exception):
    pass


def _one_line(value, limit):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def call(spec, state, name, args):
    """Applies one tool call to `state`; returns the words for the agent. Raises Refused for a call it cannot take."""
    args = args if isinstance(args, dict) else {}
    if name != "record_decision":
        raise Refused("unknown tool %r" % name)
    choice = _one_line(args.get("choice"), CHOICE_MAX)
    if not choice:
        raise Refused("say what the user chose.")
    # The option's own words when it is one, whatever its case or spacing.
    choice = next((o for o in spec["options"] if o.strip().lower() == choice.lower()), choice)
    state["calls"].append({"choice": choice, "why": _one_line(args.get("why"), WHY_MAX), "at": time.time()})
    return "Recorded: %s. It shows on the card when this reply ends; tell the user in one line what was recorded." % choice


def answer(spec, state, msg):
    """The reply to one JSON-RPC message, or None for a notification."""
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        asked = (msg.get("params") or {}).get("protocolVersion")
        result = {"protocolVersion": asked or VERSION, "capabilities": {"tools": {}},
                  "serverInfo": {"name": "decide", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": tools(spec)}
    elif method == "tools/call":
        p = msg.get("params") or {}
        try:
            text = call(spec, state, p.get("name"), p.get("arguments"))
            write_calls(spec, state)
            result = {"content": [{"type": "text", "text": text}]}
        except Refused as e:
            result = {"content": [{"type": "text", "text": str(e)}], "isError": True}
        except OSError as e:
            result = {"content": [{"type": "text", "text": "Flow could not record it (%s): tell the user it was not "
                                                           "recorded, so they record it on the card." % e.strerror}],
                      "isError": True}
    elif method == "ping":
        result = {}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def serve(spec_path, stdin=None, stdout=None):
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    spec = load_spec(spec_path)
    state = read_calls(spec)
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
        if msg.get("method") == "tools/call":
            # A session kept between turns keeps this server too: each turn's spec names its own turn.
            try:
                fresh = load_spec(spec_path)
            except (OSError, ValueError):
                fresh = spec
            if fresh.get("turn") != spec.get("turn"):
                spec, state = fresh, read_calls(fresh)
        reply = answer(spec, state, msg)
        if reply is not None:
            stdout.write(json.dumps(reply) + "\n")
            stdout.flush()


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--spec":
        sys.stderr.write("usage: flowdecidemcp.py --spec <spec.json>\n")
        sys.exit(2)
    serve(sys.argv[2])
