"""Briefs and passes for live sessions (app/docs/design.md section 45): what the agent is handed about an item, so it
answers from it instead of reading the code again, and how a review's findings are grouped into the conversations
that go through them.

A brief is deterministic, made from files on disk in milliseconds, with no model call:
  - the item's own fields (a finding's title, severity, problem, who it hits, the fix, how it was checked, where it
    is; a reviewer's comment's words, Flow's proposal for it, and the code it was written on when that has changed);
  - the code around it, numbered, as it is now;
  - one hop of surroundings: the definitions of the names that code calls, from the change's files and the files they
    import (what an agent otherwise opens next);
  - the decisions already made that touch it, one line each.
It stays under BRIEF_CHARS (about 6k tokens): the surroundings are cut first, then the code window.

A linked brief (linked_brief) is the same for a decision or a behaviour the person asks about on their own change: what
the card's record links to it (the plan's words for it, where the build left the plan there, the decisions, what testing
saw, the code), by recorded ids alone. Nothing in it is matched by words, and a card that does not record all of those
links gets none: the agent then reads the files itself, as it always did.

A pass is a list of items a person goes through one at a time (the findings open after a review and its follow-up
rounds, the reviewers' comments on their own PR), in the app's order, grouped by file into groups of at most
`pass_group_items`; each group is one agent session (bin/flow pass_turn).

earlier() finds the exchange of a long conversation that a message is about, by the words they share, for a
conversation an earlier Flow moved to a fresh session with a summary (bin/flow earlier_note). Flow no longer moves a
conversation for its length (the tool underneath summarises when it needs to); the summaries it wrote are still read.

Standard library only."""
import hashlib
import json
import math
import os
import re
from pathlib import Path

# About 6k tokens.
BRIEF_CHARS = 24000
WINDOW = 30
SURROUNDINGS_LINES = 150
DEF_LINES = 40
# The change's diff goes into a pass's opening whole up to this many lines, else only the pass's files.
WHOLE_DIFF_LINES = 300
FIELDS = (("severity", "Severity"), ("problem", "Problem"), ("consequence", "What follows"), ("who", "Who it hits"),
          ("trigger", "When"), ("failure_scenario", "How it fails"), ("question", "Question"), ("fix", "Suggested fix"),
          ("review_fix", "Fix the review suggested"), ("agreed_fix", "Fix agreed so far"),
          ("confirmation_verdict", "Checked against the code"), ("confirmation_evidence", "Evidence"))
CODE_EXT = (".py", ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".go", ".rb", ".java", ".kt", ".rs", ".php", ".cs",
            ".swift", ".scala")
DEF_RE = re.compile(
    r"^(?P<indent>[ \t]*)(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:"
    r"def\s+(?P<py>\w+)|class\s+(?P<cls>\w+)|function\s*\*?\s*(?P<fn>\w+)|func\s+(?:\([^)]*\)\s*)?(?P<go>\w+)"
    r"|(?:const|let|var)\s+(?P<js>\w+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|\w+\s*=>)"
    r"|(?:(?:public|private|protected|static|readonly)\s+)*(?P<meth>\w+)\s*\([^)]*\)\s*(?::\s*[\w<>\[\]| ]+)?\s*\{)",
    re.M)
CALL_RE = re.compile(r"\b([A-Za-z_]\w*)\s*\(")
IMPORT_RE = re.compile(r"^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+)|.*?from\s+['\"](\.[^'\"]+)['\"]"
                       r"|.*?require\(\s*['\"](\.[^'\"]+)['\"]\s*\))", re.M)
KEYWORDS = {"if", "for", "while", "return", "print", "len", "str", "int", "float", "dict", "list", "set", "tuple",
            "isinstance", "range", "super", "switch", "catch", "function", "typeof", "new", "await", "async", "def",
            "class", "not", "and", "or", "in", "is", "elif", "else", "with", "assert", "raise", "lambda", "sorted",
            "min", "max", "sum", "any", "all", "open", "round", "abs", "map", "filter", "zip", "enumerate", "bool",
            "type", "hasattr", "getattr", "setattr", "format", "require", "import", "from", "export", "const", "let",
            "var", "this", "self"}


def read_lines(path):
    try:
        return Path(path).read_text(errors="replace").splitlines()
    except OSError:
        return None


