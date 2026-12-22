#!/usr/bin/python3
"""Each browser test of a test pass recorded as steps Flow can replay (lib/flowreplay.py): python3 tests/replay_test.py

Pure: the parser on the code the Playwright MCP (0.0.86) prints, the capture of a recorded stream, what a recording
holds, and how the folder is kept. The stream fixture (fixtures/replay-stream.jsonl) is the real MCP's output for a
tiny invented shop app, with Flow's reporting calls and the video copies between, as a tester makes them; paths and
the address are invented. tests/run.py test_replay_record_test runs it through a test pass end to end."""
import json
import os
import shutil
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "lib"))
import flowreplay as fr  # noqa: E402
import flowrunners as runners  # noqa: E402

TMP = tempfile.mkdtemp(prefix="flow-replay-")
FIXTURE = os.path.join(HERE, "fixtures", "replay-stream.jsonl")
TASK = "/tmp/flow-task"
SECRET = "acme-dev-pass"
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def parsed(code):
    try:
        return fr.parse_code(code)
    except fr.Unreplayable as e:
        return ("no", e.why)


def role(r, name=None, **more):
    seg = {"by": "role", "role": r}
    if name is not None:
        seg["name"] = name
    seg.update(more)
    return seg


# ------------------------------------------------------------------------------------------------- the parser

def parser_forms_test():
    print("== each form the Playwright MCP prints, read back as an action")
    cases = [
        ("await page.goto('http://localhost:8101/orders/42');", [{"do": "goto", "url": "http://localhost:8101/orders/42"}]),
        ("await page.getByRole('button', { name: 'Save' }).click();",
         [{"do": "click", "target": [role("button", "Save")]}]),
        ("await page.getByRole('button', { name: 'More' }).dblclick();",
         [{"do": "dblclick", "target": [role("button", "More")]}]),
        ("await page.getByRole('listitem').filter({ hasText: 'acme Delete' }).getByRole('button').click({\n"
         "  button: 'right',\n  modifiers: ['Shift']\n});",
         [{"do": "click", "target": [role("listitem"), {"by": "filter", "has_text": "acme Delete"}, role("button")],
           "button": "right", "modifiers": ["Shift"]}]),
        ("await page.getByRole('textbox', { name: 'Email' }).fill('tester@example.com');",
         [{"do": "fill", "target": [role("textbox", "Email")], "text": "tester@example.com"}]),
        ("await page.getByRole('textbox', { name: 'Notes' }).pressSequentially('line one\\nline two');",
         [{"do": "type", "target": [role("textbox", "Notes")], "text": "line one\nline two"}]),
        ("await page.getByRole('textbox', { name: 'Password' }).press('Enter');",
         [{"do": "press", "target": [role("textbox", "Password")], "key": "Enter"}]),
        ("// Press Enter\nawait page.keyboard.press('Enter');", [{"do": "press", "key": "Enter"}]),
        ("// Press abc\nawait page.keyboard.type('abc');", [{"do": "type", "text": "abc"}]),
        ("await page.getByRole('checkbox', { name: 'Send invoices' }).check();",
         [{"do": "check", "target": [role("checkbox", "Send invoices")]}]),
        ("await page.getByRole('radio', { name: 'Large' }).uncheck();",
         [{"do": "uncheck", "target": [role("radio", "Large")]}]),
        ("await page.getByLabel('Plan').selectOption('free');",
         [{"do": "select", "target": [{"by": "label", "text": "Plan"}], "values": ["free"]}]),
        ("await page.getByLabel('Sizes').selectOption(['s', 'l']);",
         [{"do": "select", "target": [{"by": "label", "text": "Sizes"}], "values": ["s", "l"]}]),
        ("await page.getByRole('button', { name: 'More' }).hover();",
         [{"do": "hover", "target": [role("button", "More")]}]),
        ('await fileChooser.setFiles(["/tmp/flow-task/test-shots/logo.png"])',
         [{"do": "upload", "files": ["/tmp/flow-task/test-shots/logo.png"]}]),
        ("await page.getByLabel('Logo').setInputFiles('/tmp/flow-task/logo.png');",
         [{"do": "upload", "target": [{"by": "label", "text": "Logo"}], "files": ["/tmp/flow-task/logo.png"]}]),
        ('await page.getByText("Team created").first().waitFor({ state: \'visible\' });',
         [{"do": "wait", "target": [{"by": "text", "text": "Team created"}, {"by": "first"}], "state": "visible"}]),
        ('await page.getByText("Loading").first().waitFor({ state: \'hidden\' });',
         [{"do": "wait", "target": [{"by": "text", "text": "Loading"}, {"by": "first"}], "state": "hidden"}]),
        ("await new Promise(f => setTimeout(f, 2 * 1000));", [{"do": "wait", "seconds": 2}]),
        ("await new Promise(f => setTimeout(f, 0.5 * 1000));", [{"do": "wait", "seconds": 0.5}]),
    ]
    for code, want in cases:
        got = parsed(code)
        check(got == want, "%s -> %s" % (code.split("\n")[-1][:70], json.dumps(got)[:120]))


