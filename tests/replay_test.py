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
import time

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
        ("await page.locator('role=button[name=\"Save\"i]').hover();", other),
        ("await page.locator('role=button[name*=\"Save\"]').hover();", other),
        ("await page.locator('role=checkbox[checked=mixed]').hover();", other),
        ("await page.locator('role=dialog >> role=button').hover();", other),
        ("await page.locator('role=').hover();", other),
        ("await page.locator('text=').hover();", other),
        ("await page.locator('text=\"Say \\\\\"hi\\\\\"\"').hover();", other),
        ("await page.locator('text=/a/gq').hover();", other),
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


def named_elements_test():
    print("== an element named in the role or text engine is the link of a chain that finds the same one")
    cases = [
        ('role=button[name="Save"]', role("button", "Save", exact=True)),
        ("role=button[name='Save order']", role("button", "Save order", exact=True)),
        ('role=button[name="Say \\"hi\\""]', role("button", 'Say "hi"', exact=True)),
        ('role=link[name="Orders [42]"]', role("link", "Orders [42]", exact=True)),
        ('role=button[name=/save d/i]', role("button", {"regex": "save d", "flags": "i"})),
        ('role=searchbox', role("searchbox")),
        ('role=heading[level=2][name="Fees"]', role("heading", "Fees", exact=True, level=2)),
        ('role=checkbox[checked]', role("checkbox", checked=True)),
        ('role=checkbox[checked=false][include-hidden]', role("checkbox", checked=False, includeHidden=True)),
        ('text=Sign out', {"by": "text", "text": "Sign out"}),
        ('text=  Sign   out ', {"by": "text", "text": "Sign out"}),
        ('text=/sign (out|off)/i', {"by": "text", "text": {"regex": "sign (out|off)", "flags": "i"}}),
        ('text="Sign out"', {"by": "css", "selector": ':text-is("Sign out")'})]
    for sel, want in cases:
        got = parsed("await page.locator('%s').click();" % sel.replace("\\", "\\\\").replace("'", "\\'"))
        check(got == [{"do": "click", "target": [want]}] and all(fr.valid_action(a) for a in got),
              "%s -> %s" % (sel, json.dumps(got)[:140]))
    got = parsed("await page.locator('role=listitem').filter({ hasText: 'acme' }).nth(1).click();")
    check(got == [{"do": "click", "target": [role("listitem"), {"by": "filter", "has_text": "acme"}, {"by": "nth", "index": 1}]}],
          "it is one link of a longer chain (%s)" % (got,))


# Page scripts a tester runs to check what is there, and ones that do something, or may.
READS = [
    "() => document.title", "() => document.querySelector('h1').textContent",
    "() => ({ url: location.href, box: document.querySelector('input[name=q]')?.value, n: document.querySelectorAll('li').length })",
    "() => { const nav = performance.getEntriesByType('navigation')[0]; return { ms: Math.round(nav.responseEnd), "
    "items: [...document.querySelectorAll('ul.orders li strong')].map(e => e.textContent + ' ' + e.getAttribute('href')) } }",
    "() => { const box = document.querySelector('.panel').getBoundingClientRect(); const { top, left } = box; "
    "return { top, left, wide: box.width > 300 && window.innerWidth >= 1280 } }",
    "(el) => getComputedStyle(el).color", "el => el.disabled", "async () => { return document.body.innerText.slice(0, 400) }",
    "() => { let n = 0; for (const li of document.querySelectorAll('li')) { if (/acme/i.test(li.innerText)) n++; } return n; }",
    "() => { const rows = [...document.querySelectorAll('tr')].map(r => [...r.cells].map(c => c.innerText.trim())); "
    "rows.sort(); return JSON.stringify(rows); }",
    "() => [...document.querySelectorAll('a')].pop()?.textContent",
    "() => { const seen = new Set(); document.querySelectorAll('[id]').forEach(e => { if (!seen.has(e.id)) return; }); return seen.size }",
    "() => localStorage.getItem('theme')", "() => Object.keys(localStorage)", "() => location.pathname + location.search",
    "() => location.href.replace(/token=[^&]*/, 'token=x')", "function () { return document.activeElement.tagName; }",
    "() => { function text(e) { return e ? e.textContent.trim() : null } return text(document.querySelector('main')) }",
    "() => { let total = 0; total += document.links.length; return total }",
    "() => window.__mark", "() => { window.__mark = performance.now(); return window.__mark; }",
    "() => { return /it's/.test(document.body.innerText) }", "() => document.querySelector('p').classList.contains('open')",
    "() => Object.entries({ a: 1 }).map(([k, v]) => k + v)"]
ACTS = [
    "() => document.querySelector('button').click()", "(el) => el.click()", "(el) => el['click']()", "(el) => (el.click)()",
    "() => { document.title = 'x' }", "(el) => { el.value = 'x' }", "(el) => { el.value += 'x' }", "(el) => { el.count++ }",
    "(el) => { ++el.count }", "(el) => { el.value ||= 'x' }", "(el) => { [el.value] = ['x'] }",
    "(el) => { ({ a: el.value } = { a: 1 }) }", "(el) => { for (el.value of ['x']) {} }", "(el) => { delete el.dataset.id }",
    "(el) => el.remove()", "(el) => el.classList.add('open')", "(el) => el.classList.toggle('open')",
    "(el) => el.classList.replace('a', 'b')", "(el) => { const c = el.classList; c.replace('a', 'b') }",
    "(el) => el.setAttribute('open', '')", "(el) => el.append('x')", "(el) => { el.innerHTML = '' }", "(el) => el.focus()",
    "(el) => el.dispatchEvent(new Event('input', { bubbles: true }))", "(el) => el.normalize()", "(el) => el.checkValidity()",
    "(el) => Object.assign(el, { value: 'x' })", "(el) => Reflect.set(el, 'value', 'x')",
    "() => fetch('/api/orders')", "() => { const x = new XMLHttpRequest(); }", "() => new Image().src",
    "() => navigator.sendBeacon('/x')", "() => { location.href = '/orders' }", "() => location.reload()",
    "() => location.replace('/orders')", "() => document.location.replace('/orders')", "() => window.location.assign('/orders')",
    "() => { const l = location; l.replace('/orders') }", "() => { const l = document.location; return l }",
    "() => { document.location = '/orders' }", "() => history.back()", "() => window.history.pushState({}, '', '/x')",
    "() => { window.ready = true }", "() => { window.__state = { open: true } }", "() => { window.__mark = Date.now() }",
    "() => { window.__mark = performance.now() || alert(1) }", "() => window.__orders.pop()", "() => window.__app.reset()",
    "() => window.stop()", "() => window['stop']()", "() => { const { stop } = window; stop() }", "() => [1].forEach(window.stop)",
    "() => [1].forEach(stop)", "() => { const w = window; w.stop() }", "() => document.defaultView.stop()",
    "() => globalThis.stop()", "() => self.close()", "() => localStorage.setItem('a', 'b')", "() => localStorage.clear()",
    "() => { localStorage.theme = 'dark' }", "() => sessionStorage.removeItem('a')", "() => { document.cookie = 'a=b' }",
    "() => eval('1')", "() => Function('return 1')()", "() => [].constructor.constructor('alert(1)')()",
    "() => import('/src/flags.ts')", "() => setTimeout(() => {}, 5)", "() => new Promise(r => setTimeout(r, 500))",
    "() => { new MutationObserver(() => {}).observe(document.body, {}) }", "() => addEventListener('x', () => {})",
    "() => `x`", "() => { /* hidden */ return 1 }", "(a = alert(1)) => a", "() => { const { a = alert(1) } = {}; return a }",
    "() => { const document = { title: 1 }; return document.title }", "() => this.stop()", "() => alert(1)", "() => document.write('x')",
    "() => document.execCommand('copy')", "() => document.querySelector('form').submit()", "() => performance.clearMarks()",
    "() => document.querySelector('p').click?.()", "() => (document.querySelector('p')).click()",
    "() => document.querySelector('p')\n.click()", "() => document.querySelector('#x').scrollTop = 5",
    "document.title", "", "not a script", "() => {", "() => 'unterminated"]