def numbered(lines, line, around=WINDOW):
    """`lines` around `line` (1-based), each with its number: (text, first, last)."""
    line = max(1, min(int(line or 1), len(lines) or 1))
    lo, hi = max(1, line - around), min(len(lines), line + around)
    return "\n".join("%4d  %s" % (i, lines[i - 1]) for i in range(lo, hi + 1)), lo, hi


def definitions(lines, most=None):
    """{name: (first line, last line)} of the definitions in a file (1-based): a definition runs until the next line
    indented as little as it is (Python), or until its braces close (the rest), at most `most` lines (DEF_LINES)."""
    out, most = {}, most or DEF_LINES
    text = "\n".join(lines)
    starts = [0]
    for ln in lines:
        starts.append(starts[-1] + len(ln) + 1)
    for m in DEF_RE.finditer(text):
        name = next((m.group(g) for g in ("py", "cls", "fn", "go", "js", "meth") if m.group(g)), None)
        if not name or name in KEYWORDS or name in out:
            continue
        first = text.count("\n", 0, m.start()) + 1
        indent = len(m.group("indent").expandtabs())
        last, depth, braces = first, 0, "{" in lines[first - 1]
        for i in range(first, min(len(lines), first + most - 1) + 1):
            ln = lines[i - 1]
            if braces:
                depth += ln.count("{") - ln.count("}")
                last = i
                if depth <= 0 and i > first:
                    break
                if depth <= 0 and i == first and "}" in ln:
                    break
            else:
                if i > first and ln.strip() and len(ln) - len(ln.lstrip()) <= indent \
                        and not ln.strip().startswith((")", "]", "}")):
                    break
                last = i if ln.strip() else last
        out[name] = (first, last)
    return out


def imported(worktree, rel, lines):
    """The files of the worktree a file imports (relative imports and Python modules that resolve inside it)."""
    here = Path(rel).parent
    out = []
    for m in IMPORT_RE.finditer("\n".join(lines)):
        mod, imp, js, req = m.groups()
        cands = []
        if mod or imp:
            name = (mod or imp)
            if name.startswith("."):
                base = here
                while name.startswith(".."):
                    base, name = base.parent, name[1:]
                name = name.lstrip(".")
                cands.append(base / name.replace(".", "/"))
            else:
                cands.append(Path(name.replace(".", "/")))
                cands.append(here / name.replace(".", "/"))
        for js_path in (js, req):
            if js_path:
                cands.append(Path(os.path.normpath(str(here / js_path))))
        for c in cands:
            for ext in ("",) + CODE_EXT + ("/__init__.py", "/index.js", "/index.ts"):
                p = Path(str(c) + ext)
                if (Path(worktree) / p).is_file():
                    out.append(str(p))
                    break
    return out


def surroundings(worktree, rel, window_text, files, budget=SURROUNDINGS_LINES):
    """The definitions of the names the code window calls, from `files` (the change's) and the files `rel` imports,
    less the ones already in the window: [(file, first, last, text)], at most `budget` lines in all."""
    called = []
    for name in CALL_RE.findall(window_text):
        if name not in KEYWORDS and name not in called:
            called.append(name)
    if not called:
        return []
    lines = read_lines(Path(worktree) / rel) or []
    look = [rel] + [f for f in imported(worktree, rel, lines) if f != rel] + [f for f in files if f != rel]
    seen, out, used = set(), [], 0
    for f in dict.fromkeys(look):
        if not f.endswith(CODE_EXT):
            continue
        flines = read_lines(Path(worktree) / f)
        if not flines:
            continue
        defs = definitions(flines)
        for name in called:
            if name in seen or name not in defs:
                continue
            first, last = defs[name]
            body = "\n".join("%4d  %s" % (i, flines[i - 1]) for i in range(first, last + 1))
            if f == rel and ("%4d  %s" % (first, flines[first - 1])) in window_text:
                seen.add(name)
                continue
            if used + (last - first + 1) > budget:
                continue
            seen.add(name)
            used += last - first + 1
            out.append((f, first, last, body))
    return out


def words_of(text):
    return [w for w in re.findall(r"[a-z0-9_]{3,}", (text or "").lower()) if w not in KEYWORDS]


