"""Each browser test of a test pass, recorded as steps Flow can replay (app/docs/shapes-replay.md, design.md section
"Replay a test: the recording").

While the test pass runs, the engine reads its stream (bin/flow pump_stream, through `Capture`): every call to the
Playwright MCP's browser tools with its result's "Ran Playwright code" section, Flow's own reporting calls
(lib/flowtestmcp.py: scenario_started, step_started, scenario_result), and the commands that copy a scenario's video
as `<ID>.webm`. Each code section is parsed at once by a strict parser (`parse_code`) into structured actions. Code
is never run, evaluated or stored to be run: a line outside the small set of accepted forms makes its scenario not
replayable, with its reason (a cant_replay code of lib/flowreasons.json). After the pass, `build` cuts what was
captured into one recording per browser test (the actions between its `browser_start_video` and `browser_stop_video`
are its steps, the browser actions before since the previous video its lead-in), adds what the report says about
setting it up again (`setup`, `needs`, fresh `values`), and bin/flow writes each as `test-replays/<ID>.json` beside
the videos (`write_all`). A file that does not hold the documented shape is dropped (`load`), never fatal.
"""
import json
import os
import re
import tempfile

VERSION = 1
FOLDER = "test-replays"
CAPTURE = "test-capture.jsonl"
# B: a Before pass's check, recorded the same way on the old app (lib/flowbefore.py, before-replays/).
SCENARIO_ID = re.compile(r"^[THXB]\d+$")

# Why a test can't be replayed, as reason codes of lib/flowreasons.json (cant_replay.*): the app says each in its own
# words, with what the person can do about it (app/src/shared/replay.ts); the terminal prints flowreasons.terminal().
WHY_SCRIPT = "cant_replay.script"
WHY_MOUSE = "cant_replay.mouse"
WHY_DIALOG = "cant_replay.dialog"
WHY_TABS = "cant_replay.tabs"
WHY_FILE = "cant_replay.file"
WHY_PASSWORD = "cant_replay.password"
WHY_SECRET = "cant_replay.secret"
WHY_OTHER = "cant_replay.other"
# A video with no browser action in it: the test only looked at its start page.
WHY_NO_STEPS = "cant_replay.no_steps"
# The codes a recording can carry. A recording from 0.4.2 to 0.5.7 says its reason in these words instead: load reads
# them as their code (any other words as WHY_OTHER).
WHYS = (WHY_SCRIPT, WHY_MOUSE, WHY_DIALOG, WHY_TABS, WHY_FILE, WHY_PASSWORD, WHY_SECRET, WHY_OTHER, WHY_NO_STEPS)
_WORDS_BEFORE = {"it runs a script in the page": WHY_SCRIPT, "it clicks or drags by screen position": WHY_MOUSE,
                 "it answers a dialog the page opened": WHY_DIALOG, "it switches between browser tabs": WHY_TABS,
                 "it uploads a file from outside the test's folder": WHY_FILE,
                 "it types a password that isn't one of the test's own accounts": WHY_PASSWORD,
                 "it would keep a password Flow keeps private": WHY_SECRET}


class Unreplayable(Exception):
    """A browser action Flow can't repeat: `why`, its reason code (WHY_*), `detail` (the code, secrets hidden) for
    whoever reads the file."""

    def __init__(self, why, detail=""):
        Exception.__init__(self, why)
        self.why, self.detail = why, detail


# ---------------------------------------------------------------------------------------------------- tokenizer

_PUNCT = ("...", "===", "!==", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "(", ")", "{", "}", "[", "]",
          ".", ",", ";", ":", "?", "+", "-", "*", "/", "%", "<", ">", "!", "=", "&", "|")
_ESCAPES = {"\\": "\\", "'": "'", '"': '"', "n": "\n", "r": "\r", "t": "\t", "b": "\b", "f": "\f", "v": "\v",
            "/": "/"}
# After these a `/` starts a regular expression, not a division.
_REGEX_AFTER = {None, "(", ",", ":", "[", "=", "!", "&&", "||", "??", "?", "{", "}", ";", "=>"}
_REGEX_FLAGS = re.compile(r"^(?!.*(.).*\1)[dgimsuvy]*$")


class _Bad(Exception):
    pass


def tokens(src):
    """The JavaScript tokens of `src` as (kind, value): "str" (decoded), "re" ((source, flags)), "num" (float),
    "id", "p" (punctuation). Line comments are left out. Raises _Bad on anything outside this small subset:
    template strings, block comments, unknown escapes, characters JavaScript wouldn't take here."""
    out, i, n = [], 0, len(src)
    while i < n:
        c = src[i]
        if c in " \t\r\n":
            i += 1
        elif src.startswith("//", i):
            j = src.find("\n", i)
            i = n if j < 0 else j
        elif src.startswith("/*", i) or c == "`":
            raise _Bad("block comment or template string")
        elif c in "'\"":
            j, buf = i + 1, []
            while True:
                if j >= n or src[j] in "\r\n":
                    raise _Bad("unterminated string")
                ch = src[j]
                if ch == c:
                    break
                if ch == "\\":
                    e = src[j + 1:j + 2]
                    if e in _ESCAPES:
                        buf.append(_ESCAPES[e])
                        j += 2
                    elif e == "u" and re.match(r"[0-9a-fA-F]{4}$", src[j + 2:j + 6]):
                        buf.append(chr(int(src[j + 2:j + 6], 16)))
                        j += 6
                    elif e == "x" and re.match(r"[0-9a-fA-F]{2}$", src[j + 2:j + 4]):
                        buf.append(chr(int(src[j + 2:j + 4], 16)))
                        j += 4
                    elif e == "0" and not src[j + 2:j + 3].isdigit():
                        buf.append("\0")
                        j += 2
                    else:
                        raise _Bad("escape \\%s" % e)
                else:
                    buf.append(ch)
                    j += 1
            text = "".join(buf)
            # A surrogate pair written as two \u escapes (JSON.stringify of an emoji) is one character.
            text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace") if any(
                0xD800 <= ord(x) <= 0xDFFF for x in text) else text
            out.append(("str", text))
            i = j + 1
        elif c == "/" and (out[-1][1] if out and out[-1][0] == "p" else None if not out else "x") in _REGEX_AFTER:
            j, cls = i + 1, False
            while True:
                if j >= n or src[j] in "\r\n":
                    raise _Bad("unterminated regular expression")
                ch = src[j]
                if ch == "\\":
                    j += 2
                    continue
                if ch == "[":
                    cls = True
                elif ch == "]":
                    cls = False
                elif ch == "/" and not cls:
                    break
                j += 1
            m = re.match(r"[A-Za-z]*", src[j + 1:])
            flags = m.group(0)
            if not _REGEX_FLAGS.match(flags) or j == i + 1:
                raise _Bad("regular expression flags %r" % flags)
            out.append(("re", (src[i + 1:j], flags)))
            i = j + 1 + len(flags)
        elif c.isdigit():
            m = re.match(r"\d+(?:\.\d+)?", src[i:])
            out.append(("num", float(m.group(0))))
            i += len(m.group(0))
        elif c.isalpha() or c in "_$":
            m = re.match(r"[A-Za-z_$][A-Za-z0-9_$]*", src[i:])
            out.append(("id", m.group(0)))
            i += len(m.group(0))
        else:
            for p in _PUNCT:
                if src.startswith(p, i):
                    out.append(("p", p))
                    i += len(p)
                    break
            else:
                raise _Bad("character %r" % c)
    return out


