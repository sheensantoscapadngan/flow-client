"""Each browser test of a test pass, recorded as steps Flow can replay (app/docs/shapes-replay.md, design.md section
"Replay a test: the recording").

While the test pass runs, the engine reads its stream (bin/flow pump_stream, through `Capture`): every call to the
Playwright MCP's browser tools with its result's "Ran Playwright code" section, Flow's own reporting calls
(lib/flowtestmcp.py: scenario_started, step_started, scenario_result), and the commands that copy a scenario's video
as `<ID>.webm`. Each code section is parsed at once by a strict parser (`parse_code`) into structured actions. Code
is never run, evaluated or stored to be run: a line outside the small set of accepted forms makes its scenario not
replayable, with its reason (a cant_replay code of lib/flowreasons.json). After the pass, `build` cuts what was
captured into one recording per test that used the browser (`segment`): the actions between its `browser_start_video`
and `browser_stop_video` are its steps, or, with no video, those between its `scenario_started` and `scenario_result`;
the browser actions before, since the previous test's, are its lead-in. It adds what the report says about setting it
up again (`setup`, `needs`, fresh `values`), and bin/flow writes each as `test-replays/<ID>.json` beside the videos
(`write_all`). A file that does not hold the documented shape is dropped (`load`), never fatal.
"""
import functools
import json
import os
import re
import tempfile
import time
import uuid
from urllib.parse import unquote_plus

import flowscenarios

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
# A test that only looked, on a page Flow doesn't know the address of. (Until 0.5.12: any test that only looked.)
WHY_NO_STEPS = "cant_replay.no_steps"
# The codes a recording can carry. A recording from 0.4.2 to 0.5.7 says its reason in these words instead: load reads
# them as their code (any other words as WHY_OTHER).
WHYS = (WHY_SCRIPT, WHY_MOUSE, WHY_DIALOG, WHY_TABS, WHY_FILE, WHY_PASSWORD, WHY_SECRET, WHY_OTHER, WHY_NO_STEPS)
# Why a run of a browser test left no steps at all (write_none): Flow couldn't tell them from another test's, or it ran
# where none are recorded, a session in a terminal or a finish's final check.
WHY_UNCLEAR = "cant_replay.unclear"
WHY_TERMINAL = "cant_replay.terminal_run"
WHY_FINAL = "cant_replay.final_check"
WHYS_NONE = (WHY_UNCLEAR, WHY_TERMINAL, WHY_FINAL)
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
_REGEX_AFTER_WORD = {"return", "typeof", "in", "of", "case", "await", "else", "do", "void", "delete", "instanceof"}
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
        elif c == "/" and (not out or out[-1][0] == "p" and out[-1][1] in _REGEX_AFTER
                           or out[-1][0] == "id" and out[-1][1] in _REGEX_AFTER_WORD and out[-2:-1] != [("p", ".")]):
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


# `role=button[name="Save"]`: a role, then its attributes, each `[name]`, `[name=value]` with a value in quotes, a
# regular expression, a number, true or false, and `s` after a quoted one (the default: as it is written).
_ROLE_SELECTOR = re.compile(r"^role=([a-z]+)((?:\[[^\n]*\])?)$")
_ROLE_ATTR = re.compile(r"""\[\s*([a-z-]+)\s*(?:=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|/(?:[^/\\\[]|\\.|\[(?:[^\]\\]|\\.)*\])+/[a-z]*|\d+|true|false)\s*(?:s\s*)?)?\]""")
_ROLE_FLAGS = {"checked": "checked", "disabled": "disabled", "expanded": "expanded", "include-hidden": "includeHidden",
               "pressed": "pressed", "selected": "selected"}


def _regex_text(text):
    """`/source/flags` as a matcher, or None when it is no regular expression this can keep."""
    m = re.match(r"^/(.+)/([a-z]*)$", text, re.S)
    return {"regex": m.group(1), "flags": m.group(2)} if m and _REGEX_FLAGS.match(m.group(2)) else None


def _engine(sel):
    """A selector of Playwright's role or text engine as the link of a chain that finds the same element, or None for any
    other selector. A tester names an element either way (`role=button[name="Save"]`, `text=Sign out`), and the browser
    tool prints it as it was given: `role=` matches a quoted name whole and in its own case, as getByRole does with
    `exact`; `text=` a part of the text in any case, as getByText does, and in quotes the whole text, as `:text-is()`
    does. Raises _Bad for a form that has no such link (a name in any case, a state that is mixed)."""
    if not isinstance(sel, str) or ">>" in sel:
        return None
    sel = sel.strip()
    if sel.startswith("role="):
        m = _ROLE_SELECTOR.match(sel)
        if not m:
            raise _Bad("role selector %r" % sel)
        seg, at = {"by": "role", "role": m.group(1)}, 0
        while at < len(m.group(2)):
            a = _ROLE_ATTR.match(m.group(2), at)
            if not a:
                raise _Bad("role selector %r" % sel)
            at, (key, value) = a.end(), a.groups()
            if key == "name" and value and value[0] in "\"'":
                seg.update(name=re.sub(r"\\(.)", r"\1", value[1:-1], flags=re.S), exact=True)
            elif key == "name" and value and value[0] == "/" and _regex_text(value):
                seg["name"] = _regex_text(value)
            elif key == "level" and value and value.isdigit():
                seg["level"] = int(value)
            elif key in _ROLE_FLAGS and value in (None, "true", "false"):
                seg[_ROLE_FLAGS[key]] = value != "false"
            else:
                raise _Bad("role selector %r" % sel)
        return seg
    if sel.startswith("text="):
        text = " ".join(sel[len("text="):].split())
        if text[:1] in ("'", '"'):
            if len(text) < 3 or text[-1] != text[0] or "\\" in text or text[0] in text[1:-1]:
                raise _Bad("text selector %r" % sel)
            return {"by": "css", "selector": ':text-is("%s")' % text[1:-1].replace('"', '\\"')}
        if text.startswith("/") and text.rfind("/") > 0:
            if not _regex_text(text):
                raise _Bad("text selector %r" % sel)
            return {"by": "text", "text": _regex_text(text)}
        if not text:
            raise _Bad("text selector %r" % sel)
        return {"by": "text", "text": text}
    return None


def _css(sel):
    """A CSS selector (with Playwright's own pseudo-classes such as :has-text), never another selector engine
    (`xpath=`, `internal:...`; `role=` and `text=` are links of their own, _engine), an XPath, or a `>>` chain."""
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
        named = _engine(args[0])
        if named:
            if len(args) > 1:
                raise _Bad("locator arguments")
            return named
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
    name, target = _chain(r, name)
    if not target:
        raise _Bad("page.%s" % name)
    return _locator_action(name, r.args(), target)


def _chain(r, name):
    """The locator chain a statement goes through after `page.`, from its link `name`: (the method called on it, the
    target), an empty target for a method of the page itself."""
    target = []
    while name in LOCATOR_LINKS:
        seg = _segment(name, r.args())
        target += seg if isinstance(seg, list) else [seg]
        r.take("p", ".")
        name = r.take("id")
    return name, target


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


# ------------------------------------------------------------------------------------------- scripts that only read

# What a page script may name and still only read the page (reads_only). Anything else makes it one that may change it.
_READ_WORDS = {"return", "const", "let", "var", "if", "else", "for", "of", "in", "while", "break", "continue", "typeof",
               "instanceof", "new", "true", "false", "null", "undefined", "NaN", "Infinity", "async", "await", "try",
               "catch", "finally", "function", "document", "window", "location", "performance", "Math", "Number",
               "String", "Boolean", "Array", "Object", "JSON", "Date", "Set", "Map", "RegExp", "URL",
               "URLSearchParams", "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent",
               "decodeURIComponent", "getComputedStyle", "matchMedia", "getSelection", "innerWidth", "innerHeight",
               "scrollX", "scrollY", "devicePixelRatio", "localStorage", "sessionStorage", "navigator", "Element",
               "HTMLElement", "HTMLInputElement", "Node", "NodeFilter"}
