#!/usr/bin/python3
"""What an agent is doing, in plain words (lib/flowactivity.py), and what text mode printed, rebuilt from a stream
(lib/flowrunners.py TextOutput): python3 tests/activity_test.py

Pure: invented events only, nothing runs a tool; files go to a temp folder. tests/run.py activity_stream_test runs
Flow's agents (the stand-ins) end to end and reads their activity files."""
import json
import os
import re
import shutil
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowactivity as fa  # noqa: E402
import flowrunners as fr  # noqa: E402

TMP = tempfile.mkdtemp(prefix="flow-activity-")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def tool(name, inp, tid="toolu_1"):
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": name, "input": inp}]}}


def said(text):
    return {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}


def one(ev):
    out = [x for x in fa.actions(ev, {}) if "text" in x]
    return (out[0]["kind"], out[0]["text"]) if out else None


def tools_test():
    print("== tools: each tool call in plain words, file base names only")
    cases = [
        (("Read", {"file_path": "/Users/acme/shop/src/orders.ts"}), ("read", "Reading orders.ts")),
        (("Read", {}), ("read", "Reading a file")),
        (("Edit", {"file_path": "/work/shop/orders.ts"}), ("edit", "Editing orders.ts")),
        (("Write", {"file_path": "docs/guide.md"}), ("edit", "Editing guide.md")),
        (("MultiEdit", {"file_path": "orders.ts"}), ("edit", "Editing orders.ts")),
        (("NotebookEdit", {"notebook_path": "/w/shop/sales.ipynb"}), ("edit", "Editing sales.ipynb")),
        (("Bash", {"command": "npm test -- orders", "description": "Run the orders tests"}),
         ("run", "Running the orders tests")),
        (("Bash", {"command": "cd /w/shop && npx vitest run src/orders.test.ts"}), ("run", "Running the tests")),
        (("Bash", {"command": "python3 -m pytest -q tests/test_orders.py"}), ("run", "Running the tests")),
        (("Bash", {"command": "python3 tests/run.py signin_test"}), ("run", "Running the tests")),
        (("Bash", {"command": "go test ./..."}), ("run", "Running the tests")),
        (("Bash", {"command": "cargo test"}), ("run", "Running the tests")),
        (("Bash", {"command": "npx playwright test e2e/orders.spec.ts"}), ("run", "Running the tests")),
        (("Bash", {"command": "npm ci"}), ("run", "Installing packages")),
        (("Bash", {"command": "pip install -r requirements.txt"}), ("run", "Installing packages")),
        (("Bash", {"command": "npm install && npm test"}), ("run", "Running the tests")),
        (("Bash", {"command": "npm run build"}), ("run", "Building the app")),
        (("Bash", {"command": "tsc --noEmit"}), ("run", "Building the app")),
        (("Bash", {"command": "git log --oneline -5"}), ("run", "Checking the history")),
        (("Bash", {"command": "git diff main...HEAD -- orders.ts"}), ("run", "Checking the history")),
        (("Bash", {"command": "git add -A && git commit -m 'fix: tax'"}), ("run", "Committing")),
        (("Bash", {"command": "sed -n '1,40p' /w/shop/src/orders.ts"}), ("read", "Reading orders.ts")),
        (("Bash", {"command": "rg -n total src"}), ("search", "Searching the code")),
        (("Bash", {"command": "curl -s https://example.com/api/orders/42"}), ("run", "Running a command")),
        (("Bash", {"command": "FOO=1 ./scripts/seed.sh --orders 3"}), ("run", "Running a command")),
        (("Bash", {}), ("run", "Running a command")),
        (("Bash", {"command": "ls", "description": "  "}), ("search", "Searching the code")),
        (("Grep", {"pattern": "total"}), ("search", "Searching the code")),
        (("Glob", {"pattern": "**/*.ts"}), ("search", "Searching the code")),
        (("WebSearch", {"query": "acme tax rules"}), ("web", "Searching the web")),
        (("WebFetch", {"url": "https://example.com/docs"}), ("web", "Reading a web page")),
        (("mcp__claude-in-chrome__computer", {"action": "left_click"}), ("browser", "Using the app in the browser")),
        (("mcp__playwright__browser_navigate", {"url": "http://localhost:8100/orders/42"}),
         ("browser", "Using the app in the browser")),
        (("Task", {"description": "look at orders"}), ("helper", "Handing part of it to a helper")),
        (("Agent", {}), ("helper", "Handing part of it to a helper")),
        (("TodoWrite", {"todos": [{"content": "Read orders.ts", "activeForm": "Reading orders.ts", "status": "completed"},
                                  {"content": "Add the tax", "activeForm": "Adding the tax", "status": "in_progress"}]}),
         ("plan", "Adding the tax")),
        (("TodoWrite", {"todos": [{"content": "Add the tax to the order total", "status": "in_progress"}]}),
         ("plan", "Add the tax to the order total")),
        # Its own words name a file: not plain, so what the call is.
        (("TodoWrite", {"todos": [{"content": "Add the tax to /w/shop/orders.ts", "status": "in_progress"}]}),
         ("plan", "Updating its plan")),
        (("TodoWrite", {"todos": [{"content": "x", "status": "completed"}]}), ("plan", "Updating its plan")),
        (("TodoWrite", {"todos": "not a list"}), ("plan", "Updating its plan")),
        (("mcp__acme-tracker__get_issue", {"key": "ABC-123"}), ("run", "Using a connected tool")),
        (("SomethingNew", {"x": 1}), ("run", "Working")),
        (("Read", "not a dict"), ("read", "Reading a file")),
    ]
    for (name, inp), want in cases:
        got = one(tool(name, inp))
        check(got == want, "%s %s -> %s (got %s)" % (name, json.dumps(inp)[:60], want, got))


