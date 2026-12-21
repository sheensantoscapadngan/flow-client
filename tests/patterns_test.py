#!/usr/bin/env python3
"""Two shapes of code that can loop forever on text from outside, kept out of the engine (bin/flow, lib/*.py) by
reading its syntax tree, never its text:

1. A backspace written as a word boundary. In a regular expression `\\b` is a backspace only inside a character
   class; anywhere else it is a word boundary, which matches no character. A pattern that has both (`[^\\b]?\\b`), or a
   word boundary in a function that also handles a real backspace ("\\x08"), is refused unless REVIEWED names it with
   the reason it is right.
   Write instead: the character itself, "\\x08", in a normal (not raw) string, or read the text in one pass
   (lib/flowcast.py plain()).

2. A loop that ends only when a substitution stops matching: `while <cond>: text = re.sub(...)` (or `.replace(...)`)
   and nothing else. If the substitution matches nothing the condition counts on, it never ends.
   Write instead: one `re.sub` with no count (it replaces every match in one pass), one pass over the characters, or
   a `for` over a bounded range.

    python3 tests/patterns_test.py
"""
import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = [ROOT / "bin" / "flow"] + sorted((ROOT / "lib").glob("*.py"))
BACKSPACE = "\x08"
# (file, function, pattern): a word boundary beside a real backspace that was read and is right, and why.
REVIEWED = {}
SUBSTITUTIONS = ("sub", "subn", "replace")
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def boundaries(pattern):
    """(word boundaries outside a character class, backspaces inside one) in a regular expression's text."""
    outside = inside = 0
    in_class, i = False, 0
    while i < len(pattern):
        c = pattern[i]
        if c == "\\" and i + 1 < len(pattern):
            if pattern[i + 1] == "b":
                inside, outside = inside + in_class, outside + (not in_class)
            i += 2
            continue
        if c == "[" and not in_class:
            in_class = True
            # A ] right after [ or [^ is a character of the class.
            i += 2 if pattern[i + 1:i + 2] == "^" else 1
            i += 1 if pattern[i:i + 1] == "]" else 0
            continue
        if c == "]" and in_class:
            in_class = False
        i += 1
    return outside, inside


def scopes(tree):
    """(name, node) for the module's own level and each function: a string belongs to the innermost one."""
    yield "<module>", tree
    for n in ast.walk(tree):
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            yield getattr(n, "name", "<lambda>"), n


def own_nodes(scope):
    """The nodes of a scope that are not inside a function nested in it."""
    todo = list(ast.iter_child_nodes(scope))
    while todo:
        n = todo.pop()
        yield n
        if not isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            todo.extend(ast.iter_child_nodes(n))


def strings(scope):
    for n in own_nodes(scope):
        if isinstance(n, ast.Constant) and isinstance(n.value, str):
            yield n


def backspace_findings(path, tree):
    out = []
    for name, scope in scopes(tree):
        texts = list(strings(scope))
        real = [n for n in texts if BACKSPACE in n.value]
        for n in texts:
            outside, inside = boundaries(n.value)
            if not outside or (str(path.name), name, n.value) in REVIEWED:
                continue
            if inside:
                out.append("%s:%d %s(): %r has \\b inside a character class (a backspace) and outside one (a word "
                           "boundary, which matches no character)" % (path.name, n.lineno, name, n.value[:60]))
            elif real and name != "<module>":
                out.append("%s:%d %s(): %r has a word boundary \\b in a function that handles a real backspace "
                           "(line %d)" % (path.name, n.lineno, name, n.value[:60], real[0].lineno))
    return out


def substitutes(stmt):
    """Whether a statement only assigns the result of a substitution (`x = re.sub(...)`, `x = x.replace(...)`)."""
    value = stmt.value if isinstance(stmt, (ast.Assign, ast.AugAssign, ast.AnnAssign)) else None
    if isinstance(value, ast.Subscript):  # re.subn(...)[0]
        value = value.value
    return isinstance(value, ast.Call) and isinstance(value.func, ast.Attribute) and value.func.attr in SUBSTITUTIONS


def loop_findings(path, tree):
    return ["%s:%d: a `while` whose body only substitutes ends only when the substitution stops matching"
            % (path.name, n.lineno) for n in ast.walk(tree)
            if isinstance(n, ast.While) and n.body and all(substitutes(s) for s in n.body)]


def top_level(tree):
    """{name: [line, ...]} for the functions and classes at a module's top level."""
    out = {}
    for n in tree.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            out.setdefault(n.name, []).append(n.lineno)
    return out


HOW = ("\n  Write a backspace as \"\\x08\" in a normal string, and replace every match with one re.sub (no count), one "
       "pass over the characters, or a bounded for. See this file's first lines.")


def self_test():
    print("== the guard sees the shapes it is for")
    bad = ast.parse('import re\ndef plain(line):\n    while "\\b" in line:\n'
                    '        line = re.sub(r"[^\\b]?\\b", "", line, count=1)\n    return line\n')
    here = Path("example.py")
    check(len(backspace_findings(here, bad)) == 1 and len(loop_findings(here, bad)) == 1,
          "a backspace written as a word boundary, in a loop that waits for it to go")
    mixed = ast.parse('import re\ndef f(s):\n    s = s.replace("\\x08", "")\n    return re.search(r"\\bword\\b", s)\n')
    check(len(backspace_findings(here, mixed)) == 1, "a word boundary beside a real backspace is read by a person first")
    fine = ast.parse('import re\nWORD = re.compile(r"\\b403\\b")\ndef f(s):\n    while s:\n        s = s[1:]\n'
                     '    for _ in range(3):\n        s = s.replace("a", "")\n    return re.sub("[^\\x08]?\\x08", "", s)\n')
    check(not backspace_findings(here, fine) and not loop_findings(here, fine),
          "a word boundary on its own, a loop that moves forward and a bounded one are fine")
    check(top_level(ast.parse("def a():\n    pass\ndef b():\n    def a():\n        pass\ndef a():\n    pass\n")) == {"a": [1, 6], "b": [3]},
          "a name defined twice at the top level is seen, and one inside a function is not counted")
    check(boundaries(r"[\b]x\b") == (1, 1) and boundaries(r"[]\b]") == (0, 1) and boundaries(r"\\b") == (0, 0),
          "\\b is told apart by where it stands, and an escaped backslash before a b is neither")


def main():
    self_test()
    print("== the engine has neither shape")
    found = []
    for path in FILES:
        tree = ast.parse(path.read_text(), filename=str(path))
        found += backspace_findings(path, tree) + loop_findings(path, tree)
    for f in found:
        print("  " + f)
    check(not found, "no backspace written as a word boundary and no loop that waits on a substitution, in %d files%s"
          % (len(FILES), HOW if found else ""))
    # Two functions of one name at a file's top level: the later one silently replaces the earlier for every caller
    # (two changes each adding a helper of the same name merge without a conflict).
    twice = ["%s: %s (lines %s)" % (path.name, name, ", ".join(str(n) for n in lines))
             for path in FILES for name, lines in top_level(ast.parse(path.read_text())).items() if len(lines) > 1]
    for f in twice:
        print("  " + f)
    check(not twice, "no file defines a top-level function or class twice (%d found)" % len(twice))
    used = {(p.name, n) for p in FILES for n, _ in scopes(ast.parse(p.read_text()))}
    stale = [k for k in REVIEWED if (k[0], k[1]) not in used]
    check(not stale, "every reviewed exception still names a function that exists (%s)" % stale)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
