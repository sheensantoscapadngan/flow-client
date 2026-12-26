#!/usr/bin/env python3
"""Text from outside can't hang a reader. Agent output, recordings, logs, gh output and terminal bytes are whatever
they are: every function that reads them must end on any of it. Each one is run here over hostile text (control
characters, backspaces, carriage returns, escape sequences whole and cut short, very long lines, markers never
closed, nothing at all) under a hard limit per call, and so is every regular expression the engine compiles.

Two lists say what is run:
  READERS   "module.function" -> how to call it with a text. A function in one of MODULES that matches or loops
            (uses a regular expression or a `while`) must be here, or in
  EXEMPT    "module.function" -> why it never reads text from outside.
A new function of that kind in those modules fails this test until it is in one of them.

What this does not cover is said at the end of the run and in app/docs/engine.md ("Text from outside").

    python3 tests/hostile_test.py
"""
import ast
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
TMP = Path(tempfile.mkdtemp(prefix="flow-hostile-tests-"))
# The longest one call may work: seconds of the processor's time, so a busy machine (every suite at once) changes
# nothing. A reader that is linear takes a few milliseconds on these texts. One that waits without working (a sleep, a
# read that never comes) is ended after WAIT_S on the clock.
LIMIT_S = 3.0
WAIT_S = 60.0
# How long the hostile texts are: for a reader, more than any line it is given and enough for a reader that is
# quadratic to run past the limit; for a pattern alone, enough for one that backtracks without end (exponential, or a
# power above two) to run past it, while one that is only quadratic on a long run (`\s+x` over spaces) does not: those
# are bounded by what their readers hand them, which the readers' own run checks.
LONG = 20000
PATTERN_LONG = 2000
# As much as a recording keeps of a command's output (lib/flowcast.py MAX_BYTES): the readers are run on these texts
# at that length too.
BIG = 256 * 1024
BIG_TEXTS = ("text then as many backspaces", "escape sequences cut short", "long run of spaces", "many short lines",
             "brackets never closed", "paths", "at signs", "carriage returns", "one long word, then not", "mixed")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class TookTooLong(BaseException):
    """Not an Exception: a reader that catches every error of its own (a recording never stops a test pass) must not
    catch the limit and read on."""


def _alarm(*_):
    raise TookTooLong()


def bounded(fn, limit=LIMIT_S):
    """fn() under a hard limit: (seconds it took, None), or (limit, "took too long"). An error it raises is its answer
    to bad input, not a hang, and counts as ending."""
    signal.signal(signal.SIGPROF, _alarm)
    signal.signal(signal.SIGALRM, _alarm)
    started = time.process_time()
    signal.setitimer(signal.ITIMER_PROF, limit)
    signal.setitimer(signal.ITIMER_REAL, WAIT_S)
    try:
        fn()
    except TookTooLong:
        return limit, "took too long"
    except RecursionError:
        return time.process_time() - started, None
    except Exception:  # noqa: BLE001 - see above
        return time.process_time() - started, None
    finally:
        signal.setitimer(signal.ITIMER_PROF, 0)
        signal.setitimer(signal.ITIMER_REAL, 0)
    return time.process_time() - started, None