def parser_locators_test():
    print("== locators: each kind, chains, exact, regular expressions, frames")
    cases = [
        ("page.getByRole('button', { name: 'Save', exact: true })", [role("button", "Save", exact=True)]),
        ("page.getByRole('button', { name: /save d/i })", [role("button", {"regex": "save d", "flags": "i"})]),
        ("page.getByRole('heading', { name: 'West', level: 2 })", [role("heading", "West", level=2)]),
        ("page.getByRole('checkbox', { name: 'Agree', checked: true })", [role("checkbox", "Agree", checked=True)]),
        ("page.getByText('Hello')", [{"by": "text", "text": "Hello"}]),
        ("page.getByText('Ready', { exact: true })", [{"by": "text", "text": "Ready", "exact": True}]),
        ("page.getByText(/hello w/i)", [{"by": "text", "text": {"regex": "hello w", "flags": "i"}}]),
        ("page.getByLabel('Code', { exact: true })", [{"by": "label", "text": "Code", "exact": True}]),
        ("page.getByPlaceholder('Search orders')", [{"by": "placeholder", "text": "Search orders"}]),
        ("page.getByTestId('status-line')", [{"by": "testid", "id": "status-line"}]),
        ("page.locator('#code')", [{"by": "css", "selector": "#code"}]),
        ("page.locator('section:has-text(\"East\") button')",
         [{"by": "css", "selector": 'section:has-text("East") button'}]),
        ("page.locator('section').filter({ hasText: 'WestOpen' }).getByRole('button')",
         [{"by": "css", "selector": "section"}, {"by": "filter", "has_text": "WestOpen"}, role("button")]),
        ("page.locator('li', { hasText: /acme/ })", [{"by": "css", "selector": "li", "has_text": {"regex": "acme", "flags": ""}}]),
        ("page.getByRole('button', { name: 'Open', exact: true }).nth(1)",
         [role("button", "Open", exact=True), {"by": "nth", "index": 1}]),
        ("page.getByRole('button', { name: 'Archive' }).first()", [role("button", "Archive"), {"by": "first"}]),
        ("page.getByRole('row').last()", [role("row"), {"by": "last"}]),
        ("page.getByRole('row').filter({ hasNotText: 'paid' })", [role("row"), {"by": "filter", "has_not_text": "paid"}]),
        ("page.locator('iframe[name=\"help\"]').contentFrame().getByRole('button', { name: 'Need help?' })",
         [{"by": "css", "selector": 'iframe[name="help"]'}, {"by": "frame"}, role("button", "Need help?")]),
        ("page.frameLocator('#pay').getByLabel('Card number')",
         [{"by": "css", "selector": "#pay"}, {"by": "frame"}, {"by": "label", "text": "Card number"}]),
    ]
    for loc, want in cases:
        got = parsed("await %s.click();" % loc)
        check(got == [{"do": "click", "target": want}], "%s -> %s" % (loc[:70], json.dumps(got)[:120]))


def parser_quoting_test():
    print("== quoting and escapes, as the MCP writes them (single quotes, JSON's double quotes)")
    cases = [
        ("fill('flow-test-acme \\'x\\' \"y\" \\\\ é')", "flow-test-acme 'x' \"y\" \\ é"),
        ("fill('Order 42 for acme\\'s team \\'')", "Order 42 for acme's team '"),
        ('fill("tab\\there \\u00e9 \\ud83d\\ude00")', "tab\there é \U0001F600"),
        ("fill('back\\\\slash / and \\/')", "back\\slash / and /"),
        ("fill('')", ""),
    ]
    for call, want in cases:
        got = parsed("await page.getByRole('textbox', { name: 'Team name' }).%s;" % call)
        check(got == [{"do": "fill", "target": [role("textbox", "Team name")], "text": want}],
              "%s -> %r" % (call, got[0].get("text") if isinstance(got, list) else got))
    got = parsed("await page.getByRole('button', { name: 'Résumé ✓ \"quoted\" \\\\ back' }).hover();")
    check(got == [{"do": "hover", "target": [role("button", 'Résumé ✓ "quoted" \\ back')]}],
          "a name with an accent, a mark, quotes and a backslash (%r)" % (got,))
    got = parsed("await page.getByRole('button', { name: 'Save' }).click(); await page.keyboard.press('Enter');\n"
                 "await page.goto('http://localhost:8101/teams');")
    check([a["do"] for a in got] == ["click", "press", "goto"],
          "several accepted statements in one section, on one line or more, each an action (%r)" % (got,))