# The words a `(` may follow that call nothing.
_NOT_CALLS = {"return", "if", "for", "while", "of", "in", "typeof", "instanceof", "await", "async", "catch", "function"}
_READ_NEW = {"Date", "Set", "Map", "RegExp", "URL", "URLSearchParams", "Array"}
# The functions and methods it may call: they read the page, or work on what was read. A name some object of the page
# has for a change of its own is not here (`add`, `set`, `remove`, `assign`, `click`, `normalize`).
_READ_CALLS = {
    # the page
    "querySelector", "querySelectorAll", "getElementById", "getElementsByClassName", "getElementsByTagName",
    "getElementsByName", "closest", "matches", "contains", "getAttribute", "hasAttribute", "getAttributeNames",
    "hasAttributes", "getBoundingClientRect", "getClientRects", "getComputedStyle", "getPropertyValue", "matchMedia",
    "elementFromPoint", "elementsFromPoint", "compareDocumentPosition", "isSameNode", "isEqualNode", "hasChildNodes",
    "getRootNode", "hasFocus", "checkVisibility", "getSelection", "getItem", "key", "item", "namedItem", "createRange",
    "selectNodeContents", "selectNode", "createTreeWalker", "nextNode", "cloneNode",
    # its timings
    "now", "getEntriesByType", "getEntriesByName", "getEntries",
    # what was read
    "map", "filter", "reduce", "reduceRight", "forEach", "find", "findIndex", "findLast", "findLastIndex", "some",
    "every", "includes", "indexOf", "lastIndexOf", "slice", "concat", "join", "flat", "flatMap", "at", "sort", "reverse",
    "push", "pop", "shift", "unshift", "keys", "values", "entries", "fromEntries", "from", "isArray", "has", "get",
    "getAll", "trim", "trimStart", "trimEnd", "split", "replace", "replaceAll", "match", "matchAll", "test", "exec",
    "search", "startsWith", "endsWith", "toLowerCase", "toUpperCase", "toLocaleLowerCase", "toLocaleUpperCase",
    "substring", "substr", "charAt", "charCodeAt", "codePointAt", "fromCharCode", "fromCodePoint", "padStart", "padEnd",
    "repeat", "localeCompare", "toString", "valueOf", "toFixed", "toPrecision", "toISOString", "toJSON", "getTime",
    "getFullYear", "getMonth", "getDate", "getDay", "getHours", "getMinutes", "getSeconds", "getTimezoneOffset",
    "toLocaleString", "toLocaleDateString", "toLocaleTimeString", "stringify", "parse", "round", "floor", "ceil", "abs",
    "max", "min", "trunc", "sign", "sqrt", "pow", "hypot", "isInteger", "isNaN", "isFinite", "parseInt", "parseFloat",
    "Number", "String", "Boolean", "Array", "Object", "Date", "RegExp", "encodeURIComponent", "decodeURIComponent"}
# Those that change the list they are called on: harmless on one the script made, which one the page keeps on `window`
# is not.
_READ_IN_PLACE = {"push", "pop", "shift", "unshift", "sort", "reverse"}
# What it may read of `window` beside a mark of the tester's own (`window.__mark`): never one of its functions, which
# would run when a list method is given it (`[1].forEach(window.stop)`).
_READ_WINDOW = {"innerWidth", "innerHeight", "outerWidth", "outerHeight", "scrollX", "scrollY", "pageXOffset",
                "pageYOffset", "devicePixelRatio", "document", "location", "performance", "localStorage",
                "sessionStorage", "navigator", "screen", "getComputedStyle", "matchMedia", "getSelection"}
_READ_LOCATION = {"href", "pathname", "search", "hash", "host", "hostname", "origin", "port", "protocol", "toString"}
# Ways to a function by another name, or to another window.
_NEVER_READ = {"constructor", "prototype", "__proto__", "defaultView", "contentWindow", "eval"}
# Lists of the page with a `replace` that changes them, unlike a text's.
_REPLACES_ITSELF = {"classList", "relList", "part", "sandbox", "sheet", "styleSheets", "adoptedStyleSheets"}


def reads_only(source):
    """Whether a browser_evaluate function only reads the page: its words, positions, styles, address, storage and
    timings, and computing with them. It is the test pass checking what is there, no part of what the test does, so a
    recording leaves it out and a replay never runs it. "reads", or "scrolls" for one that also scrolls (it may have
    loaded what the test acts on next, _Stretch); None for anything else, or anything this can't tell: every function
    it calls and every name it uses must be one known to change nothing, and it assigns only to its own variables, and
    to a stopwatch it leaves on the page (`window.__mark = performance.now()`)."""
    try:
        toks = tokens(source or "")
        own = _own_names(toks)
    except _Bad:
        return None
    open_ = 0
    for k, v in toks:
        open_ += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(v, 0) if k == "p" else 0
        if open_ < 0:
            return None
    if open_ or not any(t == ("p", "=>") or t == ("id", "function") for t in toks):
        return None
    ids = {v for k, v in toks if k == "id"}
    calls, scrolls, marks = set(), False, False
    none = (None, None)
    for i, (kind, v) in enumerate(toks):
        prev, nxt = toks[i - 1] if i else none, toks[i + 1] if i + 1 < len(toks) else none
        if kind == "id":
            called = nxt == ("p", "(") or nxt == ("p", "?.") and toks[i + 2:i + 3] == [("p", "(")]
            member = prev in (("p", "."), ("p", "?."))
            if v in _NEVER_READ:
                return None
            if not member and nxt == ("p", ":") and prev in (("p", "{"), ("p", ",")):
                continue  # a key of an object it makes
            if v == "location" and not (nxt in (("p", "."), ("p", "?.")) and toks[i + 2:i + 3]
                                        and toks[i + 2][1] in _READ_LOCATION):
                return None
            if v in _SCROLLS and called:
                scrolls = True
                continue
            if member:
                if toks[i - 2:i - 1] == [("id", "window")] and v not in _READ_WINDOW:
                    if not v.startswith("_"):
                        return None
                    marks = True
                if called and v not in _READ_CALLS:
                    return None
            elif v not in own:
                if v not in _READ_WORDS:
                    return None
                if v == "window" and nxt not in (("p", "."), ("p", "?.")):
                    return None
                if v == "new" and not (nxt[0] == "id" and nxt[1] in _READ_NEW and nxt[1] not in own):
                    return None
                if v == "for" and not (nxt == ("p", "(") and toks[i + 2:i + 3] and toks[i + 2][1] in ("const", "let", "var")):
                    return None  # `for (el.value of ...)` assigns
                if called and v not in _READ_CALLS and v not in _NOT_CALLS and prev != ("id", "new"):
                    return None
            if called:
                calls.add(v)
        elif kind == "p":
            if v == "(" and prev in (("p", ")"), ("p", "]"), ("p", "}")) or v == "(" and prev[0] in ("str", "re", "num"):
                return None  # it calls what an expression gives (`el['click']()`), which isn't known by its name
            if v == "(" and prev == ("p", "?.") and (i < 2 or toks[i - 2][0] != "id"):
                return None
            if v == "=" and not _assigns_own(toks, i, own) and not _stopwatch(toks, i):
                return None
            if v in ("+", "-") and nxt == ("p", v) and not (
                    prev[0] == "id" and prev[1] in own and (i < 2 or toks[i - 2] not in (("p", "."), ("p", "?.")))
                    and (toks[i + 2:i + 3] or [("p", ")")])[0] in (("p", ")"), ("p", ";"), ("p", ","), ("p", "]"), ("p", "}"))):
                return None  # `el.value++`, and what can't be told from it
    if "replace" in calls and ids & _REPLACES_ITSELF:
        return None
    if calls & _READ_IN_PLACE and marks:
        return None
    return "scrolls" if scrolls else "reads"