def words_test():
    print("== words: the agent's own text as its first sentence, never raw")
    cases = [
        ("I'll look at `orders.ts` first. Then I'll add the tax.", "I'll look at orders.ts first."),
        ("## Plan\n\nRead /Users/acme/shop/src/orders.ts and add the tax.", "Read orders.ts and add the tax."),
        ("# Security review", "Security review"),
        ("**Done**: the total includes the tax now.\n\nMore.", "Done: the total includes the tax now."),
        ("- [x] Edit ~/shop/orders.ts now", "Edit orders.ts now"),
        ("See [the docs](https://example.com/docs/tax) for more", "See the docs for more"),
        ("Checking https://example.com/orders/42 now", "Checking example.com now"),
        ("The route /orders/42 returns 404", "The route /orders/42 returns 404"),
        ("Use e.g. the shop total. Then more", "Use e.g. the shop total."),
        ("Caf\u00e9 \u2713 \u2014 \u00fcnicode is fine! More here", "Caf\u00e9 \u2713 \u2014 \u00fcnicode is fine!"),
        ("```json\n{\"total\": 42}\n```", None),
        ("{\"total\": 42}", None),
        ("| a | b |\n|---|---|", None),
        ("```ts\nconst x = 1\n```\nNow the tests pass.", "Now the tests pass."),
        ("```ts\nunclosed fence", None),
        ("", None),
        ("   \n\n  ", None),
        ("12345", None),
        ("Let me check:", "Let me check"),
        (None, None),
        (42, None),
    ]
    for text, want in cases:
        got = fa.first_sentence(text)
        check(got == want, "%r -> %r (got %r)" % (str(text)[:50], want, got))
    huge = "word " * 50000
    got = fa.first_sentence(huge)
    check(got is not None and len(got) <= fa.SAY_MAX and got.endswith("\u2026"), "a huge text is cut to %d (%d)"
          % (fa.SAY_MAX, len(got or "")))
    got = fa.first_sentence("x" * 500)
    check(len(got) <= fa.SAY_MAX, "one long word is cut too")
    check(one(said("Adding the tax to the total.")) == ("say", "Adding the tax to the total."), "the agent's text is a say")
    check(one(said("Adding the tax to orders.ts.")) is None, "its words naming a file are not plain: left out")
    check(one(said("```\nonly code\n```")) is None, "only code says nothing")
    check(one({"type": "assistant", "message": {"content": [{"type": "thinking", "thinking": "hmm"}]}}) is None,
          "thinking is not shown")
    check(one({"type": "assistant", "error": "authentication_failed", "is_api_error_message": True,
               "message": {"model": "<synthetic>", "content": [{"type": "text", "text": "Not logged in"}]}}) is None,
          "Claude Code's own error put as a message is not the agent's words (its result says it)")


def mapping_test():
    print("== mapping: open and close, results, odd events")
    state = {}
    out = fa.actions(tool("Bash", {"command": "npm test"}, "t1"), state)
    check(out == [{"text": "Running the tests", "kind": "run", "open": "t1"}] and state["open"] == ["t1"],
          "a tool call is open until its result comes")
    out = fa.actions({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1",
                                                                "content": "ok"}]}}, state)
    check(out == [{"close": "t1"}] and state["open"] == [], "its result closes it")
    fa.actions(tool("Read", {"file_path": "a.ts"}, "t2"), state)
    out = fa.actions({"type": "result", "subtype": "success", "is_error": False, "result": "done"}, state)
    check(out == [{"close": "t2"}, {"text": "Finished", "kind": "done", "open": None}],
          "the result closes what is still open, then says Finished")
    errors = [
        ({"type": "result", "subtype": "success", "is_error": True, "result": "Not logged in \u00b7 Please run /login"},
         "Stopped: the sign-in has ended"),
        ({"type": "result", "is_error": True, "result": "You've hit your limit \u00b7 resets 3pm"},
         "Stopped: the usage limit is reached"),
        ({"type": "result", "is_error": True, "result": "API Error: 529 overloaded_error"}, "Stopped: the service is too busy"),
        ({"type": "result", "subtype": "error_during_execution", "errors": ["something odd"]}, "Stopped on an error"),
        ({"type": "result", "subtype": "error_max_turns"}, "Stopped on an error"),
        ({"type": "result", "is_error": True, "result": "Reconnecting... 2/5"}, "Reconnecting to the service"),
    ]
    for ev, want in errors:
        got = [x for x in fa.actions(ev, {}) if "text" in x]
        check(got == [{"text": want, "kind": "error", "open": None}], "%s -> %s (got %s)" % (ev.get("result") or
                                                                                         ev.get("subtype"), want, got))
    odd = [None, "text", 42, [], {}, {"type": "assistant"}, {"type": "assistant", "message": "x"},
           {"type": "assistant", "message": {"content": "x"}}, {"type": "assistant", "message": {"content": [None, 1]}},
           {"type": "user", "message": {"content": [{"type": "tool_result"}]}}, {"type": "system", "subtype": "init"},
           {"type": "stream_event"}, {"type": "flow_output", "text": "plain"}]
    check(all(fa.actions(ev, {}) == [] for ev in odd), "odd and partial events say nothing, and never raise")
    out = fa.actions(tool("Read", {"file_path": "a.ts"}, None), {})
    check(out == [{"text": "Reading a.ts", "kind": "read", "open": None}], "a tool call without an id is not left open")


def writer_test():
    print("== writer: the activity file, one JSON line each, flushed as it goes")
    path = os.path.join(TMP, "implement-20261218-101500.activity.jsonl")
    check(fa.path_for(os.path.join(TMP, "implement-20261218-101500.log")) == path, "the file sits beside the log")
    clock = iter([100.0, 100.5, 101.0, 102.25, 103.0, 104.0, 105.0, 106.0])
    w = fa.Writer(path, tool="claude", clock=lambda: next(clock))
    w.line(json.dumps({"type": "system", "subtype": "init", "session_id": "s"}))
    w.line(json.dumps(tool("Edit", {"file_path": "/w/shop/orders.ts"}, "t1")))
    check([json.loads(l) for l in open(path)] == [{"t": 100.0, "text": "Editing orders.ts", "kind": "edit", "open": "t1"}],
          "an action is in the file as soon as it happens")
    w.line("not json at all\n")
    w.line("")
    w.line(json.dumps(said("It\u2019s done.")))
    w.end()
    lines = [json.loads(l) for l in open(path, encoding="utf-8")]
    check(lines[1:] == [{"t": 100.5, "text": "It\u2019s done.", "kind": "say", "open": None},
                        {"t": 101.0, "close": "t1"}],
          "non-JSON lines are left out, unicode kept, and the end closes what is still open: %s" % lines)
    w = fa.Writer(path, clock=lambda: 200.0)
    w.event(said("Again."))
    w.end()
    check([json.loads(l)["text"] for l in open(path)] == ["Again."], "a new run of the same name starts the file afresh")
    w = fa.Writer(os.path.join(TMP, "no-such-folder", "x.activity.jsonl"))
    w.event(said("Fine."))
    w.end()
    check(True, "a file that can't be written never fails the run")
    w = fa.Writer(os.path.join(TMP, "codex.activity.jsonl"), tool="codex")
    evs = w.line(json.dumps({"type": "item.started", "item": {"id": "c1", "type": "command_execution",
                                                              "command": "/bin/zsh -lc 'npm test'"}}),
                 convert=fr.runner("codex").events)
    w.line(json.dumps({"type": "item.completed", "item": {"id": "c1", "type": "command_execution",
                                                          "command": "/bin/zsh -lc 'npm test'", "exit_code": 0}}),
           convert=fr.runner("codex").events)
    w.line(json.dumps({"type": "item.completed", "item": {"id": "f1", "type": "file_change",
                                                          "changes": [{"path": "/w/shop/orders.ts", "kind": "update"}]}}),
           convert=fr.runner("codex").events)
    w.line(json.dumps({"type": "turn.completed"}), convert=fr.runner("codex").events)
    w.end()
    got = [json.loads(l) for l in open(os.path.join(TMP, "codex.activity.jsonl"))]
    check(evs and [x.get("text") or "close" for x in got] == ["Running the tests", "close", "Editing orders.ts", "close",
                                                              "Finished"],
          "Codex's events go through its adapter into the same words: %s" % got)