def parser_rejects_test():
    print("== anything else is never run: the test is one Flow can't replay, with a plain reason")
    script, other, mouse = fr.WHY_SCRIPT, fr.WHY_OTHER, fr.WHY_MOUSE
    cases = [
        ("await page.evaluate('() => document.title');", script),
        ("await page.evaluate('() => performance.now()');", script),
        ("await page.getByRole('button').evaluate('(e) => e.click()');", script),
        ("await page.locator('li').evaluateAll('els => els.length');", script),
        ("await (async page => { await page.click('x'); })(page);", script),
        ("await page.addInitScript('window.x = 1');", script),
        ("window.location = 'http://localhost:8101/admin';", other),
        ("console.log(1);", other),
        ("await page.goto('http://localhost:8101/a'); fetch('http://localhost:8101/b');", other),
        ("await page.goto('http://localhost:8101/a') + 1;", other),
        ("await page.getByRole('textbox').fill('a' + 'b');", other),
        ("await page.getByRole('textbox').fill(process.env['PASSWORD']);", other),
        ("await page.getByRole('textbox').fill(`template ${x}`);", other),
        ("await page.goto(url);", other),
        ("await page.goto('javascript:alert(1)');", other),
        ("/* hidden */ await page.goto('http://localhost:8101/a');", other),
        ("await page.locator('text=Hello world').hover();", other),
        ("await page.locator('role=button[name=\"Save\"]').hover();", other),
        ("await page.locator('xpath=//button').click();", other),
        ("await page.locator('//button').click();", other),
        ("await page.locator('div >> nth=1').click();", other),
        ("await page.getByAltText('Acme logo').hover();", other),
        ("await page.getByTitle('Help text').hover();", other),
        ("await page.goBack();", other),
        ("await page.reload();", other),
        ("// Click mouse at coordinates (10, 20)\nawait page.mouse.click(10, 20);", mouse),
        ("await page.getByRole('button').dragTo(page.getByRole('list'));", other),
        ("await page.context().addCookies([{\"name\": \"a\"}]);", other),
        ("await browser.close();", other),
        ("await page.getByRole('button', { name: 'Save', force: true }).click();", other),
        ("await page.getByRole('button').click({ force: true });", other),
        ("await page.getByRole('button').click({ button: 'side' });", other),
        ("await page.getByText(/x/gq).click();", other),
        ("await page.getByRole('button').nth(1.5).click();", other),
        ("await page.getByRole('button').waitFor({ state: 'gone' });", other),
        ("await new Promise(f => setTimeout(f, 2 * 999));", other),
        ("await page.getByRole('textbox').fill('unterminated);", other),
        ("await page.getByRole('textbox').fill('\\q');", other),
        ("", None),
    ]
    for code, why in cases:
        got = parsed(code)
        want = [] if why is None else ("no", why)
        check(got == want, "%s -> %s" % (code.replace("\n", " ")[:72], got))
    try:
        fr.parse_code("await page.evaluate('() => fetch(\"/x\")');")
        detail = None
    except fr.Unreplayable as e:
        detail = e.detail
    check(detail == "await page.evaluate('() => fetch(\"/x\")');", "the line is kept as the detail, for whoever reads "
                                                                     "the file, never to run (%r)" % detail)


def timing_probe_test():
    print("== a page script that only reads timings is the pass measuring a step, left out of the recording")
    reads = ["() => performance.now()",
             "() => { const m = 1234.5; return Math.max(...performance.getEntriesByType('resource')"
             ".filter(e => e.startTime > m).map(e => e.responseEnd)) - m; }",
             "() => performance.getEntriesByType('navigation').concat(performance.getEntriesByType('resource'))"
             ".map((e, i) => [e.name, e.startTime, e.responseEnd])"]
    acts = ["() => document.title", "() => { window.flag = true }", "() => fetch('/api/x')",
            "() => performance.now() && document.body.click()", "(el) => el.remove()", "() => { let a = 1; a = 2 }",
            "() => import('/src/flags.ts')", "() => `x`", "(a = alert(1)) => a", "", "() => performance.clearMarks()"]
    check(all(fr.timing_probe(s) for s in reads), "timing reads are probes: %s" % [
        s for s in reads if not fr.timing_probe(s)])
    check(not any(fr.timing_probe(s) for s in acts),
          "anything else is not: %s" % [s for s in acts if fr.timing_probe(s)])


# ------------------------------------------------------------------------------------------------------ capture

REPORT = {
    "scenarios": [
        {"id": "T1", "name": "Create a team", "result": "pass",
         "steps": [{"name": "Fill in the team", "ms": 10}, {"name": "create the team", "ms": 20}],
         "setup": [{"method": "POST", "url": "/api/sessions", "body": {"email": "{{login_email}}",
                                                                       "password": "{{login_password}}"},
                    "save": {"token": "token"}, "what": "a session"},
                   {"method": "POST", "url": "/api/teams", "headers": {"Authorization": "Bearer {{token}}"},
                    "body": {"name": "flow-test-acme-7k2", "owner": SECRET}, "what": "the team"}]},
        {"id": "T2", "name": "Ask for help and find the team", "result": "pass",
         "needs": "signed in, with a team named flow-test-acme-7k2"},
        {"id": "X1", "name": "Open an order and come back", "result": "pass"},
        {"id": "T3", "name": "The API refuses an empty name", "via": "api", "result": "pass"}],
    "logins": [{"where": "Sign-in", "user": "flow-test-member@example.com", "password": "flow-test-Kd82qx",
                "made_by": "T1"}],
    "values": [{"label": "Team name", "value": "flow-test-acme-7k2", "fresh": True},
               {"label": "Invoice number", "value": "INV-42", "fresh": True},
               {"label": "Plan", "value": "Pro"}]}


def captured(lines, path=None, token="pass-1", fresh=True):
    path = path or os.path.join(TMP, "capture-%d.jsonl" % len(os.listdir(TMP)))
    cap = fr.Capture(path, token, task_dir=TASK, secrets={"login": SECRET}, fresh=fresh)
    for line in lines:
        cap.line(line)
    return path, fr.read_capture(path, token)