def related(answers, item, limit=6):
    """The decisions already made that touch `item` (a finding, a reviewer's comment): the card's answers (bin/flow
    card_answers) whose subject is the item, or that share its file or enough of its words. One line each."""
    key = item.get("key") or item.get("id")
    mine = set(words_of(" ".join([str(item.get(k) or "") for k in ("title", "problem", "fix", "who")]
                                 + [str(w) for _, w in item.get("said") or []])))
    out = []
    for a in answers or []:
        if not isinstance(a, dict) or not a.get("answer"):
            continue
        about = [str(x) for x in a.get("about") or []]
        text = "%s %s" % (a.get("question") or "", " ".join(about))
        overlap = len(mine & set(words_of(text)))
        if (key and (a.get("id") == key or key in about)) or (item.get("file") and item["file"] in text) \
                or overlap >= 3:
            out.append("%s -> %s" % (" ".join(str(a.get("question") or a.get("id") or "").split())[:200],
                                     " ".join(str(a["answer"]).split())[:200]))
    return out[-limit:]


def proposal_lines(p):
    """Flow's proposal for a reviewer's thread (bin/flow address_proposal) as lines of a brief."""
    if not isinstance(p, dict) or not p.get("action"):
        return []
    out = ["- Flow proposes: %s" % {"fix": "fix it", "reply": "reply", "skip": "skip it"}.get(p["action"], p["action"])]
    for k, label in (("about", "Why"), ("change", "The change"), ("reply", "The reply")):
        if p.get(k):
            out.append("- %s: %s" % (label, " ".join(str(p[k]).split())[:1200]))
    return out