def hostile(LONG=LONG):
    """{name: text}: what a reader may be handed, its long runs `LONG` characters."""
    esc = "\x1b"
    texts = {
        "nothing": "",
        "one line end": "\n",
        "backspaces": "shop> lsit\x08\x08\x08ist orders\x08",
        "only backspaces": "\x08" * LONG,
        "text then as many backspaces": "x" * LONG + "\x08" * LONG,
        "carriage returns": "10%\r20%\r30%\r" * (LONG // 12),
        "control characters": "".join(chr(i) for i in range(32)) * (LONG // 32) + "\x7f",
        "escape sequences": (esc + "[31mred" + esc + "[0m" + esc + "]0;title\x07" + esc + "[2K" + esc + "(B") * (LONG // 30),
        "escape sequences cut short": (esc + "[" + esc + "]" + esc) * (LONG // 5) + esc + "[12;",
        "one long word": "a" * LONG,
        "one long word, then not": "a" * LONG + "!",
        "digits, then not": "1" * LONG + "x",
        "words and spaces, then not": "a " * (LONG // 2) + "!",
        "one long line of words": "word " * (LONG // 5),
        "long run of spaces": " " * LONG + "x",
        "long run of spaces, then nothing": "x" + " " * LONG,
        "many empty lines": "\n" * LONG,
        "many short lines": "- T1: pass\n" * (LONG // 11),
        "ids one after another": "T1, " * (LONG // 4),
        "ids with and": "T1 and " * (LONG // 7),
        "brackets never closed": "(" * LONG,
        "square brackets never closed": "[" * LONG,
        "braces never closed": "{" * LONG,
        "brackets closed and never opened": ")" * LONG + "]" * 100,
        "code fences never closed": "```json\n" * (LONG // 8),
        "emphasis never closed": "**" * (LONG // 2),
        "quotes never closed": '"' * LONG,
        "single quotes never closed": "'" * LONG,
        "backticks": "`" * LONG,
        "backslashes": "\\" * LONG,
        "slashes": "/" * LONG,
        "paths": "/Users/" + "a/" * (LONG // 2),
        "dashes": "-" * LONG,
        "table bars": "| " * (LONG // 2),
        "colons": ": " * (LONG // 2),
        "dots": "." * LONG,
        "commas": ", " * (LONG // 2),
        "hashes": "#" * LONG,
        "angle brackets": "<" * LONG + ">" * 10,
        "tags never closed": "<a " * (LONG // 3),
        "digits": "1" * LONG,
        "equals": "=" * LONG,
        "underscores": "_" * LONG,
        "at signs": "a@" * (LONG // 2),
        "dollars and braces": "${" * (LONG // 2),
        "urls": "https://example.com/" + "a%20" * (LONG // 4),
        "result words": "pass fail " * (LONG // 10),
        "secret words": "token=" * (LONG // 6),
        "bearer": "Authorization: Bearer " * (LONG // 22),
        "json cut short": '{"a": [' * (LONG // 7),
        "a traceback cut short": "Traceback (most recent call last):\n" + '  File "x.py", line 1, in f\n' * 500,
        "diff headers": "diff --git a/x b/x\n+++ b/x\n@@ -1 +1 @@\n" * 400,
        "not text": "\udcff\ufffd\x00\u202e\u200b" * (LONG // 5),
        "mixed": ("## T3 (new, added later in the pass) \u2014 Export\r\n- **Rerunning:** T1, X2\x08\x1b[K\t| a | b |\n> " * 200),
    }
    return texts


# ------------------------------------------------------------------------------------------- every pattern

def patterns():
    """(file, line, compiled) for every regular expression the engine writes out as a string: the first argument of
    a call to re.<function>. A pattern built from parts at run time (`"..." % x`) is compiled as it is written when
    that compiles; the rest are counted and left to the readers below."""
    found, skipped = [], 0
    for path in [ROOT / "bin" / "flow"] + sorted((ROOT / "lib").glob("*.py")):
        for n in ast.walk(ast.parse(path.read_text())):
            if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and isinstance(n.func.value, ast.Name)
                    and n.func.value.id == "re" and n.args and n.func.attr in (
                        "compile", "sub", "subn", "match", "search", "finditer", "findall", "fullmatch", "split")):
                continue
            arg = n.args[0]
            if isinstance(arg, ast.BinOp) and isinstance(arg.left, ast.Constant):
                arg = arg.left
            text = arg.value if isinstance(arg, ast.Constant) and isinstance(arg.value, str) else None
            if text is None and isinstance(arg, ast.JoinedStr):
                text = "".join(v.value if isinstance(v, ast.Constant) else "x" for v in arg.values)
            if text is None:
                skipped += 1
                continue
            flags = 0
            for extra in list(n.args[1:]) + [k.value for k in n.keywords if k.arg == "flags"]:
                for name in ast.walk(extra):
                    if isinstance(name, ast.Attribute) and isinstance(name.value, ast.Name) and name.value.id == "re" \
                            and name.attr in ("I", "M", "S", "X", "IGNORECASE", "MULTILINE", "DOTALL", "VERBOSE"):
                        flags |= getattr(re, name.attr)
            try:
                found.append((path.name, n.lineno, re.compile(text.replace("%s", "x").replace("%d", "1"), flags)))
            except re.error:
                skipped += 1
    return found, skipped


def patterns_test():
    print("== every regular expression the engine writes ends on hostile text")
    texts = hostile(PATTERN_LONG)
    found, skipped = patterns()
    slow = []
    started = time.time()
    for name, line, p in found:
        for what, text in texts.items():
            for run in (p.search, lambda t, p=p: p.sub("", t)):
                took, why = bounded(lambda: run(text))
                if why:
                    slow.append("%s:%d %r on %s" % (name, line, p.pattern[:70], what))
                    break
            else:
                continue
            break
    for s in slow:
        print("  " + s)
    check(len(found) > 300 and not slow,
          "%d patterns searched and substituted over %d texts of %d characters, none past %.0f s (%d built at run "
          "time are left to the readers; %.0f s in all)" % (len(found), len(texts), PATTERN_LONG, LIMIT_S, skipped,
                                                           time.time() - started))


# ------------------------------------------------------------------------------------------- every reader

# The modules that read text from outside: recordings and terminal bytes, the tester's progress and report, agents'
# output and their logs, what gh prints, a saved request, an agent's answer, the code a browser test ran, the words an
# agent wrote for a page, the logs a support export reads, and the plan, walkthrough and report a record is built from.
MODULES = ("flowcast", "flowscenarios", "flowactivity", "flowfailure", "flowgithub", "flowprogress", "flowhttp",
           "flowinbox", "flowmeaning", "flowexplain", "flowdraft", "flowpty", "flowreplay", "flowwriting",
           "flowsupport", "flowrecord", "flowpage", "flowdecidemcp", "flowcommands", "flowlink")


def as_file(text, name="text.md"):
    path = TMP / name
    path.write_text(text, errors="replace")
    return path


def as_log(text):
    return as_file("--- prompt ---\nthe prompt\n--- output ---\n" + text, "test-20260101-000000.log")


def as_cast(text):
    return {"header": {"version": 2}, "events": [[0.0, text[:len(text) // 2]], [0.1, text[len(text) // 2:]]]}


def hider(m, s):
    h = m.Hider()
    data = s.encode("utf-8", "replace")
    return [h.feed(data[i:i + 4096]) for i in range(0, len(data), 4096)] + [h.end()]


def cast_file(m, s):
    path = TMP / "x.cast"
    m.write(path, {"version": 2}, [[0.0, s]])
    return m.plain(m.read(path))


def commands_again(s):
    """A recorded command to run again: as `flow rec` keeps it now, and as it kept it before."""
    kept = {"argv": [s, "{{login_email}}", s], "in": {"of": "card", "path": ""}, "env": {"SHOP": s}, "input": s, "path": [s]}
    step = {"name": s, "command": s, "exit": 0, "seconds": 0.1, "cut": None, "at": 0}
    return [dict(step, run=kept), dict(step, run=None)]


def command_ready(m, s):
    login = {"email": "tester@example.com", "password": "x"}
    # One whose words can't be read back is never made ready (flowcommands.problem says so first).
    return [m.ready(dict(x, command="shop " + "".join(c for c in s if c not in "'\"\\")), TMP, TMP, {"PATH": s}, login=login)
            for x in commands_again(s)]


def transcript(m, s):
    d = TMP / "card"
    (d / "conversations").mkdir(parents=True, exist_ok=True)
    (d / "conversations" / "chat-1.jsonl").write_text("\n".join(json.dumps(x) for x in (
        {"type": "flow", "event": "turn_start", "message": s}, {"type": "assistant", "message": {"content": [
            {"type": "text", "text": s}]}}, {"type": "flow", "event": "exit", "code": 0})) + "\n")
    return m.turns(d, "chat-1")


def js_tokens(m, s):
    """The tokens of `s` as the replay's own reader gives them, else one token a character (most hostile text is not
    the small JavaScript it takes), so what reads tokens is run on both."""
    try:
        return m.tokens(s)
    except m._Bad:
        return [("id", c) if c.isalnum() else ("str", c) if c.isspace() else ("p", c) for c in s[:LONG]]


def js_reader(m, s):
    toks = js_tokens(m, s)
    out = []
    for run in (lambda r: r.value(), lambda r: r.args(), m._statement):
        for lead in ([], [("id", "await"), ("id", "page"), ("p", ".")], [("p", "(")]):
            try:
                out.append(run(m._Reader(lead + toks)))
            except (m._Bad, m.Unreplayable):
                pass
    return out


def capture(m, s):
    """A test pass's stream as bin/flow hands it to the recording: a browser call and a command, each with its result."""
    c = m.Capture(TMP / "capture.jsonl", "pass-1", TMP, {"login": "an-invented-word"})
    use = lambda i, name, inp: {"type": "assistant", "message": {"content": [  # noqa: E731
        {"type": "tool_use", "id": i, "name": name, "input": inp}]}}
    result = lambda i, text: {"type": "user", "message": {"content": [  # noqa: E731
        {"type": "tool_result", "tool_use_id": i, "content": [{"type": "text", "text": text}]}]}}
    c.line(s)
    for i, (name, inp, text) in enumerate((
            ("mcp__playwright__browser_click", {"element": s, "ref": s}, "### Ran Playwright code\n%s\n### Page\n- Page URL: %s" % (s, s)),
            ("mcp__playwright__browser_type", {"element": "Password " + s, "text": s}, "### Result\n" + s),
            ("mcp__playwright__browser_fill_form", {"fields": [{"name": s, "value": s}]}, s),
            ("mcp__playwright__browser_press_key", {"key": s}, "### Ran Playwright code\nawait page.keyboard.press(%s);\n"
             "### Snapshot\n%s" % (json.dumps(s), s)),
            ("mcp__playwright__browser_stop_video", {}, "### Result\n[video](%s.webm)" % s),
            ("mcp__playwright__browser_video_chapter", {"title": s}, "### Result\nok"),
            ("mcp__flow__scenario_started", {"id": "T1", "name": s}, "ok"),
            ("Bash", {"command": "cp a.webm T1.webm " + s}, s))):
        c.event(use(str(i), name, inp))
        c.line(json.dumps(result(str(i), text)))
    return c.mask(s), m.read_capture(TMP / "capture.jsonl", "pass-1")


def captured(s):
    """What a capture holds of a pass that recorded one test: its records, the hostile text wherever words go."""
    act = {"do": "fill", "target": [{"name": s, "text": s, "selector": s}], "text": s}
    return [{"k": "start"}, {"k": "copy", "videos": {s[:200]: "T1"}},
            {"k": "browser", "tool": "browser_navigate", "error": False, "url": s, "actions": [act]},
            {"k": "flow", "tool": "scenario_started", "id": "T1", "name": s},
            {"k": "browser", "tool": "browser_start_video", "error": False},
            {"k": "browser", "tool": "browser_video_chapter", "error": False, "chapter": "T1 " + s},
            {"k": "flow", "tool": "step_started", "id": "T1", "name": s},
            {"k": "browser", "tool": "browser_click", "error": False, "actions": [act, {"do": "click", "target": [{"selector": s}]}]},
            {"k": "browser", "tool": "browser_evaluate", "error": False, "why": s, "detail": s},
            {"k": "browser", "tool": "browser_stop_video", "error": False, "videos": [s[:200]]},
            {"k": "flow", "tool": "scenario_result", "id": "T1"}]


def filmless(s):
    """The same pass with no video: its test is bounded by its own start and result, and only looked."""
    kept = [r for r in captured(s) if not r.get("videos") and "video" not in r.get("tool", "")]
    look = [{"k": "browser", "tool": "browser_take_screenshot", "error": False, "url": s,
             "look": [{"by": "text", "text": s}]}]
    return [kept, kept[:3] + look + kept[-1:], kept[:1] + kept[2:3] + kept[1:2] + look + kept[-1:]]


def older_capture(m, s):
    """What an earlier Flow's capture says of the page of a test that only looked, with text typed by key before it."""
    typed = {"k": "browser", "tool": "browser_press_key", "error": False, "actions": [{"do": "press", "key": s}]}
    out = []
    for i, recs in enumerate(filmless(s)):
        path = TMP / ("older-%d.jsonl" % i)
        path.write_text("\n".join(json.dumps(dict(x, **{"pass": "p"})) for x in recs[:1] + [typed] + recs[1:]))
        out.append(m._captured_page(str(path), time.time(), "T1"))
    return out


def looks(m, s):
    """A picture of one element and a page script, as the browser's tools print them, with the hostile text inside."""
    word = json.dumps(s)
    return [m.looked_at(code) for code in (
        s, "await page.getByText(%s).screenshot({ path: %s });" % (word, word),
        "await page.locator(%s).evaluate(%s);" % (word, word),
        "await page.evaluate(%s);" % json.dumps("(el) => el.scrollIntoView(" + s + ")"))]


def test_report(s):
    return {"scenarios": [{"id": "T1", "name": s, "steps": [{"name": s}], "needs": [s], "setup": [
        {"method": "POST", "url": "/api/" + s, "body": {"name": s}, "save": {"team_id": s}, "what": s}]}],
        "logins": [{"password": s}], "values": [{"label": s, "value": s, "fresh": True}]}


def scrubber(m, s):
    return m.Scrubber(home="/Users/tester", names={"acme-shop": "repo-1", s[:60]: "card-1"}, secrets=[s[:30]],
                      keep=[s[:40]])


def support_card(s):
    """A card's folder as a support export reads it: its events and the output of a command the app started."""
    d = TMP / "support-card"
    (d / "logs").mkdir(parents=True, exist_ok=True)
    at = "2026-01-01T00:00:00"
    (d / "events.jsonl").write_text("\n".join([json.dumps(e) for e in (
        {"at": at, "type": "command", "command": "run", "status": "start"},
        {"at": at, "type": "command", "command": "run", "status": "exit", "code": 1, "error": s},
        {"at": at, "type": "stage", "stage": s, "status": s},
        {"at": at, "type": "background", "what": s, "command": s, "status": "exit", "error": s},
        {"at": s, "type": s, "command": s})] + [s]) + "\n", errors="replace")
    (d / "logs" / "app-run-20260101-000000.log").write_text("Traceback (most recent call last):\n" + s, errors="replace")
    return d


def app_logs(m, s):
    d = TMP / "app-logs"
    d.mkdir(exist_ok=True)
    (d / "main.log").write_text("2026-01-01T00:00:00.000Z [error] %s\n%s\n2026-01-01T00:00:01.000Z [setup] machine %s"
                                % (s, s, s), errors="replace")
    return m.app_entries(d, 0)


def record_card(s, name="record-card"):
    """A card's folder as the record reads it, made anew: the plan, a conversation, the parts an agent wrote."""
    d = TMP / name
    shutil.rmtree(str(d), ignore_errors=True)
    (d / "conversations").mkdir(parents=True, exist_ok=True)
    (d / "threads").mkdir(exist_ok=True)
    (d / "plan.md").write_text("- **T1: %s** How: %s Expected: %s Proves: A1, A2\n%s\n```json\n%s\n```\n" % (s, s, s, s, s),
                               errors="replace")
    for name in ("plan-1", "discuss-1"):
        (d / "conversations" / (name + ".jsonl")).write_text(
            json.dumps({"event": "turn_start", "at": "2026-01-01T00:00:00", "text": "Q1: yes " + s}) + "\n" + s + "\n",
            errors="replace")
    return d


def rows(s):
    """A record's behaviours as flowrecord builds them before it links them: a criterion and what shows it."""
    return [{"id": "A1", "origin": "intended", "kind": "criterion", "statement": s, "_scenarios": ["T1", "T2"], "_short": ""},
            {"id": "A2", "origin": "intended", "kind": "criterion", "statement": "The list shows 3 orders. " + s,
             "_scenarios": ["T1"], "_short": s},
            {"id": "B1", "origin": "built", "kind": "screens", "statement": s, "where": s, "anchor": s, "criteria": [],
             "_scenarios": ["T9"]},
            {"id": "B2", "origin": "built", "kind": "existing_users", "situation": s, "statement": s, "before": s,
             "after": s + ".", "criteria": ["B1"]},
            {"id": "B3", "origin": "built", "kind": "copy", "statement": "/orders/42 " + s, "_section": "feel"}]


def decisions(m, s):
    status = {"decisions": [{"subject": "plan:Q1", "source": "plan", "question": s, "answer": s, "reason": s,
                             "at": "2026-01-01T00:00:00"},
                            {"subject": "discuss:1", "source": "discuss", "question": s, "answer": s, "at": s}],
              "discuss": {"points": [{"id": 1, "finding": s[:80], "thread": True, "decided": s}]}}
    walk = {"generated": s, "sections": [{"id": "flows", "raw": "```json\n%s\n```" % json.dumps(
        {"decisions": [{"id": "D1", "choice": s, "instead_of": s, "why": s, "about": ["A1"], "code": [s]}]})}]}
    return m.build_decisions(record_card(s), status, walk, rows(s), {})


def store(m, s):
    """The repository's store of records: a card kept, read back, and taken out, by a name and a path that are text."""
    d = TMP / "store"
    card = {"card": "card-1", "kind": "build", "repo": "acme/shop", "title": s, "branch": s, "record": {
        "evidence": [{"id": "E1", "media": {"video": s, "shot": s}}]}}
    out = [m.save_card(d, record_card(s), card), m.stored_card(d, "card-1"), m.stored_card(d, s),
           m.media_file([d], "card-1", s), m.media_file([d], s, s), m.forget_card(d, s), m.forget_card(d, "card-1")]
    try:
        m.save_card(d, record_card(s), dict(card, card=s))
    except m.RecordError:
        pass
    return out


def record_decision(m, s):
    out = []
    for body in ({"question": s, "chosen": s, "why": s, "options": [s], "about": [s], "supersedes": s[:100],
                  "from": {"conversation": "discuss-1", "turn": 1}, "expect": [{"what": s, "via": s}]},
                 {"question": "Keep the old export?", "chosen": "Yes", "from": {"conversation": s, "turn": 1, "quote": s}},
                 {"question": "Keep the old export?", "chosen": "Yes", "subject": s},
                 {"question": "Fault: " + s, "chosen": "Raise it", "subject": "fault:R1",
                  "covers": [{"id": s, "title": s}, {"id": "fault:R2", "title": s}]}):
        try:
            out.append(m.add_decision(record_card(s, "decision-card"), body))
        except m.RecordError:
            pass
    return out


def items(m, s):
    """The items the recorded decisions answer: keys, and what a row and a check said, that are text."""
    ds = [{"id": "rec:1", "subject": s, "chosen": s, "covers": [{"id": s}, s]},
          {"id": "rec:2", "subject": "fault:" + s, "chosen": s, "replaces": ["rec:1", s, {"id": s}]}]
    return ([m.item_of(d) for d in ds], [m.items_answered(d) for d in ds], m.same_item(ds[1], ds[0]),
            sorted(m.answers_now(ds)), sorted(m.replaced_ids(ds)))


def plan_answers(m, s):
    """The person's answers to the plan's questions: given (under a question's key, or a key that is text), read
    against what plan.md says (its JSON block, text too), and taken back."""
    d = record_card(s, "plan-answers-card")
    plan = {"open_decisions": [{"id": "Q1", "question": s, "answer": s}, {"id": s[:40], "question": s, "answer": None}]}
    out = []
    for body in ({"question": s, "chosen": s, "subject": "plan:Q1"}, {"question": s, "chosen": "Yes " + s, "subject": "plan:" + s[:40]}):
        try:
            out.append(m.add_decision(d, body))
        except m.RecordError:
            pass
    out += [m.plan_answers(d, plan), m.plan_answers(d)]
    for subject in ("plan:Q1", s, "plan:" + s[:40]):
        try:
            out.append(m.take_back(d, subject))
        except m.RecordError:
            pass
    return out


def decide_call(m, s):
    """A thread agent's record_decision call (lib/flowdecidemcp.py): its choice, why and which item, all the agent's
    words, against items whose titles and options are text from the card."""
    spec = {"noun": "finding", "several": True, "asking": {"k1": 1, s[:40]: 1}, "items": [
        {"key": "k1", "title": s, "options": ["Comment on it", s], "fixed": True},
        {"key": s[:40], "title": "Totals are off " + s, "options": [s]}]}
    out = []
    for args in ({"choice": s, "why": s, "about": s}, {"choice": "Comment on it", "why": s, "about": "Totals are off " + s},
                 {"choice": s, "about": s[:300]}, s):
        try:
            out.append(m.call(spec, "record_decision", args, now=lambda: 0))
        except m.Refused:
            pass
    return out


def handled_turns(m, s):
    """What a chat's tools did in its newest turn, from a transcript that holds the text raw and as an event's words."""
    with tempfile.TemporaryDirectory() as d:
        os.makedirs(os.path.join(d, "conversations"))
        with open(os.path.join(d, "conversations", "c1.jsonl"), "w", errors="replace") as f:
            f.write(s + "\n" + json.dumps({"type": "flow", "event": "step_offered", "step": s}) + "\n")
        return m.handled(d, "c1")


def chat_call(m, s):
    """A chat's tool calls (lib/flowdecidemcp.py chat_tools): every argument the agent's, against titles from the card."""
    spec = {"noun": "chat", "key": "discuss", "held": True, "steps": {"push": s}, "items": [
        {"key": "k1", "title": s, "also": [s], "options": ["Fix it", "Drop", "Later"], "fixed": True, "open": True},
        {"key": "rec:1", "title": "How long are exports kept? " + s, "ids": [s], "options": [s]}]}
    out = []
    for name, args in (("record_decision", {"about": s, "choice": "Fix it", "why": s}),
                       ("record_decision", {"about": "How long are exports kept", "choice": s, "why": s}),
                       ("record_decision", s), ("offer_step", {"step": s}), ("offer_step", {"step": "push"}),
                       ("edit_later", {"edit": s}), (s, {})):
        try:
            out.append(m.chat_call(spec, name, args if isinstance(args, dict) else {}, now=lambda: 0))
        except m.Refused:
            pass
    return out


def filled_spec(m, s):
    """A chat's spec as one call reads it, its file anything at all."""
    with tempfile.TemporaryDirectory() as d:
        path = os.path.join(d, "spec.json")
        with open(path, "w", errors="replace") as f:
            f.write(s)
        return m.filled(path, {"noun": "chat"}, "record_decision")


def change_call(m, s):
    """A conversation's propose_change call (lib/flowdecidemcp.py): every word of it the agent's."""
    out = []
    for args in ({"summary": s, "before": s, "after": s + "x", "also_changes": [s, s], "stays_the_same": s, "breaks": s,
                  "expect": s, "form": "code", "language": s},
                 {"summary": "The total is returned", "before": s[:4000], "after": "```json\n%s\n```" % s[:4000]}, {"summary": s}):
        try:
            out.append(m.change_call(args))
        except m.Refused:
            pass
    return out


def selectors(m, s):
    """A tester's selector, named in the role or text engine, with anything at all in it."""
    out = []
    for sel in ("role=" + s, "role=button[name=" + s, 'role=button[name="%s"]' % s, "role=button[name=/%s/i]" % s,
                "role=button" + "[checked]" * (len(s) // 9) + s, "text=" + s, "text='%s'" % s, "text=/%s/" % s):
        try:
            out.append(m._engine(sel))
        except m._Bad:
            pass
    return out


def page_scripts(read):
    """`read` ("reads_only", "scroll_action") on a page script of the tester's: hostile text as one, and in one."""
    return lambda m, s: [getattr(m, read)(code) for code in (
        s, "() => { const a = %s; return a }" % s, "() => window.scrollTo(0, %s)" % s)]


def script_names(m, s):
    """What a page script names and assigns, read token by token."""
    toks = js_tokens(m, s)
    try:
        pairs = m._brackets(toks)
        own = m._own_names(toks, pairs)
        return [m._assigns_own(toks, i, own, pairs) for i, t in enumerate(toks) if i and t == ("p", "=")]
    except m._Bad:
        return None


def link_list(m, s):
    """Remote access's list of machines (lib/flowlink.py), which a program beside Flow writes: hostile text as the
    file, and as one machine's pipe path or device id in a file that is otherwise right. In a HOME of its own, never
    this one's."""
    home, kept = TMP / "link-home", os.environ.get("HOME")
    folder = home / ".local" / "state" / "flow" / "link"
    folder.mkdir(parents=True, exist_ok=True)
    os.environ["HOME"] = str(home)
    out = []
    try:
        for raw in (s, json.dumps({"v": 1, "hosts": {"build-box": {"pipe": s}}}),
                    json.dumps({"v": 1, "hosts": {"build-box": {"pipe": "/" + s}}}),
                    json.dumps({"v": 1, "hosts": {"build-box": {"id": s, "pipe": "/opt/acme/flow-link/pipe"}}})):
            (folder / "hosts.json").write_text(raw, errors="replace")
            try:
                out.append(m.options("build-box"))
            except m.LinkError as e:
                out.append(e.line)
    finally:
        if kept is None:
            os.environ.pop("HOME", None)
        else:
            os.environ["HOME"] = kept
    return out


READERS = {
    "flowlink.options": link_list,
    "flowlink.problem": lambda m, s: [(m.problem(t), m.line(t)) for t in (
        s, "flow-link: " + s, "flow-link: failed: " + s, s + "\nflow-link: failed: " + s)],
    "flowreplay.tokens": lambda m, s: m.tokens(s),
    "flowreplay._regex_text": lambda m, s: (m._regex_text(s), m._regex_text("/" + s), m._regex_text("/%s/" % s)),
    "flowreplay._engine": selectors,
    "flowreplay.scroll_action": page_scripts("scroll_action"),
    "flowreplay.reads_only": page_scripts("reads_only"),
    "flowreplay._own_names": script_names,
    "flowreplay._Reader": js_reader,
    "flowreplay._statement": js_reader,
    "flowreplay._chain": js_reader,
    "flowreplay.looked_at": looks,
    "flowreplay._css": lambda m, s: m._css(s),
    "flowreplay.parse_code": lambda m, s: [m.parse_code(code) for code in (s, "await page.goto('%s');" % s[:LONG].replace("'", ""))],
    "flowreplay._why_of": lambda m, s: (m._why_of(None, s), m._why_of(js_tokens(m, s))),
    "flowreplay._arrow_params": lambda m, s: m._arrow_params(js_tokens(m, s)),
    "flowreplay.sections": lambda m, s: m.sections("### Ran Playwright code\n" + s),
    "flowreplay.Capture": capture,
    "flowreplay._captured_page": older_capture,
    "flowreplay.page_fields": lambda m, s: [m.page_fields(shot) for shot in (
        s, "- textbox " + s, '- textbox "%s" [active] [ref=e1]: x' % s, "- iframe [ref=e1]" + s)],
    "flowreplay._secret_name": lambda m, s: m._secret_name(s),
    "flowreplay._field_name": lambda m, s: m._field_name([{"by": "label", "text": s}, {"by": "first"}]),
    "flowreplay._password_fill": lambda m, s: m._password_fill({"do": "fill", "target": [{"name": s, "text": s}], "text": s}),
    "flowreplay.segment": lambda m, s: m.segment(captured(s)),
    "flowreplay._own_test": lambda m, s: [m.segment(recs) for recs in filmless(s)],
    "flowreplay.build": lambda m, s: [m.build(recs, test_report(s), {"login": s}, slot={"url": s, "api": "http://" + s})
                                      for recs in [captured(s)] + filmless(s)],
    "flowreplay.clean_setup": lambda m, s: m.clean_setup(test_report(s)["scenarios"][0]["setup"]),
    "flowreplay._valid_matcher": lambda m, s: m._valid_matcher({"regex": s, "flags": s}),
    "flowreplay.valid_action": lambda m, s: [m.valid_action(a) for a in (
        {"do": "fill", "target": [{"selector": s}], "text": s}, {"do": "goto", "url": s}, {"do": s},
        {"do": "press", "key": s}, {"do": "expect", "target": [{"text": {"regex": s, "flags": s}}], "text": s})],
    "flowreplay.validate": lambda m, s: [m.validate(d) for d in (
        {"replay": m.VERSION, "id": "T1", "name": s, "recorded": s, "replayable": False, "why": s, "detail": s},
        {"replay": m.VERSION, "id": s, "name": s, "recorded": s, "replayable": True, "start": s, "lead_in": [],
         "steps": [{"name": s, "actions": [{"do": "goto", "url": s}]}], "app": s, "api": s})],
    "flowwriting.says_plainly": lambda m, s: m.says_plainly(s),
    "flowwriting.section": lambda m, s: (m.section(s, "Words to leave out"), m.section("## Words to leave out\n" + s, "Words to leave out")),
    "flowwriting.vague_words": lambda m, s: m.vague_words("## Words to leave out\n- `x` \u2192 y\n" + s),
    "flowwriting.words": lambda m, s: m.words(s),
    "flowwriting.sentences": lambda m, s: m.sentences(s),
    "flowwriting.check_sentence": lambda m, s: [m.check_sentence(s, 30, plain, m.vague_words(), frozenset(["T1"]))
                                                for plain in (False, True)],
    "flowwriting.needs_context": lambda m, s: m.needs_context(s),
    "flowwriting.prose_units": lambda m, s: m.prose_units(s),
    "flowwriting.lint_behaviours": lambda m, s: m.lint_behaviours([s, "Empty name: " + s]),
    "flowwriting.names_only_who": lambda m, s: m.names_only_who(s),
    "flowwriting.lint_titles": lambda m, s: m.lint_titles({"rules": [{"statement": s}], "existing_users": [
        {"id": "X1", "situation": s, "statement": s, "before": s, "after": s}]}),
    "flowwriting.lint_units": lambda m, s: [m.lint_units([(s, 30)], plain=plain) for plain in (False, True)],
    "flowwriting.lint_markdown": lambda m, s: m.lint_markdown(s),
    "flowwriting.lint_markdown.block": lambda m, s: m.lint_markdown("Renames the export.\n```json\n%s\n```\n" % json.dumps(
        {"statement": s, "summary": s[:2000], "existing_users": [{"situation": s[:2000], "before": s}]})),
    "flowsupport.Scrubber": lambda m, s: (scrubber(m, s)(s), scrubber(m, s).data({s: [s]})),
    "flowsupport.repo_key": lambda m, s: m.repo_key(s),
    "flowsupport._flow_frame": lambda m, s: m._flow_frame(s),
    "flowsupport._stdlib_frame": lambda m, s: m._stdlib_frame(s),
    "flowsupport.flow_lines": lambda m, s: [m.flow_lines(text, scrubber(m, ""), service) for service in (False, True)
                                            for text in (s, "Traceback (most recent call last):\n" + s, "flow: " + s)],
    "flowsupport.stage_name": lambda m, s: (m.stage_name(s), m.stage_name("review-lane-" + s)),
    "flowsupport.word": lambda m, s: m.word(s),
    "flowsupport.version_word": lambda m, s: m.version_word(s),
    "flowsupport.stamp": lambda m, s: m.stamp(s),
    "flowsupport.run_lines": lambda m, s: m.run_lines("card-1", support_card(s), 0, scrubber(m, "")),
    "flowsupport.app_entries": app_logs,
    "flowsupport.app_log": lambda m, s: m.app_log([("2026-01-01T00:00:00.000Z", "error", ["failed: " + s] + s.splitlines()),
                                                   ("2026-01-01T00:00:01.000Z", "error", ["x", "    at " + s])], scrubber(m, "")),
    "flowsupport.setup_results": lambda m, s: m.setup_results([
        ("2026-01-01T00:00:00.000Z", "setup", [line]) for line in (s, "machine %s tools failed: %s" % (s, s), "tools failed: " + s)],
        {}, scrubber(m, "")),
    "flowsupport.tool_versions": lambda m, s: m.tool_versions(lambda argv: subprocess.CompletedProcess(argv, 0, s, s)),
    "flowrecord.last_block": lambda m, s: (m.last_block(as_file(s)), m.last_block(as_file("```json\n%s\n```\n" % s))),
    "flowrecord.code_refs": lambda m, s: m.code_refs({"ref": s, "refs": [s], "evidence": {"refs": [s, "cart.js:12"]}}),
    "flowrecord.quote_turn": lambda m, s: (m.quote_turn(record_card(s), "discuss-1", 1), m.quote_turn(record_card(s), s, 1)),
    "flowrecord.item_of": items,
    "flowrecord.normal_from": record_decision,
    "flowrecord.add_decision": record_decision,
    "flowrecord.own_answer": lambda m, s: (m.own_answer({"quote": s}, "Q1"), m.own_answer({"quote": "Q1: yes %s Q2: no %s" % (s, s)}, "Q2")),
    "flowrecord.scenario_lines": lambda m, s: m.scenario_lines(record_card(s)),
    "flowrecord.section_block": lambda m, s: [m.section_block({"raw": raw}) for raw in (s, "```json\n%s\n```" % s, s + "```json\n{}\n```")],
    "flowrecord.flow_headings": lambda m, s: (m.flow_headings({"raw": s}), m.flow_headings({"md": "### 1. " + s})),
    "flowrecord.stem": lambda m, s: m.stem(s),
    "flowrecord.fact_stems": lambda m, s: m.fact_stems(s, pairs=True),
    "flowrecord.says_unchanged": lambda m, s: (m.says_unchanged(s, s + "!"), m.says_unchanged(s, "Same " + s)),
    "flowrecord.attach_facets": lambda m, s: m.attach_facets(rows(s), {"A1": ["T1"], "A2": ["T9"]}),
    "flowrecord.short_names": lambda m, s: m.short_names(rows(s), {"T1": s, "T2": "Empty name, " + s}),
    "flowrecord.decision_kind": lambda m, s: [m.decision_kind({"source": source, "subject": "plan:Q1", "question": s,
                                                               "chosen": s, "why": s, "kind": s}, {"Q1": {"kind": s}})
                                              for source in ("plan", "recorded", "walkthrough", "discuss")],
    "flowrecord.shot_links": lambda m, s: m.shot_links({"shots": [{"shot": s}, {"shot": "shots/T1-" + s}, s]}),
    "flowrecord.project_check": lambda m, s: m.project_check({"via": "command", "name": s, "did": s}),
    "flowrecord.without_comment_ids": lambda m, s: (m.without_comment_ids(s), m.without_comment_ids("r1234567 " + s)),
    "flowrecord.build_decisions": decisions,
    "flowrecord.decision_ref": lambda m, s: (m.decision_ref(s, "card-1"), m.decision_ref("card-1/plan:Q1/" + s, "card-1")),
    "flowrecord.plain_md": lambda m, s: m.plain_md(s),
    "flowrecord.raise_claim": lambda m, s: (m.raise_claim(s), m.raise_claim("- **%s** %s" % (s, s))),
    "flowrecord.raise_title": lambda m, s: (m.raise_title(s), m.raise_title("- **Changes what people rely on:** " + s)),
    "flowrecord.walk_choices": lambda m, s: [m.walk_choices({"sections": [
        {"id": "risk", "md": s, "raw": raw}, {"id": "raise", "md": s, "raw": s, "data": {"points": [s]}}]})
        for raw in (s, "```json\n%s\n```" % json.dumps({"decide": [{"id": s, "risk": s, "since": s, "level": s}]}))],
    "flowrecord.stored_card": store,
    "flowrecord.save_card": store,
    "flowrecord.forget_card": store,
    "flowrecord.media_file": store,
    "flowrecord.terms": lambda m, s: m.terms(s),
    "flowrecord.term_in": lambda m, s: m.term_in(s[:200], s),
    "flowrecord.content_words": lambda m, s: m.content_words(s),
    "flowrecord.plan_answers": plan_answers,
    "flowrecord.take_back": plan_answers,
    "flowrecord.parse_closes": lambda m, s: (m.parse_closes({"closes": [{"id": "Q1", "answer": s}, {"id": s, "answer": s}, s]},
                                                            {"card_questions": [{"id": "Q1"}, {"id": s}]}), m.parse_closes(s, {})),
    "flowdecidemcp._one_line": decide_call,
    "flowdecidemcp._same": decide_call,
    "flowdecidemcp._shape": lambda m, s: (m._shape(s), m._shape("```json\n%s\n```" % s)),
    "flowdecidemcp._alike": lambda m, s: (m._alike(s, s), m._alike("Totals are off by a cent", s)),
    "flowdecidemcp.change_call": change_call,
    "flowdecidemcp.chat_call": chat_call,
    "flowdecidemcp.filled": filled_spec,
    "flowpage.raw": lambda m, s: m.raw(s),
    "flowpage.said": lambda m, s: m.said(s, "(T1) " + s),
    "flowpage.place_of": lambda m, s: m.place_of([s, "cart.js:12"]),
    "flowcast.plain": lambda m, s: m.plain(as_cast(s)),
    "flowcast.read": cast_file,
    "flowcast.told": lambda m, s: (m.write(TMP / "t.cast", {"version": 2}, [[0.0, s]]), m.told(TMP / "t.cast"))[1],
    "flowcast.Hider": hider,
    "flowcast.may_hold_secret": lambda m, s: m.may_hold_secret(s),
    "flowcast.forced_cut": lambda m, s: m.forced_cut(s),
    "flowcast.shown_command": lambda m, s: m.shown_command(["python3", "-c", s]),
    "flowcast.hides": lambda m, s: m.hides(s),
    "flowcast.env_marks": lambda m, s: m.env_marks({"NOTE": s, s[:60]: s}),
    "flowcast.changed_env": lambda m, s: [m.changed_env({"PATH": s, "VIRTUAL_ENV": s, "NOTE": s}, marks)
                                          for marks in ("", "NOTE=abc123;" + s)],
    "flowcast.traced": lambda m, s: m.traced(["bash", "-c", s]),
    "flowcommands._words": lambda m, s: m._words(s),
    "flowcommands.problem": lambda m, s: [m.problem(x, TMP, TMP) for x in commands_again(s)],
    "flowcommands.ready": command_ready,
    "flowscenarios.asks": lambda m, s: m.asks({"asks": {"service": s, "sign_in": s, "secret": s, "details": [
        {"id": s, "label": s}, {"id": "d1", "label": s}]}}),
    "flowscenarios.person_skipped": lambda m, s: m.person_skipped({"result": "needs-you", "note": s, "by": s}),
    "flowscenarios.hide_secrets": lambda m, s: m.hide_secrets(s),
    "flowscenarios.cases": lambda m, s: m.cases({"id": "T1", "name": s, "did": s, "saw": s, "result": "pass", "checks": [
        {"what": s, "result": "pass", "saw": s, "input": s, "actual": s}]}),
    "flowscenarios.self_doable": lambda m, s: m.self_doable({"result": "needs-you", "note": s, "your_step": s}),
    "flowscenarios.given_parts": lambda m, s: m.given_parts(s),
    "flowscenarios._said": lambda m, s: [m._said(line) for line in s.splitlines()[:200] or [s]],
    "flowscenarios.heard": lambda m, s: m.heard(as_log(s), ["T1", "T3", "X2"]),
    "flowscenarios.chosen": lambda m, s: m.chosen(s),
    "flowscenarios.broad_change": lambda m, s: m.broad_change(s.splitlines()[:500] or [s]),
    "flowscenarios._after_id": lambda m, s: m._after_id("T1" + s, m.PROGRESS_ID.match("T1")),
    "flowscenarios._plain": lambda m, s: m._plain(s),
    "flowscenarios._outline": lambda m, s: m._outline(s),
    "flowscenarios.progress_of": lambda m, s: m.progress_of(s),
    "flowscenarios.tried": lambda m, s: m.tried(as_file(s), [("T1", s), ("T3", None)], output=as_log(s)),
    "flowscenarios.retest_progress": lambda m, s: m.retest_progress(as_file("- Rerunning: T1, T3\n" + s), [("T1", s)]),
    "flowscenarios.report_scenarios": lambda m, s: m.report_scenarios(as_file(s)),
    "flowscenarios.diff_parts": lambda m, s: m.diff_parts(s),
    "flowscenarios.video": lambda m, s: m.video(TMP, s),
    "flowactivity.is_plain": lambda m, s: m.is_plain(s),
    "flowactivity.plain": lambda m, s: m.plain(s),
    "flowactivity.unnamed": lambda m, s: m.unnamed(s),
    "flowactivity.own_file": lambda m, s: m.own_file(s, str(TMP)),
    "flowactivity.file_words": lambda m, s: m.file_words(s, str(TMP), [str(TMP)]),
    "flowactivity.own_words": lambda m, s: m.own_words(s),
    "flowactivity.first_sentence": lambda m, s: m.first_sentence(s),
    "flowactivity.unwrap": lambda m, s: m.unwrap(s),
    "flowactivity.segments": lambda m, s: m.segments(s),
    "flowactivity._file_arg": lambda m, s: m._file_arg(s.split()[:200] or [s]),
    "flowactivity._kind_of": lambda m, s: m._kind_of(["cat"] + (s.split()[:200] or [s]), str(TMP), [str(TMP)]),
    "flowactivity.command_reading": lambda m, s: m.command_reading(s, str(TMP), [str(TMP)]),
    "flowactivity.agent_words": lambda m, s: m.agent_words(s),
    "flowactivity.tool_action": lambda m, s: [m.tool_action(tool, {"command": s, "file_path": s, "pattern": s, "url": s,
                                                                 "description": s, "prompt": s, "query": s},
                                                          str(TMP), [str(TMP)]) for tool in ("Bash", "Read", "Grep", "WebFetch", "Task")],
    "flowactivity.error_words": lambda m, s: m.error_words(s, "claude"),
    "flowactivity.heading": lambda m, s: m.heading(s),
    "flowactivity.codex_text": lambda m, s: [m.codex_text(line, {}) for line in s.splitlines()[:200] or [s]],
    "flowfailure._clean": lambda m, s: m._clean(s),
    "flowfailure.last_line": lambda m, s: m.last_line(s),
    "flowfailure.cause": lambda m, s: m.cause(s, "claude"),
    "flowfailure.explain": lambda m, s: m.explain(s, s, "claude"),
    "flowfailure.log_of": lambda m, s: m.log_of(s),
    "flowgithub.normalise": lambda m, s: m.normalise({"title": s, "body": s, "url": s, "state": s, "headRefName": s,
                                                     "statusCheckRollup": [{"name": s, "conclusion": s}],
                                                     "reviews": [{"body": s, "state": s, "author": {"login": s}}]}),
    "flowgithub.problem": lambda m, s: m.problem(s, "acme"),
    "flowprogress.seconds": lambda m, s: m.seconds(s),
    "flowprogress.lane_name": lambda m, s: m.lane_name(s, {}),
    "flowhttp.fill": lambda m, s: m.fill(s, {"name": s}),
    "flowhttp.hide_headers": lambda m, s: m.hide_headers([(s, s), ("Authorization", s)], [s[:40]]),
    "flowhttp._text": lambda m, s: m._text(s.encode("utf-8", "replace"), "text/plain", 65536),
    "flowinbox.parse_key": lambda m, s: m.parse_key(s),
    "flowinbox.org_errors": lambda m, s: m.org_errors([{"message": s, "type": "FORBIDDEN"}]),
    "flowinbox.parse_diff": lambda m, s: m.parse_diff(s),
    "flowinbox.underneath": lambda m, s: m.underneath(s.splitlines()[:300] or [s], m.parse_diff(s)),
    "flowinbox.agent_answer": lambda m, s: m.agent_answer(s),
    "flowmeaning.pairs_of": lambda m, s: m.pairs_of({"pairs": [{"key": "b1", "was": s, "now": s + "."}]}),
    "flowmeaning.parse": lambda m, s: m.parse({"verdicts": [{"id": "1", "same": False, "change": s}]},
                                              [{"key": "b1", "kind": "behaviour", "was": s, "now": s}]),
    "flowexplain.clean_title": lambda m, s: m.clean_title(s, "T1"),
    "flowdraft.turns": transcript,
    "flowdraft.handled": lambda m, s: handled_turns(m, s),
    "flowdraft._norm": lambda m, s: m._norm(s),
    "flowdraft._quoted": lambda m, s: m._quoted({"turns": [{"turn": 1, "person": s, "claude": s}]}, s[:200], 1),
    "flowdraft.plain_mentions": lambda m, s: m.plain_mentions(s, {"turns": [{"turn": 1, "person": s, "claude": s}]}),
    "flowdraft._names": lambda m, s: m._names({"turn": 1, "person": s, "claude": s},
                                              {"id": "F1", "key": "k1", "title": s, "file": s[:200]}),
    "flowpty.frames": lambda m, s: m.frames(bytearray(s.encode("utf-8", "replace"))),
}

NO_TEXT = "reads no text from outside: "
EXEMPT = {
    "flowcast.record": "runs the command it is given; what that prints goes through Hider, which is a reader here",
    "flowcast.end_group": NO_TEXT + "it waits for a process group to go, at most a set time",
    "flowcast.base_checkout": NO_TEXT + "its names are Flow's own (a commit, a repository's folder)",
    "flowcast.next_name": NO_TEXT + "it counts up to the first free name in the card's folder",
    "flowcommands.Session._wait": "waits on the command it runs, until that ends or the person stops it",
    "flowcommands.Session.linger": "holds the terminal open until the person takes it over or closes it",
    "flowcommands.plan_main": "the demo's and the tests' plan: it waits for a file they name",
    "flowscenarios._before_of": NO_TEXT + "it matches an id Flow gave (B1) in full",
    "flowscenarios.draft_input": "builds the draft pass's input from the card's own lists; the person's words are cut to length first",
    "flowscenarios.store_draft": NO_TEXT + "it numbers a case the draft pass returned, already parsed",
    "flowscenarios.added_by": NO_TEXT + "it matches an id Flow gave in full",
    "flowscenarios.test_log": NO_TEXT + "it matches the names of Flow's own log files",
    "flowscenarios._next": NO_TEXT + "it counts ids Flow gave",
    "flowscenarios.registry": NO_TEXT + "it reads scenarios.json, which Flow writes",
    "flowscenarios.record": NO_TEXT + "it takes a report's scenarios already parsed, and matches ids Flow gave",
    "flowscenarios.registry_lines": NO_TEXT + "it words scenarios.json, which Flow writes",
    "flowgithub.target": NO_TEXT + "it matches a PR's address the person or Flow gave, in full",
    "flowprogress.Ticker._loop": "the progress thread's loop: it waits on a timer and ends with its command",
    "flowprogress.prune_entries": NO_TEXT + "it matches the names of Flow's own progress files",
    "flowprogress.current_all": NO_TEXT + "it matches the names of Flow's own progress files",
    "flowprogress.attempts": NO_TEXT + "it matches the names of Flow's own progress files",
    "flowhttp.session_files": NO_TEXT + "it matches a session's name in full and refuses any other",
    "flowhttp.next_name": NO_TEXT + "it counts up to the first free name in the card's folder",
    "flowinbox.gh_graphql": "runs gh with a timeout; what it prints is JSON, read by json.loads",
    "flowinbox.Inbox.get": "waits on a timer, at most WAIT_MAX",
    "flowinbox.Inbox.start": "the inbox's refresh loop: it waits on a timer",
    "flowinbox.fetch_diff": "runs gh with a timeout and a size limit; the diff is read by parse_diff, a reader here",
    "flowinbox.Glances.path": NO_TEXT + "it makes a file name from a key Flow built",
    "flowmeaning.cache": NO_TEXT + "it reads the verdicts Flow kept",
    "flowmeaning.waiting": NO_TEXT + "it reads the pairs Flow kept",
    "flowdraft.transcript_name": NO_TEXT + "it matches a session's name the app gave, in full",
    "flowdraft._pending_path": NO_TEXT + "it makes a file name from a session's name",
    "flowdraft._thread_path": NO_TEXT + "it makes a file name from a thread's key",
    "flowpty.Terminal.drain": "the app's terminal: it reads its own pseudo-terminal until that has nothing more",
    "flowpty.Terminal.end": "the app's terminal: it waits for the shell to go, at most a set time",
    "flowpty.Terminal.run": "the app's terminal: its loop ends with the shell or the app",
    "flowpty.parse": NO_TEXT + "it reads its own command line",
    "flowrecord._next_id": NO_TEXT + "it counts ids Flow gave, in the card's own record file",
    "flowrecord.related": NO_TEXT + "it follows links between records Flow keeps, each one once",
    "flowpage.Builder.broken_rows": NO_TEXT + "its loop joins failures by keys Flow gave, each step nearer the root",
}


def matchers(module):
    """The functions of a module that match or loop: "module.function" (a method as "module.Class.method") for each
    one whose body calls a regular expression (re.<function>, or a pattern the module compiled) or has a `while`."""
    tree = ast.parse((ROOT / "lib" / (module + ".py")).read_text())
    compiled = {n.targets[0].id for n in tree.body if isinstance(n, ast.Assign) and isinstance(n.targets[0], ast.Name)
                and isinstance(n.value, ast.Call) and getattr(n.value.func, "attr", "") == "compile"}

    def uses(fn):
        for n in ast.walk(fn):
            if isinstance(n, ast.While):
                return True
            if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and isinstance(n.func.value, ast.Name) \
                    and n.func.attr in ("sub", "subn", "match", "search", "finditer", "findall", "fullmatch", "split") \
                    and (n.func.value.id == "re" or n.func.value.id in compiled):
                return True
        return False
    out = []

    def visit(node, prefix):
        for n in node.body:
            if isinstance(n, ast.ClassDef):
                visit(n, prefix + n.name + ".")
            elif isinstance(n, ast.FunctionDef) and uses(n):
                out.append(prefix + n.name)
    visit(tree, module + ".")
    return out


def listed_test():
    print("== every function that matches or loops in the modules that read outside text is run here, or says why not")
    found = [name for module in MODULES for name in matchers(module)]
    covered = lambda name: name in READERS or name in EXEMPT or (  # noqa: E731 - a class's methods run under its name
        name.rsplit(".", 1)[0] in READERS and name.count(".") == 2)
    missing = [n for n in found if not covered(n)]
    check(not missing, "none is left out (%s)%s" % (", ".join(missing) or "none", (
        "\n  Add each to READERS in tests/hostile_test.py with how to call it on a text, or to EXEMPT with why it never "
        "reads text from outside.") if missing else ""))
    known = set(found) | {"%s.%s" % (m, n) for m in MODULES for n in dir(__import__(m))}
    gone = [n for n in list(READERS) + list(EXEMPT) if n not in known and ".".join(n.split(".")[:2]) not in known]
    check(not gone, "and every one listed still exists (%s)" % (", ".join(gone) or "none"))
    both = sorted(set(READERS) & set(EXEMPT))
    check(not both, "none is both run and exempt (%s)" % (", ".join(both) or "none"))


BENIGN = "## T3 Export orders\n- T1: pass, the list shows 3 orders\nAuthorization: Bearer abc\nRead cart.js and ran the tests.\n"


def readers_test(texts):
    print("== every reader ends on hostile text, within %.0f s of work a call" % LIMIT_S)
    big = hostile(BIG)
    texts = dict(texts, **{"%s, as long as a recording" % k: big[k] for k in BIG_TEXTS})
    slow, broken, calls, started = [], [], 0, time.time()
    for name, call in sorted(READERS.items()):
        module = __import__(name.split(".")[0])
        try:
            call(module, BENIGN)
        except (TypeError, AttributeError, KeyError, IndexError, NameError) as e:
            # The call is written wrong, so hostile text would prove nothing.
            broken.append("%s: %s: %s" % (name, type(e).__name__, e))
            continue
        except Exception:  # noqa: BLE001 - a reader may refuse a text (its own error): that is an answer
            pass
        for what, text in texts.items():
            took, why = bounded(lambda: call(module, text))
            calls += 1
            if why:
                slow.append("%s on %s" % (name, what))
    for line in slow + broken:
        print("  " + line[:300])
    check(not broken, "each is called as it is meant to be (%d readers)" % len(READERS))
    check(not slow, "%d calls over %d texts, none past the limit (%.0f s in all)" % (calls, len(texts), time.time() - started))


def main():
    texts = hostile()
    try:
        listed_test()
        readers_test(texts)
        patterns_test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