def _own_names(toks):
    """The names a page script gives its own values: the parameters of its functions, and its const, let and var. Raises
    _Bad where a name is given in a way this doesn't follow (a default value)."""
    own = set()

    def pattern(i):
        """Takes the names a pattern gives (`{a, b: c}`, `[k, v]`, a parameter list) from its bracket at `i`; returns
        where it closes."""
        depth = 0
        for j in range(i, len(toks)):
            k, v = toks[j]
            if k == "p" and v in "([{":
                depth += 1
            elif k == "p" and v in ")]}":
                depth -= 1
                if not depth:
                    return j
            elif k == "id":
                if toks[j + 1:j + 2] != [("p", ":")]:
                    own.add(v)
            elif (k, v) not in (("p", ","), ("p", ":"), ("p", "...")):
                raise _Bad("a pattern with more than names")
        raise _Bad("an open bracket")

    for i, tok in enumerate(toks):
        if tok == ("p", "=>"):
            if i and toks[i - 1][0] == "id":
                own.add(toks[i - 1][1])
            elif i and toks[i - 1] == ("p", ")"):
                depth, j = 0, i - 1
                while j >= 0:
                    depth += {")": 1, "(": -1}.get(toks[j][1], 0) if toks[j][0] == "p" else 0
                    if not depth:
                        break
                    j -= 1
                if j < 0:
                    raise _Bad("an open bracket")
                pattern(j)
            else:
                raise _Bad("an arrow with no parameters")
        elif tok[0] == "id" and tok[1] in ("const", "let", "var") and (not i or toks[i - 1] not in (("p", "."), ("p", "?."))):
            j = i + 1
            while True:
                if toks[j:j + 1] and toks[j][0] == "id":
                    own.add(toks[j][1])
                elif toks[j:j + 1] and toks[j] in (("p", "{"), ("p", "[")):
                    j = pattern(j)
                else:
                    raise _Bad("a declaration of no name")
                # The next one it declares, past this one's value: `const a = f(1, 2), b = 3`.
                depth, j = 0, j + 1
                while j < len(toks) and not (not depth and toks[j] in (("p", ","), ("p", ";"))) and depth >= 0:
                    depth += {"(": 1, "[": 1, "{": 1, ")": -1, "]": -1, "}": -1}.get(toks[j][1], 0) if toks[j][0] == "p" else 0
                    j += 1
                if j >= len(toks) or depth < 0 or toks[j] != ("p", ","):
                    break
                j += 1
        elif tok == ("id", "function"):
            j = i + 1
            if toks[j:j + 1] and toks[j][0] == "id":
                own.add(toks[j][1])
                j += 1
            if toks[j:j + 1] != [("p", "(")]:
                raise _Bad("a function with no parameters")
            pattern(j)
        elif tok == ("id", "catch") and toks[i + 1:i + 2] == [("p", "(")]:
            pattern(i + 1)
    if own & {"window", "document", "location"}:
        raise _Bad("a name of the page's own given to something else")
    return own


def _stopwatch(toks, i):
    """Whether the `=` at `i` starts a stopwatch of the tester's own: `window.__mark = performance.now()`, a time under a
    name no app reads."""
    before, after = toks[max(0, i - 3):i], toks[i + 1:i + 7]
    return len(before) == 3 and before[:2] == [("id", "window"), ("p", ".")] and before[2][0] == "id" \
        and before[2][1].startswith("__") and after[:5] == [("id", "performance"), ("p", "."), ("id", "now"), ("p", "("),
                                                            ("p", ")")] \
        and (after[5:] or [("p", ";")])[0] in (("p", ";"), ("p", "}"), ("p", ","), ("p", ")"))


def _assigns_own(toks, i, own):
    """Whether the `=` at `i` gives a value to a variable of the script's own (`const x =`, `x =`, `x +=`, `const {a} =`),
    never to a part of something (`el.value =`)."""
    j = i - 1
    if j >= 0 and toks[j][0] == "p" and toks[j][1] in ("+", "-", "*", "/", "%", "&&", "||", "??"):
        j -= 1
    if j < 0:
        return False
    if toks[j][0] == "id":
        before = toks[j - 1] if j else (None, None)
        return toks[j][1] in own and before not in (("p", "."), ("p", "?."))
    if j != i - 1 or toks[j] not in (("p", "}"), ("p", "]")):
        return False
    depth = 0
    while j >= 0:
        depth += {"}": 1, "]": 1, ")": 1, "{": -1, "[": -1, "(": -1}.get(toks[j][1], 0) if toks[j][0] == "p" else 0
        if not depth:
            return j > 0 and toks[j - 1] in (("id", "const"), ("id", "let"), ("id", "var"))
        j -= 1
    return False


# ----------------------------------------------------------------------------------------------- looking at a place

# What a page script that only scrolls may name (`el => el.scrollIntoView()`, `() => window.scrollTo(0, 800)`).
_SCROLLS = {"scrollIntoView", "scrollTo", "scrollBy"}
_SCROLL_NAMES = _SCROLLS | {"window", "document", "body", "documentElement", "scrollingElement", "scrollHeight",
                            "querySelector", "getElementById", "behavior", "block", "inline", "top", "left", "true",
                            "false"}


def looked_at(code):
    """What a screenshot of one element, or a page script that only scrolls, looked at, from the code the MCP printed:
    {"scroll": bool, "target": the element or None}. None for any other code (a script that does more, a screenshot of
    the whole page)."""
    try:
        r = _Reader(tokens(re.sub(r"^```[a-z]*\n|\n?```\s*$", "", (code or "").strip())))
        r.take("id", "await")
        r.take("id", "page")
        r.take("p", ".")
        method, target = _chain(r, r.take("id"))
        if method == "screenshot":
            return {"scroll": False, "target": target} if target else None
        if method != "evaluate":
            return None
        r.take("p", "(")
        toks = tokens(r.take("str"))
    except _Bad:
        return None
    params = _arrow_params(toks)
    given = {toks[i][1] for i in params or ()}
    if params is None or toks.count(("p", "=>")) != 1 or ("p", "=") in toks or not any(
            kind == "id" and v in _SCROLLS for kind, v in toks) or not all(
            v in _SCROLL_NAMES or v in given for kind, v in toks if kind == "id"):
        return None
    if target:
        return {"scroll": True, "target": target}
    for i in range(len(toks) - 5):
        find, op, arg, close, dot, call = toks[i:i + 6]
        if arg[0] == "str" and (op, close, dot, call) == (("p", "("), ("p", ")"), ("p", "."), ("id", "scrollIntoView")):
            css = arg[1] if find == ("id", "querySelector") else '[id=%s]' % json.dumps(arg[1])
            try:
                return {"scroll": True, "target": [{"by": "css", "selector": _css(css)}, {"by": "first"}]}
            except _Bad:
                break
    return {"scroll": True, "target": None}


def scroll_action(source, target=None):
    """The action a replay repeats for a page script that scrolls (reads_only "scrolls"), as Flow's own scroll and never
    the script: {"do": "scroll"} with `target` (an element brought into view), `y` (and `x`), or `to` "end". `target` is
    the element the call was given. None when it scrolls in a way this doesn't follow, or more than once."""
    try:
        toks = tokens(source or "")
    except _Bad:
        return None
    at = [i for i, t in enumerate(toks) if t[0] == "id" and t[1] in _SCROLLS and toks[i + 1:i + 2] == [("p", "(")]]
    if len(at) != 1:
        return None
    i, name = at[0], toks[at[0]][1]
    dot = toks[i - 1:i] in ([("p", ".")], [("p", "?.")])
    if name == "scrollIntoView":
        if target and dot and i == 4 and toks[0] == toks[2] and toks[1] == ("p", "=>"):
            return {"do": "scroll", "target": target}  # el => el.scrollIntoView()
        if dot and i >= 5 and toks[i - 5][1] in ("querySelector", "getElementById") and toks[i - 4] == ("p", "(") \
                and toks[i - 3][0] == "str" and toks[i - 2] == ("p", ")") and toks[i - 7:i - 5] == [("id", "document"), ("p", ".")]:
            css = toks[i - 3][1] if toks[i - 5][1] == "querySelector" else "[id=%s]" % json.dumps(toks[i - 3][1])
            try:
                return {"do": "scroll", "target": [{"by": "css", "selector": _css(css)}, {"by": "first"}]}
            except _Bad:
                return None
        return None
    if name != "scrollTo" or target or dot and toks[i - 2:i - 1] != [("id", "window")]:
        return None
    end = [[("id", "document"), ("p", "."), ("id", of), ("p", "."), ("id", "scrollHeight")]
           for of in ("body", "documentElement", "scrollingElement")]
    j, args = i + 2, []

    def one(j):
        """A number, or the page's height ("end"), and what follows it."""
        if toks[j:j + 1] and toks[j][0] == "num":
            return toks[j][1], j + 1
        return ("end", j + 5) if toks[j:j + 5] in end else (None, j)

    if toks[j:j + 1] == [("p", "{")]:
        given, j = {}, j + 1
        while toks[j:j + 1] and toks[j][0] == "id" and toks[j + 1:j + 2] == [("p", ":")]:
            key, (value, k) = toks[j][1], one(j + 2)
            if key == "behavior" and toks[j + 2:j + 3] and toks[j + 2][0] == "str":
                value, k = None, j + 3
            elif value is None or key not in ("top", "left"):
                return None
            given[key], j = value, k + (toks[k:k + 1] == [("p", ",")])
        if toks[j:j + 2] != [("p", "}"), ("p", ")")] or "top" not in given:
            return None
        args = [given.get("left", 0.0), given["top"]]
    else:
        x, j = one(j)
        y, k = one(j + 1) if toks[j:j + 1] == [("p", ",")] else (None, j)
        if x is None or y is None or toks[k:k + 1] != [("p", ")")]:
            return None
        args = [x, y]
    if args[0] == "end":
        return None
    if args[1] == "end":
        return {"do": "scroll", "to": "end"} if not args[0] else None
    return dict({"do": "scroll", "y": int(args[1])}, **({"x": int(args[0])} if args[0] else {}))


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
# Those that look at the page itself: kept as a look, so a test that only looked is known to have used the browser, on
# which page, and at what.
LOOKS = {"browser_snapshot", "browser_take_screenshot", "browser_find"}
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