# ------------------------------------------------------------------------------------------------------ parser

class _Reader:
    def __init__(self, toks):
        self.toks, self.i = toks, 0

    def peek(self, k=0):
        j = self.i + k
        return self.toks[j] if j < len(self.toks) else (None, None)

    def take(self, kind=None, value=None):
        tok = self.peek()
        if tok[0] is None or (kind and tok[0] != kind) or (value is not None and tok[1] != value):
            raise _Bad("expected %s %s, found %s %r" % (kind or "", value or "", tok[0], tok[1]))
        self.i += 1
        return tok[1]

    def at(self, kind, value=None):
        tok = self.peek()
        return tok[0] == kind and (value is None or tok[1] == value)

    def value(self):
        """A literal: string, regular expression, number, true/false/null, array or object of literals. Never an
        expression: nothing here is computed."""
        kind, v = self.peek()
        if kind == "str":
            self.i += 1
            return v
        if kind == "re":
            self.i += 1
            return {"regex": v[0], "flags": v[1]}
        if kind == "num":
            self.i += 1
            return int(v) if v == int(v) else v
        if kind == "p" and v == "-" and self.peek(1)[0] == "num":
            self.i += 2
            n = self.toks[self.i - 1][1]
            return -int(n) if n == int(n) else -n
        if kind == "id" and v in ("true", "false", "null"):
            self.i += 1
            return {"true": True, "false": False, "null": None}[v]
        if kind == "p" and v == "[":
            self.i += 1
            items = []
            while not self.at("p", "]"):
                items.append(self.value())
                if not self.at("p", "]"):
                    self.take("p", ",")
            self.take("p", "]")
            return items
        if kind == "p" and v == "{":
            self.i += 1
            obj = {}
            while not self.at("p", "}"):
                key = self.take("id") if self.at("id") else self.take("str")
                self.take("p", ":")
                obj[key] = self.value()
                if not self.at("p", "}"):
                    self.take("p", ",")
            self.take("p", "}")
            return obj
        raise _Bad("not a literal: %s %r" % (kind, v))

    def args(self):
        """A call's arguments, literals only."""
        self.take("p", "(")
        out = []
        while not self.at("p", ")"):
            out.append(self.value())
            if not self.at("p", ")"):
                self.take("p", ",")
        self.take("p", ")")
        return out


def _matcher(v):
    """A text matcher: a string, or a regular expression as {"regex", "flags"}."""
    if isinstance(v, str):
        return v
    if isinstance(v, dict) and set(v) == {"regex", "flags"}:
        return v
    raise _Bad("not a string or regular expression")


def _css(sel):
    """A CSS selector (with Playwright's own pseudo-classes such as :has-text), never another selector engine
    (`text=`, `xpath=`, `internal:...`), an XPath, or a `>>` chain."""
    if not isinstance(sel, str) or not sel.strip() or ">>" in sel or re.match(r"^\s*(?:[\w:-]+=|/|\.\.|\()", sel):
        raise _Bad("not a CSS selector: %r" % sel)
    return sel


_ROLE_BOOLS = ("checked", "disabled", "expanded", "includeHidden", "pressed", "selected", "exact")


def _options(args, at, allowed):
    """The options object at args[at] (absent: {}), with only `allowed` keys."""
    if len(args) <= at:
        return {}
    opts = args[at]
    if not isinstance(opts, dict) or set(opts) - set(allowed):
        raise _Bad("options %r" % (opts,))
    return opts


def _segment(name, args):
    """One link of a locator chain as Flow stores it."""
    if name == "getByRole":
        if not args or not isinstance(args[0], str) or len(args) > 2:
            raise _Bad("getByRole arguments")
        opts = _options(args, 1, ("name",) + _ROLE_BOOLS + ("level",))
        seg = {"by": "role", "role": args[0]}
        if "name" in opts:
            seg["name"] = _matcher(opts["name"])
        for k in _ROLE_BOOLS:
            if k in opts:
                if not isinstance(opts[k], bool):
                    raise _Bad("%s must be true or false" % k)
                seg[k] = opts[k]
        if "level" in opts:
            if not isinstance(opts["level"], int) or isinstance(opts["level"], bool):
                raise _Bad("level")
            seg["level"] = opts["level"]
        return seg
    if name in ("getByText", "getByLabel", "getByPlaceholder"):
        if not args or len(args) > 2:
            raise _Bad("%s arguments" % name)
        seg = {"by": {"getByText": "text", "getByLabel": "label", "getByPlaceholder": "placeholder"}[name],
               "text": _matcher(args[0])}
        opts = _options(args, 1, ("exact",))
        if "exact" in opts:
            if not isinstance(opts["exact"], bool):
                raise _Bad("exact")
            seg["exact"] = opts["exact"]
        return seg
    if name == "getByTestId":
        if len(args) != 1:
            raise _Bad("getByTestId arguments")
        return {"by": "testid", "id": _matcher(args[0])}
    if name == "locator":
        if not args or len(args) > 2:
            raise _Bad("locator arguments")
        seg = {"by": "css", "selector": _css(args[0])}
        opts = _options(args, 1, ("hasText", "hasNotText"))
        for k, key in (("hasText", "has_text"), ("hasNotText", "has_not_text")):
            if k in opts:
                seg[key] = _matcher(opts[k])
        return seg
    if name == "frameLocator":
        if len(args) != 1:
            raise _Bad("frameLocator arguments")
        return [{"by": "css", "selector": _css(args[0])}, {"by": "frame"}]
    if name == "contentFrame" and not args:
        return {"by": "frame"}
    if name in ("first", "last") and not args:
        return {"by": name}
    if name == "nth":
        if len(args) != 1 or not isinstance(args[0], int) or isinstance(args[0], bool):
            raise _Bad("nth argument")
        return {"by": "nth", "index": args[0]}
    if name == "filter":
        opts = _options(args, 0, ("hasText", "hasNotText"))
        if len(args) != 1 or len(opts) != 1:
            raise _Bad("filter arguments")
        k = next(iter(opts))
        return {"by": "filter", {"hasText": "has_text", "hasNotText": "has_not_text"}[k]: _matcher(opts[k])}
    raise _Bad("locator %s" % name)


LOCATOR_LINKS = ("getByRole", "getByText", "getByLabel", "getByPlaceholder", "getByTestId", "locator", "frameLocator",
                 "contentFrame", "first", "last", "nth", "filter")