def reads_only_test():
    print("== a page script that only reads is the tester checking, left out; one that may change the page never is")
    wrong = [s for s in READS if fr.reads_only(s) != "reads"]
    check(not wrong, "each of %d that only read is known as one: %s" % (len(READS), wrong))
    wrong = [s for s in ACTS if fr.reads_only(s) is not None]
    check(not wrong, "none of %d that do, or may do, something is taken for one: %s" % (len(ACTS), wrong))
    # Whatever is put before or after what acts, it is still seen.
    wrong = [w % s for s in ACTS if s.startswith("() => {") and s.endswith("}") for w in (
        "() => { const a = document.title; (%s); return a }",) if fr.reads_only(w % s) is not None]
    check(not wrong, "nor inside a longer one: %s" % wrong)
    long = ["() => " + "(" * 4000 + "1" + ")" * 4000, "() => { " + "const a = [" * 4000,
            "() => { " + "const a = [" * 4000 + "]" * 4000 + " }", "() => { " + "const a = 1\n" * 4000 + " }",
            "(" + "a," * 9000 + ") => 1", "() => { " + "[a] = " * 4000 + "1 }"]
    began = time.process_time()
    for source in long:
        fr.reads_only(source)
    took = time.process_time() - began
    check(took < 2, "a long one takes no time worth a word, however it is nested (%.2f s of work)" % took)
    print("== a page script that scrolls is a scroll of the replay's own, where it says where to")
    scrolls = [
        ("() => window.scrollTo(0, 800)", None, {"do": "scroll", "y": 800}),
        ("() => scrollTo(0, 0)", None, {"do": "scroll", "y": 0}),
        ("() => window.scrollTo(20, 800)", None, {"do": "scroll", "y": 800, "x": 20}),
        ("() => { window.scrollTo(0, document.body.scrollHeight); return document.title }", None, {"do": "scroll", "to": "end"}),
        ("() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' })", None, {"do": "scroll", "to": "end"}),
        ("() => window.scrollTo({ left: 0, top: 300 })", None, {"do": "scroll", "y": 300}),
        ("() => document.querySelector('#fees').scrollIntoView({ block: 'center' })", None,
         {"do": "scroll", "target": [{"by": "css", "selector": "#fees"}, {"by": "first"}]}),
        ("el => el.scrollIntoView()", [role("heading", "Fees")], {"do": "scroll", "target": [role("heading", "Fees")]}),
        ("(el) => el.scrollIntoView({ block: 'center' })", [role("heading", "Fees")], None),
        ("() => document.querySelector('.list').scrollTo(0, 500)", None, None), ("() => window.scrollBy(0, 100)", None, None),
        ("() => { window.scrollTo(0, 1); window.scrollTo(0, 2) }", None, None), ("() => window.scrollTo(0, -5)", None, None),
        ("() => window.scrollTo(0, y)", None, None), ("() => window.scrollTo(alert(1), 2)", None, None)]
    for source, target, want in scrolls:
        got = fr.scroll_action(source, target)
        check(got == want and (got is None or fr.valid_action(got)), "%s -> %s" % (source[:80], got))
    check(not any(fr.valid_action(dict({"do": "scroll"}, **a)) for a in (
        {}, {"to": "start"}, {"y": -1}, {"y": "5"}, {"y": True}, {"x": 5}, {"y": 5, "to": "end"}, {"target": []},
        {"y": 10 ** 9}, {"y": 1.5})), "and a scroll of any other shape is no action")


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


class Records(list):
    """What a capture's file holds, with what the Capture itself holds in memory (`typed`), as bin/flow gives build both."""
    typed = None


def build(records, *a, **k):
    return fr.build(records, *a, typed=getattr(records, "typed", None), **k)


def captured(lines, path=None, token="pass-1", fresh=True):
    path = path or os.path.join(TMP, "capture-%d.jsonl" % len(os.listdir(TMP)))
    cap = fr.Capture(path, token, task_dir=TASK, secrets={"login": SECRET}, fresh=fresh)
    for line in lines:
        cap.line(line)
    records = Records(fr.read_capture(path, token))
    records.typed = cap.typed
    return path, records


def capture_test():
    print("== a recorded stream: two browser tests with lead-ins, setup, and one with a line Flow can't replay")
    lines = open(FIXTURE).read().splitlines()
    path, records = captured(lines)
    text = open(path).read()
    check(SECRET not in text and "acme-dev-pass" not in text,
          "the login file's password never reaches the captured file")
    check(not [r for r in records if r.get("tool") == "browser_evaluate" or r.get("tool") == "browser_take_screenshot"
               and ("actions" in r or "why" in r)],
          "a timing read is left out, and a screenshot is only a look: nothing to repeat")
    out = build(records, REPORT, secrets={"login": SECRET}, recorded="2026-12-18T10:00:00")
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
    codex_out = build(fr.read_capture(path2, "pass-1"), REPORT, secrets={"login": SECRET},
                         recorded="2026-12-18T10:00:00")
    untimed = lambda recs: {i: {k: v for k, v in r.items() if k != "times"} for i, r in recs.items()}  # noqa: E731
    check(untimed(codex_out) == untimed(out) and len(codex_out["T1"]["times"]) == 2,
          "a pass on Codex, whose results come as the MCP's JSON, records the same")
    check(len(t1["times"]) == 2 and t1["times"] == sorted(t1["times"]) and "times" not in x1,
          "a recording says when each step's first action ran, so a replay can put it among the test's commands")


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
        return build(captured(lines)[1], report, recorded="r")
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
        return build(captured(lines)[1], report, secrets={"login": SECRET}, recorded="r").get("T1")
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


SHOT = "// Screenshot %s and save it as /tmp/out/p.png\nawait page%s.screenshot({ type: 'png', path: '/tmp/out/p.png' });"


def click(n, name, url=None):
    return browser(n, "browser_click", {}, code="await page.getByRole('button', { name: '%s' }).click();" % name, url=url)


def opened(n, url):
    return browser(n, "browser_navigate", {"url": url}, code="await page.goto('%s');" % url, url=url)


def looked(n, element=None, url=None):
    return browser(n, "browser_take_screenshot", {}, code=SHOT % (("Fees", element) if element else ("viewport", "")),
                   url=url)