def say_test():
    print("== say: a line Flow itself adds to a run under way, plain words only")
    logs = os.path.join(TMP, "say", "logs")
    os.makedirs(logs)
    older, newer = (os.path.join(logs, "test-20261218-1%d0000.activity.jsonl" % i) for i in (1, 2))
    other = os.path.join(logs, "review-20261218-130000.activity.jsonl")
    for i, path in enumerate((older, newer, other)):
        with open(path, "w") as f:
            f.write(json.dumps({"t": 1.0, "text": "Opening the page", "kind": "browser", "open": "t1"}) + "\n")
        os.utime(path, (1000 + i, 1000 + i))
    os.utime(newer, (5000, 5000))
    plain = "The test browser stopped answering, so Flow restarted it"
    check(fa.say(logs, "test", plain) is True, "a plain line is written")
    lines = [json.loads(l) for l in open(newer)]
    check(len(lines) == 2 and lines[0]["text"] == "Opening the page" and lines[1]["text"] == plain
          and lines[1]["kind"] == "error" and lines[1]["open"] is None,
          "appended to the newest of the runs with that label, its earlier lines kept: %s" % lines)
    check(len(open(older).readlines()) == 1 and len(open(other).readlines()) == 1, "no other run's file changes")
    raw = "The test browser didn't answer for 91 s; Flow restarted it"
    check(fa.say(logs, "test", raw) is False and len(open(newer).readlines()) == 2,
          "a text that isn't plain (a number of seconds) is left out")
    check(fa.say(logs, "test", plain, kind="nonsense") is False, "only the activity file's kinds")
    check(fa.say(os.path.join(TMP, "say", "none"), "test", plain) is False, "no run, nothing written, nothing raised")


# The activity file's names, and what leads to one: an expression that holds one of these is the activity file.
ACTIVITY_SEED = re.compile(r"activity\.jsonl|\w*[Aa]ctivity\w*\(|\bpath_for\(|\b[A-Z_]*ACTIVITY[A-Z_]*\b")
WRITE_FLAGS = re.compile(r"O_WRONLY|O_RDWR|O_APPEND|O_CREAT")


def activity_writes(src):
    """The write-opens of an activity file in a module's source (other than lib/flowactivity.py's): within each
    function, every name assigned from an expression that names an activity file (ACTIVITY_SEED), or from such a
    name, is one; opening one to write, or writing it whole, is a direct write. Returns [(line, function)]."""
    import ast
    tree = ast.parse(src)
    lines = src.splitlines()
    found = []
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if not ACTIVITY_SEED.search("\n".join(lines[fn.lineno - 1:fn.end_lineno])):
            continue
        binds = []
        for node in ast.walk(fn):
            if isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.NamedExpr)) and node.value is not None:
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                binds.append((targets, node.value))
            elif isinstance(node, (ast.For, ast.comprehension)):
                binds.append(([node.target], node.iter))
            elif isinstance(node, ast.withitem) and node.optional_vars is not None:
                binds.append(([node.optional_vars], node.context_expr))
        tainted = set()

        def holds(expr):
            text = ast.unparse(expr)
            return bool(ACTIVITY_SEED.search(text) or any(re.search(r"\b%s\b" % re.escape(n), text) for n in tainted))
        grew = True
        while grew:
            grew = False
            for targets, value in binds:
                if holds(value):
                    names = {n.id for t in targets for n in ast.walk(t) if isinstance(n, ast.Name)} - tainted
                    if names:
                        tainted |= names
                        grew = True
        for node in ast.walk(fn):
            if not isinstance(node, ast.Call):
                continue
            f = node.func
            name = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else ""
            mode = next((k.value for k in node.keywords if k.arg == "mode"), None)
            if name == "open" and isinstance(f, ast.Attribute) and not (isinstance(f.value, ast.Name)
                                                                         and f.value.id in ("os", "io", "codecs")):
                target, mode = f.value, node.args[0] if node.args else mode  # Path(x).open("a")
            elif name in ("write_text", "write_bytes") and isinstance(f, ast.Attribute):
                target, mode = f.value, ast.Constant("w")
            elif name == "open" and node.args:
                target, mode = node.args[0], node.args[1] if len(node.args) > 1 else mode
            else:
                continue
            writes = (isinstance(mode, ast.Constant) and isinstance(mode.value, str) and re.search(r"[wax+]", mode.value)
                      or mode is not None and not isinstance(mode, ast.Constant)
                      and WRITE_FLAGS.search(ast.unparse(mode)) or name in ("write_text", "write_bytes"))
            if writes and holds(target):
                found.append((node.lineno, fn.name))
    return found


def one_writer_test():
    print("== the activity file has one writer: lib/flowactivity.py")
    # The shape of the browser watchdog's old line, invented here: found, so the check is not empty.
    old = ("def say(self):\n"
           "    names = [e for e in os.scandir(logs) if TEST_ACTIVITY.match(e.name)]\n"
           "    newest = max(names, key=lambda e: e.stat().st_mtime).path if names else None\n"
           "    with open(newest, 'a') as f:\n"
           "        f.write('x')\n"
           "    with open(os.path.join(logs, 'health.json'), 'w') as f:\n"
           "        f.write('x')\n")
    check(activity_writes(old) == [(4, "say")], "a write through a name found from the activity file's name is caught, "
                                                "another file's write is not: %s" % activity_writes(old))
    check(activity_writes("def f(log):\n    Path(log).with_suffix('.activity.jsonl').write_text('x')\n") == [(2, "f")]
          and activity_writes("def f(log):\n    p = activity_path(log)\n    p.open('a').write('x')\n") == [(3, "f")]
          and activity_writes("def f(log):\n    p = activity_path(log)\n    open(p).read()\n") == [],
          "writing one whole or by its path's own open is caught; reading one is not")
    root = os.path.dirname(HERE)
    sources = [os.path.join(root, "bin", "flow")] + sorted(
        p for p in __import__("glob").glob(os.path.join(root, "lib", "*.py")) if not p.endswith("flowactivity.py"))
    found = {os.path.relpath(p, root): activity_writes(open(p, encoding="utf-8").read()) for p in sources}
    found = {p: f for p, f in found.items() if f}
    check(len(sources) > 20 and not found, "no code outside lib/flowactivity.py writes an activity file: %s" % found)