def capture_test():
    print("== a recorded stream: two browser tests with lead-ins, setup, and one with a line Flow can't replay")
    lines = open(FIXTURE).read().splitlines()
    path, records = captured(lines)
    text = open(path).read()
    check(SECRET not in text and "acme-dev-pass" not in text,
          "the login file's password never reaches the captured file")
    check(not [r for r in records if r.get("tool") in ("browser_take_screenshot", "browser_evaluate")],
          "a screenshot and a timing read are left out")
    out = fr.build(records, REPORT, secrets={"login": SECRET}, recorded="2026-12-18T10:00:00")
    check(sorted(out) == ["T1", "T2", "X1"], "a recording for each browser test of the report, none for the API "
                                             "one (%s)" % sorted(out))
    t1, t2, x1 = out["T1"], out["T2"], out["X1"]
    check(all(fr.validate(x) for x in out.values()), "each holds the documented shape")
    check(t1["replayable"] and t1["start"] == "http://localhost:8101/teams.html",
          "T1 starts where the browser was when its video started (%r)" % t1.get("start"))
    check([a["do"] for a in t1["lead_in"]] == ["goto", "fill", "fill", "press"]
          and t1["lead_in"][2] == {"do": "fill", "target": [role("textbox", "Password")], "secret": "login"},
          "its lead-in is the sign-in before the video, the login file's password as a reference (%r)" % t1["lead_in"])
    check([(s["name"], [a["do"] for a in s["actions"]]) for s in t1["steps"]] == [
        ("Fill in the team", ["fill", "select", "check"]), ("create the team", ["click", "wait"])],
          "its steps are the step names it reported (in the report's spelling), each with its actions (%r)"
          % [(s["name"], [a["do"] for a in s["actions"]]) for s in t1["steps"]])
    check(t1["steps"][0]["actions"][1] == {"do": "select", "target": [{"by": "label", "text": "Plan"}],
                                           "values": ['Pro "plus"']},
          "a choice with quotes in it is kept as it was chosen")
    check(t1["setup"][1]["body"] == {"name": "flow-test-acme-7k2", "owner": "{{login_password}}"}
          and t1["setup"][0]["save"] == {"token": "token"},
          "its setup comes from the report, the login password written as its reference (%r)" % t1["setup"])
    check(t1["fresh"] == [{"label": "Team name", "value": "flow-test-acme-7k2"}],
          "its fresh values are the report's fresh ones it uses, not the others (%r)" % t1.get("fresh"))
    check([a["do"] for a in t2["lead_in"]] == ["goto", "fill", "fill", "press", "goto"]
          and t2["lead_in"][-1] == {"do": "goto", "url": "http://localhost:8101/teams.html"},
          "T2, which didn't sign in again, gets the last sign-in before its own lead-in (%r)" % t2["lead_in"])
    check(t2["steps"][0] == {"name": "ask for help", "actions": [{"do": "click", "target": [
        {"by": "css", "selector": 'iframe[name="help"]'}, {"by": "frame"}, role("button", "Need help?")]}]}
          and [a["do"] for a in t2["steps"][1]["actions"]] == ["fill", "press"]
          and t2["needs"] == "signed in, with a team named flow-test-acme-7k2" and "setup" not in t2,
          "its steps (a click in a frame, a search) and what it needs in words")
    check(x1 == {"replay": 1, "id": "X1", "name": "Open an order and come back", "recorded": "2026-12-18T10:00:00",
                 "replayable": False, "reason": fr.WHY_OTHER, "detail": "await page.goBack();"},
          "X1, which went back a page, can't be replayed, said by its reason code (%r)" % x1)
    # The same stream as Codex prints it: its MCP calls through Flow's converter (lib/flowrunners.py).
    codex, state, events, items = runners.runner("codex"), {}, [], {}
    for line in lines:
        ev = json.loads(line)
        for c in (ev.get("message") or {}).get("content") or []:
            if c.get("type") == "tool_use":
                server, _, name = c["name"][len("mcp__"):].partition("__")
                items[c["id"]] = ({"id": c["id"], "type": "mcp_tool_call", "server": server, "tool": name,
                                   "arguments": c["input"]} if c["name"].startswith("mcp__") else
                                  {"id": c["id"], "type": "command_execution", "command": c["input"].get("command")})
                events += codex.events(json.dumps({"type": "item.started", "item": items[c["id"]]}), state)
            elif c.get("type") == "tool_result":
                item = items[c["tool_use_id"]]
                done = dict(item, **({"result": {"content": c["content"], "isError": c.get("is_error")}}
                                     if item["type"] == "mcp_tool_call" else {"aggregated_output": "", "exit_code": 0}))
                events += codex.events(json.dumps({"type": "item.completed", "item": done}), state)
    path2 = os.path.join(TMP, "codex.jsonl")
    cap = fr.Capture(path2, "pass-1", task_dir=TASK, secrets={"login": SECRET})
    for ev in events:
        cap.event(ev)
    check(fr.build(fr.read_capture(path2, "pass-1"), REPORT, secrets={"login": SECRET},
                   recorded="2026-12-18T10:00:00") == out,
          "a pass on Codex, whose results come as the MCP's JSON, records the same")


def tool(tid, name, inp):
    return json.dumps({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": tid, "name": name,
                                                                     "input": inp}]}})


def result(tid, text, err=False):
    return json.dumps({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid, "is_error": err,
                                                                "content": [{"type": "text", "text": text}]}]}})


def browser(n, name, inp, code=None, url=None, text=None, err=False):
    body = text or ""
    if code:
        body += "### Ran Playwright code\n```js\n%s\n```\n" % code
    if url:
        body += "### Page\n- Page URL: %s\n" % url
    return [tool("t%d" % n, "mcp__browser__" + name, inp), result("t%d" % n, body or "### Result\nok", err)]


def flow_call(n, tool_name, **inp):
    return [tool("f%d" % n, "mcp__flow__" + tool_name, inp), result("f%d" % n, "Noted.")]