def test_of(sid, *calls, result="pass"):
    lines = flow_call(1, "scenario_started", id=sid, name="x")
    for c in calls:
        lines += c
    return lines + (flow_call(2, "scenario_result", id=sid, result=result, summary="ok") if result else [])


def names(rec):
    return [(s["name"], [a["do"] for a in s["actions"]]) for s in rec["steps"]]


def starts_test():
    print("== a recording starts from a page and an account of its own, never from what the test before left")
    desk, report = "http://localhost:8101", {"scenarios": [{"id": i, "name": "scenario %s" % i} for i in (
        "T1", "T2", "T3", "T4", "T5")], "logins": [{"where": "x", "user": "other@example.com", "password": "flow-test-Kd82qx",
                                                   "made_by": "T2"}]}

    def video(*calls):
        return browser(50, "browser_start_video", {}) + [l for c in calls for l in c] + browser(
            51, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/v.webm)\n")

    def signs_in(email, password):
        return browser(60, "browser_type", {}, code="await page.getByLabel('Email').fill('%s');" % email) + browser(
            61, "browser_type", {}, code="await page.getByLabel('Password').fill('%s');" % password) + click(
                62, "Sign in", url=desk + "/orders")

    def did(acts):
        return [a.get("url", "").replace(desk, "") or a.get("text") or a.get("secret") or a["target"][-1].get("name")
                for a in acts]
    lines = (opened(3, desk + "/sign-in") + signs_in("tester@example.com", SECRET)
             + test_of("T1", video(click(10, "Older", url=desk + "/orders?page=2")))
             # T2 signs out of T1's account, on the page T1 left, and in as someone else.
             + click(20, "Sign out", url=desk + "/sign-in") + signs_in("other@example.com", "flow-test-Kd82qx")
             + test_of("T2", video(click(21, "Filters", url=desk + "/orders?filter=1")))
             # T3 starts on another page, reached from the one T2 left.
             + click(30, "Members", url=desk + "/members") + test_of("T3", video(click(31, "Invite")))
             # T4 signs out before its video, and in as part of the test.
             + click(40, "Sign out", url=desk + "/sign-in")
             + test_of("T4", video(signs_in("tester@example.com", SECRET), click(41, "New order", url=desk + "/orders/new")))
             # T5 signs out as part of the test, then in as someone else.
             + test_of("T5", video(click(70, "Sign out", url=desk + "/sign-in"),
                                   signs_in("other@example.com", "flow-test-Kd82qx"))))
    out = build(captured(lines)[1], report, secrets={"login": SECRET}, recorded="r")
    lead = {i: did(r.get("lead_in") or []) for i, r in out.items()}
    first = ["/sign-in", "tester@example.com", "login", "Sign in"]
    second = ["/orders?page=2", "Sign out", "other@example.com", "flow-test-Kd82qx", "Sign in"]
    check(len(out) == 5 and all(r["replayable"] for r in out.values()) and lead["T1"] == first,
          "(the first test signs in first: %r)" % lead.get("T1"))
    check(lead["T2"] == second,
          "one that signs out first opens the page it did that on: a replay's own tab starts empty (%r)" % lead["T2"])
    check(lead["T3"] == second + ["/orders?filter=1", "Members"] and out["T3"]["start"] == desk + "/members",
          "one that signs in nowhere gets the last sign-in, page and all, then the page its own lead-in began on (%r)"
          % lead["T3"])
    check(lead["T4"] == ["/members", "Sign out"] and out["T4"]["start"] == desk + "/sign-in",
          "one that signs in as part of the test keeps that in its steps (%r)" % lead["T4"])
    check(lead["T5"] == first and out["T5"]["start"] == desk + "/orders/new",
          "one that signs out as part of the test is signed in first, as the test before left it (%r)" % lead["T5"])
    at = [fr.signin_at(r["lead_in"] + [a for s in r["steps"] for a in s["actions"]]) for r in out.values()]
    check(at == [1, 2, 2, 2, 1], "the first field of its sign-in form is known: its email, wherever the form is (%r)" % at)
    check(fr.signin_at(fr.parse_code("await page.getByRole('searchbox').fill('unpaid');")) is None,
          "none when it signs in nowhere")


