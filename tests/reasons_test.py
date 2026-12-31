#!/usr/bin/python3
"""Reason codes (lib/flowreasons.py, lib/flowreasons.json) are one list, used as listed: python3 tests/reasons_test.py

- every reason code the engine names (a `Refusal(` and every code-shaped literal in bin/flow and lib/*.py) is in the
  list, and every code in the list is used: by name in bin/flow, lib or app/src (not counting the app's table of
  words, app/src/shared/reasons.ts, which has every code), or built where the engine builds codes (step_code: running.<family>.<part>; running_code: running.<command>; wait_code: wait.<resource kind>);
- what the terminal prints for each code (terminal(), with invented fields) is plain words: each sentence passes
  flowactivity.is_plain once the wait's time, the CLI's "Press Ctrl+C to cancel." and a `flow ...` command to run (the
  terminal's own way out; the app shows buttons) are set aside, and the whole of
  it holds no pid, path, id, code, number or JSON;
- no code's fields carry a pid or a path.

Pure: reads the sources, runs nothing."""
import ast
import glob
import json
import os
import re
import string
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, "lib"))
import flowactivity  # noqa: E402
import flowreasons as fw  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


CODES = json.load(open(os.path.join(REPO, "lib", "flowreasons.json"), encoding="utf-8"))
CODE_SHAPE = re.compile(r"^(?:running|wait|not_needed|failed|ask|cant_replay)(?:\.[a-z][a-z_]*)+$")
SOURCES = [os.path.join(REPO, "bin", "flow")] + sorted(glob.glob(os.path.join(REPO, "lib", "*.py")))
TREES = {path: ast.parse(open(path, encoding="utf-8").read(), path) for path in SOURCES}
FLOW = TREES[SOURCES[0]]
# The calls whose first argument is a reason code: a Refusal, and flowreasons' own functions.
REFUSAL = {"Refusal"}
REASONS_FUNCTIONS = {"public", "terminal", "is_known", "words"}


def short(path):
    return os.path.relpath(path, REPO)


def takes_code(call):
    """Whether a call's first argument is a reason code: Refusal(...), or flowreasons.<fn>(...) however the module is
    reached (flowreasons, fw, reasons_lib())."""
    func = call.func
    if getattr(func, "id", None) in REFUSAL or getattr(func, "attr", None) in REFUSAL:
        return True
    if not isinstance(func, ast.Attribute) or func.attr not in REASONS_FUNCTIONS:
        return False
    owner = func.value
    return (isinstance(owner, ast.Name) and owner.id in ("flowreasons", "fw")) or (
        isinstance(owner, ast.Call) and getattr(owner.func, "id", None) == "reasons_lib")


def named_codes():
    """{code: [where]} for every code-shaped string literal in the engine, and every literal first argument of a call
    that takes a code (whatever its shape)."""
    out = {}
    for path, tree in TREES.items():
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and CODE_SHAPE.match(node.value):
                out.setdefault(node.value, []).append("%s:%d" % (short(path), node.lineno))
            elif isinstance(node, ast.Call) and node.args and isinstance(node.args[0], ast.Constant) \
                    and isinstance(node.args[0].value, str) and takes_code(node):
                out.setdefault(node.args[0].value, []).append("%s:%d" % (short(path), node.lineno))
    return out


# The app's table of words for each code: a code having words there is not a use of it (every code has some).
APP_WORDS = os.path.join("app", "src", "shared", "reasons.ts")


def app_codes():
    """Every code-shaped quoted literal in the app's own source, but its table of words."""
    out = set()
    for path in glob.glob(os.path.join(REPO, "app", "src", "**", "*.ts*"), recursive=True):
        if short(path) == APP_WORDS:
            continue
        text = open(path, encoding="utf-8").read()
        out |= {m.group(1) for m in re.finditer(r"['\"`]((?:running|wait|not_needed|failed|cant_replay)(?:\.[a-z][a-z_]*)+)['\"`]",
                                                 text)}
    return out


def function(tree, name):
    return next((n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name == name), None)