def stretch(n, sid_started=None, chapter=None, copy_to=None, video_file="video-1.webm", click="Save", copy_failed=False):
    lines = []
    if sid_started:
        lines += flow_call(n, "scenario_started", id=sid_started, name="x")
    lines += browser(n, "browser_navigate", {"url": "http://localhost:8101/a"},
                     code="await page.goto('http://localhost:8101/a');", url="http://localhost:8101/a")
    lines += browser(n + 1, "browser_start_video", {})
    if chapter:
        lines += browser(n + 2, "browser_video_chapter", {"title": chapter})
    lines += browser(n + 3, "browser_click", {"target": "e1"},
                     code="await page.getByRole('button', { name: '%s' }).click();" % click)
    lines += browser(n + 4, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/%s)\n" % video_file)
    if copy_to:
        lines += [tool("b%d" % n, "Bash", {"command": "cp '/tmp/out/%s' /tmp/flow-task/test-videos/%s.webm"
                                                      % (video_file, copy_to)}),
                  result("b%d" % n, "Permission to use Bash has been denied." if copy_failed else "", err=copy_failed)]
    return lines


def matching_test():
    print("== a video is matched to its scenario: Flow's reporting, else the chapter, else the copy; never a guess")
    report = {"scenarios": [{"id": i, "name": "scenario %s" % i} for i in ("T1", "T2", "T3", "X1")]}

    def built(lines):
        return fr.build(captured(lines)[1], report, recorded="r")
    out = built(stretch(10, chapter="T2: the second"))
    check(list(out) == ["T2"], "with no reporting call, the chapter title names it (%s)" % list(out))
    out = built(stretch(10, copy_to="T3"))
    check(list(out) == ["T3"], "with neither, the copy as <ID>.webm names it (%s)" % list(out))
    out = built(stretch(10, copy_to="T3", copy_failed=True))
    check(out == {}, "a copy that was refused names nothing (%s)" % list(out))
    out = built(stretch(10, sid_started="T1", chapter="T1: the first", copy_to="T1"))
    check(list(out) == ["T1"] and out["T1"]["steps"][0]["name"] == "scenario T1",
          "all three agree; with no step marks its actions are one step under the scenario's name (%r)"
          % out.get("T1", {}).get("steps"))
    out = built(stretch(10, sid_started="T1", copy_to="T2"))
    check(out == {}, "a copy that names another scenario leaves the video out (%s)" % list(out))
    out = built(stretch(10, sid_started="T1", chapter="X1: added"))
    check(out == {}, "so does a chapter that names another (%s)" % list(out))
    lines = flow_call(1, "scenario_started", id="T1", name="x") + flow_call(2, "scenario_result", id="T1",
                                                                            result="pass", summary="ok")
    out = built(lines + stretch(10, chapter="T2: next"))
    check(list(out) == ["T2"], "a scenario already reported is not the one a later video is of (%s)" % list(out))
    out = built(stretch(10, sid_started="T1", click="First") + stretch(30, sid_started="T1", click="Again"))
    check(list(out) == ["T1"] and out["T1"]["steps"][0]["actions"][0]["target"][0]["name"] == "Again",
          "a scenario recorded twice keeps its last recording")
    out = built(stretch(10, chapter="T9: not in the report"))
    check(out == {}, "a video of a scenario the report doesn't have is left out")
    # The browser hung and Flow's watchdog restarted it mid-video: that recording is gone; the next one counts.
    lines = (flow_call(1, "scenario_started", id="T1", name="x") + browser(5, "browser_start_video", {})
             + browser(6, "browser_click", {}, code="await page.getByRole('button', { name: 'Lost' }).click();")
             + browser(7, "browser_navigate", {}, text="The browser did not answer browser_navigate for 90 s, so Flow "
                                                       "stopped it and started a new one.", err=True)
             + browser(8, "browser_stop_video", {}, text="### Result\nNo videos were recorded."))
    out = built(lines)
    check(out == {}, "a video cut short by a browser restart is left out (%s)" % list(out))
    out = built(lines + stretch(20, click="Kept"))
    check(list(out) == ["T1"] and out["T1"]["steps"][0]["actions"][0]["target"][0]["name"] == "Kept"
          and [a["do"] for a in out["T1"]["lead_in"]] == ["goto"],
          "and the scenario's next video counts, its lead-in only what came after the restart")
    # A step mark before any action, and an action before the first mark: it joins the first step.
    lines = (flow_call(1, "scenario_started", id="T1", name="x") + browser(5, "browser_start_video", {})
             + browser(6, "browser_click", {}, code="await page.getByRole('button', { name: 'Early' }).click();")
             + flow_call(7, "step_started", id="T1", name="first")
             + browser(8, "browser_click", {}, code="await page.getByRole('button', { name: 'A' }).click();")
             + flow_call(9, "step_started", id="T1", name="empty")
             + flow_call(10, "step_started", id="T1", name="second")
             + browser(11, "browser_click", {}, code="await page.getByRole('button', { name: 'B' }).click();")
             + browser(12, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/v.webm)\n"))
    steps = built(lines)["T1"]["steps"]
    check([(s["name"], len(s["actions"])) for s in steps] == [("first", 2), ("second", 1)],
          "an action before the first step joins it; a step with no actions is left out (%r)"
          % [(s["name"], len(s["actions"])) for s in steps])


def rules_test():
    print("== what a recording never keeps: other tabs, dialogs, unknown passwords, files from elsewhere, secrets")
    report = {"scenarios": [{"id": "T1", "name": "one"}],
              "logins": [{"where": "x", "user": "a@example.com", "password": "flow-test-Kd82qx", "made_by": "T1"}]}

    def one(*body, lead=()):
        lines = flow_call(1, "scenario_started", id="T1", name="x") + list(lead) + browser(
            2, "browser_start_video", {})
        for n, b in enumerate(body):
            lines += b
        lines += browser(99, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/v.webm)\n")
        return fr.build(captured(lines)[1], report, secrets={"login": SECRET}, recorded="r").get("T1")
    fill = "await page.getByRole('textbox', { name: 'Password' }).fill('%s');"
    check(one(browser(3, "browser_type", {}, code=fill % "flow-test-Kd82qx"))["replayable"],
          "a throwaway account's password (in the report's logins) is kept")
    check(one(browser(3, "browser_type", {}, code=fill % "hunter22"))["reason"] == fr.WHY_PASSWORD,
          "a password that isn't one of the test's accounts makes it unreplayable")
    got = one(browser(3, "browser_navigate", {}, code="await page.goto('http://localhost:8101/?k=%s');" % SECRET))
    check(got["reason"] == fr.WHY_SECRET and SECRET not in json.dumps(got),
          "the login password anywhere but a typed field makes it unreplayable, and is not kept (%r)" % got)
    check(one(browser(3, "browser_handle_dialog", {"accept": True}, text="### Page\n- Page URL: http://x/\n"))[
        "reason"] == fr.WHY_DIALOG, "answering a dialog can't be replayed")
    check(one(browser(3, "browser_tabs", {"action": "select", "index": 0}, text="### Result\n- 0: x\n"))[
        "reason"] == fr.WHY_TABS, "switching tabs during the test can't be replayed")
    got = one(browser(3, "browser_click", {}, code="await page.getByRole('button').click();"),
              lead=browser(4, "browser_tabs", {"action": "new", "url": "http://localhost:8101/a"},
                           code="await page.goto('http://localhost:8101/a');")
              + browser(5, "browser_tabs", {"action": "select", "index": 1}, text="### Result\n- 1: x\n"))
    check(got["replayable"] and got["lead_in"] == [{"do": "goto", "url": "http://localhost:8101/a"}],
          "opening its own tab before the test is its page opening; selecting a tab then is left out (%r)" % got)
    check(one(browser(3, "browser_evaluate", {"function": "() => localStorage.clear()"},
                      code="await page.evaluate('() => localStorage.clear()');"))["reason"] == fr.WHY_SCRIPT,
          "a page script that does more than read timings can't be replayed")
    check(one(browser(3, "browser_mouse_click_xy", {"x": 1, "y": 2},
                      code="// Click mouse at coordinates (1, 2)\nawait page.mouse.click(1, 2);"))["reason"] == fr.WHY_MOUSE,
          "a click by screen position can't be replayed")
    check(one(browser(3, "browser_resize", {"width": 1, "height": 2}, text="### Result\nok"))["reason"] == fr.WHY_OTHER,
          "a browser action that printed no code can't be replayed")
    got = one(browser(3, "browser_file_upload", {}, code='await fileChooser.setFiles(["/tmp/flow-task/test-shots/a.png"])'))
    check(got["replayable"] and got["steps"][0]["actions"] == [{"do": "upload", "files": ["test-shots/a.png"]}],
          "a file from the task folder is kept relative to it (%r)" % got.get("steps"))
    check(one(browser(3, "browser_file_upload", {}, code='await fileChooser.setFiles(["/srv/shop/a.png"])'))[
        "reason"] == fr.WHY_FILE, "a file from anywhere else can't be replayed")
    check(one(browser(3, "browser_click", {}, code="await page.getByRole('button').click();"),
              browser(4, "browser_snapshot", {}, text="### Snapshot\n- x"),
              browser(5, "browser_take_screenshot", {}, code="// Screenshot viewport\nawait page.screenshot({});"),
              browser(6, "browser_console_messages", {}, text="### Result\n"),
              browser(7, "browser_evaluate", {"function": "() => performance.now()"},
                      code="await page.evaluate('() => performance.now()');"),
              browser(8, "browser_click", {}, text="### Error\nTimeout", err=True))["steps"][0]["actions"] == [
        {"do": "click", "target": [role("button")]}],
          "looking (snapshots, screenshots, console, a timing read) and a failed action are left out")


# ----------------------------------------------------------------------------------------------- the shape

def shape_test():
    print("== the shape: what a reader accepts, and what it drops")
    lines = open(FIXTURE).read().splitlines()
    out = fr.build(captured(lines)[1], REPORT, secrets={"login": SECRET}, recorded="2026-12-18T10:00:00")
    good = out["T1"]
    check(fr.validate(good) and fr.validate(out["X1"]), "a built recording is valid, replayable or not")

    def broken(change):
        data = json.loads(json.dumps(good))
        change(data)
        return fr.validate(data)
    bad = {
        "another version": lambda d: d.update(replay=2),
        "an id that is no scenario's": lambda d: d.update(id="../T1"),
        "an action Flow doesn't know": lambda d: d["steps"][0]["actions"].append({"do": "eval", "code": "x"}),
        "a locator Flow doesn't know": lambda d: d["steps"][0]["actions"][0].update(target=[{"by": "xpath", "x": "//a"}]),
        "a CSS selector that is another engine": lambda d: d["steps"][0]["actions"][0].update(
            target=[{"by": "css", "selector": "text=Save"}]),
        "a fill with both text and a secret": lambda d: d["steps"][0]["actions"][0].update(secret="login"),
        "an upload by absolute path": lambda d: d["steps"][0]["actions"].append({"do": "upload", "files": ["/etc/x"]}),
        "an upload outside the folder": lambda d: d["steps"][0]["actions"].append({"do": "upload", "files": ["../x"]}),
        "a goto that is no web address": lambda d: d["lead_in"].insert(0, {"do": "goto", "url": "javascript:x"}),
        "a step with no actions": lambda d: d["steps"].append({"name": "x", "actions": []}),
        "a step with no name": lambda d: d["steps"][0].update(name=" "),
        "setup that refers to nothing saved": lambda d: d["setup"][1]["headers"].update(X="{{nothing}}"),
        "a start that is no web address": lambda d: d.update(start="file:///etc/passwd"),
        "a fresh value without a label": lambda d: d["fresh"].append({"value": "x"}),
        "a wait of an hour": lambda d: d["steps"][0]["actions"].append({"do": "wait", "seconds": 3600}),
        "an unreplayable one with steps": lambda d: d.update(replayable=False, reason=fr.WHY_OTHER),
        "a replayable one with no steps": lambda d: d.update(steps=[]),
    }
    for what, change in bad.items():
        check(not broken(change), "not valid: %s" % what)


def setup_test():
    print("== a scenario's setup from the report: requests a replay can send again, else dropped")
    ok = [{"method": "post", "url": "/api/sessions", "body": {"email": "{{login_email}}"}, "save": {"token": "token"}},
          {"method": "GET", "url": "/api/teams/{{token}}", "what": "  the   team "}]
    check(fr.clean_setup(ok) == [{"method": "POST", "url": "/api/sessions", "body": {"email": "{{login_email}}"},
                                  "save": {"token": "token"}},
                                 {"method": "GET", "url": "/api/teams/{{token}}", "what": "the team"}],
          "a method in any case, a reference to an earlier save, words tidied")
    for what, bad in (("a reference before it is saved", [{"method": "GET", "url": "/a/{{id}}"},
                                                         {"method": "POST", "url": "/b", "save": {"id": "id"}}]),
                      ("an unknown method", [{"method": "FETCH", "url": "/a"}]),
                      ("an address that is neither a path nor http", [{"method": "GET", "url": "file:///etc"}]),
                      ("an unknown field", [{"method": "GET", "url": "/a", "run": "rm -rf /"}]),
                      ("headers that aren't strings", [{"method": "GET", "url": "/a", "headers": {"X": 1}}]),
                      ("a save path that isn't one", [{"method": "GET", "url": "/a", "save": {"id": "a[0]"}}]),
                      ("an empty list", []), ("not a list", {"method": "GET"})):
        check(fr.clean_setup(bad) is None, "dropped: %s" % what)
    check(fr.clean_needs("  signed in as   a member ") == "signed in as a member" and fr.clean_needs(" ") is None
          and fr.clean_needs(["x"]) is None, "needs: plain words, or nothing")


def folder_test():
    print("== the folder: a rerun replaces its scenarios' recordings, keeps the others, drops a malformed file")
    folder = os.path.join(TMP, "test-replays")
    out = fr.build(captured(open(FIXTURE).read().splitlines())[1], REPORT, secrets={"login": SECRET}, recorded="r")
    check(fr.write_all(folder, out, ["T1", "T2", "X1", "T3"], everything=True) == ["T1", "T2", "X1"]
          and sorted(os.listdir(folder)) == ["T1.json", "T2.json", "X1.json"],
          "a full pass writes one file per browser test (%s)" % sorted(os.listdir(folder)))
    check(fr.load(os.path.join(folder, "T1.json")) == out["T1"], "and reads back the same")
    open(os.path.join(folder, "T9.json"), "w").write('{"replay": 1, "id": "T9"}')
    open(os.path.join(folder, "X2.json"), "w").write("not json")
    check(fr.load(os.path.join(folder, "T9.json")) is None and fr.load(os.path.join(folder, "X2.json")) is None
          and fr.load(os.path.join(folder, "nothing.json")) is None, "a malformed or missing file reads as none")
    redo = dict(out["T2"], steps=[{"name": "ask for help", "actions": [{"do": "click", "target": [role("button")]}]}])
    fr.write_all(folder, {"T2": redo}, ["T2", "X1"])
    check(sorted(os.listdir(folder)) == ["T1.json", "T2.json"] and fr.load(os.path.join(folder, "T2.json")) == redo
          and fr.load(os.path.join(folder, "T1.json")) == out["T1"],
          "a rerun of T2 and X1: T2's is replaced, X1 (no video this time) loses its, T1 stays, the malformed files "
          "go (%s)" % sorted(os.listdir(folder)))
    fr.write_all(folder, {}, ["T1", "T2"], everything=True)
    check(os.listdir(folder) == [], "a full pass that recorded nothing keeps nothing")


def capture_file_test():
    print("== the captured file: a continued pass adds to it, a new pass starts it again, another pass's is not read")
    lines = open(FIXTURE).read().splitlines()
    # Stopped once T1 was reported; the continued run opens the teams page again before T2.
    half = next(i for i, l in enumerate(lines) if "mcp__flow__scenario_result" in l and '"T1"' in l) + 2
    path = os.path.join(TMP, "continued.jsonl")
    captured(lines[:half], path, token="p1")
    captured(lines[half:], path, token="p1", fresh=False)
    records = fr.read_capture(path, "p1")
    out = fr.build(records, REPORT, secrets={"login": SECRET}, recorded="r")
    check(sorted(out) == ["T1", "T2", "X1"] and [a["do"] for a in out["T2"]["lead_in"]][-1] == "goto",
          "a pass stopped after T1 and continued records every scenario (%s)" % sorted(out))
    captured(lines[:5], path, token="p2")
    check(fr.read_capture(path, "p1") == [] and len(fr.read_capture(path, "p2")) > 1,
          "a new pass starts the file again; an earlier pass's records are not this one's")
    cap = fr.Capture(os.path.join(TMP, "never", "x.jsonl"), "p3")
    cap.line("not json")
    cap.event({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "nobody"}]}})
    cap.event(None)
    check(True, "a capture that can't write, or reads lines it doesn't know, never raises")