def no_video_test():
    print("== a test with no video is recorded too: what the browser did between its start and its result")
    report = {"scenarios": [{"id": i, "name": "scenario %s" % i} for i in ("T1", "T2", "T3")]}
    shop = "http://localhost:8101"

    def built(lines):
        return build(captured(lines)[1], report, recorded="r")
    signin = (opened(3, shop + "/login") + browser(4, "browser_type", {}, code="await page.getByLabel('Password').fill('%s');"
                                                    % SECRET) + click(5, "Sign in", url=shop + "/orders"))
    step = lambda n, sid, name: flow_call(n, "step_started", id=sid, name=name)  # noqa: E731
    out = built(signin + test_of("T1", step(10, "T1", "open the filters"), click(11, "Filters"),
                                 step(12, "T1", "choose unpaid"), click(13, "Unpaid"), looked(14))
                + test_of("T2", click(20, "New order")))
    t1, t2 = out.get("T1") or {}, out.get("T2") or {}
    check(t1.get("replayable") and t1["start"] == shop + "/orders" and names(t1) == [
        ("open the filters", ["click"]), ("choose unpaid", ["click"])] and len(t1["times"]) == 2,
          "it starts on the page the browser was on, with its steps by name (%r)" % t1)
    check([a["do"] for a in t1["lead_in"]] == ["goto", "fill", "click"] and t1["lead_in"][1].get("secret") == "login",
          "what came before it is its lead-in: the sign-in, the login's password as a reference (%r)" % t1["lead_in"])
    check(names(t2) == [("scenario T2", ["click"])] and t2["lead_in"] == t1["lead_in"],
          "the next test leads in with the pass's last sign-in, never with the first test's steps (%r)" % t2)
    out = built(test_of("T1", opened(3, shop + "/orders"), click(4, "Filters")))
    check(out["T1"]["start"] == shop + "/orders" and names(out["T1"]) == [("scenario T1", ["click"])],
          "the page it opens first is the page it starts on (%r)" % out["T1"])
    out = built(opened(1, shop + "/teams") + test_of("T1", step(3, "T1", "open the orders"), opened(4, shop + "/orders"),
                                                     step(5, "T1", "filter them"), click(6, "Filters")))
    check(out["T1"]["start"] is None and names(out["T1"]) == [("open the orders", ["goto"]), ("filter them", ["click"])],
          "unless opening it is a step of its own: then the replay begins with that step (%r)" % out["T1"])
    # Whose an action is must be clear: nothing of another test between a test's start and its result.
    out = built(flow_call(1, "scenario_started", id="T1", name="x") + click(2, "A") + flow_call(
        3, "scenario_started", id="T2", name="x") + click(4, "B") + flow_call(
        5, "scenario_result", id="T1", result="pass", summary="ok") + click(6, "C") + flow_call(
        7, "scenario_result", id="T2", result="pass", summary="ok"))
    check(out == {}, "two tests at once: neither is recorded, rather than guessed (%s)" % list(out))
    out = built(flow_call(1, "scenario_started", id="T1", name="x") + click(2, "A") + test_of("T2", click(4, "B")))
    check(list(out) == ["T2"], "one that never got a result has no end, so none; the one after it is clear (%s)"
          % list(out))
    out = built(test_of("T1", click(3, "A"), step(4, "T2", "another's step"), click(5, "B")))
    check(out == {}, "a step of another test inside it: not clear either (%s)" % list(out))
    out = built(test_of("T1", click(3, "A"), result=None) + test_of("T1", click(5, "B")))
    check(names(out["T1"]) == [("scenario T1", ["click"])] and out["T1"]["steps"][0]["actions"][0]["target"][0][
        "name"] == "B" and out["T1"]["lead_in"] == [], "a test started again counts from there (%r)" % out["T1"])
    # A video's bounds stay what they are.
    out = built(stretch(10, sid_started="T1", chapter="T1: the first") + click(20, "After the video") + flow_call(
        21, "scenario_result", id="T1", result="pass", summary="ok"))
    check(out["T1"]["steps"][0]["actions"][0]["target"][0]["name"] == "Save" and len(out["T1"]["steps"][0][
        "actions"]) == 1, "a test with a video is what its video recorded, no more (%r)" % out["T1"]["steps"])
    out = built(stretch(10, sid_started="T1", chapter="T2: another") + flow_call(
        21, "scenario_result", id="T1", result="pass", summary="ok"))
    check(out == {}, "a video left out for naming another test isn't replaced by a guess (%s)" % list(out))
    out = built(test_of("T1", click(3, "Save")) + stretch(10, sid_started="T2", chapter="T2: next"))
    check(sorted(out) == ["T1", "T2"] and [a["do"] for a in out["T2"]["lead_in"]] == ["goto"],
          "a test with a video after one without leads in with what came between the two (%r)" % out["T2"]["lead_in"])
    # What Flow can't repeat, and what is no part of the test.
    out = built(test_of("T1", click(3, "A"), browser(4, "browser_navigate", {}, text="The browser did not answer "
                        "browser_navigate for 90 s, so Flow stopped it.", err=True), click(5, "B")))
    check(out == {}, "a test cut in two by a browser restart isn't recorded in part (%s)" % list(out))
    out = built(test_of("T1", click(3, "A"), browser(4, "browser_close", {}), click(5, "B")))
    check(out["T1"].get("reason") == fr.WHY_OTHER, "nor one that closed the browser on its way (%r)" % out["T1"])
    tab = lambda n, what: browser(n, "browser_tabs", {"action": what, "index": 1}, text="### Result\n- 1: x\n",  # noqa: E731
                                  url=shop + "/orders")
    out = built(test_of("T1", tab(3, "select"), click(4, "A"), tab(5, "close"), browser(6, "browser_close", {})))
    check(out["T1"].get("start") == shop + "/orders" and names(out["T1"]) == [("scenario T1", ["click"])],
          "choosing its tab first and closing it last are no part of it (%r)" % out["T1"])
    out = built(test_of("T1", click(3, "A"), tab(4, "select"), click(5, "B")))
    check(out["T1"].get("reason") == fr.WHY_TABS, "changing tabs on its way is (%r)" % out["T1"])
    # A test of something else, during which the tester only read the page, isn't a browser test.
    snap = browser(3, "browser_snapshot", {}, text="### Snapshot\n- x\n", url=shop + "/orders")
    lines = opened(1, shop + "/orders") + test_of("T3", snap)
    check(built(lines) == {} and list(build(captured(lines)[1], {"scenarios": [
        {"id": "T3", "name": "Read the orders", "via": "ui"}]}, recorded="r")) == ["T3"] and built(test_of("T3")) == {},
          "an API test's recording is none, unless the report says it ran in the browser or it took a picture")


def only_looked_test():
    print("== a test that only looked opens its page again, at the one place it looked at")
    docs = "https://docs.example.com/orders/refunds"
    report = {"scenarios": [{"id": "T1", "name": "The refunds page says who pays the fee", "via": "ui",
                             "needs": "the docs served from the project's copy with `mkdocs serve`"}]}

    def one(*calls):
        return build(captured(test_of("T1", *calls))[1], report, recorded="r").get("T1") or {}
    heading = [role("heading", "Fees")]
    got = one(opened(3, docs), looked(4))
    check(got == {"replay": 1, "id": "T1", "name": "The refunds page says who pays the fee", "recorded": "r",
                  "replayable": True, "start": docs, "lead_in": [], "steps": [],
                  "needs": "the docs served from the project's copy with `mkdocs serve`"} and fr.validate(got),
          "its page and no steps, with what it needs in words (%r)" % got)
    at = ".getByRole('heading', { name: 'Fees' })"
    check(one(opened(3, docs), looked(4, at)).get("place") == heading, "a picture of one element is the place")
    scroll = lambda n, where, fn: browser(n, "browser_evaluate", {"function": fn},  # noqa: E731
                                          code="await page%s.evaluate('%s');" % (where, fn.replace("'", "\\'")))
    got = one(opened(3, docs), scroll(4, at, "(el) => el.scrollIntoView({ block: 'center' })"), looked(5))
    check(got.get("place") == heading and got["steps"] == [], "so is an element it scrolled to (%r)" % got)
    got = one(opened(3, docs), scroll(4, "", "() => { document.querySelector('#fees').scrollIntoView(); }"))
    check(got.get("place") == [{"by": "css", "selector": "#fees"}, {"by": "first"}], "by the page's own script too (%r)" % got)
    got = one(opened(3, docs), scroll(4, "", "() => document.getElementById('fees').scrollIntoView()"))
    check(got.get("place") == [{"by": "css", "selector": '[id="fees"]'}, {"by": "first"}], "or by its id (%r)" % got)
    got = one(opened(3, docs), scroll(4, "", "() => window.scrollTo(0, 800)"), looked(5))
    check(got.get("replayable") and "place" not in got, "a scroll to no element opens the page at its top (%r)" % got)
    got = one(opened(3, docs), browser(4, "browser_wait_for", {}, code="await page.getByText(\"The shop pays\").first()"
                                                                     ".waitFor({ state: 'visible' });"), looked(5))
    check(got.get("steps") == [] and got.get("place") == [{"by": "text", "text": "The shop pays"}, {"by": "first"}],
          "waiting for its words is looking at them (%r)" % got)
    got = one(opened(3, docs), scroll(4, "", "() => document.getElementById('fees').scrollIntoView()"), looked(5, at))
    check(got.get("place") == heading, "the picture says what it looked at, however it got there (%r)" % got)
    got = one(opened(3, docs), looked(4, at), looked(5, ".getByRole('heading', { name: 'Limits' })"))
    check(got.get("steps") == [] and "place" not in got, "two places are no one place (%r)" % got)
    got = one(flow_call(9, "step_started", id="T1", name="open the refunds page"), opened(3, docs), looked(4))
    check(got.get("start") == docs and got["steps"] == [], "naming the step that opened it changes nothing (%r)" % got)
    named = "The refunds page says who pays the fee"
    got = one(opened(3, docs), scroll(4, "", "() => window.scrollTo(0, 800)"), click(5, "Show more"))
    check(names(got) == [(named, ["scroll", "click"])] and got["steps"][0]["actions"][0] == {"do": "scroll", "y": 800},
          "a scroll before a click may have loaded what it clicked: the replay scrolls there too (%r)" % got)
    got = build(captured(opened(1, docs) + scroll(2, "", "() => window.scrollTo(0, 800)") + test_of("T1", click(
        3, "Show more")))[1], report, recorded="r")["T1"]
    check([a["do"] for a in got.get("lead_in") or []] == ["goto", "scroll"] and names(got) == [(named, ["click"])],
          "one from before the test leads in to it (%r)" % got)
    by = "() => window.scrollBy(0, 800)"
    got = one(opened(3, docs), scroll(4, "", by), click(5, "Show more"))
    check(got.get("reason") == fr.WHY_SCRIPT, "one that doesn't say where to is a page script, as before (%r)" % got)
    got = one(opened(3, docs), scroll(4, "", by), opened(5, docs + "/limits"), click(6, "More"))
    check(names(got) == [(named, ["goto", "click"])], "one on a page it then left doesn't count (%r)" % got)
    got = build(captured(opened(1, docs) + scroll(2, "", by) + test_of("T1", click(3, "Show more")))[1], report, recorded="r")["T1"]
    check(got.get("reason") == fr.WHY_SCRIPT, "nor does it matter whether the scroll came before the test (%r)" % got)
    reads = "() => ({ h1: document.querySelector('h1').textContent, items: [...document.querySelectorAll('li')].length })"
    got = one(opened(3, docs), scroll(4, "", reads), click(5, "Show more"), scroll(6, "", reads), scroll(
        7, at, "(el) => el.textContent"), click(8, "Close"))
    check(names(got) == [(named, ["click", "click"])] and got["start"] == docs,
          "what it read between two clicks is no part of the replay (%r)" % got)
    got = one(opened(3, docs), scroll(4, "", reads))
    check(got.get("steps") == [] and got.get("start") == docs, "a test that only read its page opens it again (%r)" % got)
    typed = browser(6, "browser_type", {"element": "Note", "ref": "e2", "text": "hi"},
                    code="await page.getByRole('textbox', { name: 'Note' }).fill('hi');")
    got = one(opened(3, docs), click(4, "New"), scroll(5, "", "() => document.activeElement.value"), typed)
    check(names(got) == [(named, ["click", "fill"])], "reading a field's text keeps nothing of it (%r)" % got)
    for fn in ("() => { document.querySelector('#fees').remove(); window.scrollTo(0, 1) }", "() => window.scroll",
               "() => { document.body.top = 1; scrollTo(0, 1) }", "() => fetch('/x').then(() => scrollTo(0, 1))"):
        check(one(opened(3, docs), scroll(4, "", fn)).get("reason") == fr.WHY_SCRIPT, "not only a scroll: %s" % fn)
    # The same with a video: it started on its page and did nothing there.
    lines = opened(1, docs) + flow_call(2, "scenario_started", id="T1", name="x") + browser(
        3, "browser_start_video", {}) + looked(4, at) + browser(
        5, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/v.webm)\n")
    got = build(captured(lines)[1], report, recorded="r")["T1"]
    check(got.get("start") == docs and got["steps"] == [] and got["place"] == heading,
          "a video in which the test only looked is one to open again too (%r)" % got)