def load_flow():
    import importlib.machinery
    import importlib.util
    home = os.path.join(TMP, "flow-home")
    os.makedirs(os.path.join(home, "config"), exist_ok=True)
    os.environ.update(HOME=home, FLOW_CONFIG_DIR=os.path.join(home, "config"))
    loader = importlib.machinery.SourceFileLoader("flow_activity_under_test",
                                                  os.path.join(os.path.dirname(HERE), "bin", "flow"))
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    loader.exec_module(mod)
    return mod


def plain_sentences(text):
    """Each sentence of a notice passes is_plain once a test's quoted name (its name in the plan, the person's own
    words) reads as one word; and none names an id (T2)."""
    text = re.sub(r'"[^"]*"', "it", text).rstrip("…")
    return bool(text) and fa.unnamed(text) == text and all(
        fa.is_plain(s) for s in re.split(r"(?<=\.)\s+", text[:1].upper() + text[1:]) if s)


def engine_notices_test():
    print("== what the engine says about a blocked test's setup and the person's marks: plain, no ids, nothing raw")
    import contextlib
    from pathlib import Path
    flow = load_flow()
    emitted = []
    flow.emit = lambda t, kind, **f: emitted.append(f.get("message"))
    task = Path(TMP) / "card"
    (task / "logs").mkdir(parents=True, exist_ok=True)
    (task / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps({"scenarios": [
        {"id": "T1", "name": "average", "result": "pass"}, {"id": "T2", "name": "empty", "result": "needs-you"}]}))

    class Card:
        dir, worktree, logs, state = task, task, task / "logs", {}

        def p(self, name):
            return task / name

        def env(self):
            return {}

        def diff_hash(self, fresh=False):
            return "same"
    card = Card()
    refusals = []
    for sid in ("T9", "T1"):
        try:
            flow.mark_step_now(card, sid, "pass", None)
        except flow.FlowError as e:
            refusals.append(str(e))
    check(refusals == ["the last test pass doesn't have this test",
                       'The test "average" isn\'t waiting on a step from you: it passed']
          and all(plain_sentences(r) for r in refusals), "a mark refused names no test id: %s" % refusals)
    check(plain_sentences(flow.NO_SUCH_TEST), "the test pass without it, in plain words")

    flow.notes_locked = lambda t: contextlib.nullcontext()
    flow.others = lambda *a, **k: False
    flow.mark_step_now = lambda t, sid, result, saw: {"id": sid, "name": "empty"}
    flow.mark_step(card, "T2", "pass")
    flow.mark_step(card, "T2", "skip")
    flow.mark_step_now = lambda t, sid, result, saw: {"id": sid}
    flow.mark_step(card, "T2", "fail")
    check(emitted == ['You did the step the test "empty" was waiting on: it worked.',
                      'You said the test "empty" can\'t be proven right now.',
                      "You did the step this test was waiting on: it didn't work."]
          and all(plain_sentences(m) for m in emitted), "the person's marks, by the test's name: %s" % emitted)

    class Stream:
        def __init__(self):
            self.said = []

        def flow(self, event, **f):
            self.said += [v for k, v in f.items() if k in ("message", "why") and v]

    def raw(text):
        return any(x in text for x in ("compose", "5432", "Traceback", "flow:", "/tmp", "T2"))
    flow.slot_worktree = lambda t: str(task)

    def broken(t, **k):
        raise flow.FlowError("compose exited 1\nport 5432 is already in use")
    flow.ensure_slot = broken
    stream, kept, log = Stream(), {}, __import__("io").StringIO()
    with contextlib.redirect_stderr(log):
        out = flow.step_setup_turn(card, "k", "T2", {"id": "T2", "name": "empty"}, {}, True, "go", [], stream,
                                   task / "step", False, lambda **f: kept.update(f), {})
    said = stream.said + [kept.get("why")]
    check(out == (None, None) and said and not [s for s in said if raw(s)] and all(plain_sentences(s) for s in said)
          and "port 5432 is already in use" in log.getvalue(),
          "the change's app didn't start: a plain sentence, the engine's error only in the log: %s" % said)

    class Setup:
        @staticmethod
        def read_setup(d, sid):
            return {"ready": True, "summary": "a stand-in payments service", "why": None}

        @staticmethod
        def proposal(d, sid):
            return None

        @staticmethod
        def write_auto(*a, **k):
            pass
    flow.unblock_lib = lambda: Setup
    flow.scenarios_lib = lambda: type("Sc", (), {"unblock": staticmethod(lambda *a, **k: None),
                                                 "SETUP": "setup", "your_step": staticmethod(lambda sc: True)})
    flow.code_trust = lambda t: {"allowed": True}
    flow.step = lambda *a, **k: contextlib.nullcontext()
    flow.step_setup_turn = lambda *a: (0, "same")
    flow.FLOW_CMD = [sys.executable, "-c", "import sys; print('flow: Traceback at /tmp/x for T2 on 5432'); sys.exit(1)"]
    stream, emitted[:] = Stream(), []
    flow.step_go(card, "k", "T2", {"id": "T2", "name": "empty"}, {}, True, "go", [], stream, task / "step")
    said = stream.said + emitted
    check(said and "Set up, but Flow couldn't test it again. Test again runs it." in said
          and not [s for s in said if raw(s)] and all(plain_sentences(s) for s in said),
          "set up but not tested again: a plain sentence, the run's last line left in its log: %s" % said)

    check(flow.setup_why("the sign-in page needs a code sent by email.") == "the sign-in page needs a code sent by email"
          and flow.setup_why("SHOP_URL is not set in .env") is None and flow.setup_why("") is None,
          "a setup's own reason it couldn't set a test up is shown only in plain words")

    sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
    import flowmcpwatch
    check(fa.is_plain(flowmcpwatch.RESTARTED), "the test browser's restart, in plain words")


