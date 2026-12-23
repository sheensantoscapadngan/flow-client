#!/usr/bin/env python3
"""The test pass's own reporting channel: a tiny MCP server (stdio, JSON-RPC, one JSON object per line) that the tester
calls to say which scenario it starts and what came of it, so the card follows the pass exactly instead of reading it
from the tester's free text.

bin/flow (run_test) writes a spec next to the task's other files and adds this server to the test pass's MCP config
as `flow`, beside the browser; Claude gets it through --mcp-config, Codex through its mcp_servers (lib/flowrunners.py,
from the same config). The spec: {"pass": <this pass's token>, "file": <where to write>, "scenarios": [{id, name}],
"listed": bool (the pass has a list to work through), "scoped": bool (it first chooses what to rerun)}.

Tools (each a schema the tester cannot get wrong: an id of this pass, a result from four words):
- scenario_started(id, name): it starts on a scenario.
- scenario_result(id, result, summary): pass, fail, needs-you or untestable, with one line of what it saw.
- step_started(id, name): it starts the next step of a browser scenario (the step's name as the report's `steps`
  gives it), so the scenario's recording groups its browser actions under the steps a person reads.
lib/flowreplay.py reads these calls from the pass's stream too: a scenario with no video is recorded from its
scenario_started to its scenario_result.
- scenarios_chosen(rerun, keep): a scoped retest's choice, before its first scenario (only when the spec is scoped).

Each call rewrites the file atomically (lib/flowscenarios.py reported() reads it): {"pass", "updated" (epoch),
"chosen": {"rerun": [ids], "keep": {id: why}} | null, "order": [ids], "current": id | null,
"scenarios": {id: {"name", "started" (epoch), "result" | null, "summary" | null, "ended" (epoch) | null,
"step" (the step it is on, from step_started)?}}}.
The markdown progress file the tester keeps stays: it is how a stopped pass continues, and the card's fallback for a
tester that never calls these (an older engine, another tool).
"""
import json
import os
import re
import sys
import tempfile
import time

RESULTS = ("pass", "fail", "needs-you", "untestable")
# A scenario the plan or the person has (T, H), or one the pass adds (X); B: a Before pass's check (lib/flowbefore.py).
ID = re.compile(r"^[THXB]\d+$")
NAME_MAX = 120
SUMMARY_MAX = 300
VERSION = "2025-06-18"


def load_spec(path):
    with open(path) as f:
        spec = json.load(f)
    spec["scenarios"] = [{"id": str(s.get("id")).upper(), "name": s.get("name")}
                         for s in spec.get("scenarios") or [] if isinstance(s, dict) and s.get("id")]
    return spec


def fresh_state(spec):
    return {"pass": spec.get("pass"), "updated": time.time(), "chosen": None, "order": [], "current": None,
            "scenarios": {}}


def read_state(spec):
    """This pass's state so far: the file when it is this pass's (a restarted server continues it), else empty."""
    try:
        with open(spec["file"]) as f:
            state = json.load(f)
        if isinstance(state, dict) and state.get("pass") == spec.get("pass"):
            return state
    except (OSError, ValueError, KeyError):
        pass
    return fresh_state(spec)


def write_state(spec, state):
    state["updated"] = time.time()
    path = spec["file"]
    fd, tmp = tempfile.mkstemp(prefix=".reported-", dir=os.path.dirname(os.path.abspath(path)))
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


def _one_line(value, limit):
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit] or None


def known_ids(spec):
    return [s["id"] for s in spec["scenarios"]]


def tools(spec):
    """The tools as tools/list gives them: the ids this pass has named in each id's description, so the tester picks
    from them."""
    ids = known_ids(spec)
    named = "; ".join("%s %s" % (s["id"], s["name"]) if s.get("name") else s["id"] for s in spec["scenarios"])
    id_words = ("The scenario's id: one of this pass's (%s), or the next X id for a scenario you add." % named
                if ids else "The scenario's id: T1, T2, ... in the order you take them, or X1, X2, ... for ones you add.")
    sid = {"type": "string", "pattern": r"^[THXBthxb][0-9]+$", "description": id_words}
    out = [
        {"name": "scenario_started",
         "description": "Call this right before you start a scenario (after the app is set up), so the card shows "
                        "which one you are on: what the browser does until its scenario_result is recorded as this "
                        "scenario's. Call it again if you restart the scenario.",
         "inputSchema": {"type": "object", "additionalProperties": False, "required": ["id", "name"], "properties": {
             "id": sid,
             "name": {"type": "string", "description": "The scenario's name in plain words, as the plan or the "
                                                       "report names it (\"Sign up with an email\")."}}}},
        {"name": "scenario_result",
         "description": "Call this as soon as a scenario's result is known, before you start the next one, so the "
                        "card counts it. Also append its line to the progress file as before.",
         "inputSchema": {"type": "object", "additionalProperties": False, "required": ["id", "result", "summary"],
                         "properties": {
                             "id": sid,
                             "result": {"type": "string", "enum": list(RESULTS),
                                        "description": "pass, fail, needs-you (a step only the person can do) or "
                                                       "untestable."},
                             "summary": {"type": "string", "description": "One plain line of what you saw."}}}},
        {"name": "step_started",
         "description": "In a scenario you run in the browser, call this right before each step you will list in its "
                        "`steps` (\"open the Invoices page\", \"save the invoice\"), with the step's name exactly as you "
                        "will write it there, so Flow can replay the test step by step.",
         "inputSchema": {"type": "object", "additionalProperties": False, "required": ["id", "name"], "properties": {
             "id": sid,
             "name": {"type": "string", "description": "The step's name, as the scenario's `steps` will give it."}}}},
    ]
    if spec.get("scoped"):
        out.append({
            "name": "scenarios_chosen",
            "description": "A retest that reruns only what the changes could affect: call this once you have chosen, "
                           "before your first scenario, with every scenario you rerun and every one you keep (the "
                           "same choice you write in the progress file).",
            "inputSchema": {"type": "object", "additionalProperties": False, "required": ["rerun", "keep"],
                            "properties": {
                                "rerun": {"type": "array", "items": sid},
                                "keep": {"type": "array", "items": {
                                    "type": "object", "required": ["id", "why"], "additionalProperties": False,
                                    "properties": {"id": sid, "why": {"type": "string"}}}}}}})
    return out