_MODIFIERS = ("Alt", "Control", "ControlOrMeta", "Meta", "Shift")


def _strings(v, what):
    items = v if isinstance(v, list) else [v]
    if not items or not all(isinstance(x, str) for x in items):
        raise _Bad(what)
    return items


def _click(action, opts):
    opts = _options([opts] if opts is not None else [], 0, ("button", "modifiers", "clickCount", "position"))
    if "button" in opts:
        if opts["button"] not in ("left", "right", "middle"):
            raise _Bad("button")
        action["button"] = opts["button"]
    if "modifiers" in opts:
        if not isinstance(opts["modifiers"], list) or not all(m in _MODIFIERS for m in opts["modifiers"]):
            raise _Bad("modifiers")
        action["modifiers"] = opts["modifiers"]
    if "clickCount" in opts:
        if not isinstance(opts["clickCount"], int) or isinstance(opts["clickCount"], bool) or opts["clickCount"] < 1:
            raise _Bad("clickCount")
        action["count"] = opts["clickCount"]
    if "position" in opts:
        action["position"] = _position(opts["position"])
    return action


def _position(p):
    if not isinstance(p, dict) or set(p) != {"x", "y"} or not all(
            isinstance(p[k], (int, float)) and not isinstance(p[k], bool) for k in p):
        raise _Bad("position")
    return {"x": p["x"], "y": p["y"]}


def _locator_action(method, args, target):
    """`page.<target>.<method>(args)` as an action."""
    one = lambda: args[0] if len(args) == 1 else None  # noqa: E731
    if method in ("click", "dblclick"):
        if len(args) > 1:
            raise _Bad("click arguments")
        return _click({"do": method, "target": target}, args[0] if args else None)
    if method == "hover":
        if len(args) > 1:
            raise _Bad("hover arguments")
        opts = _options(args, 0, ("position",))
        action = {"do": "hover", "target": target}
        if "position" in opts:
            action["position"] = _position(opts["position"])
        return action
    if method in ("fill", "pressSequentially"):
        if not isinstance(one(), str):
            raise _Bad("%s text" % method)
        return {"do": "fill" if method == "fill" else "type", "target": target, "text": args[0]}
    if method == "press":
        if not isinstance(one(), str) or not args[0]:
            raise _Bad("press key")
        return {"do": "press", "target": target, "key": args[0]}
    if method in ("check", "uncheck"):
        if args:
            raise _Bad("check arguments")
        return {"do": method, "target": target}
    if method == "selectOption":
        if len(args) != 1:
            raise _Bad("selectOption arguments")
        return {"do": "select", "target": target, "values": _strings(args[0], "selectOption values")}
    if method == "setInputFiles":
        if len(args) != 1:
            raise _Bad("setInputFiles arguments")
        return {"do": "upload", "target": target, "files": _strings(args[0], "setInputFiles files")}
    if method == "waitFor":
        opts = _options(args, 0, ("state",))
        if len(args) != 1 or opts.get("state") not in ("visible", "hidden", "attached", "detached"):
            raise _Bad("waitFor state")
        return {"do": "wait", "target": target, "state": opts["state"]}
    if method in ("evaluate", "evaluateAll", "evaluateHandle", "dispatchEvent"):
        raise Unreplayable(WHY_SCRIPT)
    if method in ("dragTo", "drop"):
        raise Unreplayable(WHY_OTHER)
    raise _Bad("action %s" % method)


def _statement(r):
    """One `await ...;` statement as an action."""
    r.take("id", "await")
    kind, v = r.peek()
    if kind == "id" and v == "new":
        # browser_wait_for with a time: `await new Promise(f => setTimeout(f, 2 * 1000));`, matched token by token.
        r.take("id", "new")
        r.take("id", "Promise")
        r.take("p", "(")
        f = r.take("id")
        r.take("p", "=>")
        r.take("id", "setTimeout")
        r.take("p", "(")
        r.take("id", f)
        r.take("p", ",")
        secs = r.take("num")
        r.take("p", "*")
        if r.take("num") != 1000:
            raise _Bad("wait time")
        r.take("p", ")")
        r.take("p", ")")
        return {"do": "wait", "seconds": int(secs) if secs == int(secs) else secs}
    if kind == "id" and v == "fileChooser":
        # browser_file_upload after the click that opened the file chooser: `await fileChooser.setFiles([...])`.
        r.take("id")
        r.take("p", ".")
        r.take("id", "setFiles")
        args = r.args()
        if len(args) != 1:
            raise _Bad("setFiles arguments")
        return {"do": "upload", "files": _strings(args[0], "setFiles files")}
    if kind == "p" and v == "(":
        raise Unreplayable(WHY_SCRIPT)  # browser_run_code_unsafe: `await (async page => {...})(page);`
    if not (kind == "id" and v == "page"):
        raise _Bad("statement starts with %r" % v)
    r.take("id", "page")
    r.take("p", ".")
    name = r.take("id")
    if name == "goto":
        args = r.args()
        if len(args) != 1 or not isinstance(args[0], str) or not re.match(r"^https?://", args[0]):
            raise _Bad("goto address")
        return {"do": "goto", "url": args[0]}
    if name == "keyboard":
        r.take("p", ".")
        method = r.take("id")
        args = r.args()
        if method not in ("press", "type") or len(args) != 1 or not isinstance(args[0], str) or not args[0]:
            raise _Bad("keyboard.%s" % method)
        return {"do": "press", "key": args[0]} if method == "press" else {"do": "type", "text": args[0]}
    if name in ("evaluate", "evaluateHandle", "addScriptTag", "addInitScript", "exposeFunction", "route"):
        raise Unreplayable(WHY_SCRIPT)
    if name == "mouse":
        raise Unreplayable(WHY_MOUSE)
    target = []
    while True:
        if name not in LOCATOR_LINKS:
            if not target:
                raise _Bad("page.%s" % name)
            return _locator_action(name, r.args(), target)
        seg = _segment(name, r.args())
        target += seg if isinstance(seg, list) else [seg]
        r.take("p", ".")
        name = r.take("id")


def parse_code(code):
    """The actions of one "Ran Playwright code" section (the TypeScript the Playwright MCP prints), in order. Raises
    Unreplayable for anything outside the accepted forms: page.goto; click, dblclick, fill, pressSequentially (type),
    press, check, uncheck, selectOption, hover, setInputFiles and waitFor on a locator; keyboard.press and
    keyboard.type; fileChooser.setFiles; a wait for some seconds. A locator is a chain of getByRole, getByText,
    getByLabel, getByPlaceholder, getByTestId, locator (CSS), frameLocator, contentFrame, first, last, nth and
    filter({ hasText | hasNotText }). Arguments are literals only. Line comments (`// Press Enter`) are left out."""
    code = re.sub(r"^```[a-z]*\n|\n?```\s*$", "", code.strip())
    try:
        r = _Reader(tokens(code))
        out = []
        while r.peek()[0] is not None:
            if r.at("p", ";"):
                r.take()
                continue
            start = r.i
            try:
                out.append(_statement(r))
                if r.peek()[0] is not None and not r.at("p", ";") and not r.at("id", "await"):
                    raise _Bad("more after the statement")
            except Unreplayable:
                raise
            except _Bad:
                raise Unreplayable(_why_of(r.toks[start:]), code)
        return out
    except _Bad:
        raise Unreplayable(_why_of(None, code), code)
    except Unreplayable as e:
        raise Unreplayable(e.why, e.detail or code)