def mask_test():
    print("== the test log hides the pass's passwords")
    use = lambda tid, name, inp: {"type": "assistant", "message": {"content": [  # noqa: E731
        {"type": "tool_use", "id": tid, "name": name, "input": inp}]}}
    cap = fr.Capture(os.path.join(TMP, "mask.jsonl"), "m1", secrets={"login": SECRET}, hidden=["Old-pass-1", "", None])
    check(cap.mask("typed acme-dev-pass, then Old-pass-1") == "typed •••, then •••",
          "the login file's password and the earlier report's logins are hidden from the start")
    cap.event(use("a", "mcp__browser__browser_type", {"element": "Password textbox", "ref": "e3", "text": "Pw-new-42"}))
    cap.event(use("b", "mcp__browser__browser_fill_form", {"fields": [
        {"name": "Email", "type": "textbox", "ref": "e1", "value": "tester@example.com"},
        {"name": "Confirm password", "type": "textbox", "ref": "e2", "value": "Pw-form-7"}]}))
    cap.event(use("c", "Bash", {"command": "curl -s -X POST http://localhost:8101/api/users -d "
                                           "'{\"email\": \"new@example.com\", \"password\": \"Pw-curl-9\"}'"}))
    cap.event(use("d", "mcp__browser__browser_type", {"element": "Team name", "ref": "e4", "text": "acme"}))
    line = "* browser.browser_type: Pw-new-42 Pw-form-7 Pw-curl-9 tester@example.com acme"
    check(cap.mask(line) == "* browser.browser_type: ••• ••• ••• tester@example.com acme",
          "a password typed into a password field, filled in a form's password field or sent by a command is hidden "
          "from then on; nothing else is (%s)" % cap.mask(line))
    cap.event({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "e", "name":
                                                              "mcp__browser__browser_click", "input": {}}]}})
    cap.event({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "e", "content":
        "### Ran Playwright code\n```js\nawait page.getByRole('textbox', { name: 'Password' }).fill('Pw-code-3');\n```"}]}})
    check(cap.mask("fill('Pw-code-3')") == "fill('•••')", "and one the MCP's code shows filled into a password field")