def built_codes():
    """{code: how} for the codes the engine builds rather than names, read from the code that builds them:
    - step_code(part): running.<family>.<part>, its families from step_code's own table, its parts from every
      `step_code("<part>")` and `@holds_while(<wants>, "<part>")`;
    - running_code(command_name()): running.<command> for every `flow` command (sub.add_parser("<command>"));
    - wait_code(res): wait.<kind> for every resource kind of lib/flowres.py (RES_ORDER)."""
    out = {}
    fn = function(FLOW, "step_code")
    families = set()
    for node in ast.walk(fn) if fn else ():
        if isinstance(node, ast.Dict):
            families |= {v.value for v in node.values if isinstance(v, ast.Constant)}
    parts = set()
    for node in ast.walk(FLOW):
        if isinstance(node, ast.Call) and getattr(node.func, "id", None) in ("step_code", "holds_while"):
            arg = node.args[0 if node.func.id == "step_code" else 1] if len(node.args) > (
                0 if node.func.id == "step_code" else 1) else None
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and not arg.value.startswith("running."):
                parts.add(arg.value)
    for fam in families:
        for part in parts:
            out["running.%s.%s" % (fam, part)] = "step_code: %s's %s" % (fam, part)
    commands = set()
    for node in ast.walk(FLOW):
        if isinstance(node, ast.Call) and getattr(node.func, "attr", None) == "add_parser" and node.args \
                and isinstance(node.args[0], ast.Constant):
            commands.add(node.args[0].value)
    for command in commands:
        out.setdefault(fw.running_code(command), "running_code: flow %s" % command)
    import flowres
    for kind in flowres.RES_ORDER:
        out.setdefault(fw.wait_code(kind + ":x"), "wait_code: %s" % kind)
    return out, families, parts, commands


def usage_test():
    print("== every code the engine names is in the list, and every code in the list is used")
    named = named_codes()
    unknown = {c: w[:3] for c, w in named.items() if c not in CODES}
    check(not unknown, "every code the engine names is in lib/flowreasons.json: %s" % unknown)
    refusals = []
    for path, tree in TREES.items():
        for fn in [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)]:
            for node in ast.walk(fn):
                if isinstance(node, ast.Call) and (getattr(node.func, "id", None) or getattr(node.func, "attr", None)) \
                        == "Refusal" and node.args:
                    refusals.append((short(path), fn.name, node.args[0]))
    refusals = list(dict.fromkeys((p, f, a) for p, f, a in refusals))  # a call in a nested function is seen twice
    literal = [(p, f, a.value) for p, f, a in refusals if isinstance(a, ast.Constant)]
    passed_on = sorted({(p, f) for p, f, a in refusals if not isinstance(a, ast.Constant)})
    check(literal and all(c in CODES for _, _, c in literal), "each Refusal's code is listed (%d of them)" % len(literal))
    # bin/flow's Refusal passes its code to flowreasons.Refusal, which refuses an unknown one as it is made; owner_write
    # hands on the code flow home's owner refused a terminal's write with (a listed one: it checks is_known first);
    # replay_play the cant_replay code a recording carries (flowreplay.validate keeps only WHYS) or replay_browser
    # gives.
    check(passed_on == [("bin/flow", "__init__"), ("bin/flow", "owner_write"), ("bin/flow", "replay_play")],
          "the only Refusals not given a literal hand a code on: bin/flow's own, the owner's refusal of a "
          "terminal's write, and a replay's reason: %s" % passed_on)
    try:
        fw.Refusal("failed.no_such_code")
        check(False, "an unknown code is refused as it is made")
    except ValueError:
        check(True, "an unknown code is refused as it is made")
    built, families, parts, commands = built_codes()
    check(families >= {"review", "run"} and parts >= {"reviews", "test", "writeup", "fixes"}
          and {"doc", "address", "review", "run"} <= commands,
          "the builders are read from the source: families %s, parts %s, %d commands" % (sorted(families),
                                                                                       sorted(parts), len(commands)))
    in_app = app_codes()
    unused = sorted(c for c in CODES if c not in named and c not in in_app and c not in built)
    check(not unused, "every listed code is named in bin/flow, lib or app/src, or built by the engine; unused: %s"
          % unused)