def _why_of(toks, code=""):
    """The reason for a statement that does not parse: a script, the mouse, else the generic one."""
    names = [v for k, v in toks or [] if k == "id"] if toks is not None else re.findall(r"[A-Za-z_$][\w$]*", code)
    if any(n in ("evaluate", "evaluateAll", "evaluateHandle", "eval", "Function", "addScriptTag", "addInitScript",
                 "exposeFunction") for n in names):
        return WHY_SCRIPT
    if "mouse" in names:
        return WHY_MOUSE
    return WHY_OTHER


# --------------------------------------------------------------------------------------------- timing probes

# What a page script the test pass runs only to time a step may name (the skill's "Timings and states"): reading the
# Performance timeline and computing with it, never changing the page.
_PROBE_NAMES = {"performance", "Math", "Number", "JSON", "Infinity", "NaN", "undefined", "true", "false", "null",
                "return", "const", "let"}
_PROBE_PROPS = {"now", "getEntriesByType", "getEntriesByName", "getEntries", "timeOrigin", "startTime", "responseEnd",
                "responseStart", "requestStart", "fetchStart", "duration", "name", "entryType", "initiatorType",
                "transferSize", "encodedBodySize", "decodedBodySize", "domInteractive", "domContentLoadedEventEnd",
                "domComplete", "loadEventEnd", "length", "filter", "map", "reduce", "sort", "slice", "concat", "find",
                "findLast", "at", "some", "every", "includes", "startsWith", "endsWith", "max", "min", "round",
                "floor", "ceil", "abs", "toFixed", "stringify", "isFinite"}


def timing_probe(source):
    """Whether a browser_evaluate function only reads the page's timings (`() => performance.now()`, the latest
    `responseEnd` of the resources since a mark): such a call is the test pass measuring a step, not part of the test,
    and is left out of the recording. Anything else (any other global, an assignment, a call outside the list) is a
    script that may change the page."""
    try:
        toks = tokens(source or "")
    except _Bad:
        return False
    params = _arrow_params(toks)
    if not toks or params is None:
        return False
    declared = {toks[i][1] for i in params}
    for i, (kind, v) in enumerate(toks):
        prev = toks[i - 1] if i else (None, None)
        if kind == "id":
            if prev in (("p", "."), ("p", "?.")):
                if v not in _PROBE_PROPS:
                    return False
            elif prev[0] == "id" and prev[1] in ("const", "let"):
                declared.add(v)
            elif v not in _PROBE_NAMES and v not in declared:
                return False
        elif kind == "p" and (v in ("&", "|") or (v == "=" and not (
                i >= 2 and toks[i - 2][0] == "id" and toks[i - 2][1] in ("const", "let")))):
            return False
    return True


def _arrow_params(toks):
    """The positions of arrow functions' parameter names (`e => ...`, `(a, b) => ...`), or None when a parameter list
    holds anything else (a default value, a pattern)."""
    out = set()
    for k, tok in enumerate(toks):
        if tok != ("p", "=>") or not k:
            continue
        if toks[k - 1][0] == "id":
            out.add(k - 1)
            continue
        if toks[k - 1] != ("p", ")"):
            return None
        j = k - 2
        while j >= 0 and toks[j] != ("p", "("):
            if toks[j][0] == "id":
                out.add(j)
            elif toks[j] not in (("p", ","), ("p", "...")):
                return None
            j -= 1
        if j < 0:
            return None
    return out


# ------------------------------------------------------------------------------------------------------ capture

# Playwright MCP tools whose calls only look (or record), never act on the page: left out of a recording.
OBSERVE = {"browser_snapshot", "browser_take_screenshot", "browser_console_messages", "browser_console_clear",
           "browser_network_requests", "browser_network_request", "browser_network_clear", "browser_find",
           "browser_generate_locator", "browser_highlight", "browser_hide_highlight", "browser_annotate",
           "browser_get_config", "browser_cookie_get", "browser_cookie_list", "browser_localstorage_get",
           "browser_localstorage_list", "browser_sessionstorage_get", "browser_sessionstorage_list",
           "browser_storage_state", "browser_start_tracing", "browser_stop_tracing", "browser_start_recording",
           "browser_stop_recording", "browser_video_show_actions", "browser_video_hide_actions", "browser_pdf_save",
           "browser_verify_element_visible", "browser_verify_list_visible", "browser_verify_text_visible",
           "browser_verify_value", "browser_webmcp_list", "browser_route_list", "browser_resume", "browser_install"}
BROWSER_TOOL = re.compile(r"^mcp__(.+?)__(browser_[a-z_]+)$")
FLOW_TOOL = re.compile(r"^mcp__flow__(scenario_started|scenario_result|step_started)$")
# What Flow's watchdog (lib/flowmcpwatch.py) answers when it restarted the browser: a new browser, signed out.
RESTARTED = re.compile(r"^The browser (?:did not answer|stopped|was restarted)")
# What ends a file's name in a command: a space, a quote, what joins or redirects commands.
NAME_END = re.compile(r"""[\s'"`;|&<>]+""")
COPIED_AS = re.compile(r"(?:^|/)(?:test|before)-videos/([THXB]\d+)\.webm$")


def result_text(content):
    """A tool result's text, as Claude gives it (a string or content blocks) or as another tool's events carry it (the
    MCP result as JSON), and whether the MCP said it is an error."""
    is_error = False
    if isinstance(content, str) and content.lstrip().startswith("{"):
        try:
            data = json.loads(content)
        except ValueError:
            data = None
        if isinstance(data, dict) and isinstance(data.get("content"), list):
            is_error = bool(data.get("isError") or data.get("is_error"))
            content = data["content"]
    if isinstance(content, list):
        content = "\n".join(c.get("text", "") for c in content if isinstance(c, dict) and c.get("type") == "text")
    return str(content or ""), is_error


def sections(text):
    """The `### Title` sections of a Playwright MCP result, as {title: content} (the MCP's own parseSections)."""
    out = {}
    for part in re.split(r"^### ", text, flags=re.M)[1:]:
        title, _, body = part.partition("\n")
        out[title.strip()] = body.strip()
    return out


def redact(text, secrets):
    for value in (secrets or {}).values():
        if value:
            text = text.replace(value, "<password>")
    return text