def reasons_test():
    print("== why a test can't be replayed is a reason code the app words, never words it has to read")
    codes = json.load(open(os.path.join(os.path.dirname(HERE), "lib", "flowreasons.json")))
    check(all(c in codes and c.startswith("cant_replay.") and codes[c].get("words") for c in fr.WHYS),
          "every reason a recording can carry is a cant_replay code of lib/flowreasons.json, with its words")
    report = {"scenarios": [{"id": "T1", "name": "Look at the teams page"}]}
    lines = flow_call(1, "scenario_started", id="T1", name="x") + browser(
        2, "browser_navigate", {}, code="await page.goto('http://localhost:8101/teams');") + browser(
        3, "browser_start_video", {}) + browser(4, "browser_snapshot", {}, text="### Snapshot\n- x") + browser(
        5, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/v.webm)\n")
    got = fr.build(captured(lines)[1], report, recorded="r")["T1"]
    check(got == {"replay": 1, "id": "T1", "name": "Look at the teams page", "recorded": "r", "replayable": False,
                  "reason": fr.WHY_NO_STEPS} and fr.validate(got),
          "a video in which the test only looked has no steps to play: cant_replay.no_steps (%r)" % got)
    folder = os.path.join(TMP, "older")
    os.makedirs(folder, exist_ok=True)
    older = {"replay": 1, "id": "X1", "name": "Answer the dialog", "recorded": "r", "replayable": False,
             "why": "it answers a dialog the page opened"}
    for name, data in (("X1", older), ("X2", dict(older, id="X2", why="something no Flow said"))):
        json.dump(data, open(os.path.join(folder, name + ".json"), "w"))
    check(fr.load(os.path.join(folder, "X1.json"))["reason"] == fr.WHY_DIALOG
          and fr.load(os.path.join(folder, "X2.json"))["reason"] == fr.WHY_OTHER
          and "why" not in fr.load(os.path.join(folder, "X1.json")),
          "a recording from before the codes is read by the words it has: its code, else the general one")
    check(not fr.validate(dict(older, reason="cant_replay.nothing_known")) and not fr.validate(older),
          "a reason that is no code of the list, or none, is not a valid recording")


def main():
    try:
        for t in (parser_forms_test, parser_locators_test, parser_quoting_test, parser_rejects_test, timing_probe_test,
                  capture_test, matching_test, rules_test, shape_test, setup_test, folder_test, capture_file_test,
                  mask_test, reasons_test):
            t()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