# A wait's time (eta_words) and the CLI's own way out: terminal words, not the reason's.
ETA = re.compile(r" \((?:under a minute|about \d+ min)\)")
CLI_HINT = "Press Ctrl+C to cancel."
SENTENCE = re.compile(r"(?<=[.!?])\s+")
# What a reason never shows: a number, a path, braces (JSON, a placeholder left unfilled), an underscore or a dotted
# name (a code, a file), an engine id.
RAW = re.compile(r"\d|/|[{}\[\]<>]|_|\b[a-z]+\.[a-z]+\b|\bpid\b")
FLOW_CMD = re.compile(r"`flow [a-z][a-z-]*(?: --[a-z][a-z-]*)*`")
FIELD_VALUES = {"scenario": "T2", "step": 3, "of": 5, "command": "pr"}


def samples(code):
    """terminal()'s text for `code` with each plausible set of invented fields."""
    fields = CODES[code].get("fields") or []
    running = sorted(c for c in CODES if c.startswith("running."))
    whats = running + [{"code": "running.review.test"}, None] if "what" in fields else [None]
    etas = [None, 0, 30, 360, 5400] if "eta_s" in fields else [None]
    out = []
    for what in whats:
        for eta in etas:
            f = {k: v for k, v in FIELD_VALUES.items() if k in fields}
            f.update({k: v for k, v in (("what", what), ("eta_s", eta)) if v is not None})
            out.append((f, fw.terminal(code, f)))
    return out


def terminal_test():
    print("== the terminal's words for every code are plain: no pid, path, id, code, number or JSON")
    bad_plain, bad_raw, checked = [], [], 0
    for code in sorted(CODES):
        for fields, text in samples(code):
            checked += 1
            # The terminal's own way out is a command to run: a `flow ...` command in backticks is set aside, as the
            # CLI's Ctrl+C hint is (the app shows buttons for the same choices, from the code).
            rest = FLOW_CMD.sub("it", ETA.sub("", text).replace(CLI_HINT, "")).strip()
            for sentence in [s for s in SENTENCE.split(rest) if s]:
                if not flowactivity.is_plain(sentence[:1].upper() + sentence[1:]):
                    bad_plain.append((code, fields, sentence))
            if RAW.search(FLOW_CMD.sub("it", ETA.sub("", text))) or code in text or "T2" in text:
                bad_raw.append((code, fields, text))
    check(checked > len(CODES) * 2, "%d texts for %d codes" % (checked, len(CODES)))
    check(not bad_plain, "every sentence passes is_plain: %s" % bad_plain[:5])
    check(not bad_raw, "none holds a number, a path, braces, an underscore, a code or an id: %s" % bad_raw[:5])
    check(fw.terminal("failed.no_such_code") == CODES["failed.engine"]["terminal"],
          "an unknown code prints the engine's plain failure, never the code")
    missing = [c for c in CODES if not (CODES[c].get("terminal") or CODES[c].get("words"))]
    check(not missing, "every code has words of its own (else terminal() would print the code): %s" % missing)
    stray = []
    for code, spec in sorted(CODES.items()):
        used = {f for _, f, _, _ in string.Formatter().parse(spec.get("terminal") or "") if f}
        allowed = set(spec.get("fields") or []) | {"eta"} - {"eta_s"}
        if {"n", "of"} <= set(spec.get("fields") or []):
            # A place in the machine's line is said from its two fields, as "eta" is from eta_s (place_words).
            allowed |= {"place"}
        if not used <= allowed:
            stray.append((code, sorted(used - allowed)))
    check(not stray, "a terminal text uses only its code's own fields: %s" % stray)


# Field names that would carry a pid, a path or where something runs.
MACHINE_FIELD = re.compile(r"pid|path|port|host|dir|folder|file|log|url|worktree|slot|lock|session", re.I)


def fields_test():
    print("== no code's fields carry a pid or a path")
    shape = [c for c, spec in CODES.items() if not (CODE_SHAPE.match(c) and isinstance(spec, dict)
                                                    and isinstance(spec.get("fields", []), list))]
    check(not shape, "every code is group.name and lists its fields: %s" % shape)
    machine = {c: [f for f in spec.get("fields") or [] if MACHINE_FIELD.search(str(f))] for c, spec in CODES.items()}
    machine = {c: f for c, f in machine.items() if f}
    check(not machine, "no field is a pid, a path or where something runs: %s" % machine)
    check(fw.public("wait.app", {"what": "running.test", "eta_s": 30}) == {
        "code": "wait.app", "fields": {"what": "running.test", "eta_s": 30}}, "public() is {code, fields}")


for suite in (usage_test, terminal_test, fields_test):
    suite()
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