def _secret_refs(actions, secrets):
    """Replaces a typed secret (the stack's login password) with a reference to it (`"secret": "login"`), which a
    replay reads from the stack's login file at the time. A secret anywhere else makes the action unreplayable."""
    for a in actions:
        for name, value in (secrets or {}).items():
            if value and a.get("do") in ("fill", "type") and a.get("text") == value:
                del a["text"]
                a["secret"] = name
            if value and any(value in x for x in _strings_in(a)):
                raise Unreplayable(WHY_SECRET)
    return actions


class Capture:
    """Reads a test pass's stream as it comes (bin/flow pump_stream's `tap`) and appends what a recording needs to
    `path`, one JSON object a line, each with the pass's `token`:
    - {"k": "start"}: a run of the pass began (a continued pass appends to the same file).
    - {"k": "browser", "tool", "error", "url", "actions" | "why"+"detail", "tab"?, "videos"?, "chapter"?, "probe"?}:
      one Playwright MCP call and its result, its code already parsed (never kept as code to run).
    - {"k": "flow", "tool": "scenario_started" | "scenario_result" | "step_started", "id", "name"?}: Flow's reporting.
    - {"k": "copy", "videos": {recorded file's name: scenario id}}: a command that copied a video as `<ID>.webm`.
    `task_dir` is the task folder (a file uploaded from it is kept relative to it); `secrets` ({name: value}) are
    values that never go in the file. Never raises: what it can't read is left out.

    It also keeps the pass's passwords out of the test log (`mask`, which pump_stream applies to every line it shows
    before the line is written): the `secrets`, the `hidden` ones given (the earlier report's logins), and each one it
    sees typed into a password field or sent as a password in a command, from then on."""

    def __init__(self, path, token, task_dir=None, secrets=None, fresh=True, hidden=()):
        self.path, self.token, self.task_dir = str(path), token, str(task_dir) if task_dir else None
        self.secrets = {k: v for k, v in (secrets or {}).items() if v}
        self.hidden = {v for v in list(self.secrets.values()) + list(hidden or ()) if isinstance(v, str) and len(v) >= 3}
        self.calls = {}
        try:
            with open(self.path, "w" if fresh else "a") as f:
                f.write(json.dumps({"pass": token, "k": "start"}) + "\n")
        except OSError:
            pass

    def _write(self, rec):
        rec = dict(rec, **{"pass": self.token})
        try:
            with open(self.path, "a") as f:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        except OSError:
            pass

    def line(self, raw):
        try:
            ev = json.loads(raw)
        except (ValueError, TypeError):
            return
        self.event(ev)

    def event(self, ev):
        try:
            self._event(ev)
        except Exception:  # noqa: BLE001 - a recording never stops a test pass
            pass

    def mask(self, text):
        """`text` with every password this pass is known to use hidden (the test log's lines)."""
        try:
            for value in sorted(self.hidden, key=len, reverse=True):
                if value in text:
                    text = text.replace(value, MASK)
        except Exception:  # noqa: BLE001 - a line is shown as it is rather than not at all
            pass
        return text

    def _learn(self, name, inp):
        """The passwords a tool call types into a password field (browser_type, browser_fill_form) or sends as one (a
        command's `"password": "..."`), hidden from then on."""
        found = []
        if name.endswith("__browser_type") and PASSWORDISH.search(str(inp.get("element") or "")):
            found.append(inp.get("text"))
        if name.endswith("__browser_fill_form"):
            found += [f.get("value") for f in inp.get("fields") or [] if isinstance(f, dict)
                      and PASSWORDISH.search(str(f.get("name") or ""))]
        for s in _strings_in(inp):
            found += PASSWORD_PAIR.findall(s)
        self.hidden |= {v for v in found if isinstance(v, str) and len(v) >= 3}

    def _event(self, ev):
        if not isinstance(ev, dict) or ev.get("type") not in ("assistant", "user"):
            return
        for c in (ev.get("message") or {}).get("content") or []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "tool_use":
                name = str(c.get("name") or "")
                inp = c.get("input") if isinstance(c.get("input"), dict) else {}
                self._learn(name, inp)
                if name == "Bash" or BROWSER_TOOL.match(name) or FLOW_TOOL.match(name):
                    self.calls[str(c.get("id"))] = (name, inp)
            elif c.get("type") == "tool_result":
                call = self.calls.pop(str(c.get("tool_use_id")), None)
                if call:
                    text, err = result_text(c.get("content"))
                    err = bool(c.get("is_error")) or err
                    if call[0] == "Bash":
                        if not err:  # a copy that was refused or failed copied nothing
                            self._copy(str(call[1].get("command") or ""))
                    else:
                        self._result(call[0], call[1], text, err)

    def _copy(self, command):
        # Each word of the command once, up to its last `.webm`: a command is as long as the tester made it.
        files = [w[:w.rfind(".webm") + 5] for w in NAME_END.split(command) if w.rfind(".webm") > 0]
        dest = [f for f in files if COPIED_AS.search(f)]
        if len(dest) == 1:
            sid = COPIED_AS.search(dest[0]).group(1)
            srcs = {os.path.basename(f): sid for f in files if f != dest[0]}
            if srcs:
                self._write({"k": "copy", "videos": srcs})

    def _result(self, name, inp, text, err):
        flow = FLOW_TOOL.match(name)
        if flow:
            sid = str(inp.get("id") or "").strip().upper()
            if not err and SCENARIO_ID.match(sid):
                rec = {"k": "flow", "tool": flow.group(1), "id": sid}
                if isinstance(inp.get("name"), str):
                    rec["name"] = " ".join(inp["name"].split())[:200]
                self._write(rec)
            return
        tool = BROWSER_TOOL.match(name).group(2)
        part = sections(text)
        err = err or "Error" in part
        rec = {"k": "browser", "tool": tool, "error": err}
        url = re.search(r"^- Page URL: (\S+)", part.get("Page", ""), re.M)
        if url:
            rec["url"] = url.group(1)
        if err:
            rec["restarted"] = bool(RESTARTED.match(text.strip()))
            self._write(rec)
            return
        if tool in OBSERVE:
            return
        if tool == "browser_video_chapter":
            rec["chapter"] = str(inp.get("title") or "")[:200]
        elif tool == "browser_stop_video":
            rec["videos"] = [os.path.basename(m) for m in re.findall(r"\]\(([^)]+\.webm)\)", part.get("Result", ""))]
        elif tool == "browser_evaluate" and timing_probe(str(inp.get("function") or "")):
            return
        elif tool == "browser_tabs" and inp.get("action") == "list":
            return
        if tool not in ("browser_start_video", "browser_stop_video", "browser_video_chapter", "browser_close"):
            if tool == "browser_tabs":
                rec["tab"] = str(inp.get("action") or "")
            try:
                if tool == "browser_handle_dialog":
                    raise Unreplayable(WHY_DIALOG)
                code = part.get("Ran Playwright code")
                if code is None:
                    if tool != "browser_tabs":
                        raise Unreplayable(WHY_OTHER, tool)
                    actions = []
                else:
                    actions = _secret_refs(self._files(parse_code(code)), self.secrets)
                    self.hidden |= {a["text"] for a in actions if _password_fill(a) and len(a.get("text") or "") >= 3}
                rec["actions"] = actions
            except Unreplayable as e:
                rec["why"], rec["detail"] = e.why, redact(e.detail or "", self.secrets)[:2000]
        self._write(rec)

    def _files(self, actions):
        """An uploaded file is kept relative to the task folder; one from anywhere else can't be replayed."""
        for a in actions:
            if a.get("do") == "upload":
                kept = []
                for f in a["files"]:
                    full = os.path.realpath(f) if os.path.isabs(f) else None
                    root = os.path.realpath(self.task_dir) if self.task_dir else None
                    if not full or not root or not full.startswith(root + os.sep):
                        raise Unreplayable(WHY_FILE, f)
                    kept.append(os.path.relpath(full, root))
                a["files"] = kept
        return actions