def no_video_secrets_test():
    print("== no credential in the recording of a test with no video: its lead-in, its steps, its addresses")
    report = {"scenarios": [{"id": i, "name": i, "via": "ui"} for i in ("T1", "T2")],
              "logins": [{"where": "x", "user": "a@example.com", "password": "flow-test-Kd82qx", "made_by": "T1"}]}
    shop = "http://localhost:8101"

    def built(*calls):
        path, records = captured([x for c in calls for x in c])
        return build(records, report, secrets={"login": SECRET}, recorded="r"), open(path).read()
    fill = lambda n, text: browser(n, "browser_type", {}, code="await page.getByLabel('Password').fill('%s');" % text)  # noqa: E731
    keys = lambda n, text: browser(n, "browser_press_sequentially", {"text": text}, code="// Press %s\nawait page."  # noqa: E731
                                                                       "keyboard.type('%s');" % (text, text))
    field = browser(4, "browser_click", {}, code="await page.getByLabel('Password').click();")
    out, kept = built(opened(3, shop + "/login"), fill(4, SECRET), click(5, "Sign in"), test_of("T1", click(6, "Save")),
                      test_of("T2", fill(7, SECRET), click(8, "Confirm")))
    check([a.get("secret") for a in out["T1"]["lead_in"]] == [None, "login", None]
          and out["T2"]["steps"][0]["actions"][0].get("secret") == "login" and SECRET not in json.dumps(out) + kept,
          "the login's password is a reference in the lead-in and in the steps (%r)" % out)
    out, _ = built(fill(4, "flow-test-Kd82qx"), test_of("T1", click(6, "Save")))
    check(out["T1"]["replayable"], "a throwaway account's password may lead in")
    out, _ = built(fill(4, "hunter22"), click(5, "Sign in"), test_of("T1", click(6, "Save")), test_of("T2", click(7, "X")))
    check([out[i].get("reason") for i in ("T1", "T2")] == [fr.WHY_PASSWORD] * 2 and "hunter22" not in json.dumps(out),
          "any other password in the lead-in, a later test's borrowed sign-in too, makes it unreplayable (%r)" % out)
    out, _ = built(test_of("T1", fill(4, "hunter22"), click(6, "Save")))
    check(out["T1"].get("reason") == fr.WHY_PASSWORD, "and one typed in its steps (%r)" % out)
    out, _ = built(test_of("T1", field, keys(5, "hunter22")))
    check(out["T1"].get("reason") == fr.WHY_PASSWORD and "hunter22" not in json.dumps(out),
          "one typed key by key into a password field too (%r)" % out)
    out, _ = built(field, keys(5, "hunter22"), test_of("T1", click(6, "Save")), test_of("T2", click(7, "X")))
    check([out[i].get("reason") for i in ("T1", "T2")] == [fr.WHY_PASSWORD] * 2, "in every test it leads in to (%r)" % out)
    out, kept = built(field, keys(5, "flow-test-Kd82qx"), test_of("T1", click(6, "Save")))
    check(out["T1"]["replayable"] and out["T1"]["lead_in"][1] == {"do": "type", "text": "flow-test-Kd82qx"}
          and "Kd82qx" not in kept, "a throwaway account's is typed as it was, and never in the capture (%r)" % out)
    records = captured(field + keys(5, "flow-test-Kd82qx") + test_of("T1", click(6, "Save")))[1]
    check(fr.build(records, report, recorded="r")["T1"].get("reason") == fr.WHY_PASSWORD,
          "what an earlier process of the pass typed is known to no later one: not replayable")
    out, kept = built(field, keys(5, SECRET), test_of("T1", click(6, "Save")))
    check(out["T1"]["replayable"] and out["T1"]["lead_in"][1] == {"do": "type", "secret": "login"} and SECRET not in kept,
          "but the login's, which is a reference (%r)" % out)
    out, _ = built(test_of("T1", field, result=None), test_of("T1", keys(5, "hunter22")))
    check(out["T1"].get("reason") == fr.WHY_PASSWORD, "wherever the field was chosen: before the test, here (%r)" % out)
    out, kept = built(test_of("T1", browser(4, "browser_type", {"element": "Password", "text": "hunter22"},
                                            code="await page.getByTitle('Password').fill('hunter22');")))
    check(out["T1"].get("reason") == fr.WHY_OTHER and "getByTitle" in out["T1"]["detail"]
          and "hunter22" not in json.dumps(out) + kept, "nor is one in the code kept of a step Flow can't read (%r)" % out)
    out, kept = built(click(3, "Sign in", url=shop + "/orders?user=a&password=" + SECRET), test_of("T1", looked(4)))
    check(out["T1"]["start"] == shop + "/orders" and SECRET not in json.dumps(out) + kept,
          "a page whose address carries the password is kept without it (%r)" % out)
    docs = "https://docs.example.com"
    out, kept = built(test_of("T1", opened(3, docs + "/preview?token=tok-7q3"), looked(4)),
                      test_of("T2", opened(5, "https://tester:pw-7q3@docs.example.com/"), looked(6)))
    check([out[i].get("reason") for i in ("T1", "T2")] == [fr.WHY_SECRET] * 2 and "7q3" not in json.dumps(out) + kept,
          "a public page opened with a token or a sign-in in its address isn't kept (%r)" % out)
    out, _ = built(test_of("T1", opened(3, shop + "/invites?token=tok-7q3"), looked(4)))
    check(out["T1"].get("start") == shop + "/invites?token=tok-7q3", "the test's own app's throwaway link is")
    out, kept = built(test_of("T1", opened(3, shop + "/keys"), looked(4, ".getByText('Key %s')" % SECRET)))
    check(out["T1"]["replayable"] and "place" not in out["T1"] and SECRET not in kept,
          "a place named by a password is no place to keep (%r)" % out)