def codex_text_test():
    print("== codex text: a Codex review's own words on stderr")
    transcript = ("OpenAI Codex v0.177.1\n--------\nworkdir: /w/shop\n--------\nuser\nReview orders.ts\n\n"
                  "codex\nI'll read `orders.ts` first.\nexec\n/bin/zsh -lc 'cat orders.ts' in /w/shop\n"
                  " succeeded in 0ms:\nexport function total() {}\n\nexec\n/bin/zsh -lc 'npm test' in /w/shop\n"
                  " exited 1 in 120ms:\nFAIL orders.test.ts\n\nfile update:\nM /w/shop/orders.ts\n\n"
                  "codex\nThe total adds the tax now.\ntokens used\n3,127\n")
    state, evs = {}, []
    for line in transcript.splitlines(True):
        evs += fa.codex_text(line, state)
    st, acts = {}, []
    for ev in evs:
        acts += fa.actions(ev, st)
    texts = [a.get("text") or "close" for a in acts]
    check(texts == ["Reading orders.ts", "close", "Running the tests", "close", "Editing orders.ts", "close",
                    "The total adds the tax now.", "Finished"],
          "messages (a file named in one is not plain: left out), commands and file changes, each closed, then "
          "Finished: %s" % texts)
    state, evs = {}, []
    for line in ["codex\n", "Working on it\n", "ERROR: You've hit your usage limit. Try again later.\n"]:
        evs += fa.codex_text(line, state)
    acts = [a for ev in evs for a in fa.actions(ev, {})]
    check(acts[-1] == {"text": "Stopped: the usage limit is reached", "kind": "error", "open": None},
          "its error line ends the activity in plain words")
    check(all(fa.codex_text(l, {}) == [] for l in ["", "\n", "random words\n", "exec\n", "{\"a\": 1}\n"]),
          "anything else says nothing")


def text_output_test():
    print("== text output: what `--output-format text` printed, rebuilt from stream-json")
    stream = [json.dumps(x) + "\n" for x in (
        {"type": "system", "subtype": "init", "session_id": "s"}, said("Let me look."),
        tool("Read", {"file_path": "orders.ts"}),
        {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "toolu_1", "content": "x"}]}},
        said("Done: the tax is added.\n\nCaf\u00e9 \u2713"),
        {"type": "result", "subtype": "success", "is_error": False, "result": "Done: the tax is added.\n\nCaf\u00e9 \u2713"})]
    t = fr.TextOutput()
    printed = [t.line(l)[0] for l in stream]
    check(t.text() == "Done: the tax is added.\n\nCaf\u00e9 \u2713\n" and printed[:-1] == [""] * 5,
          "only the result's words, with a newline, as text mode prints them")
    t = fr.TextOutput()
    for l in ["plain words before\n", json.dumps({"type": "result", "is_error": True,
                                                  "result": "Not logged in \u00b7 Please run /login"}) + "\n"]:
        t.line(l)
    check(t.text() == "plain words before\nNot logged in \u00b7 Please run /login\n",
          "a line that is not an event is printed as it is, and an error's result is printed too")
    t = fr.TextOutput()
    for l in [json.dumps({"type": "result", "subtype": "error_during_execution", "errors": ["boom"]}) + "\n",
              json.dumps({"type": "result", "subtype": "success", "result": ""}) + "\n"]:
        t.line(l)
    check(t.text() == "", "a result without words (a startup failure: its words are on stderr) prints nothing")
    t = fr.TextOutput()
    for l in ["Checked.\n", "```json\n", '{"verdict": "clear", "conflicts": []}\n', "[1, 2]\n", "```\n"]:
        t.line(l)
    check(t.text() == 'Checked.\n```json\n{"verdict": "clear", "conflicts": []}\n[1, 2]\n```\n',
          "JSON that is not an event (no type) is words the tool printed, kept as they are")
    t = fr.TextOutput()
    t.line("no newline at the end")
    check(t.text() == "no newline at the end\n", "a last line without a newline gets one")


def own_files_test():
    print("== Flow's own files read as what they are; a name that is an id says nothing")
    task = "/home/acme/work/add-discount"
    cases = [
        (("Read", {"file_path": task + "/finding-confirmations/confirmation-d1e2f3a4-5b6c-4d7e-8f90-a1b2c3d4e5f6.json"}),
         ("read", "Reading the earlier findings")),
        (("Read", {"file_path": "/opt/flow/skills/review-bugs/SKILL.md"}), ("read", "Reading its review steps")),
        (("Read", {"file_path": "/opt/flow/skills/implement-plan/SKILL.md"}), ("read", "Reading its instructions")),
        (("Read", {"file_path": os.path.join(fa.ROOT, "shared", "review-common.md")}), ("read", "Reading its review rules")),
        (("Read", {"file_path": task + "/manifest.md"}), ("read", "Reading the list of changed files")),
        (("Read", {"file_path": task + "/plan.md"}), ("read", "Reading the plan")),
        (("Read", {"file_path": task + "/autofix/round-1/notes.txt"}), ("read", "Reading its notes")),
        (("Read", {"file_path": "/w/shop/fixtures/3f9a2c1e7b4d0e8f.json"}), ("read", "Reading a file")),
        (("Read", {"file_path": "/w/shop/src/skills/fireball.ts"}), ("read", "Reading fireball.ts")),
        (("Write", {"file_path": task + "/autofix-report.md"}), ("edit", "Writing its report")),
        (("Write", {"file_path": task + "/.pending/review-bugs.md"}), ("edit", "Writing the findings")),
        (("Bash", {"command": "cat /opt/flow/{skills/simplicity-gate/SKILL.md,shared/review-common.md} "
                              "../../work/add-discount/{plan,deviations,manifest}.md"}), ("read", "Reading the plan")),
    ]
    for (name, inp), want in cases:
        k, text = fa.tool_action(name, inp, task)
        check((k, text) == want, "%s %s -> %s (got %s)" % (name, json.dumps(inp)[-50:], want, (k, text)))
    st = {"task": task}
    out = fa.actions(tool("Read", {"file_path": task + "/findings.md"}), st)
    check(out[0]["text"] == "Reading the findings", "the writer's task folder reaches the mapping (%r)" % out)
    check(fa.Writer(os.path.join(TMP, "card", "logs", "review-bugs-1.activity.jsonl")).state["task"]
          == os.path.join(TMP, "card"), "a writer's task folder is the one holding its log folder")