def read_capture(path, token):
    """The records a pass with `token` captured, in order."""
    out = []
    try:
        with open(str(path)) as f:
            for line in f:
                try:
                    rec = json.loads(line)
                except ValueError:
                    continue
                if isinstance(rec, dict) and rec.get("pass") == token:
                    out.append(rec)
    except OSError:
        pass
    return out


# -------------------------------------------------------------------------------------------------------- build

PASSWORDISH = re.compile(r"pass(?:word|code|phrase)|secret|token|api[ _-]?key|\bpin\b", re.I)
# A password a command sends ("password": "...", password=...), which the test log hides from then on.
PASSWORD_PAIR = re.compile(r"""\bpass(?:word|wd|code|phrase)?\b["']?\s*[:=]\s*["']?([^"'\s&,}]{3,200})""", re.I)
# What the test log shows in place of a password.
MASK = "•••"


def _target_words(target):
    words = []
    for seg in target or []:
        for k in ("name", "text", "selector", "id", "has_text"):
            v = seg.get(k)
            words.append(v if isinstance(v, str) else v.get("regex") if isinstance(v, dict) else "")
    return " ".join(words)


def _password_fill(a):
    return a.get("do") in ("fill", "type") and ("secret" in a or PASSWORDISH.search(_target_words(a.get("target"))))


def _signin(actions):
    """The sign-in in a stretch of actions: from the last page it opened before typing a password, through the
    click or key that sent the form; None when it typed no password."""
    typed = [i for i, a in enumerate(actions) if _password_fill(a)]
    if not typed:
        return None
    p = typed[-1]
    start = max([i for i in range(p + 1) if actions[i].get("do") == "goto"] or [0])
    end = next((i for i in range(p + 1, len(actions)) if actions[i].get("do") in ("click", "press")), p)
    return actions[start:end + 1]


