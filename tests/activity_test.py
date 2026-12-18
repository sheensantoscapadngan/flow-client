#!/usr/bin/python3
"""What an agent is doing, in plain words (lib/flowactivity.py), and what text mode printed, rebuilt from a stream
(lib/flowrunners.py TextOutput): python3 tests/activity_test.py

Pure: invented events only, nothing runs a tool; files go to a temp folder. tests/run.py activity_stream_test runs
Flow's agents (the stand-ins) end to end and reads their activity files."""
import json
import os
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
        (("TodoWrite", {"todos": [{"content": "Add the tax to /w/shop/orders.ts", "status": "in_progress"}]}),
         ("plan", "Add the tax to orders.ts")),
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
    check(one(said("Adding the tax to orders.ts.")) == ("say", "Adding the tax to orders.ts."), "the agent's text is a say")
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
    w.line(json.dumps(said("Caf\u00e9 \u2713 done.")))
    w.end()
    lines = [json.loads(l) for l in open(path, encoding="utf-8")]
    check(lines[1:] == [{"t": 100.5, "text": "Caf\u00e9 \u2713 done.", "kind": "say", "open": None},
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
    check(texts == ["I'll read orders.ts first.", "Reading orders.ts", "close", "Running the tests", "close",
                    "Editing orders.ts", "close", "The total adds the tax now.", "Finished"],
          "messages, commands and file changes, each closed, then Finished: %s" % texts)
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
        ("List tracked files, read orders.js, show recent commits",
         ("search", "Listing tracked files, reading orders.js, showing recent commits")),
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
    check("in" not in fa.actions(said("Looking at orders.ts now."), st)[0], "the agent's own events carry none")


for suite in (tools_test, words_test, mapping_test, writer_test, codex_text_test, text_output_test, own_files_test,
              descriptions_test, no_ids_test, codex_heading_test, inside_test):
    suite()
shutil.rmtree(TMP, ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