class Refused(Exception):
    pass


def _id(spec, value):
    sid = str(value or "").strip().upper()
    if not ID.match(sid):
        ids = known_ids(spec)
        raise Refused("%r is not a scenario id. Use %s." % (value, ", ".join(ids) + ", or the next X id" if ids else
                                                             "T1, T2, ... or X1, X2, ..."))
    return sid


def call(spec, state, name, args):
    """Applies one tool call to `state`; returns the words for the tester. Raises Refused for a call it cannot take."""
    args = args if isinstance(args, dict) else {}
    names = {s["id"]: s.get("name") for s in spec["scenarios"]}
    now = time.time()
    if name == "scenario_started":
        sid = _id(spec, args.get("id"))
        sc = state["scenarios"].setdefault(sid, {})
        sc.update({"name": names.get(sid) or _one_line(args.get("name"), NAME_MAX) or sc.get("name"),
                   "started": now, "result": None, "summary": None, "ended": None})
        if sid not in state["order"]:
            state["order"].append(sid)
        state["current"] = sid
        return "Noted: %s started." % sid
    if name == "scenario_result":
        sid = _id(spec, args.get("id"))
        result = str(args.get("result") or "").strip().lower().replace(" ", "-").replace("_", "-")
        if result not in RESULTS:
            raise Refused("result must be one of %s, not %r." % (", ".join(RESULTS), args.get("result")))
        sc = state["scenarios"].setdefault(sid, {"name": names.get(sid), "started": None})
        sc.update({"result": result, "summary": _one_line(args.get("summary"), SUMMARY_MAX), "ended": now})
        if not sc.get("name"):
            sc["name"] = names.get(sid)
        if sid not in state["order"]:
            state["order"].append(sid)
        if state.get("current") == sid:
            state["current"] = None
        return "Noted: %s %s." % (sid, result)
    if name == "step_started":
        sid = _id(spec, args.get("id"))
        step = _one_line(args.get("name"), NAME_MAX)
        if not step:
            raise Refused("name the step, as the scenario's `steps` will give it.")
        if isinstance(state["scenarios"].get(sid), dict):
            state["scenarios"][sid]["step"] = step
        return "Noted: %s, %s." % (sid, step)
    if name == "scenarios_chosen" and spec.get("scoped"):
        rerun = list(dict.fromkeys(_id(spec, i) for i in args.get("rerun") or []))
        keep = {}
        for k in args.get("keep") or []:
            if isinstance(k, dict):
                keep[_id(spec, k.get("id"))] = _one_line(k.get("why"), SUMMARY_MAX)
        state["chosen"] = {"rerun": rerun, "keep": keep}
        return "Noted: rerunning %s." % (", ".join(rerun) or "none")
    raise Refused("unknown tool %r" % name)


def answer(spec, state, msg):
    """The reply to one JSON-RPC message, or None for a notification."""
    method, mid = msg.get("method"), msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        asked = (msg.get("params") or {}).get("protocolVersion")
        result = {"protocolVersion": asked or VERSION, "capabilities": {"tools": {}},
                  "serverInfo": {"name": "flow", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": tools(spec)}
    elif method == "tools/call":
        p = msg.get("params") or {}
        try:
            text = call(spec, state, p.get("name"), p.get("arguments"))
            write_state(spec, state)
            result = {"content": [{"type": "text", "text": text}]}
        except Refused as e:
            result = {"content": [{"type": "text", "text": str(e)}], "isError": True}
        except OSError as e:
            result = {"content": [{"type": "text", "text": "Flow could not record it (%s); carry on, and keep the "
                                                           "progress file up to date." % e.strerror}], "isError": True}
    elif method == "ping":
        result = {}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": "method not found"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def serve(spec_path, stdin=None, stdout=None):
    stdin, stdout = stdin or sys.stdin, stdout or sys.stdout
    spec = load_spec(spec_path)
    state = read_state(spec)
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        reply = answer(spec, state, msg) if isinstance(msg, dict) else None
        if reply is not None:
            stdout.write(json.dumps(reply) + "\n")
            stdout.flush()


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--spec":
        sys.stderr.write("usage: flowtestmcp.py --spec <spec.json>\n")
        sys.exit(2)
    serve(sys.argv[2])