def _strings_in(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for v in value.values():
            for s in _strings_in(v):
                yield s
    elif isinstance(value, list):
        for v in value:
            for s in _strings_in(v):
                yield s


def _stretch():
    return {"items": [], "bad": None}


def _add(stretch, rec):
    """A browser record's actions joined to a stretch; the first one that can't be replayed is remembered."""
    if rec.get("why"):
        if not stretch["bad"]:
            stretch["bad"] = (rec["why"], rec.get("detail", ""))
        return
    stretch["items"] += rec.get("actions") or []


def segment(records):
    """Cuts a pass's captured records into recordings: [{"id", "start", "lead", "steps": [(mark name or None,
    [actions])], "bad": (why, detail) | None}], one per scenario id (its last video wins), in the order recorded.
    A video is matched to its scenario by Flow's reporting first (the scenario started and not yet reported when the
    video starts, else the first one started while it records), then the chapter title, then the `<ID>.webm` copy;
    when the chapter or the copy names another scenario than the one chosen, the video is left out, never guessed."""
    copies = {}
    for r in records:
        if r.get("k") == "copy":
            copies.update(r.get("videos") or {})
    found, lead, open_, current, done = {}, _stretch(), None, None, set()
    last_url, signin = None, None
    for r in records:
        k, tool = r.get("k"), r.get("tool")
        if k == "start":
            lead, open_, last_url = _stretch(), None, None
            continue
        if k == "flow":
            sid = r.get("id")
            if tool == "scenario_started":
                current = sid
                done.discard(sid)
                if open_ is not None and not open_["inside"]:
                    open_["inside"] = sid
            elif tool == "scenario_result":
                done.add(sid)
                if current == sid:
                    current = None
            elif tool == "step_started" and open_ is not None:
                open_["marks"].append((len(open_["body"]["items"]), r.get("name")))
            continue
        if k != "browser":
            continue
        if r.get("error"):
            if r.get("restarted"):
                lead, open_ = _stretch(), None  # a new browser: signed out, not recording
            continue
        if tool == "browser_start_video":
            open_ = {"start": last_url, "lead": lead, "at_start": current if current not in done else None,
                     "inside": None, "chapter": None, "marks": [], "body": _stretch()}
        elif tool == "browser_video_chapter":
            m = re.match(r"\s*([THXB]\d+)\b", r.get("chapter") or "", re.I)
            if open_ is not None and m and not open_["chapter"]:
                open_["chapter"] = m.group(1).upper()
        elif tool == "browser_stop_video":
            if open_ is not None:
                own = _signin(open_["lead"]["items"]) or _signin(open_["body"]["items"])
                copied = {copies[v] for v in r.get("videos") or [] if v in copies}
                pick = open_["at_start"] or open_["inside"] or open_["chapter"] or (
                    sorted(copied)[0] if len(copied) == 1 else None)
                others = ({open_["chapter"]} | copied) - {None, pick}
                if pick and not others:
                    lead_items = open_["lead"]["items"]
                    if not own and signin:
                        lead_items = signin + lead_items
                    found.pop(pick, None)
                    found[pick] = {"id": pick, "start": open_["start"], "lead": lead_items,
                                   "steps": _grouped(open_["body"]["items"], open_["marks"]),
                                   "bad": open_["lead"]["bad"] or open_["body"]["bad"]}
                signin = own or signin
            open_, lead = None, _stretch()
        elif tool == "browser_close":
            lead = _stretch()
        elif r.get("tab") in ("select", "close"):
            # The replay has a tab of its own: switching or closing tabs during the lead-in is left out, during the
            # test it can't be repeated.
            if open_ is not None:
                _add(open_["body"], {"why": WHY_TABS})
        else:
            _add(open_["body"] if open_ is not None else lead, r)
        if r.get("url"):
            last_url = r["url"]
        if open_ is None:
            signin = _signin(lead["items"]) or signin
    return list(found.values())


def _grouped(items, marks):
    """[(name, actions)]: the actions after each step mark, in order; actions before the first mark join the first
    step; with no marks, one unnamed step."""
    if not marks:
        return [(None, items)] if items else []
    out = []
    for n, (at, name) in enumerate(marks):
        end = marks[n + 1][0] if n + 1 < len(marks) else len(items)
        out.append((name, items[0 if n == 0 else at:end]))
    return [(name, acts) for name, acts in out if acts]


def build(records, report, secrets=None, recorded=None, slot=None):
    """{scenario id: recording} for the scenarios of `report` (a test report's JSON block) that a video was recorded
    for this pass, as app/docs/shapes-replay.md gives it. `secrets` ({name: value}): the stack's login password,
    never kept (a fill of it becomes a reference, a setup request names it `{{login_password}}`). `slot`: where the
    app ran ({url, api}), kept as `app` and `api` so a replay moves the addresses to where it runs then."""
    where = {k: re.match(r"^https?://[^/?#\s]+", (slot or {}).get(src) or "") for k, src in (("app", "url"),
                                                                                         ("api", "api"))}
    where = {k: m.group(0) for k, m in where.items() if m}
    scenarios = {str(s.get("id")): s for s in report.get("scenarios") or [] if isinstance(s, dict) and s.get("id")}
    passwords = {e.get("password") for e in report.get("logins") or [] if isinstance(e, dict) and e.get("password")}
    fresh_values = [{"label": v["label"], "value": v["value"]} for v in report.get("values") or []
                    if isinstance(v, dict) and v.get("fresh") is True and isinstance(v.get("label"), str)
                    and isinstance(v.get("value"), str) and v["value"].strip()]
    out = {}
    for rec in segment(records):
        sc = scenarios.get(rec["id"])
        if sc is None:
            continue
        name = " ".join(str(sc.get("name") or rec["id"]).split())
        base = {"replay": VERSION, "id": rec["id"], "name": name, "recorded": recorded or ""}
        steps_named = {str(s.get("name")).strip().lower(): str(s.get("name")).strip()
                       for s in sc.get("steps") or [] if isinstance(s, dict) and isinstance(s.get("name"), str)}
        steps = [{"name": steps_named.get((n or "").strip().lower(), n) if n else name, "actions": acts}
                 for n, acts in rec["steps"]]
        bad = rec["bad"]
        if not bad:
            for a in rec["lead"] + [a for s in steps for a in s["actions"]]:
                if _password_fill(a) and "secret" not in a and a.get("text") not in passwords:
                    bad = (WHY_PASSWORD, "")
                    break
        if not bad and not any(s["actions"] for s in steps):
            bad = (WHY_NO_STEPS, "")
        if bad:
            out[rec["id"]] = dict(base, replayable=False, reason=bad[0], **({"detail": bad[1]} if bad[1] else {}))
            continue
        data = dict(base, replayable=True, start=rec["start"], lead_in=rec["lead"], steps=steps, **where)
        setup = clean_setup(sc.get("setup"))
        if setup:
            data["setup"] = _setup_secrets(setup, secrets)
        needs = clean_needs(sc.get("needs"))
        if needs:
            data["needs"] = needs
        used = list(_strings_in([data.get("start"), data["lead_in"], data["steps"], data.get("setup")]))
        fresh = [v for v in fresh_values if any(v["value"] in s for s in used)]
        if fresh:
            data["fresh"] = fresh
        out[rec["id"]] = data if validate(data) else dict(base, replayable=False, reason=WHY_OTHER)
    return out


def _setup_secrets(setup, secrets):
    text = json.dumps(setup, ensure_ascii=False)
    for name, value in (secrets or {}).items():
        if value:
            text = text.replace(json.dumps(value, ensure_ascii=False)[1:-1], "{{%s_password}}" % name)
    return json.loads(text)


# --------------------------------------------------------------------------------------------- setup and needs

METHODS = ("GET", "POST", "PUT", "PATCH", "DELETE")
SAVE_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
SAVE_PATH = re.compile(r"^[A-Za-z0-9_$-]+(?:\.[A-Za-z0-9_$-]+)*$")
REFERENCE = re.compile(r"\{\{\s*([^{}]*?)\s*\}\}")
BUILT_IN = ("login_email", "login_password")
NEEDS_MAX = 400


def clean_setup(value):
    """A scenario's `setup` as the report gives it (skills/implement-plan, test-report.md), or None when it is missing
    or any request in it is malformed: a list of {"method", "url", "headers"?, "body"?, "save"?, "what"?}, in order.
    `url` is a path on the slot's API (`/api/teams`) or an http(s) address. `save` names values to take from the JSON
    response (`{"team_id": "data.id"}`), which later requests use as `{{team_id}}`; `{{login_email}}` and
    `{{login_password}}` are the stack's login. A request that refers to a name nothing saved before it is malformed."""
    if not isinstance(value, list) or not value or len(value) > 50:
        return None
    saved, out = set(BUILT_IN), []
    for req in value:
        if not isinstance(req, dict) or set(req) - {"method", "url", "headers", "body", "save", "what"}:
            return None
        method = str(req.get("method") or "").upper()
        url = req.get("url")
        if method not in METHODS or not isinstance(url, str) or not re.match(r"^(?:/|https?://)\S*$", url):
            return None
        clean = {"method": method, "url": url}
        headers = req.get("headers")
        if headers is not None:
            if not isinstance(headers, dict) or not all(isinstance(k, str) and isinstance(v, str)
                                                         for k, v in headers.items()):
                return None
            clean["headers"] = headers
        if "body" in req:
            clean["body"] = req["body"]
        refs = [m.group(1) for s in _strings_in([url, headers or {}, req.get("body")]) for m in REFERENCE.finditer(s)]
        if any(r not in saved for r in refs):
            return None
        save = req.get("save")
        if save is not None:
            if not isinstance(save, dict) or not all(isinstance(k, str) and SAVE_NAME.match(k) and isinstance(v, str)
                                                      and SAVE_PATH.match(v) for k, v in save.items()):
                return None
            clean["save"] = save
            saved |= set(save)
        if isinstance(req.get("what"), str) and req["what"].strip():
            clean["what"] = " ".join(req["what"].split())[:200]
        out.append(clean)
    return out


def clean_needs(value):
    """A scenario's `needs` (what it needs, in plain words, when its setup can't be written as requests), or None."""
    if not isinstance(value, str) or not value.strip():
        return None
    return " ".join(value.split())[:NEEDS_MAX]


# ---------------------------------------------------------------------------------------------------- the shape

def _valid_matcher(v):
    return isinstance(v, str) or (isinstance(v, dict) and set(v) == {"regex", "flags"} and isinstance(v["regex"], str)
                                  and isinstance(v["flags"], str) and bool(_REGEX_FLAGS.match(v["flags"])))


def _valid_target(target):
    if not isinstance(target, list) or not target:
        return False
    for seg in target:
        if not isinstance(seg, dict):
            return False
        by = seg.get("by")
        keys = {"role": ({"role"}, {"name", "level"} | set(_ROLE_BOOLS)), "text": ({"text"}, {"exact"}),
                "label": ({"text"}, {"exact"}), "placeholder": ({"text"}, {"exact"}), "testid": ({"id"}, set()),
                "css": ({"selector"}, {"has_text", "has_not_text"}), "frame": (set(), set()),
                "first": (set(), set()), "last": (set(), set()), "nth": ({"index"}, set()),
                "filter": (set(), {"has_text", "has_not_text"})}.get(by)
        if keys is None:
            return False
        need, may = keys
        rest = set(seg) - {"by"}
        if not need <= rest or rest - need - may or (by == "filter" and len(rest) != 1):
            return False
        for k in ("name", "text", "id", "has_text", "has_not_text"):
            if k in seg and not _valid_matcher(seg[k]):
                return False
        if by == "role" and not isinstance(seg["role"], str):
            return False
        if by == "css":
            try:
                _css(seg["selector"])
            except _Bad:
                return False
        if by == "nth" and (not isinstance(seg["index"], int) or isinstance(seg["index"], bool)):
            return False
        if any(k in seg and not isinstance(seg[k], bool) for k in _ROLE_BOOLS):
            return False
    return True


_ACTION_KEYS = {"goto": ({"url"}, set()), "click": ({"target"}, {"button", "modifiers", "count", "position"}),
                "dblclick": ({"target"}, {"button", "modifiers", "count", "position"}),
                "hover": ({"target"}, {"position"}), "fill": ({"target"}, {"text", "secret"}),
                "type": (set(), {"target", "text", "secret"}), "press": ({"key"}, {"target"}),
                "check": ({"target"}, set()), "uncheck": ({"target"}, set()), "select": ({"target", "values"}, set()),
                "upload": ({"files"}, {"target"}), "wait": (set(), {"seconds", "target", "state"})}


def valid_action(a):
    if not isinstance(a, dict) or a.get("do") not in _ACTION_KEYS:
        return False
    need, may = _ACTION_KEYS[a["do"]]
    rest = set(a) - {"do"}
    if not need <= rest or rest - need - may:
        return False
    if "target" in a and not _valid_target(a["target"]):
        return False
    do = a["do"]
    if do == "goto":
        return isinstance(a["url"], str) and bool(re.match(r"^https?://", a["url"]))
    if do in ("fill", "type"):
        return ("text" in a) != ("secret" in a) and all(isinstance(a[k], str) for k in ("text", "secret") if k in a)
    if do == "press":
        return isinstance(a["key"], str) and bool(a["key"])
    if do == "select":
        return isinstance(a["values"], list) and bool(a["values"]) and all(isinstance(v, str) for v in a["values"])
    if do == "upload":
        return isinstance(a["files"], list) and bool(a["files"]) and all(
            isinstance(f, str) and f and not os.path.isabs(f) and ".." not in f.split(os.sep) for f in a["files"])
    if do == "wait":
        if "seconds" in a:
            return set(rest) == {"seconds"} and isinstance(a["seconds"], (int, float)) and not isinstance(
                a["seconds"], bool) and 0 < a["seconds"] <= 60
        return set(rest) == {"target", "state"} and a["state"] in ("visible", "hidden", "attached", "detached")
    if "button" in a and a["button"] not in ("left", "right", "middle"):
        return False
    if "modifiers" in a and not (isinstance(a["modifiers"], list) and all(m in _MODIFIERS for m in a["modifiers"])):
        return False
    if "count" in a and not (isinstance(a["count"], int) and not isinstance(a["count"], bool) and a["count"] >= 1):
        return False
    if "position" in a:
        try:
            _position(a["position"])
        except _Bad:
            return False
    return True


def validate(data):
    """Whether `data` holds a recording's documented shape (app/docs/shapes-replay.md)."""
    if not isinstance(data, dict) or data.get("replay") != VERSION:
        return False
    if not (isinstance(data.get("id"), str) and SCENARIO_ID.match(data["id"]) and isinstance(data.get("name"), str)
            and data["name"].strip() and isinstance(data.get("recorded"), str)
            and isinstance(data.get("replayable"), bool)):
        return False
    if not data["replayable"]:
        return data.get("reason") in WHYS and all(k not in data for k in ("lead_in", "steps", "setup")) \
            and isinstance(data.get("detail", ""), str)
    start = data.get("start")
    if start is not None and not (isinstance(start, str) and re.match(r"^https?://", start)):
        return False
    if any(k in data and not (isinstance(data[k], str) and re.match(r"^https?://[^/?#\s]+$", data[k]))
           for k in ("app", "api")):
        return False
    if not isinstance(data.get("lead_in"), list) or not all(valid_action(a) for a in data["lead_in"]):
        return False
    steps = data.get("steps")
    if not isinstance(steps, list) or not steps or not all(
            isinstance(s, dict) and set(s) == {"name", "actions"} and isinstance(s["name"], str) and s["name"].strip()
            and isinstance(s["actions"], list) and s["actions"] and all(valid_action(a) for a in s["actions"])
            for s in steps):
        return False
    if "setup" in data and clean_setup(data["setup"]) != data["setup"]:
        return False
    if "needs" in data and clean_needs(data["needs"]) != data["needs"]:
        return False
    fresh = data.get("fresh", [])
    return isinstance(fresh, list) and all(isinstance(v, dict) and set(v) == {"label", "value"} and all(
        isinstance(v[k], str) and v[k].strip() for k in v) for v in fresh)


def load(path):
    """A recording read from `path`, or None when there is none or it does not hold the documented shape (it is
    dropped, as a malformed login in a test report is: never fatal). One from before the reason codes says why it
    can't be replayed only in words (`why`): it is read as the code of those words."""
    try:
        with open(str(path)) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    if isinstance(data, dict) and data.get("replayable") is False and "reason" not in data \
            and isinstance(data.get("why"), str):
        data = dict({k: v for k, v in data.items() if k != "why"}, reason=_WORDS_BEFORE.get(data["why"], WHY_OTHER))
    return data if validate(data) else None


def write_all(folder, recordings, ran, everything=False):
    """Keeps `folder` (test-replays) in step with a pass: each scenario in `ran` gets its new recording, or loses its
    old one when this pass recorded none for it (as a rerun replaces its video); with `everything` (a pass of every
    scenario) no other scenario's recording stays either. A file that does not hold the shape is removed. Returns the
    ids written."""
    folder = str(folder)
    os.makedirs(folder, exist_ok=True)
    ran = {str(i) for i in ran}
    written = []
    for name in sorted(os.listdir(folder)):
        if not name.endswith(".json"):
            continue
        sid = name[:-5]
        path = os.path.join(folder, name)
        if sid in ran or everything or load(path) is None:
            try:
                os.unlink(path)
            except OSError:
                pass
    for sid, data in sorted(recordings.items()):
        if sid not in ran or not validate(data):
            continue
        fd, tmp = tempfile.mkstemp(prefix=".replay-", dir=folder)
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=1, ensure_ascii=False)
            f.write("\n")
        os.replace(tmp, os.path.join(folder, sid + ".json"))
        written.append(sid)
    return written