def descriptions_test():
    print("== a command's description: what it is doing, in the -ing form, never internal")
    cases = [
        ("Run the unit tests", ("run", "Running the unit tests")),
        ("Run tests and probe discount edge cases", ("run", "Running tests and probing discount edge cases")),
        ("List tracked files, read the orders code, show recent commits",
         ("search", "Listing tracked files, reading the orders code, showing recent commits")),
        ("List tracked files, read orders.js, show recent commits", ("run", "Running a command")),
        ("Inspect suite copy, package and test files", ("run", "Inspecting suite copy, package and test files")),
        ("Read the confirm-findings skill body", ("read", "Reading its review steps")),
        ("Read the implement-plan skill body", ("read", "Reading its instructions")),
        ("Write the autofix report", ("edit", "Writing its report")),
        ("Create the pending findings folder", ("run", "Creating its notes folder")),
        ("Get branch diff against origin/HEAD", ("run", "Getting branch diff against the base branch")),
        ("Diff vs main, read files, and look for CLAUDE.md",
         ("run", "Comparing against main, reading files, and looking for the repository's guidelines")),
        ("Checking the orders total", ("run", "Checking the orders total")),
        ("Show the diff against HEAD~1", ("read", "Showing the diff against an earlier commit")),
    ]
    for desc, want in cases:
        got = one(tool("Bash", {"command": "echo hi", "description": desc}))
        check(got == want, "%r -> %s (got %s)" % (desc, want, got))
    # Still internal after that: what the command does instead.
    for desc, command, want in (
            ("Read skill, findings, and plan", "cat /opt/flow/skills/review-bugs/SKILL.md findings.md plan.md",
             ("read", "Reading the plan")),
            ("Read candidates, plan, and skill tail", "sed -n '1,80p' /home/acme/work/x/candidates.json",
             ("read", "Reading the earlier findings")),
            ("Run npm test and the orders test file directly", "npm test && node --test test/orders.test.js",
             ("run", "Running the tests")),
            ("Show the review stage's diff", "git diff HEAD~1", ("run", "Checking the history"))):
        got = one(tool("Bash", {"command": command, "description": desc}))
        check(got == want, "%r still internal: by the command, %s (got %s)" % (desc, want, got))


def no_ids_test():
    print("== the agent's words: no ids, no commit hashes, no Flow files, never the tool's name")
    cases = [
        ("Checked against orders.js and orders.test.js at base 7fbe269.", "Checked against orders.js and orders.test.js."),
        ("I ran the old formula (from commit a6fc261) and the new one side by side.",
         "I ran the old formula and the new one side by side."),
        ("BUG-1 (high): The percent guard lets NaN through.", "The percent guard lets NaN through."),
        ("T2 passes now, and RP1 is raised for DC1.", "passes now, and is raised."),
        ("Fixed F3 and RP1 (see T2).", "Fixed."),
        ("The bug review is written to review-bugs.md.", "The bug review is written to the findings."),
        ("I'm using the review-security skill and shared review rules to check the change.",
         "I'm using its review steps and shared review rules to check the change."),
        ("Reviewed both manifest files against the plan.", "Reviewed both changed files against the plan."),
        ("Release 2.0 is in S3 since build 1234567.", "Release 2.0 is in S3 since build 1234567."),
    ]
    for text, want in cases:
        got = fa.first_sentence(text)
        check(got == want, "%r -> %r (got %r)" % (text, want, got))
    check(fa.actions(said("Codex found two problems in orders.ts."), {}) == [],
          "a sentence naming the tool is left out")


def codex_heading_test():
    print("== a Codex message's title is not an action: its first sentence under it is")
    for title in ("# Security review", "Simplicity gate", "Open Codex bug review", "**Maintainability review**"):
        state, evs = {}, []
        for line in ["codex\n", title + "\n", "\n", "No security findings. The helper is local arithmetic.\n",
                     "tokens used\n"]:
            evs += fa.codex_text(line, state)
        texts = [a.get("text") for ev in evs for a in fa.actions(ev, {}) if a.get("text")]
        check(texts == ["No security findings.", "Finished"], "%r: %r" % (title, texts))
    check(all(fa.heading(x) for x in ("# Open bug review", "Codex bug review", "Security review")),
          "headings, by mark or form")
    check(not any(fa.heading(x) for x in ("Working on it", "All five candidates are valid.", "I checked orders.ts",
                                           "No findings")),
          "a sentence, even short or without a full stop, is not one")
    check(fa.first_sentence("Simplicity gate\n\n**Pass.** The change is small.") == "Pass.",
          "a whole message with a plain title (Codex's JSON stream) says its first sentence, not the title")
    state, evs = {}, []
    for line in ["codex\n", "# One\n", "## Two\n", "### Three\n", "Fourth line is words\n"]:
        evs += fa.codex_text(line, state)
    check(evs == [], "only a few lines past titles are looked at")


def inside_test():
    print("== a helper's or a skill's own events are marked inside its call")
    st = {}
    skill = fa.actions(tool("Skill", {"skill": "code-review"}, tid="sk1"), st)
    check(skill == [{"text": "Following the review steps", "kind": "plan", "open": "sk1"}],
          "a review skill: following the review steps, not reading instructions (%r)" % skill)
    check(fa.tool_action("Skill", {"skill": "draft-build"})[1] == "Following its instructions", "another skill")
    inner = dict(tool("Bash", {"command": "git diff", "description": "Get the branch diff"}, tid="b1"),
                 parent_tool_use_id="sk1")
    out = fa.actions(inner, st)
    check(out == [{"text": "Getting the branch diff", "kind": "run", "open": "b1", "in": "sk1"}],
          "an event from inside the skill's run carries `in` (%r)" % out)
    done = {"type": "user", "parent_tool_use_id": "sk1",
            "message": {"content": [{"type": "tool_result", "tool_use_id": "b1"}]}}
    check(fa.actions(done, st) == [{"close": "b1"}], "its result closes it as any other")
    check("in" not in fa.actions(said("Looking at the orders code now."), st)[0], "the agent's own events carry none")


# Invented agent words that must never reach the person: JSON and scratch files, a table's or a variable's name,
# camelCase, a command, a file name.
RAW = ["Saving raw results JSON to a temp file", "Read order_items", "Check fooBar handler", "Run npm test",
       "Inspect cart_v2.py"]
RAW_MARKS = ("JSON", "temp file", "order_items", "fooBar", "npm", "cart_v2")


def gate_test():
    print("== the plain-words gate: the agent's own words only when they are plain, else the structured reading")
    plain = ["Running the orders tests", "Stopped: the sign-in has ended", "I'll check the total next.",
             "It\u2019s done.", "Finished", "Writing up the PR description", "Checking the API and the UI"]
    for text in plain:
        check(fa.is_plain(text), "plain: %r" % text)
    # "Run npm test" is plain words by the token rules: the second net (INTERNAL) keeps it out, below.
    raw = [t for t in RAW if t != "Run npm test"] + ["Reading orders.ts", "Checking /orders/42", "T2 passes now", "Using {\"a\": 1}", "the total is right",
                 "Fixing the 3 failing tests", "Running pytest -q", "Reading the env file", "Writing the YAML",
                 "Checking the getTotal function", "Caf\u00e9 is open", "One " + "two " * 14, "A" + "a" * 120,
                 "Looking at stdout", "Done!", "", None, 42]
    for text in raw:
        check(not fa.is_plain(text), "not plain: %r" % (text,))
    for text in RAW:
        check(fa.described(text) is None, "described(%r) is None, the command says what it does" % text)
    st = {"roots": ["/w/shop"]}
    out = []
    for i, text in enumerate(RAW):
        out += fa.actions(said(text), st)
        out += fa.actions(said(text + ". More words after it."), st)
        out += fa.actions(tool("Bash", {"command": "echo hi", "description": text}, "b%d" % i), st)
        out += fa.actions(tool("TodoWrite", {"todos": [{"content": text, "activeForm": text, "status": "in_progress"}]},
                               "d%d" % i), st)
    texts = [x["text"] for x in out if "text" in x]
    check(texts and not [t for t in texts if any(m in t for m in RAW_MARKS)],
          "none of the corpus reaches actions(): %s" % texts)
    check(set(texts) == {"Running a command", "Updating its plan"}, "each goes by what the call is: %s" % sorted(set(texts)))