def typed_by_key_test():
    print("== text typed by key goes to whatever has the focus: kept only when that is known to be no secret field")
    report = {"scenarios": [{"id": i, "name": i, "via": "ui"} for i in ("T1", "T2")],
              "logins": [{"where": "x", "user": "a@example.com", "password": "flow-test-Kd82qx", "made_by": "T1"}]}
    page = "http://localhost:8101/join"
    fields = lambda *names, on=None: "```yaml\n- generic [ref=e1]:\n%s\n```" % "\n".join(  # noqa: E731
        "  - textbox%s%s [ref=e%d]" % (' "%s"' % n if n else "", " [active]" if n == on else "", i + 2)
        for i, n in enumerate(names))

    def seen(text, n=90, **inp):
        return browser(n, "browser_snapshot", inp, text="### Snapshot\n%s\n" % text)

    def act(n, name, code, shot=None):
        return browser(n, name, {}, text="### Ran Playwright code\n```js\n%s\n```\n### Page\n- Page URL: %s\n%s" % (
            code, page, "### Snapshot\n%s\n" % shot if shot else ""))

    def press(n, *keys):
        return [x for i, k in enumerate(keys) for x in browser(
            n * 1000 + i, "browser_press_key", {"key": k},
            code="// Press %s\nawait page.keyboard.press('%s');" % (k, k))]
    email = lambda n=5: act(n, "browser_type", "await page.getByLabel('Email').fill('a@example.com');")  # noqa: E731
    begin = lambda shot=None: act(3, "browser_navigate", "await page.goto('%s');" % page, shot)  # noqa: E731
    secret = "hunter22"

    def built(*calls):
        path, records = captured([x for c in calls for x in c])
        out = build(records, report, secrets={"login": SECRET}, recorded="r")
        kept = open(path).read()
        done = [a for r in records for a in r.get("actions") or []]
        return out, kept, "".join(a.get("key") or a.get("text") or "" for a in done if not a.get("target")), done

    def hidden(what, *calls, spaces=0):
        out, kept, typed, done = built(*calls)
        by_key = [{k: v for k, v in a.items() if k != "typed"} for a in done if a.get("password")]
        letters = [a["key"] for a in done if a["do"] == "press" and len(a["key"].replace("Shift+", "")) == 1]
        check(out["T1"].get("reason") == fr.WHY_PASSWORD and by_key == [{"do": "type", "password": True}]
              and letters == [" "] * spaces
              and secret not in kept + json.dumps(out) and secret not in typed, "%s (%r)" % (what, done))

    def shown(what, text, *calls):
        out, _, typed, done = built(*calls)
        check(out["T1"]["replayable"] and text in typed and not any(a.get("password") for a in done),
              "%s (%r, %s)" % (what, typed, out["T1"].get("reason")))
    sign_up = fields("Email", "Password")
    hidden("Tab into a password field: that a secret was typed, not its letters or how many",
           test_of("T1", begin(sign_up), email(), press(6, "Tab", *secret)))
    hidden("Shift+Tab back into one", test_of("T1", begin(sign_up), email(), press(6, "Shift+Tab", *secret)))
    hidden("typed as one text", test_of("T1", begin(sign_up), email(), press(6, "Tab"), browser(
        7, "browser_press_sequentially", {"text": secret}, code="await page.keyboard.type('%s');" % secret)))
    hidden("into the field the page says has the focus, letters, capitals and spaces alike", test_of(
        "T1", begin(sign_up), press(5, "Tab"), seen(fields("Email", "Password", on="Password")),
        press(6, "Shift+H", " ", *secret)))
    hidden("a one-time code", test_of("T1", begin(fields("Email", "Enter the 6-digit code")), email(), press(6, "Tab", *secret)))
    hidden("a field with no name, which may be one", test_of("T1", begin(fields("Email", "")), email(), press(6, "Tab", *secret)))
    hidden("a frame the page's snapshot doesn't look into", test_of(
        "T1", begin(fields("Email").replace("\n```", "\n  - iframe [ref=e9]\n```")), email(), press(6, "Tab", *secret)))
    hidden("the lead-in's too", begin(sign_up), email(), press(6, "Tab", *secret), test_of("T1", click(7, "Save")))
    plain = fields("Email", "Name", "Postal code")
    shown("Tab between ordinary fields keeps the text, spaces too", "acme shop", test_of(
        "T1", begin(plain), email(), press(6, "Tab", *"acme shop")))
    shown("and through a second Tab, to one called a code that is no secret", "acmeTab90210", test_of(
        "T1", begin(plain), email(), press(6, "Tab", *"acme"), press(7, "Tab", *"90210")))
    shown("on a page with a password field, the page's own word on which field it is decides", "acme", test_of(
        "T1", begin(fields("Email", "Name", "Password")), press(5, "Tab"),
        seen(fields("Email", "Name", "Password", on="Name")), press(6, *"acme")))
    shown("a click on a field by its name does too", "acme", test_of("T1", begin(sign_up), act(
        5, "browser_click", "await page.getByRole('textbox', { name: 'Email' }).click();"), press(6, *"acme")))
    out, kept, _, _ = built(test_of("T1", begin(sign_up), email(), press(6, "Tab", *"flow-test-Kd82qx")))
    check(out["T1"]["replayable"] and out["T1"]["steps"][0]["actions"][2:] == [{"do": "type", "text": "flow-test-Kd82qx"}]
          and "Kd82" not in kept, "a throwaway account's password, key by key, is one text to type again (%r)" % out)
    # The focus isn't known, and neither is the page.
    hidden("Tab on a page whose fields Flow never saw", test_of("T1", begin(), email(), press(6, "Tab", *secret)))
    hidden("a click on something Flow doesn't know", test_of("T1", begin(plain), act(
        5, "browser_click", "await page.locator('#next').click();"), press(6, *secret)))
    hidden("Enter, which may open another page", test_of("T1", begin(plain), email(), press(6, "Enter", *secret)))
    hidden("a button pressed with Space, then Tab", test_of("T1", begin(plain), email(), press(6, "Tab", " ", "Tab", *secret)),
           spaces=1)
    hidden("a snapshot of only a part of the page", test_of("T1", begin(), seen(plain, target="e4"), press(6, "Tab", *secret)))
    hidden("a snapshot kept outside the task's folder", test_of(
        "T1", begin("- [Snapshot](%s.yml)" % os.path.abspath(__file__)), press(6, "Tab", *secret)))
    hidden("one linked in a way Flow doesn't read", test_of("T1", begin("- [Snapshot](page.txt)"), press(6, "Tab", *secret)))
    # A script's own typing makes the test unreplayable, and none of its code is kept.
    script = "await (async (page) => { await page.keyboard.press('Tab'); await page.keyboard.type('%s'); })(page);" % secret
    out, kept, _, done = built(test_of("T1", begin(plain), act(5, "browser_run_code_unsafe", script), press(6, *secret)))
    check(out["T1"].get("reason") == fr.WHY_SCRIPT and secret not in kept + json.dumps(out)
          and done[-1].get("password") is True, "a page script: neither what it typed nor what follows (%r)" % out)
    # The snapshot as the browser's tools give it: a file in the task's folder.
    with tempfile.TemporaryDirectory() as folder:
        for name, shot in (("plain", plain), ("sign-up", sign_up)):
            open(os.path.join(folder, name + ".yml"), "w").write(shot)
        got = []
        for name in ("plain", "sign-up"):
            c = fr.Capture(os.path.join(folder, name + ".jsonl"), "p", task_dir=folder)
            for ev in begin("- [Snapshot](%s)" % os.path.join(folder, name + ".yml")) + press(6, "Tab", *"acme"):
                c.line(ev)
            got.append([a.get("key") or a["do"] for r in fr.read_capture(c.path, "p") for a in r.get("actions") or []][1:])
        check(got == [["Tab"] + list("acme"), ["Tab", "type"]], "read from the file the result links to (%r)" % got)
        # The test log, which shows each call as it is made.
        c = fr.Capture(os.path.join(folder, "log.jsonl"), "p", task_dir=folder)
        line = '* browser.browser_press_key: {"key": "%s"}'
        for ev in begin(sign_up) + press(6, "Tab") + press(7, "h")[:1]:
            c.line(ev)
        log = [c.mask(line % k) for k in ("h", "Tab")]
        c.line(press(7, "h")[1])
        log.append(c.mask("     // Press h"))
        for ev in seen(fields("Email", "Password", on="Email")) + press(8, "a")[:1]:
            c.line(ev)
        check(log == [line % fr.MASK, line % "Tab", "     // Press " + fr.MASK] and c.mask(line % "a") == line % "a",
              "the test log hides the same characters, and no key's name (%r)" % log)