def redact(text, values):
    """`text` with each of the passwords in `values` hidden, and any other credential in it."""
    for value in sorted((v for v in values if v), key=len, reverse=True):
        text = text.replace(value, "<password>")
    return flowscenarios.hide_secrets(text)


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
    `path`, one JSON object a line, each with the pass's `token` and `at`, when the call was made:
    - {"k": "start"}: a run of the pass began (a continued pass appends to the same file).
    - {"k": "browser", "tool", "error", "url", "actions" | "why"+"detail", "tab"?, "videos"?, "chapter"?, "look"?,
      "scroll"?}: one Playwright MCP call and its result, its code already parsed (never kept as code to run). A call
      that only looked at the page has neither actions nor why; `look`: the one element it looked at; `scroll`: a page
      script that only scrolls.
    - {"k": "flow", "tool": "scenario_started" | "scenario_result" | "step_started", "id", "name"?}: Flow's reporting.
    - {"k": "copy", "videos": {recorded file's name: scenario id}}: a command that copied a video as `<ID>.webm`.
    `task_dir` is the task folder (a file uploaded from it is kept relative to it); `secrets` ({name: value}) are
    values that never go in the file. Never raises: what it can't read is left out.

    Text goes into the file only when it is known to go into no field for a password or a one-time code. `fields` are the
    page's fields, from the browser's own snapshots (page_fields), and `focus` whether what is typed by key now goes
    into a secret one; each is None when it isn't known. Any other text is kept as {"do", "target"?, "password": true,
    "typed": <its key in `typed`>}: `typed` holds it in memory only, for build to tell the test's own accounts by.

    It also keeps the pass's passwords out of the test log (`mask`, which pump_stream applies to every line it shows
    before the line is written): the `secrets`, the `hidden` ones given (the earlier report's logins), and each one it
    sees typed into a password field or sent as a password in a command, from then on."""

    def __init__(self, path, token, task_dir=None, secrets=None, fresh=True, hidden=()):
        self.path, self.token, self.task_dir = str(path), token, str(task_dir) if task_dir else None
        self.secrets = {k: v for k, v in (secrets or {}).items() if v}
        self.hidden = {v for v in list(self.secrets.values()) + list(hidden or ()) if isinstance(v, str) and len(v) >= 3}
        self.calls = {}
        self.focus = self.fields = None
        self.typed, self.run = {}, uuid.uuid4().hex[:8]
        self.typing = False  # the last thing done was typing by key: a space now is text, not a press of a button
        self.keyed = False  # the event being shown types a character the test log hides
        self.last = None
        try:
            with open(self.path, "w" if fresh else "a") as f:
                f.write(json.dumps({"pass": token, "k": "start"}) + "\n")
        except OSError:
            pass

    def _write(self, rec):
        self.last = rec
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
            if self.keyed:
                text = KEY_SHOWN.sub(lambda m: m.group(1) + MASK, text)
        except Exception:  # noqa: BLE001 - a line is shown as it is rather than not at all
            pass
        return text

    def _learn(self, name, inp):
        """The passwords a tool call types into a password field (browser_type, browser_fill_form) or sends as one (a
        command's `"password": "..."`), hidden from then on. Returns whether it presses a key the log should hide."""
        found = []
        # A call sent before the one ahead of it was answered: what that one does to the focus isn't known yet.
        unsure = self._may_be_secret(self.focus) or any(BROWSER_TOOL.match(c[0]) for c in self.calls.values())
        if name.endswith("__browser_type") and self._may_be_secret(self._into([], inp)) or name.endswith(
                "__browser_press_sequentially") and unsure:
            found.append(inp.get("text"))
        if name.endswith("__browser_fill_form"):
            found += [f.get("value") for f in inp.get("fields") or [] if isinstance(f, dict)
                      and self._may_be_secret(self._into([], f))]
        for s in _strings_in(inp):
            found += PASSWORD_PAIR.findall(s)
        self.hidden |= {v for v in found if isinstance(v, str) and len(v) >= 3}
        return name.endswith("__browser_press_key") and unsure

    def _event(self, ev):
        if not isinstance(ev, dict) or ev.get("type") not in ("assistant", "user"):
            return
        self.keyed = False
        for c in (ev.get("message") or {}).get("content") or []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "tool_use":
                name = str(c.get("name") or "")
                inp = c.get("input") if isinstance(c.get("input"), dict) else {}
                keyed = self._learn(name, inp)
                self.keyed = self.keyed or keyed
                if name == "Bash" or BROWSER_TOOL.match(name) or FLOW_TOOL.match(name):
                    self.calls[str(c.get("id"))] = (name, inp, time.time(), keyed)
            elif c.get("type") == "tool_result":
                call = self.calls.pop(str(c.get("tool_use_id")), None)
                if call:
                    self.keyed = self.keyed or call[3]
                    text, err = result_text(c.get("content"))
                    err = bool(c.get("is_error")) or err
                    if call[0] == "Bash":
                        if not err:  # a copy that was refused or failed copied nothing
                            self._copy(str(call[1].get("command") or ""))
                    else:
                        self._result(call[0], call[1], text, err, call[2])
                        self._seen(call[0], call[1], text)

    def _copy(self, command):
        # Each word of the command once, up to its last `.webm`: a command is as long as the tester made it.
        files = [w[:w.rfind(".webm") + 5] for w in NAME_END.split(command) if w.rfind(".webm") > 0]
        dest = [f for f in files if COPIED_AS.search(f)]
        if len(dest) == 1:
            sid = COPIED_AS.search(dest[0]).group(1)
            srcs = {os.path.basename(f): sid for f in files if f != dest[0]}
            if srcs:
                self._write({"k": "copy", "videos": srcs})

    def _result(self, name, inp, text, err, at):
        flow = FLOW_TOOL.match(name)
        if flow:
            sid = str(inp.get("id") or "").strip().upper()
            if not err and SCENARIO_ID.match(sid):
                rec = {"k": "flow", "tool": flow.group(1), "id": sid, "at": at}
                if isinstance(inp.get("name"), str):
                    rec["name"] = " ".join(inp["name"].split())[:200]
                self._write(rec)
            return
        tool = BROWSER_TOOL.match(name).group(2)
        part = sections(text)
        err = err or "Error" in part
        rec = {"k": "browser", "tool": tool, "error": err, "at": at}
        url = re.search(r"^- Page URL: (\S+)", part.get("Page", ""), re.M)
        if url:
            rec["url"] = self._address(url.group(1))
        if err:
            self._moved()
            rec["restarted"] = bool(RESTARTED.match(text.strip()))
            self._write(rec)
            return
        code = part.get("Ran Playwright code")
        look = looked_at(code) if tool in ("browser_take_screenshot", "browser_evaluate") else None
        if look:
            if look["target"] and not any(v in s for s in _strings_in(look["target"]) for v in self.hidden):
                rec["look"] = look["target"]
            if look["scroll"]:
                rec["scroll"] = True
        if tool in OBSERVE:
            if tool in LOOKS:
                self._write(rec)
            return
        if tool == "browser_video_chapter":
            rec["chapter"] = str(inp.get("title") or "")[:200]
        elif tool == "browser_stop_video":
            rec["videos"] = [os.path.basename(m) for m in re.findall(r"\]\(([^)]+\.webm)\)", part.get("Result", ""))]
        elif tool == "browser_evaluate" and timing_probe(str(inp.get("function") or "")):
            return
        elif tool == "browser_evaluate" and code is not None:
            does = reads_only(str(inp.get("function") or ""))
            if does == "reads":  # a check of what is on the page, like a snapshot: no step, and it moved nothing
                self._write(rec)
                return
            if does == "scrolls":
                rec["scroll"] = True
                act = scroll_action(str(inp.get("function") or ""), rec.get("look"))
                # One bringing an element into view that names a password is never kept (`look` left it out).
                if act and not any(v in x for x in _strings_in(act) for v in self.hidden):
                    self._write(dict(rec, actions=[act]))
                    return
        elif tool == "browser_tabs" and inp.get("action") == "list":
            return
        if tool not in ("browser_start_video", "browser_stop_video", "browser_video_chapter", "browser_close"):
            if tool == "browser_tabs":
                rec["tab"] = str(inp.get("action") or "")
            # What it did to the focus and the page isn't known, unless its actions or its snapshot say.
            before = self.focus, self.fields, self.typing
            self._moved()
            try:
                if tool == "browser_handle_dialog":
                    raise Unreplayable(WHY_DIALOG)
                if code is None:
                    if tool != "browser_tabs":
                        raise Unreplayable(WHY_OTHER, tool)
                    actions = []
                else:
                    actions = _secret_refs(self._files(parse_code(code)), self.secrets)
                    self.focus, self.fields, self.typing = before
                    # What the tester said each field is: one for the call, or a form's, which it fills in order.
                    form = [f for f in inp.get("fields") or [] if isinstance(f, dict)] if tool == "browser_fill_form" else []
                    actions = [self._follow(a, form[i] if len(form) == len(actions) else {} if form else inp)
                               for i, a in enumerate(actions)]
                    if any(a["do"] == "goto" and self._address(a["url"]) != a["url"] for a in actions):
                        raise Unreplayable(WHY_SECRET)
                rec["actions"] = actions
            except Unreplayable as e:
                rec["why"] = e.why
                rec["detail"] = "a page script that types" if e.why == WHY_SCRIPT and SCRIPT_TYPES.search(
                    e.detail or "") else redact(e.detail or "", self.hidden.union(self.secrets.values()))[:2000]
        now, last = (_hidden_keys(x) for x in (rec, self.last or {}))
        if now and last:  # the next character of the same text
            more = self.typed.pop(now)
            self.typed[last] = None if more is None or self.typed.get(last) is None else self.typed[last] + more
            return
        self._write(rec)

    def _moved(self):
        self.focus = self.fields = None
        self.typing = False

    def _may_be_secret(self, field):
        """Whether text typed into `field` goes, or may go, into one for a password or a one-time code: True or False as
        the page or its name says, None when neither does, which any other secret field on the page may then be."""
        if field is not None:
            return bool(field)
        return self.fields is None or any(f["secret"] is not False for f in self.fields)

    def _into(self, target, said):
        """Whether the field an action fills is a secret one (True, False, or None when nothing says): as the page's
        snapshot has it by its ref, else by what the recording's target and the tester (`said`, the call's input) call
        it. A field called as a secret one on the page is one."""
        ref = str(said.get("target") or said.get("ref") or "")
        field = next((f for f in self.fields or [] if ref and f["ref"] == ref), None)
        if field:
            return field["secret"]
        called = str(said.get("element") or said.get("name") or "")
        words = "%s %s %s" % (_target_words(target), called, ref)
        name = _field_name(target) or JUST_A_FIELD.sub("", called).strip()
        if _secret_name(words) or any(f["secret"] and f["name"].lower() == name.lower() for f in self.fields or []):
            return True
        return False if name else None

    def _hide(self, a, text):
        """The action as it is kept when what it typed may be a secret, `text` (None: not known)."""
        key = "%s-%d" % (self.run, len(self.typed) + 1)
        self.typed[key] = text
        if text and len(text) >= 3:
            self.hidden.add(text)
        return dict({"do": "type" if a["do"] == "press" else a["do"], "password": True, "typed": key},
                    **({"target": a["target"]} if a.get("target") else {}))

    def _follow(self, a, said):
        """One action as it is kept, with the focus and the page's fields brought up to it. Filling a field leaves the
        page's fields as they were seen; anything else that may change them makes them not known."""
        do, target, key = a["do"], a.get("target"), a.get("key") or ""
        if do in ("fill", "type") and target:
            self.focus, self.typing = self._into(target, said), False
            return a if "secret" in a or not self._may_be_secret(self.focus) else self._hide(a, a["text"])
        text = do == "type" or do == "press" and not target and bool(CHARACTER.match(key)) and (
            key != " " or self.typing or bool(self.focus))
        if text:
            self.typing = True
            if "secret" in a or not self._may_be_secret(self.focus):
                return a
            self.focus = self.focus or MAYBE  # the rest of what is typed there is the same secret
            return self._hide(a, a["text"] if do == "type" else key if len(key) == 1 else
                              key[-1].upper() if key[:-1] == "Shift+" and key[-1].isalpha() else None)
        if do == "press" and key in ("Tab", "Shift+Tab"):
            self.focus, self.typing = None, False
        elif do == "press" and EDIT_KEY.match(key):
            self.focus = self._into(target, said) if target else self.focus
        elif do == "click":
            # It may be no field, or another one than its words say; its snapshot, when it has one, says which.
            focus = self._into(target, said) if _field_name(target) else PASSWORDISH.search(_target_words(target)) and True
            self._moved()
            self.focus = focus
        else:
            self._moved()
        return a

    def _seen(self, name, inp, text):
        """What a result's snapshot of the page says: which field has the focus, and what its fields are."""
        tool = BROWSER_TOOL.match(name)
        shot = sections(text).get("Snapshot") if tool else None
        link = SNAPSHOT_FILE.search(shot or "")
        if link:
            path, root = os.path.realpath(link.group(1)), os.path.realpath(self.task_dir or os.devnull)
            try:
                if not path.startswith(root + os.sep) or os.path.getsize(path) > SNAPSHOT_MAX:
                    return
                with open(path, errors="replace") as f:
                    shot = f.read()
            except OSError:
                return
        if not shot:
            return
        focus, fields = page_fields(shot)
        part = tool.group(2) == "browser_snapshot" and (inp.get("target") or inp.get("depth"))
        if not part:
            self.fields = fields
        # A field the test itself called a password stays one, whatever its name on the page.
        if self.focus is not True and (focus is not None or not part):
            self.focus = focus

    def _address(self, url):
        """A page's address as a recording keeps it: without a sign-in in it, and without its query when that holds a
        credential (the login file's password, a password, and on a page that isn't this machine's a token too: a
        test's own app gives out throwaway ones)."""
        url = re.sub(r"^(https?://)[^/?#]*@", r"\1", url)
        page, query = re.match(r"([^?#]*)(.*)", url, re.S).groups()
        said = query + " " + unquote_plus(query)
        found = (URL_PASSWORD if LOCAL.match(url) else flowscenarios.SECRET_PARAM).search(query)
        return page if found or any(v in said for v in self.secrets.values()) else url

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
# A password in an address's query, and the addresses that are this machine's own.
URL_PASSWORD = re.compile(r"(?i)[?&#;](?:password|passwd|secret|client_secret)=[^&#]")
LOCAL = re.compile(r"(?i)^https?://(?:localhost|127\.[\d.]+|0\.0\.0\.0|\[::1\]|[\w.-]+\.localhost)(?=[:/?#]|$)")
# What the test log shows in place of a password.
MASK = "•••"


# A field for a one-time code, or for a password by another name, and the codes that are neither.
SECRET_NAME = re.compile(r"one[ -]?time|two[ -]factor|authenticator|\b(?:otp|totp|2fa|mfa|code|digit|passwd|senha|clave)\b|"
                         r"passwort|kennwort|contrase|mot de passe|wachtwoord|пароль|密码|密碼|パスワード|비밀번호", re.I)
PLAIN_CODE = re.compile(r"\b(?:postal|post|zip|discount|promo|promotion|coupon|voucher|country|area|product|item|"
                        r"currency|language|colou?r)[ _-]code\b", re.I)
# A key that types a character, one that edits the text of the field it is in, and how the test log shows a character.
CHARACTER = re.compile(r"^(?:(?:Shift|Alt)\+){0,2}.$", re.S)
EDIT_KEY = re.compile(r"^(?:Backspace|Delete|Home|End|Arrow(?:Left|Right)|(?:Control|Meta|ControlOrMeta)\+[acvxz])$")
KEY_SHOWN = re.compile(r'''("key": "|// Press )(?:(?:Shift|Alt)\+){0,2}(?:\\u[0-9a-f]{4}|\\.|[^"\\])(?="|\s*$)''', re.M)
MAYBE = "maybe"  # the focus, once text was typed into a field that may be a secret one
# A page script that types: its code may hold what it typed, wherever that went.
SCRIPT_TYPES = re.compile(r"\.(?:type|fill|press|pressSequentially|insertText)\s*\(")
# The page's snapshot in a result (a file, or the text itself): its lines, and the roles that take text.
SNAPSHOT_FILE = re.compile(r"^- \[Snapshot\]\(([^)\n]+\.yml)\)", re.M)
SNAPSHOT_MAX = 4_000_000
SNAPSHOT_LINE = re.compile(r'''^ *- ['"]?([a-z]+)(?: "((?:[^"\\]|\\.)*)")?((?: \[[^\]\n]*\])*)(.*)$''')
FIELD_ROLES = ("textbox", "searchbox", "combobox", "spinbutton")


# How a snapshot marks a field the page itself says is secret, and one that is not and has no name (lib/flowfields.js).
SECRET_MARK = re.compile(r"\[(?:type=password|autocomplete=[a-z-]+)\]")
# What a tester may call any field: no word on which one it is.
JUST_A_FIELD = re.compile(r"\b(?:the|an?|text|box|textbox|input|field|element|form|first|second|third|last)\b", re.I)
FIELD_REF = re.compile(r"\[ref=(\w+)\]")


def _hidden_keys(rec):
    """The key of what a record's one action typed by key and hid, or None."""
    acts = rec.get("actions") or []
    return acts[0].get("typed") if len(acts) == 1 and not acts[0].get("target") else None


def _secret_name(words):
    """Whether a field called `words` is one for a password or a one-time code."""
    return bool(PASSWORDISH.search(words) or SECRET_NAME.search(PLAIN_CODE.sub("", words)))


def _field_name(target):
    """What the field a target is, is called; None when the target may be no field, or doesn't say."""
    seg = next((s for s in reversed(target or []) if s.get("by") not in ("first", "last", "nth", "filter")), {})
    named = seg.get("by") in ("label", "placeholder") or seg.get("by") == "role" and seg.get("role") in FIELD_ROLES
    return _target_words([seg]).strip() or None if named else None


def page_fields(snapshot):
    """(whether the field that has the focus is a secret one: True, False, or None when nothing says; the page's fields)
    in the browser's snapshot of a page. A field is {ref, name, secret}: for a password or a one-time code (True) as the
    page says (SECRET_MARK) or its name does. One with no name that nothing is said of may be one (None), and so may what
    a frame holds that the snapshot doesn't look into. The fields are None for a text that is no snapshot."""
    focus, fields = None, None
    for line in snapshot.splitlines():
        m = SNAPSHOT_LINE.match(line)
        if not m:
            continue
        fields = fields or []
        role, name, marks, rest = m.groups()
        name, ref = (name or "").strip(), FIELD_REF.search(marks)
        if role in FIELD_ROLES:
            secret = True if SECRET_MARK.search(marks) or _secret_name(name) else False if name or "[type=" in marks else None
            fields.append({"ref": ref and ref.group(1), "name": name, "secret": secret})
            if "[active]" in marks:
                focus = secret
        elif role == "iframe" and not rest.lstrip("'\"").startswith(":"):
            fields.append({"ref": None, "name": "", "secret": None})
    return focus, fields


def _target_words(target):
    words = []
    for seg in target or []:
        for k in ("name", "text", "selector", "id", "has_text"):
            v = seg.get(k)
            words.append(v if isinstance(v, str) else v.get("regex") if isinstance(v, dict) else "")
    return " ".join(words)


def _password_fill(a):
    """Whether an action types a password: into a field called one, or that is or may be one as Capture saw it
    (`password`; its characters were never kept)."""
    return a.get("do") in ("fill", "type") and ("secret" in a or a.get("password") is True or bool(
        PASSWORDISH.search(_target_words(a.get("target")))))


def _own_passwords(actions, passwords):
    """Whether every password the actions type is the login file's (a reference) or one of `passwords`, the test's own
    accounts'."""
    return all("secret" in a or a.get("text") in passwords for a in actions if _password_fill(a))


def _plain(actions):
    """The actions as a recording holds them, without Capture's own marks."""
    return [{k: v for k, v in a.items() if k not in ("password", "typed")} for a in actions]


def _with_accounts(records, typed, report, secrets):
    """The records with what the capture hid put back where it is no secret after all, or is one a replay may type: the
    login file's password as its reference, and the test's own accounts' (the report's `logins`) and the values the report
    lists as they were typed. `typed` ({key: text}) is what the pass that captured them holds in memory; what only an
    earlier process saw stays hidden."""
    logins = [e for e in report.get("logins") or [] if isinstance(e, dict)]
    passwords = {e.get("password") for e in logins}
    plain = {e.get("user") for e in logins} | {v.get("value") for v in report.get("values") or [] if isinstance(v, dict)
                                               and not _secret_name(str(v.get("label") or ""))}

    def back(a):
        text = (typed or {}).get(a.get("typed"))
        if not text:
            return a
        rest = {k: v for k, v in a.items() if k != "typed"}
        name = next((n for n, v in (secrets or {}).items() if v == text), None)
        if name:
            return dict(rest, secret=name)
        if text in passwords:
            return dict(rest, text=text)
        return dict({k: v for k, v in rest.items() if k != "password"}, text=text) if text in plain else a
    return [dict(r, actions=[back(a) for a in r["actions"]]) if r.get("actions") else r for r in records]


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


def signin_at(actions):
    """Where the first sign-in in a test's actions (its lead-in's, then its steps') starts: the position of the first
    field it fills after the last page it opened before typing a password, so of its sign-in form. None when it types no
    password, or into no field of its own."""
    p = next((i for i, a in enumerate(actions) if _password_fill(a)), None)
    if p is None:
        return None
    page = max([i for i in range(p) if actions[i].get("do") == "goto"] or [-1])
    return next((i for i in range(page + 1, p + 1) if actions[i].get("do") in ("fill", "type")
                 and actions[i].get("target")), None)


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


class _Stretch:
    """The captured calls records[lo:hi] as one stretch: `items`, its actions as (record's position, when, action), and
    `bad`, the first thing in it a replay can't repeat ((why, detail), or None). A page script that only scrolled, in a
    way a replay has no action for (scroll_action), is bad only when the test then did something on that page (it may
    have loaded what it acted on); `scrolled` is one nothing followed yet, given to the stretch after it. A lead-in leaves out choosing and closing a tab, since the
    replay has a tab of its own."""

    def __init__(self, records, lo, hi, lead=False, scrolled=None):
        self.items, self.bad, self.scrolled = [], None, scrolled
        for i in range(lo, hi):
            r = records[i]
            if _tab_only(r):
                if not lead:
                    self.bad = self.bad or (WHY_TABS, "")
            elif r.get("why"):
                why = (r["why"], r.get("detail", ""))
                if r.get("scroll"):
                    self.scrolled = self.scrolled or why
                else:
                    self.bad = self.bad or why
            else:
                acts = [a for a in r.get("actions") or [] if isinstance(a, dict)]
                for do in (a.get("do") for a in acts):
                    if do == "goto":
                        self.scrolled = None
                    elif do not in LOOKING:
                        self.bad = self.bad or self.scrolled
                self.items += [(i, r.get("at"), a) for a in acts]

    @property
    def actions(self):
        return [a for _, _, a in self.items]


def _tab_only(r):
    return r.get("tab") in ("select", "close")


def segment(records):
    """Cuts a pass's captured records into recordings, one per scenario id: [{"id", "video" (whether a video bounds it),
    "looked" (only a page snapshot says it used the browser: False), "start", "lead", "steps": [(mark name or None,
    [actions])], "times", "place", "bad": (why, detail) | None}], in the order recorded.

    A test with a video is what the video recorded (its last one wins), matched to its scenario by Flow's reporting
    first (the scenario started and not yet reported when the video starts, else the first one started while it
    records), then the chapter title, then the `<ID>.webm` copy; when the chapter or the copy names another scenario
    than the one chosen, the video is left out, never guessed. A test with no video is what the browser did between its
    `scenario_started` and its `scenario_result`, when nothing was reported of another test between the two: otherwise
    it isn't clear whose each action was, and it gets no recording."""
    copies = {}
    for r in records:
        if r.get("k") == "copy":
            copies.update(r.get("videos") or {})
    # `recs`: every browser call so far. `floor`: where the last test's ended, so what comes after is the next one's
    # lead-in. `video` and `test`: the video recording now, and the test started and not yet reported.
    # `pages`: the page each of `recs` was made on.
    found, recs, floor, video, test, current, done = {}, [], 0, None, None, None, set()
    last_url, signin, pages = None, None, []

    def alone(stretch):
        """A stretch's actions as a tab of their own can play them: the page the first was done on is opened first. The
        tester's own tab was there already, from the test before."""
        page = pages[stretch.items[0][0]] if stretch.items and stretch.actions[0].get("do") != "goto" else None
        opens = page and re.match(r"^https?://", page)
        return ([{"do": "goto", "url": page}] if opens else []) + stretch.actions

    def ended(lead=(0, 0), body=None):
        """Everything so far is a test's (or gone with its browser): what follows leads in to the next one."""
        nonlocal floor, signin
        body = body or (floor, len(recs))
        signin = _signin(alone(_Stretch(recs, *lead))) or _signin(alone(_Stretch(recs, *body))) or signin
        floor = len(recs)

    def recorded(sid, start, lo, at, hi, marks, by_video):
        lead = _Stretch(recs, lo, at, lead=True)
        body = _Stretch(recs, at, hi, scrolled=lead.scrolled)
        before, own = alone(lead), _signin(lead.actions)
        if not own and _signin(body.actions):
            # It signs in as part of the test. When it did something else first (it signed out), with nothing but pages
            # opened before it, it started as the test before left it: signed in.
            form = signin_at(body.actions) or 0
            own = any(a.get("do") != "goto" for a in lead.actions) or not any(
                a.get("do") not in ("goto",) + LOOKING for a in body.actions[:form])
        got = dict({"id": sid, "video": by_video, "bad": lead.bad or body.bad,
                    "lead": before if own or not signin else signin + before},
                   **_steps(recs[at:hi], body.items, marks, start, by_video))
        found.pop(sid, None)
        found[sid] = got
        return got

    for r in records:
        k, tool = r.get("k"), r.get("tool")
        if k == "start":
            ended()
            video, test, last_url = None, None, None
            continue
        if k == "flow":
            sid = r.get("id")
            if tool == "scenario_started":
                current = sid
                done.discard(sid)
                if video is not None and not video["inside"]:
                    video["inside"] = sid
                if test and test["id"] == sid and len(recs) > test["at"]:
                    ended((test["floor"], test["at"]), (test["at"], len(recs)))  # it starts over: only this run counts
                if not (found.get(sid) or {}).get("video"):
                    found.pop(sid, None)
                test = {"id": sid, "floor": floor, "at": len(recs), "start": last_url, "marks": [], "video": False,
                        "clear": True, "closed": None}
            elif tool == "scenario_result":
                done.add(sid)
                if current == sid:
                    current = None
                if test and test["id"] == sid:
                    if test["clear"] and not test["video"]:
                        _own_test(recs, test, recorded)
                        if any(x.get("actions") or x.get("why") for x in recs[test["at"]:]):
                            ended((test["floor"], test["at"]), (test["at"], len(recs)))
                    elif test["video"] and video is not None:
                        ended((video["floor"], video["at"]), (video["at"], len(recs)))
                    test = None
                elif test:
                    test["clear"] = False
            elif tool == "step_started":
                if video is not None:
                    video["marks"].append((len(recs), r.get("name")))
                if test and test["id"] == sid:
                    test["marks"].append((len(recs), r.get("name")))
                elif test:
                    test["clear"] = False
            continue
        if k != "browser":
            continue
        if r.get("error"):
            if r.get("restarted"):
                ended()  # a new browser: signed out, not recording
                video, test = None, None
            continue
        if tool == "browser_start_video":
            if video is not None:
                ended((video["floor"], video["at"]), (video["at"], len(recs)))  # it never stopped: no video, no test
            video = {"start": last_url, "floor": floor, "at": len(recs), "at_start": current if current not in done
                     else None, "inside": None, "chapter": None, "marks": []}
            if test:
                test["video"] = True
        elif tool == "browser_video_chapter":
            m = re.match(r"\s*([THXB]\d+)\b", r.get("chapter") or "", re.I)
            if video is not None and m and not video["chapter"]:
                video["chapter"] = m.group(1).upper()
        elif tool == "browser_stop_video":
            if video is not None:
                copied = {copies[v] for v in r.get("videos") or [] if v in copies}
                pick = video["at_start"] or video["inside"] or video["chapter"] or (
                    sorted(copied)[0] if len(copied) == 1 else None)
                others = ({video["chapter"]} | copied) - {None, pick}
                if pick and not others:
                    recorded(pick, video["start"], video["floor"], video["at"], len(recs), video["marks"], True)
                if test:
                    test["video"] = True
                ended((video["floor"], video["at"]), (video["at"], len(recs)))
            else:
                ended()
            video = None
        elif tool == "browser_close":
            if video is None:
                ended()
                if test and len(recs) == test["at"]:
                    test["floor"] = floor
                elif test and test["closed"] is None:
                    test["closed"] = len(recs)
        else:
            recs.append(r)
            pages.append(last_url)
        if r.get("url"):
            last_url = r["url"]
    return list(found.values())


def _own_test(recs, test, recorded):
    """Records a test no video bounds, by its own start and result. Choosing its tab first and closing it last are no
    part of it, and it starts on the page it was on at its first action."""
    lo, hi, start = test["at"], len(recs), test["start"]
    while lo < hi and _tab_only(recs[lo]):
        start = recs[lo].get("url") or start
        lo += 1
    while hi > lo and _tab_only(recs[hi - 1]):
        hi -= 1
    if lo == hi:
        return
    for r in recs[lo:hi]:
        if r.get("actions") or r.get("why"):
            break
        start = r.get("url") or start
    got = recorded(test["id"], start, test["floor"], lo, hi, test["marks"], False)
    if test["closed"] is not None and lo < test["closed"] < hi:
        got["bad"] = got["bad"] or (WHY_OTHER, "browser_close")


def _steps(recs, items, marks, start, by_video):
    """What a test did as a replay plays it: {"start", "steps", "times", "place", "looked"}. A test with no video that
    opens a page first starts there; when its step has a name, opening it is that step. A test that only looked (it did
    nothing but open its page and wait for what is there) has no steps: a replay opens the page, at the one place it
    looked at (`place`, an element it scrolled to, took a picture of or waited for) when there is one."""
    opens = not by_video and bool(items) and items[0][2].get("do") == "goto"
    rest = items[1:] if opens else items
    page, place = items[0][2]["url"] if opens else start, None
    if page and all(a.get("do") in LOOKING for _, _, a in rest):
        # What it took a picture of says best what it was looking at, then what it scrolled to, then what it waited for.
        places = [r["look"] for r in recs if r.get("look") and not r.get("scroll")] or [
            r["look"] for r in recs if r.get("look")] or [a["target"] for _, _, a in rest if a.get("state") == "visible"]
        place = places[0] if places and all(p == places[0] for p in places) else None
        start, items = page, []
    elif opens and marks and marks[0][0] <= items[0][0]:
        start = None
    elif opens:
        start, items = page, rest
    groups = _grouped(items, marks)
    times = [acts[0][1] for _, acts in groups]
    return {"start": start, "place": place, "steps": [(name, [a for _, _, a in acts]) for name, acts in groups],
            "times": times if times and all(times) else None,
            "looked": by_video or any(r.get("actions") or r.get("why") or r.get("tool") == "browser_take_screenshot"
                                      for r in recs)}


def _grouped(items, marks):
    """[(name, items)]: the actions after each step mark, in order; actions before the first mark join the first
    step; with no marks, one unnamed step."""
    if not marks:
        return [(None, items)] if items else []
    out = []
    for n, (at, name) in enumerate(marks):
        end = marks[n + 1][0] if n + 1 < len(marks) else None
        out.append((name, [x for x in items if (n == 0 or x[0] >= at) and (end is None or x[0] < end)]))
    return [(name, acts) for name, acts in out if acts]


def build(records, report, secrets=None, recorded=None, slot=None, typed=None):
    """{scenario id: recording} for the scenarios of `report` (a test report's JSON block) that used the browser in
    this pass, as app/docs/shapes-replay.md gives it. `secrets` ({name: value}): the stack's login password,
    never kept (a fill of it becomes a reference, a setup request names it `{{login_password}}`). `slot`: where the
    app ran ({url, api}), kept as `app` and `api` so a replay moves the addresses to where it runs then. `typed`: the
    Capture's, what it typed into secret fields (_with_accounts)."""
    where = {k: re.match(r"^https?://[^/?#\s]+", (slot or {}).get(src) or "") for k, src in (("app", "url"),
                                                                                         ("api", "api"))}
    where = {k: m.group(0) for k, m in where.items() if m}
    scenarios = {str(s.get("id")): s for s in report.get("scenarios") or [] if isinstance(s, dict) and s.get("id")}
    passwords = {e.get("password") for e in report.get("logins") or [] if isinstance(e, dict) and e.get("password")}
    fresh_values = [{"label": v["label"], "value": v["value"]} for v in report.get("values") or []
                    if isinstance(v, dict) and v.get("fresh") is True and isinstance(v.get("label"), str)
                    and isinstance(v.get("value"), str) and v["value"].strip()]
    out = {}
    for rec in segment(_with_accounts(records, typed, report, secrets)):
        sc = scenarios.get(rec["id"])
        if sc is None or not (rec["looked"] or sc.get("via") == "ui"):
            continue  # not of the report, or a test of something else during which the tester read the page
        name = " ".join(str(sc.get("name") or rec["id"]).split())
        base = {"replay": VERSION, "id": rec["id"], "name": name, "recorded": recorded or ""}
        steps_named = {str(s.get("name")).strip().lower(): str(s.get("name")).strip()
                       for s in sc.get("steps") or [] if isinstance(s, dict) and isinstance(s.get("name"), str)}
        steps = [{"name": steps_named.get((n or "").strip().lower(), n) if n else name, "actions": acts}
                 for n, acts in rec["steps"]]
        bad = rec["bad"]
        if not bad and not _own_passwords(rec["lead"] + [a for s in steps for a in s["actions"]], passwords):
            bad = (WHY_PASSWORD, "")
        if not bad and not steps and not rec["start"]:
            bad = (WHY_NO_STEPS, "")
        if bad:
            out[rec["id"]] = dict(base, replayable=False, reason=bad[0], **({"detail": bad[1]} if bad[1] else {}))
            continue
        data = dict(base, replayable=True, start=rec["start"], lead_in=_plain(rec["lead"]),
                    steps=[dict(s, actions=_plain(s["actions"])) for s in steps], **where)
        data.update({k: rec[k] for k in ("times", "place") if rec[k]})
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
                "upload": ({"files"}, {"target"}), "wait": (set(), {"seconds", "target", "state"}),
                "scroll": (set(), {"target", "to", "x", "y"})}
# The actions that do nothing to the page: a test of only these looked at it (_steps).
LOOKING = ("wait", "scroll")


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
    if do == "scroll":
        whole = lambda k: isinstance(a[k], int) and not isinstance(a[k], bool) and 0 <= a[k] <= 10 ** 7  # noqa: E731
        return rest == {"target"} or rest == {"to"} and a["to"] == "end" or "y" in rest and rest <= {"x", "y"} and all(
            whole(k) for k in rest)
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
        return data.get("reason") in WHYS + WHYS_NONE and all(k not in data for k in ("lead_in", "steps", "setup")) \
            and isinstance(data.get("detail", ""), str)
    start = data.get("start")
    if start is not None and not (isinstance(start, str) and re.match(r"^https?://", start)):
        return False
    if any(k in data and not (isinstance(data[k], str) and re.match(r"^https?://[^/?#\s]+$", data[k]))
           for k in ("app", "api")):
        return False
    if not isinstance(data.get("lead_in"), list) or not all(valid_action(a) for a in data["lead_in"]):
        return False
    # A test that only looked has no steps: a replay opens its page, at the one place it looked at.
    steps = data.get("steps")
    if not isinstance(steps, list) or not (steps or start) or not all(
            isinstance(s, dict) and set(s) == {"name", "actions"} and isinstance(s["name"], str) and s["name"].strip()
            and isinstance(s["actions"], list) and s["actions"] and all(valid_action(a) for a in s["actions"])
            for s in steps):
        return False
    if "place" in data and (steps or not _valid_target(data["place"])):
        return False
    if "times" in data and not (isinstance(data["times"], list) and len(data["times"]) == len(steps) and all(
            isinstance(x, (int, float)) and not isinstance(x, bool) for x in data["times"])):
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
    can't be replayed only in words (`why`): it is read as the code of those words. One from before a test that only
    looked could be replayed (`no_steps`) reads as one that can, where its page is known (_only_looked)."""
    try:
        with open(str(path)) as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    if isinstance(data, dict) and data.get("replayable") is False and "reason" not in data \
            and isinstance(data.get("why"), str):
        data = dict({k: v for k, v in data.items() if k != "why"}, reason=_WORDS_BEFORE.get(data["why"], WHY_OTHER))
    if not validate(data):
        return None
    return _only_looked(str(path), data) or data if data.get("reason") == WHY_NO_STEPS else data


def _only_looked(path, data):
    """A `no_steps` recording as a later Flow keeps it, or None: its page is the file's own `start`, else the one its
    pass captured (CAPTURE beside the folder), read only while that file is still of the pass that wrote it."""
    known = {"start": data["start"], "lead_in": []} if data.get("start") else None
    if not known and os.path.basename(os.path.dirname(path)) == FOLDER:
        capture = os.path.join(os.path.dirname(os.path.dirname(path)), CAPTURE)
        try:
            if os.path.getmtime(capture) <= time.mktime(time.strptime(data["recorded"], "%Y-%m-%dT%H:%M:%S")) + 1:
                known = _captured_page(capture, os.stat(capture).st_mtime_ns, data["id"])
        except (OSError, ValueError, OverflowError):
            pass
    got = dict({k: data[k] for k in ("replay", "id", "name", "recorded")}, replayable=True, steps=[], **known) \
        if known else None
    return got if got and validate(got) else None


@functools.lru_cache(maxsize=256)
def _captured_page(capture, stamp, sid):
    """The page and lead-in of test `sid`, which only looked, in a captured file as it was at `stamp`, or None."""
    with open(capture) as f:
        token = next((rec.get("pass") for rec in map(_json, f) if isinstance(rec, dict)), None)
    # Nothing says here which passwords were the test's own accounts': a lead-in that types one is not taken.
    rec = next((x for x in segment(read_capture(capture, token)) if x["id"] == sid), None)
    if not rec or rec["bad"] or rec["steps"] or not rec["start"] or not _own_passwords(rec["lead"], ()):
        return None
    # An earlier Flow kept what was typed by key wherever it went.
    if any(a["do"] in ("type", "press") and not a.get("target") and (a["do"] == "type" or CHARACTER.match(a["key"]))
           for a in rec["lead"]):
        return None
    return {"start": rec["start"], "lead_in": _plain(rec["lead"])}


def _json(line):
    try:
        return json.loads(line)
    except ValueError:
        return None


def _write_one(folder, sid, data):
    fd, tmp = tempfile.mkstemp(prefix=".replay-", dir=folder)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, os.path.join(folder, sid + ".json"))


def write_none(folder, sid, name, why, recorded):
    """Keeps why test `sid`'s last run left no steps to play (`why`, one of WHYS_NONE), where its recording would be."""
    data = {"replay": VERSION, "id": sid, "name": " ".join(str(name or "").split()) or "This test",
            "recorded": recorded, "replayable": False, "reason": why}
    if validate(data):
        _write_one(str(folder), sid, data)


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
        _write_one(folder, sid, data)
        written.append(sid)
    return written