def brief(item, worktree, files=(), answers=(), budget=BRIEF_CHARS, what="finding"):
    """The brief for an item of a pass (`what`: a finding, a review comment): what it says (a comment: the reviewer's
    words and Flow's proposal), the code around it now, what that code calls, and the decisions that touch it, at
    most `budget` characters."""
    title = " ".join(str(item.get("title") or item.get("key") or "").split())
    fields = {label: " ".join(str(item[k]).split()) for k, label in FIELDS if item.get(k)}
    rel, line = item.get("file"), item.get("line")
    said = ["- %s: %s" % (who, " ".join(str(words).split())[:2000]) for who, words in item.get("said") or []]
    head = ["Brief for the %s “%s” (Flow made it from the %s and the code as it is now):"
            % (what, title, "thread" if said else "review"),
            "What the reviewer said, in order:\n" + "\n".join(said) if said else "",
            "\n".join(["- %s: %s" % (k, v) for k, v in fields.items()] + proposal_lines(item.get("proposal"))
                      + (["- Where: %s%s" % (rel, ":%s" % line if line else "")] if rel else []))]
    head = [h for h in head if h]
    if item.get("outdated") and item.get("diff_hunk"):
        head.append("The code the comment was written on (it has changed since):\n```diff\n%s\n```"
                    % str(item["diff_hunk"])[-3000:])
    code, around = None, []
    lines = read_lines(Path(worktree) / rel) if rel else None
    if lines:
        text, lo, hi = numbered(lines, line or 1)
        code = (rel, lo, hi, text)
        around = surroundings(worktree, rel, text, list(files))
    decided = related(answers, item)
    tail = ["Decided already on this change, which touches it:\n" + "\n".join("- " + d for d in decided)] \
        if decided else []

    def render(code, around):
        parts = list(head)
        if code:
            parts.append("The code around it, %s lines %d-%d as it is now:\n```\n%s\n```" % code)
        for f, first, last, body in around:
            parts.append("What it calls, %s lines %d-%d:\n```\n%s\n```" % (f, first, last, body))
        return "\n\n".join(parts + tail)
    out = render(code, around)
    while len(out) > budget and around:
        around = around[:-1]
        out = render(code, around)
    while len(out) > budget and code:
        rel_, lo, hi, text = code
        rows = text.splitlines()
        if len(rows) <= 10:
            code = None
        else:
            cut = max(1, len(rows) // 4)
            rows = rows[cut // 2:len(rows) - (cut - cut // 2)]
            code = (rel_, int(rows[0].split()[0]), int(rows[-1].split()[0]), "\n".join(rows))
        out = render(code, around)
    return out[:budget]


# ------------------------------------------------------------------------------------------ linked briefs

# The most lines of one definition a linked brief shows, and around a line that is in none.
LINKED_LINES = 60
LINKED_REFS = 6
# The change's files of automated tests a linked brief names; the rest as a count.
TESTS_NAMED = 12
# The most a linked brief holds: more than a finding's, since it stands in for the plan, the deviations and the report.
LINKED_CHARS = 32000
# The most of what the person asked for that it holds: the whole of nearly every request.
ASKED_CHARS = 6000
# The evidence that is the change seen running; the rest is the code read (lib/flowrecord.py SEEN).
SEEN = ("test", "observation")


class NoBrief(Exception):
    """The card's record does not hold what a linked brief needs; `reason` is a short name of why, for the log."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def one_line(text, most=1200):
    text = " ".join(str(text or "").split())
    return text if len(text) <= most else text[:most - 1].rstrip() + "\u2026 (cut)"


def code_at(worktree, ref):
    """The code a reference (`path:line`, `path:start-end`) names, numbered, as it is now: the definition that starts
    there, the lines named, or a few around the line: (path, first, last, text), which says so when the definition goes
    on. NoBrief when it is not there."""
    path, _, where = ref.rpartition(":")
    lines = read_lines(Path(worktree) / path) if path and ":" not in path else None
    first, _, last = where.partition("-")
    if not lines or not first.isdigit() or not 0 < int(first) <= len(lines):
        raise NoBrief("code_moved")
    first = int(first)
    if last.isdigit() and int(last) >= first:
        lo, hi = first, int(last)
    else:
        lo, hi = next((span for span in definitions(lines, most=len(lines)).values() if span[0] == first),
                      (max(1, first - 5), first + 20))
    end, hi = min(hi, len(lines)), min(hi, len(lines), lo + LINKED_LINES - 1)
    return path, lo, hi, "\n".join(["%4d  %s" % (i, lines[i - 1]) for i in range(lo, hi + 1)]
                                   + (["      (it goes on to line %d: read the file for the rest)" % end] if end > hi else []))


def linked_ids(record, start):
    """The behaviours that `start` (ids) are: each, the plan's criteria a built row shows, and the built rows that show
    a criterion (`facets`), in that order, by the record's own links."""
    by = {b["id"]: b for b in record.get("behaviours") or []}
    out = []
    for i in start:
        b = by.get(i)
        if b is None:
            continue
        # A built row's own criteria, and then everything that shows them: all of it is this one fact.
        criteria = [c for c in b.get("criteria") or [] if c in by]
        for x in criteria + [i]:
            out += [x] + [f for f in by[x].get("facets") or [] if f in by]
    return list(dict.fromkeys(out))


def found_not_fixed(text):
    """The bugs a build found and left, from its deviations.md: the words under that heading, or ""."""
    m = re.search(r"^#+[ \t]*Found, not fixed[ \t]*\n(.*?)(?=^#|^```|\Z)", text or "", re.S | re.M | re.I)
    return m.group(1).strip() if m else ""


def sentence(text, most=1200):
    text = one_line(text, most)
    return text if not text or text[-1] in ".!?)" else text + "."


def deviation_line(d):
    seen = [one_line(x.get("what"), 300) for x in d.get("expect") or [] if isinstance(x, dict) and x.get("what")]
    return "%s%s%s" % (sentence(d.get("summary")), " Why: %s" % sentence(d["reason"]) if d.get("reason") else "",
                       " What someone sees: %s" % sentence("; ".join(seen)) if seen else "")


def reason(d):
    """Why a decision was made, and whose reason that is: never Flow's as the person's."""
    if not d.get("why"):
        return ""
    return " %s: %s" % ("Flow's reason" if d.get("why_by") == "flow" or d.get("who") not in ("user", "claude-recommended", "reviewer")
                        else "Why" if d.get("who") == "reviewer" else "The user's reason", sentence(d["why"]))


def asked_later(d, pending):
    """For a decision made after the build: whether the code follows it yet (`pending`: those whose change waits)."""
    if not d.get("after_build"):
        return []
    return ["- Decided after the build. %s" % ("The code does NOT do it yet: the change is still to be made."
                                              if d["id"] in pending else "The code shows whether it is made.")]


def decision_lines(d, question, pending=()):
    """A decision as the record has it, and, for an answer to one of the plan's questions (`question`, the plan's own
    block for it), what each option meant. Whose reason it is, is always said: Flow's own is never the person's."""
    who = "The user" if d.get("who") == "user" else "The user, taking Flow's recommendation," \
        if d.get("who") == "claude-recommended" else "Flow"
    out = ["- Question: %s" % one_line(d.get("question")), "- %s chose: %s" % (who, one_line(d.get("chosen")))]
    q = question or {}
    if q.get("when"):
        out.append("- When it matters: %s" % one_line(q["when"]))
    for o in q.get("outcomes") or []:
        if isinstance(o, dict) and o.get("option"):
            out.append("- What \"%s\" meant: %s" % (one_line(o["option"]), one_line(o.get("then"))))
    if q.get("recommended"):
        out.append("- Flow recommended: %s" % one_line(q["recommended"]))
    if d.get("why") and (d.get("why_by") == "flow" or who == "Flow"):
        out.append("- Flow's own reason%s: %s" % ("" if who == "Flow" else " (the user gave none)", one_line(d["why"])))
    elif d.get("why"):
        out.append("- The user's reason: %s" % one_line(d["why"]))
    elif who != "Flow":
        out.append("- The user gave no reason.")
    return out + asked_later(d, pending)


def answers_around(d, every):
    """The answer a decision replaced and the one that replaced it, and whether the running app was seen to follow it."""
    out = []
    for field, words in (("supersedes", "It replaced an earlier answer"), ("superseded_by", "ANSWERED AGAIN SINCE")):
        other = every.get(d.get(field) or "")
        if other and other.get("chosen"):
            out.append("- %s: %s%s" % (words, sentence(other["chosen"]), reason(other)))
    f = d.get("followed") or {}
    words = {"followed": "Testing saw it followed", "not_followed": "Testing saw that it is NOT followed",
             "stale": "Testing saw it on earlier code"}.get(f.get("state"))
    if words:
        out.append("- %s%s" % (words, ": %s" % one_line(f["why"], 600) if f.get("why") else "."))
    return out


def linked_brief(status, plan, deviations, worktree, behaviour=None, decision=None, moved=False, left="", tests=(),
                 test_code=(), request="", budget=LINKED_CHARS):
    """What the card's record links to one of its behaviours (`behaviour`, its id) or decisions (`decision`, as the
    record has it), for the opening of a conversation about it. `status`: the card's (`record`, `walkthrough`); `plan`:
    plan.md's JSON block; `deviations`: the build's, each with the `about` it recorded; `moved`: the code changed since
    the build wrote them; `left`: the bugs it found and did not fix, as it wrote them (found_not_fixed); `tests`: the
    test report's scenarios; `test_code`: the change's files of automated tests; `request`: the request the
    change was made for, as written.

    Only links the record holds are followed: a criterion and the rows that show it, `about`, `proves`, `code`. Raises
    NoBrief, and the agent reads the files itself, whenever one that matters may be missing: a deviation whose build
    did not say what it touches (built before builds did), a question with no answer, an item with no code linked, a
    walkthrough part written on code that changed since."""
    record = status.get("record") or {}
    if any(not isinstance(d.get("about"), list) for d in deviations):
        raise NoBrief("deviations_unlinked")
    by = {b["id"]: b for b in record.get("behaviours") or [] if not b.get("gone")}
    if decision and not decision.get("chosen"):
        raise NoBrief("open")
    questions = {"plan:%s" % q["id"]: q for q in plan.get("open_decisions") or [] if isinstance(q, dict) and q.get("id")}
    start, own = [behaviour] if behaviour else (decision or {}).get("about") or [], None
    if (decision or {}).get("source") == "deviation":
        # One of the build's own choices: what it touches is what its entry says, the plan's decisions too.
        own = next((d for i, d in enumerate(deviations, 1) if decision.get("subject") == "deviation:%d" % i), None)
        if own is None:
            raise NoBrief("not_in_record")
        start = [i for i in own["about"] if i in by] or \
            [a for i in own["about"] for a in (questions.get("plan:%s" % i) or {}).get("about") or []]
    ids = [i for i in linked_ids(record, start) if i in by]
    if not ids:
        raise NoBrief("not_in_record")
    every = {d["id"]: d for d in record.get("decisions") or []}
    pending = {p.get("change_of") for p in (status.get("discuss") or {}).get("points") or []
               if isinstance(p, dict) and p.get("decision") == "change" and p.get("status") == "pending"}
    others = [d for d in every.values() if d.get("status") == "current" and d.get("chosen")
              and d.get("source") != "deviation" and d["id"] != (decision or {}).get("id")]
    decisions = [d for d in others if set(d.get("about") or []) & set(ids)
                 or own and str(d.get("subject") or "").split(":", 1)[-1] in own["about"]]
    asked = ([decision] if decision else []) + decisions
    named = set(ids) | {str(d.get("subject") or "").split(":", 1)[-1] for d in asked if d.get("subject") in questions}
    touching = {i: [d for d in deviations if i in d["about"]] for i in named}
    linked_to = [d for d in deviations if set(d["about"]) & named]
    # What the person chose since in place of one of the build's own choices.
    instead = {i: every.get(x.get("superseded_by") or "") for i, x in
               ((i, every.get("deviation:%d" % i)) for i in range(1, len(deviations) + 1)) if x}

    def went(d, whole=True):
        newer = instead.get(next(i for i, x in enumerate(deviations, 1) if x is d))
        return "%s: %s%s" % ("CHOSEN AGAIN SINCE" if newer else "BUILT DIFFERENTLY",
                             deviation_line(d) if whole else sentence(d.get("summary")),
                             " The user then chose: %s%s" % (sentence(newer.get("chosen")), " (Not made in the code yet.)"
                                                             if newer["id"] in pending else "") if newer else "")

    parts = (status.get("walkthrough") or {}).get("parts") or {}
    if any(by[i].get("section") and parts.get(by[i]["section"]) is not True for i in ids) \
            or (decision or {}).get("code") and parts.get("flows") is not True:
        raise NoBrief("walkthrough_behind")
    refs = list(dict.fromkeys(r for x in ([decision] if decision else []) + [by[i] for i in ids] for r in x.get("code") or []))
    if not refs:
        raise NoBrief("no_code")
    code = [code_at(worktree, r) for r in refs[:LINKED_REFS]]

    out = []
    if request:
        asked_for = request.strip()
        out.append("The request this change was made for, as written. Whatever it asks for, Flow was asked to do: it is "
                   "not a choice of Flow's own, even where a line below says Flow chose it:\n\"\"\"\n%s\n\"\"\"" % (
                       asked_for if len(asked_for) <= ASKED_CHARS else asked_for[:ASKED_CHARS].rstrip()
                       + "\u2026 (cut: the rest is in the card's folder, in state.json or ticket.md)"))
    if decision:
        q = str(decision.get("subject") or "")
        said = ["- While building, Flow left the plan here: %s" % deviation_line(own)] if own else \
            decision_lines(decision, questions.get(q), pending)
        out.append("The decision:\n" + "\n".join(said + [
            "- %s" % went(d) for d in touching.get(q.split(":", 1)[-1], []) if q in questions]
            + answers_around(decision, every)))
    lines, said, unshown = [], {id(own)} if own else set(), None
    for i in ids:
        b = by[i]
        label = "The plan asks for" if b.get("origin") == "intended" else "As built"
        lines.append("- %s: %s%s%s" % (label, sentence(b.get("statement")),
                                       " Before: %s" % sentence(b["before"]) if b.get("before") else "",
                                       " Now: %s" % sentence(b["after"]) if b.get("after") else ""))
        if b.get("origin") == "intended":
            unshown = None
        if b.get("why_not") and b["why_not"] != unshown:
            # Said once for a criterion and the rows that show it, when it is the same.
            unshown = b["why_not"]
            lines.append("  - No test linked to it shows it yet: %s" % one_line(unshown))
        for d in touching.get(i, []):
            lines.append("  - %s" % went(d, id(d) not in said))
            said.add(id(d))
    out.append("What the change does here:\n" + "\n".join(lines))
    if moved and deviations:
        out.append("The code changed after the build wrote where it left the plan, so a later fix may have settled one: "
                   "check the code before your answer rests on one.")
    for d in decisions:
        out.append("A decision about it:\n" + "\n".join(decision_lines(d, questions.get(d.get("subject")), pending)))
    planned = {s["id"]: s for s in plan.get("test_scenarios") or [] if isinstance(s, dict) and s.get("id")}
    seen, read, ran_as, linked = [], [], {x["id"]: x for x in tests if x.get("id")}, set()
    for e in record.get("evidence") or []:
        if set(e.get("proves") or []) & set(ids) and not e.get("gone"):
            s, x = planned.get(e.get("scenario")) or {}, ran_as.get(e.get("scenario")) or {}
            ran, how = e.get("kind") in SEEN, x.get("did") or s.get("how")
            linked.add(e.get("scenario"))
            (seen if ran else read).append("- %s (%s%s).%s Seen: %s%s" % (
                one_line(e.get("name")), {"holds": "works" if ran else "agrees", "fails": "FAILS"}.get(
                    e.get("result"), "not settled"), "" if e.get("fresh") else ", on earlier code",
                " Tried by: %s" % sentence(how, 400) if how else "",
                sentence(e.get("saw_plain") or e.get("observed"), 600), " Limit: %s" % sentence(x["note"], 500) if x.get("note") else ""))
    out.append("What testing saw:\n" + "\n".join(seen) if seen else "No test is linked to it.")
    others_ran = [x for x in tests if x.get("id") not in linked and x.get("name")]
    if others_ran:
        out.append("The change's other tests, not linked to this. Check whether one bears on your answer before you say "
                   "what has or has not been tried:\n" + "\n".join("- %s (%s).%s%s" % (
                       one_line(x["name"]), {"pass": "works", "fail": "FAILS"}.get(x.get("result"), "not settled"),
                       " Seen: %s" % sentence(x["seen"], 300) if isinstance(x.get("seen"), str) else "",
                       " Limit: %s" % sentence(x["note"], 300) if isinstance(x.get("note"), str) else "") for x in others_ran))
    if test_code:
        out.append("The change also adds to or edits these automated tests, which nothing above tells of. Look in them "
                   "before you say something was not tried: %s%s." % (
                       ", ".join(test_code[:TESTS_NAMED]), " and %d more" % (len(test_code) - TESTS_NAMED)
                       if len(test_code) > TESTS_NAMED else ""))
    if read:
        out.append("Checked by reading the code, not by running it:\n" + "\n".join(read))
    rest = [d for d in deviations if d not in linked_to and d is not own]
    if rest:
        out.append("Elsewhere the build left the plan too. Nothing links these to this, but check that none bears on "
                   "your answer:\n" + "\n".join("- %s" % went(d).replace("BUILT DIFFERENTLY: ", "", 1) for d in rest))
    if left:
        out.append("Bugs the build found and did not fix, as it wrote them. Say so when one bears on your answer:\n" + left)
    loose = [d for d in others if d not in decisions and not any(a in by for a in d.get("about") or [])]
    if loose:
        out.append("Other choices on this change, not linked to anything. Check whether one bears on your answer:\n"
                   + "\n".join("- %s -> %s%s%s" % (one_line(d.get("question"), 300), sentence(d.get("chosen"), 300),
                                                   reason(d), " (Not made in the code yet.)" if d["id"] in pending else "")
                               for d in loose))
    for path, lo, hi, text in code:
        block = "The code, %s lines %d-%d as it is now:\n```\n%s\n```" % (path, lo, hi, text)
        if len("\n\n".join(out + [block])) > budget:
            out.append("More code is linked to it: %s." % ", ".join(refs[len([x for x in out if x.startswith("The code, ")]):]))
            break
        out.append(block)
    else:
        if len(refs) > LINKED_REFS:
            out.append("More code is linked to it: %s." % ", ".join(refs[LINKED_REFS:]))
    text = "\n\n".join(out)
    if len(text) > budget:
        raise NoBrief("too_long")
    return text


def names(words, title):
    """Whether a message names an item by its title: the title as written, or nearly all of its words."""
    said, title = " ".join(words_of(words)), words_of(title)
    if not title:
        return False
    if " ".join(title) in said:
        return True
    have = set(said.split())
    return len(title) >= 3 and sum(1 for w in title if w in have) >= 0.8 * len(title)


def groups(items, size):
    """The items of a pass (in the app's order) in groups of at most `size`, the items of one file together, the
    groups in the order their first item comes."""
    size = max(1, int(size or 1))
    by_file, order = {}, []
    for it in items:
        f = it.get("file") or ""
        if f not in by_file:
            by_file[f] = []
            order.append(f)
        by_file[f].append(it["key"])
    out, cur = [], []
    for f in order:
        keys = by_file[f]
        if cur and len(cur) + len(keys) > size:
            out.append(cur)
            cur = []
        while len(keys) > size:
            out.append(keys[:size])
            keys = keys[size:]
        cur += keys
    if cur:
        out.append(cur)
    return out


def pass_id(keys):
    """A pass's id, from the items it was made with (items that turn up while it is open join it: bin/flow
    pass_parts)."""
    return hashlib.sha256("\n".join(sorted(keys)).encode()).hexdigest()[:12]


def diff_lines(diff_text, files=None):
    """The change's diff for a pass's opening: whole when short, else only the hunks of `files`."""
    if len(diff_text.splitlines()) <= WHOLE_DIFF_LINES or not files:
        return diff_text, True
    keep, on = [], False
    for ln in diff_text.splitlines():
        if ln.startswith("diff --git "):
            on = any(ln.endswith(" b/" + f) for f in files)
        if on:
            keep.append(ln)
    return "\n".join(keep) + ("\n" if keep else ""), False


# ------------------------------------------------------------------------------------------ earlier exchanges

def earlier(exchanges, words, skip_last=0, threshold=0.25, chars=6000):
    """The exchange of a conversation (a list of (question, answer) text pairs, oldest first) that `words` asks about,
    by the rare words they share; None when none shares enough. The last `skip_last` are left out (they went whole)."""
    pool = exchanges[:len(exchanges) - skip_last] if skip_last else list(exchanges)
    asked = set(words_of(words))
    if not pool or not asked:
        return None
    docs = [set(words_of(q + " " + a)) for q, a in pool]
    df = {}
    for d in docs:
        for w in d:
            df[w] = df.get(w, 0) + 1
    weight = {w: math.log(1 + len(docs) / df.get(w, 0.5)) for w in asked}
    total = sum(weight.values()) or 1.0
    best, at = 0.0, None
    for i, d in enumerate(docs):
        score = sum(weight[w] for w in asked & d) / total
        if score > best:
            best, at = score, i
    if at is None or best < threshold:
        return None
    q, a = pool[at]
    text = "The user: %s\n\nYou: %s" % (q.strip(), a.strip())
    return text[:chars]


def exchanges_of(transcript):
    """A conversation's transcript (Flow's .jsonl: turn_start lines, the agent's assistant text, and a `summarised`
    line where an earlier Flow moved it to a fresh session with a summary) as [("x", question, answer)] for exchanges
    and [("summary", text, "")] for those lines, oldest first."""
    out, q, a = [], None, []
    try:
        lines = Path(transcript).read_text(errors="replace").splitlines()
    except OSError:
        return out

    def close():
        if q is not None:
            out.append(("x", q, "\n".join(a)))
    for raw in lines:
        try:
            ev = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(ev, dict):
            continue
        if ev.get("type") == "flow" and ev.get("event") == "turn_start":
            close()
            q, a = str(ev.get("text") or ""), []
        elif ev.get("type") == "flow" and ev.get("event") == "summarised":
            close()
            q, a = None, []
            out.append(("summary", str((ev.get("kept") or {}).get("summary") or ""), ""))
        elif ev.get("type") == "assistant" and q is not None:
            for c in (ev.get("message") or {}).get("content") or []:
                if isinstance(c, dict) and c.get("type") == "text" and c.get("text"):
                    a.append(c["text"])
    close()
    return out


def since_summary(transcript):
    """(the last summary's text or None, the exchanges since it as (question, answer))."""
    items = exchanges_of(transcript)
    at = max([i for i, x in enumerate(items) if x[0] == "summary"], default=-1)
    return (items[at][1] if at >= 0 else None), [(q, a) for k, q, a in items[at + 1:] if k == "x"]


def before_summary(transcript):
    """The exchanges before the last summary, as (question, answer); none when there is no summary."""
    items = exchanges_of(transcript)
    at = max([i for i, x in enumerate(items) if x[0] == "summary"], default=-1)
    return [(q, a) for k, q, a in items[:at] if k == "x"] if at >= 0 else []