def filled_test():
    print("== a password filled into its field is in no file: the page says which fields are secret, whatever their name")
    page = "http://localhost:8101/join"
    report = {"scenarios": [{"id": "T1", "name": "T1", "via": "ui"}],
              "logins": [{"where": "x", "user": "a@example.com", "password": "flow-test-Kd82qx", "made_by": "T1"}],
              "values": [{"label": "Team name", "value": "flow-test-acme", "fresh": True}]}
    shot = "- generic [ref=e1]:\n  - textbox \"E-post\" [ref=e2]\n  - textbox \"Lozinka\" [ref=e3] [type=password]\n" \
           "  - textbox [ref=e4] [autocomplete=one-time-code]\n  - textbox [ref=e5] [type=text]\n  - textbox [ref=e6]"
    begin = browser(3, "browser_navigate", {"url": page}, text="### Ran Playwright code\n```js\nawait page.goto('%s');\n```\n"
                    "### Page\n- Page URL: %s\n### Snapshot\n```yaml\n%s\n```\n" % (page, page, shot))

    def fill(ref, code, text, tool="browser_type", element="", **inp):
        return browser(5, tool, dict(inp, element=element, target=ref, text=text), code="await page.%s.fill('%s');" % (code, text))

    def built(*calls, page_said=True):
        path, records = captured((begin if page_said else opened(3, page)) + [x for c in calls for x in c]
                                 + flow_call(9, "scenario_result", id="T1", result="pass", summary="ok"))
        out = build(records, report, secrets={"login": SECRET}, recorded="r")["T1"]
        done = [a for r in records for a in r.get("actions") or [] if a["do"] == "fill"]
        return out, open(path).read(), done
    started = flow_call(1, "scenario_started", id="T1", name="x")
    named = lambda n: "getByRole('textbox', { name: '%s' })" % n  # noqa: E731
    for what, ref, code, element in (
            ("a field called so", "e9", "getByLabel('Password')", ""),
            ("one the page says is, named in a language Flow doesn't know", "e3", named("Lozinka"), ""),
            ("the same, told by its name when the tester used no ref", "#x", named("Lozinka"), ""),
            ("a one-time code the page says is, with no name", "e4", "getByRole('textbox').nth(2)", ""),
            ("one with no name that nothing is said of", "e6", "getByRole('textbox').nth(4)", ""),
            ("one the tester calls so, chosen by a selector", "#x", "locator('#x')", "Passcode input"),
            ("one chosen by a selector on a page that has a secret field", "#x", "locator('#x')", "the input field")):
        out, kept, done = built(started, fill(ref, code, "hunter22", element=element))
        check(out.get("reason") == fr.WHY_PASSWORD and "hunter22" not in kept + json.dumps(out)
              and done[0].get("password") is True and "text" not in done[0] and done[0]["target"], "%s (%r)" % (what, done))
    for what, ref, code, element in (
            ("an ordinary field on the same page", "e2", named("E-post"), ""),
            ("one with no name the page says is no secret", "e5", "getByRole('textbox').nth(3)", ""),
            ("one chosen by a selector, as the tester calls it", "#x", "locator('#x')", "Nickname field")):
        out, _, done = built(started, fill(ref, code, "hunter22", element=element))
        check(out["replayable"] and done[0].get("text") == "hunter22", "kept: %s (%r)" % (what, done))
    out, _, done = built(started, fill("e2", "getByLabel('Email')", "x@example.com"), page_said=False)
    check(out["replayable"] and done[0].get("text") == "x@example.com", "without the page's word, its name decides (%r)" % done)
    # What a replay needs: the login's password as its reference, the test's own accounts' as they were typed.
    out, kept, _ = built(started, fill("#u", "locator('#u')", "a@example.com"), fill("e3", named("Lozinka"), "flow-test-Kd82qx"),
                         fill("#t", "locator('#t')", "flow-test-acme"), fill("e3", named("Lozinka"), SECRET))
    acts = out["steps"][0]["actions"] if out["replayable"] else []
    check([a.get("text") or a.get("secret") for a in acts if a["do"] == "fill"]
          == ["a@example.com", "flow-test-Kd82qx", "flow-test-acme", "login"]
          and not any(k in a for a in acts for k in ("password", "typed"))
          and "Kd82" not in kept and SECRET not in kept + json.dumps(out),
          "the test's own account signs in again, and the capture holds neither password (%r)" % out)
    # A form filled in one call: each field by its own ref.
    form = browser(5, "browser_fill_form", {"fields": [
        {"name": "Mail", "type": "textbox", "target": "e2", "value": "x@example.com"},
        {"name": "Word", "type": "textbox", "target": "e3", "value": "hunter22"}]},
        code="await page.%s.fill('x@example.com');\nawait page.%s.fill('hunter22');" % (named("E-post"), named("Lozinka")))
    _, kept, done = built(started, form)
    check([a.get("text") for a in done] == ["x@example.com", None] and "hunter22" not in kept, "a form's too (%r)" % done)
    # The test log, for the call and for its result.
    cap = fr.Capture(os.path.join(TMP, "filled-log.jsonl"), "p", task_dir=TASK)
    for line in begin + fill("e3", named("Lozinka"), "hunter22")[:1] + fill("e2", named("E-post"), "x@example.com")[:1]:
        cap.line(line)
    check(cap.mask("fill('hunter22') x@example.com") == "fill('%s') x@example.com" % fr.MASK, "and the test log hides it")