def roots_test():
    print("== a file is named only inside the card's worktrees; anything else is Flow's own words or a file")
    task = os.path.join(TMP, "card-roots")
    shop = os.path.join(TMP, "shop")
    os.makedirs(os.path.join(task, "logs"))
    with open(os.path.join(task, "state.json"), "w") as fh:
        json.dump({"worktree": shop, "linked": [{"name": "api", "worktree": "/w/acme-api"}, {"name": "x"}]}, fh)
    roots = [shop, "/w/acme-api"]
    check(fa.card_roots(task) == roots, "the card's worktrees come from its state.json (%r)" % fa.card_roots(task))
    check(fa.card_roots(os.path.join(TMP, "nowhere")) is None and fa.card_roots(None) is None,
          "no state.json: no roots known")
    w = fa.Writer(os.path.join(task, "logs", "implement-1.activity.jsonl"))
    check(w.state["roots"] == roots and w.state["task"] == task, "a writer reads them from its task folder")
    check(fa.Writer(os.path.join(TMP, "x.activity.jsonl"), roots=["/w/shop"]).state["roots"] == ["/w/shop"],
          "or is given them")
    cases = [
        (("Read", {"file_path": shop + "/src/orders.ts"}), ("read", "Reading orders.ts")),
        (("Read", {"file_path": "/w/acme-api/routes/cart_v2.py"}), ("read", "Reading cart_v2.py")),
        (("Read", {"file_path": "src/orders.ts"}), ("read", "Reading orders.ts")),
        (("Read", {"file_path": "../other/orders.ts"}), ("read", "Reading a file")),
        (("Read", {"file_path": "/Users/acme/notes/order_items.sql"}), ("read", "Reading a file")),
        (("Read", {"file_path": "/opt/acme/engine/runner.py"}), ("read", "Reading a file")),
        (("Read", {"file_path": "/tmp/raw-results.json"}), ("read", "Reading its notes")),
        (("Read", {"file_path": task + "/plan.md"}), ("read", "Reading the plan")),
        (("Read", {"file_path": task + "/.pending/round-1.txt"}), ("read", "Reading its notes")),
        (("Read", {"file_path": os.path.join(fa.ROOT, "lib", "flowcore.py")}), ("read", "Reading a file")),
        (("Write", {"file_path": "/tmp/scratch/out.txt"}), ("edit", "Writing its notes")),
        (("Edit", {"file_path": "/Users/acme/.config/acme/settings.json"}), ("edit", "Writing a file")),
        (("Bash", {"command": "python3 collect.py > /tmp/raw.json", "description": "Save the raw results"}),
         ("edit", "Writing its notes")),
        (("Bash", {"command": "cat %s/.pending/review-bugs.md" % task, "description": "Read the bug notes"}),
         ("read", "Reading the findings")),
        (("Bash", {"command": "jq . /tmp/out.json", "description": "Look at the results"}),
         ("read", "Reading its notes")),
        (("Bash", {"command": "python3 /opt/acme/engine/report.py --out=/tmp/r.txt", "description": "Make the report"}),
         ("run", "Running a command")),
        (("Bash", {"command": "cd %s && npm test" % shop, "description": "Run the orders tests"}),
         ("run", "Running the orders tests")),
        (("Bash", {"command": "sed -n 1,20p src/orders.ts", "description": "Look at the order total"}),
         ("read", "Looking at the order total")),
    ]
    for (name, inp), want in cases:
        got = [(x["kind"], x["text"]) for x in fa.actions(tool(name, inp), dict(w.state)) if "text" in x]
        check(got == [want], "%s %s -> %s (got %s)" % (name, json.dumps(inp)[-70:], want, got))
    tmp_card = tempfile.mkdtemp(prefix="flow-shop-")
    got = fa.tool_action("Read", {"file_path": tmp_card + "/orders.ts"}, task, [tmp_card])
    check(got == ("read", "Reading orders.ts"), "a worktree in a scratch folder is still the code (%s)" % (got,))
    os.rmdir(tmp_card)
    # No roots known (a run outside a card): named, but not in a hidden folder or a scratch one.
    for path, want in (("/Users/acme/shop/src/orders.ts", "Reading orders.ts"),
                       ("/Users/acme/.config/acme/settings.json", "Reading a file"),
                       ("/Users/acme/.claude/notes.txt", "Reading a file"), ("/tmp/x/orders.ts", "Reading its notes"),
                       (".github/workflows/ci.yml", "Reading ci.yml")):
        got = fa.tool_action("Read", {"file_path": path})[1]
        check(got == want, "no roots: %s -> %s (got %s)" % (path, want, got))
    check(fa.tool_action("Read", {"file_path": "src/orders.ts"}, roots=[])[1] == "Reading a file",
          "known to have no worktree (Flow's own folder): no file is named")


def _phrases():
    """Every fixed phrase flowactivity says, read from its source, so a phrase added later is checked too: what its
    functions return (and the branches of what they return), what own_words puts in, the texts actions() writes, and
    FLOW_FILES, ERROR_WORDS and RANK's words. A "%s" is a file's words."""
    import ast
    src = open(os.path.join(fa.ROOT, "lib", "flowactivity.py"), encoding="utf-8").read()
    tree = ast.parse(src)
    skip = {"codex_text", "path_for", "card_roots", "Writer", "heading", "_ing", "described", "first_sentence",
            "unnamed", "plain", "clip", "base", "_path", "unwrap", "segments", "_file_arg", "_paths", "is_plain"}
    out = set()

    def take(node):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            out.add(node.value)
        elif isinstance(node, ast.Tuple):
            for x in node.elts:
                take(x)
        elif isinstance(node, ast.IfExp):
            take(node.body)
            take(node.orelse)
        elif isinstance(node, ast.BoolOp):
            for x in node.values:
                take(x)
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
            take(node.left)
        elif isinstance(node, ast.Lambda):
            take(node.body)
    for fn in tree.body:
        if not isinstance(fn, (ast.FunctionDef, ast.ClassDef)) or fn.name in skip:
            continue
        for node in ast.walk(fn):
            if isinstance(node, ast.Return) and node.value is not None:
                take(node.value)
            elif isinstance(node, ast.Call) and getattr(node.func, "attr", None) in ("sub", "get") \
                    and len(node.args) >= 2:
                take(node.args[1])
            elif isinstance(node, ast.Dict):
                for k, v in zip(node.keys, node.values):
                    if isinstance(k, ast.Constant) and k.value == "text":
                        take(v)
    out |= {words for _, words in fa.FLOW_FILES} | set(fa.ERROR_WORDS.values())
    out |= {k for k in fa.RANK if k not in fa.KINDS}
    return sorted(x.replace("%s", "the plan") for x in out if re.search(r"[A-Za-z]", x) and x not in fa.KINDS)