# ----------------------------------------------------------------------------------------------- the shape

def shape_test():
    print("== the shape: what a reader accepts, and what it drops")
    lines = open(FIXTURE).read().splitlines()
    out = build(captured(lines)[1], REPORT, secrets={"login": SECRET}, recorded="2026-12-18T10:00:00")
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
        "one with no steps and no page to open": lambda d: d.update(steps=[], times=[], start=None),
        "a place on a test that has steps": lambda d: d.update(place=[role("heading", "Teams")]),
        "a place Flow can't find on a page": lambda d: d.update(steps=[], times=[], place=[{"by": "xpath", "x": "//a"}]),
        "times that aren't one a step": lambda d: d.update(times=[1.5]),
        "a time that is no number": lambda d: d.update(times=[1.5, "now"]),
    }
    check(not broken(lambda d: None) is False and broken(lambda d: d.update(steps=[], times=[], place=[
        role("heading", "Teams")])), "no steps, on a page it knows: a test that only looked, with the place it looked at")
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
    out = build(captured(open(FIXTURE).read().splitlines())[1], REPORT, secrets={"login": SECRET}, recorded="r")
    check(fr.write_all(folder, out, ["T1", "T2", "X1", "T3"], everything=True) == ["T1", "T2", "X1"]
          and sorted(os.listdir(folder)) == ["T1.json", "T2.json", "X1.json"],
          "a full pass writes one file per browser test (%s)" % sorted(os.listdir(folder)))
    check(fr.load(os.path.join(folder, "T1.json")) == out["T1"], "and reads back the same")
    open(os.path.join(folder, "T9.json"), "w").write('{"replay": 1, "id": "T9"}')
    open(os.path.join(folder, "X2.json"), "w").write("not json")
    check(fr.load(os.path.join(folder, "T9.json")) is None and fr.load(os.path.join(folder, "X2.json")) is None
          and fr.load(os.path.join(folder, "nothing.json")) is None, "a malformed or missing file reads as none")
    redo = dict(out["T2"], times=[1.5], steps=[{"name": "ask for help", "actions": [
        {"do": "click", "target": [role("button")]}]}])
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
    out = build(records, REPORT, secrets={"login": SECRET}, recorded="r")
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
    got = build(captured(lines)[1], report, recorded="r")["T1"]
    check(got == {"replay": 1, "id": "T1", "name": "Look at the teams page", "recorded": "r", "replayable": False,
                  "reason": fr.WHY_NO_STEPS} and fr.validate(got),
          "a test that only looked, on a page Flow never saw the address of: cant_replay.no_steps (%r)" % got)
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
    # A test that only looked, as a Flow before 0.5.12 kept it: not replayable, its page only in what its pass captured.
    card = os.path.join(TMP, "older-card")
    looked = {"replay": 1, "id": "T1", "name": "Look at the teams page", "recorded": "2026-12-18T10:00:00",
              "replayable": False, "reason": fr.WHY_NO_STEPS}
    os.makedirs(os.path.join(card, fr.FOLDER))
    path = os.path.join(card, fr.FOLDER, "T1.json")
    json.dump(dict(looked, start="http://localhost:8101/teams"), open(path, "w"))
    now = {k: v for k, v in looked.items() if k != "reason"}
    now.update(replayable=True, start="http://localhost:8101/teams", lead_in=[], steps=[])
    check(fr.load(path) == now, "one that holds its page reads as a replay that opens it (%r)" % fr.load(path))
    json.dump(looked, open(path, "w"))
    check(fr.load(path) == looked, "one whose page nothing knows reads as it was")
    capture = captured(flow_call(1, "scenario_started", id="T1", name="x") + browser(
        2, "browser_navigate", {}, code="await page.goto('http://localhost:8101/teams');",
        url="http://localhost:8101/teams") + browser(3, "browser_start_video", {}) + browser(
        5, "browser_stop_video", {}, text="### Result\n- [Video](/tmp/out/v.webm)\n"),
        os.path.join(card, fr.CAPTURE))[0]
    check(fr.load(path) == looked, "what a later pass captured is not its own")
    wrote = time.mktime((2026, 12, 18, 9, 59, 58, 0, 0, -1))
    os.utime(capture, (wrote, wrote))
    check(fr.load(path) == dict(now, lead_in=[{"do": "goto", "url": "http://localhost:8101/teams"}]),
          "what its own pass captured gives its page and its lead-in (%r)" % fr.load(path))
    lines = open(capture).read().splitlines()
    typed = json.dumps({"pass": "pass-1", "k": "browser", "tool": "browser_press_key", "error": False,
                        "actions": [{"do": "press", "key": "h"}]})
    open(capture, "w").write("\n".join(lines[:1] + [typed] + lines[1:]) + "\n")
    os.utime(capture, (wrote, wrote - 1))
    check(fr.load(path) == looked, "not when it typed by key before: that Flow kept what was typed wherever it went")
    check(not fr.validate(dict(older, reason="cant_replay.nothing_known")) and not fr.validate(older),
          "a reason that is no code of the list, or none, is not a valid recording")


def main():
    try:
        for t in (parser_forms_test, parser_locators_test, parser_quoting_test, parser_rejects_test, named_elements_test,
                  reads_only_test, timing_probe_test,
                  capture_test, matching_test, rules_test, starts_test, no_video_test, only_looked_test, no_video_secrets_test,
                  typed_by_key_test, filled_test, shape_test, setup_test, folder_test, capture_file_test,
                  mask_test, reasons_test):
            t()
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