def fixed_phrases_test():
    print("== every fixed phrase of Flow's own passes the gate it holds the agent to")
    phrases = _phrases()
    check(len(phrases) >= 40 and {"Finished", "Running the tests", "its notes", "a file", "the list of changed files",
                                  "Writing up what it found", "Stopped on an error"} <= set(phrases),
          "the phrases are found in the source (%d)" % len(phrases))
    # A phrase put inside a sentence ("its review steps") is checked as the sentence it is put in.
    bad = [p for p in phrases if not fa.is_plain(p if p[:1].isupper() else "Reading " + p)]
    check(not bad, "all pass is_plain: %s" % bad)
    kinds = [k for k in fa.RANK if k in fa.KINDS]
    check(kinds == ["edit"], "RANK's only kind key is a sort key, never shown: %s" % kinds)
    shown = {fa.command_reading(c)[1] for c in ("npm test", "npm run build", "npm ci", "git commit -m x")}
    check({k for k in fa.RANK if k not in fa.KINDS} == shown, "RANK's other keys are the texts it ranks")


def property_test():
    print("== property: whatever the events, every text actions() writes is plain (a worktree file's name aside)")
    import random
    rnd = random.Random(20261219)
    shop = "/w/shop"
    names = ["orders.ts", "cart_v2.py", "checkout.test.ts", "README.md", "order_items.sql", "fooBar.js", "a.ts"]
    task = "/home/acme/work/add-discount"
    paths = ([shop + "/src/" + n for n in names] + ["src/" + n for n in names] +
             ["/tmp/raw-%d.json" % i for i in range(3)] + ["/Users/acme/.config/acme/settings.json",
                                                         "/opt/acme/engine/run.py", "../other/" + names[0],
                                                         task + "/plan.md", task + "/.pending/review-bugs.md",
                                                         task + "/notes/x_y.txt", os.path.join(fa.ROOT, "lib", "x.py"),
                                                         os.path.join(fa.ROOT, "skills", "review-bugs", "SKILL.md"),
                                                         shop + "/fixtures/3f9a2c1e7b4d0e8f.json", "", None])
    shown = set(names)
    words = ["the", "total", "Saving", "raw", "results", "JSON", "to", "a", "temp", "file", "Read", "order_items",
             "Check", "fooBar", "handler", "Run", "npm", "test", "Inspect", "cart_v2.py", "T2", "BUG-1", "7fbe269",
             "{\"a\":", "1}", "/orders/42", "https://example.com/x", "I'll", "check", "it", "now.", "Done.", "API",
             "orders.ts", "`x`", "**bold**", "- item", "#", "42", "e.g.", "stdout", "Caf\u00e9", "\u2713", "its",
             "review", "skill", "origin/HEAD", "flow", "codex", "Running", "tests", "and", "the", "UI"]

    def salad():
        return " ".join(rnd.choice(words) for _ in range(rnd.randint(0, 18)))

    commands = ["npm test", "npm ci && npm test", "cat {p}", "sed -n 1,9p {p}", "python3 x.py > {p}", "rg total {p}",
                "git diff", "git commit -m x", "jq . {p}", "cd {p} && make", "echo hi", "curl -s https://example.com",
                "bash -lc 'cat {p}'", "tee {p}", "sed -i s/a/b/ {p}", "", "{{", "*** Update File: {p}"]
    tools = ["Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "Grep", "Glob", "WebSearch", "WebFetch",
             "TodoWrite", "Skill", "Task", "Agent", "ToolSearch", "ReportFindings", "BashOutput",
             "mcp__acme__get", "mcp__playwright__browser_click", "SomethingNew", "", None]
    st = {"task": task, "roots": [shop], "tool": "claude"}
    texts = []
    for i in range(2000):
        r = rnd.random()
        p = rnd.choice(paths)
        if r < 0.3:
            ev = said(salad() if rnd.random() < 0.8 else "```\n%s\n```\n%s" % (salad(), salad()))
        elif r < 0.85:
            name = rnd.choice(tools)
            inp = {"file_path": p, "command": rnd.choice(commands).replace("{p}", str(p or "")),
                   "description": salad() if rnd.random() < 0.7 else None, "skill": rnd.choice(["review-bugs", "x"]),
                   "todos": [{"content": salad(), "activeForm": salad(), "status": rnd.choice(["in_progress", "done"])}]}
            ev = dict(tool(name, inp, "t%d" % i), **({"parent_tool_use_id": "t%d" % (i - 1)} if rnd.random() < 0.2 else {}))
        elif r < 0.95:
            ev = {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t%d" % (i - 1)}]}}
        else:
            ev = {"type": "result", "is_error": rnd.random() < 0.5, "subtype": rnd.choice(["success", "error_max_turns"]),
                  "result": salad()}
        texts += [x["text"] for x in fa.actions(ev, st) if "text" in x]

    def ok(text):
        m = re.match(r"^(?:Reading|Editing) (\S+)$", text)
        return fa.is_plain(text) or bool(m and m.group(1) in shown)
    bad = sorted({t for t in texts if not ok(t)})
    check(len(texts) > 1000 and not bad, "%d texts, every one plain: %s" % (len(texts), bad[:10]))
    check(not [t for t in texts if any(m in t for m in ("JSON", "fooBar", "order_items", "npm", "T2", "/"))
               and not ok(t)], "nothing raw among them")
    check(any(t.startswith("Reading ") and t.split(" ", 1)[1] in shown for t in texts) and
          any(fa.is_plain(t) and t not in ("Finished",) and " " in t and t[0] != "R" for t in texts),
          "and the property is not empty: worktree files named, plain words said")


for suite in (tools_test, words_test, mapping_test, writer_test, codex_text_test, text_output_test, own_files_test,
              descriptions_test, no_ids_test, codex_heading_test, inside_test, gate_test, roots_test,
              fixed_phrases_test, property_test, say_test, one_writer_test, engine_notices_test):
    suite()
shutil.rmtree(TMP, ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
