"""Flow's writing check (skills/writing-rules.md): a cheap count of what the writing rules can count, with no
dependencies and no model.

It flags seven things: a sentence that is too long, passive voice (a heuristic), a vague word from the rules' list,
code or an engine id in prose (`A1`, `test:T1`, `Q1:`, or backticks in text the app shows as plain text), one
thing called by two names from the rules' glossary, a behaviour that is not a sentence (`label`: it opens with a
short label and a colon, "Invite dialog, member: ...", or it is mostly a message quoted from the screen; or a title
that names only who a row is about, "Someone who picks their own sync interval", or a case for existing users
with no title of its own), and a line that leans on context the reader lacks (`context`: a formula, test shorthand,
"10s" or "3600.0 s", or a plain-text line that is only "Nothing" or "No output"; or a case for existing users whose
before or after says what the code schedules or calls instead of what the person notices; the rules' "Lines that
stand alone"). Names from the code are left to
the writer and the walkthrough's Codex check: a column or a setting is often the name a reader needs. Flow gives
a writer one revision pass with what it flags. A second miss is a note, never a stop, so a false alarm costs one
short pass and nothing more.

Markdown keeps its code spans and code blocks, which are not prose. A JSON block's plain-text fields (a behaviour's
statement, a title, a reason) are checked as plain text, where a backtick shows as a backtick, and its behaviours (a
`statement`, an existing-users `situation`, a plan criterion's `text`) are checked as behaviours too. A plan's prose
may name the ids its own JSON block defines (defined_ids: A1, Q2, T3): bin/flow passes them as `own`, and they are not
leaks there.

    python3 lib/flowwriting.py FILE...          what it flags, with counts
    python3 lib/flowwriting.py --json FILE...   the same as JSON
"""
import json
import re
import sys
from pathlib import Path

RULES = Path(__file__).resolve().parent.parent / "skills" / "writing-rules.md"
STEP_WORDS = 20
DESCRIPTION_WORDS = 25
KINDS = ("long", "passive", "vague", "leak", "two-names", "label", "context")
# A line that leans on context the reader does not have (the rules' "Lines that stand alone"): a formula, test
# shorthand, a time written the way code writes it, a long time in seconds.
FORMULA = re.compile(r"\b(?:min|max|avg|sum|abs|ceil|floor|clamp|len)\([^()\n]*\)|\bnow\s*[+-]\s*\d+[a-z]*", re.I)
TICKS = re.compile(r"\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:[a-z]+\s+)?ticks?\b", re.I)
CODE_UNIT = re.compile(r"(?<![\w.])(?!\d{4}s\b)\d+(?:\.\d+)?(?:ms|s|h)\b")
SECONDS = re.compile(r"(?<![\w.])(?!\d{4}s\b)(\d+(?:\.\d+)?)\s?(ms|s|sec|secs|seconds)\b", re.I)
# Seconds past this read better in minutes or hours.
LONG_SECONDS = 600
# A whole line that says only that there is nothing: not a sentence about anything.
NOTHING = re.compile(r"^\W*(?:nothing|no output|none|n/?a|empty)\W*$", re.I)
# Fields of Flow's JSON that the app shows as plain text, without code formatting.
PLAIN_KEYS = {"statement", "title", "text", "summary", "why", "caption", "label", "before", "after", "question",
              "answer", "chosen", "reason", "failure_scenario", "reach_why", "impact_why", "story", "subtitle",
              "name", "observed", "what", "note", "headline", "situation", "was", "now"}

# Ids the engine gives behaviours, evidence, findings and chapters. Real names that look like one (S3, R2) are not.
ENGINE_ID = re.compile(
    r"(?<![\w/.#-])(?:(?:test|codex|ci|obs|plan|walkthrough):[A-Za-z0-9_.-]+"
    r"|(?:A|R|U|J|T|X|G|FS|FW|FC|DC|SH|XR-|PLAN-|BUG-|SEC-|ROB-|IMP-|UX-|WRT-|INT-|CNV-|CON-|SIM-|QUA-|MNT-|GATE-)\d+"
    r"|Q\d+:)(?![\w-])")
NOT_IDS = {"S3", "R2"}
# The rest of what never reaches the person as text (the app's shared/display.ts ENGINE_PATTERNS says the same):
# decision subjects (rec:1, review_fix_loop:F2), stage keys, Flow's own files, `flow` commands and its environment.
INTERNAL_NAME = re.compile(
    r"\b(?:(?:plan-review|review_fix_loop|followup|rec|note|risk|raise|triage|deviation|merge|step):[\w@-]+"
    r"|(?:plan_review|review_fix_loop|merge-check|pr_now|ready_to_test|needs_you|fixes_pending|code_review)\b"
    r"|(?:plan|findings|deviations|test-report|test-record|walkthrough|finish-report|discuss-notes|ui-feedback|progress|state"
    r"|implement-report)\.(?:md|json|jsonl)\b|autofix/round-\d+"
    r"|flow (?:plan|approve|run|review|finish|followup|record|triage|walk|doc|findings|pr|stack|doctor|fix|address"
    r"|discuss|ui|comments|status|revise-plan|retest)\b|FLOW_[A-Z0-9_]+"
    r"|(?:RK|RP|DC|AC|FW|Q)\d+\b|[A-Z]{2,5}-\d+@[0-9a-f]{4,})")


def says_plainly(text):
    """Whether a line can go in front of the person as it is: no engine id (ENGINE_ID) and no other internal name
    (INTERNAL_NAME). A stop's or a note's detail that does not is kept for the log, and the person reads its plain
    title instead."""
    s = str(text or "")
    return not INTERNAL_NAME.search(s) and not any(m.group(0) not in NOT_IDS for m in ENGINE_ID.finditer(s))
# The lists in a plan's JSON block whose items' ids the plan defines: its behaviours, open decisions, test scenarios and
# answers to the plan review. Its prose uses them on purpose, to point from one part to another ("T2 proves A1").
PLAN_ID_LISTS = ("acceptance_criteria", "open_decisions", "test_scenarios", "plan_review_responses")
# A behaviour is one sentence: who does what, and what happens. These are not: a title that opens with a label of a
# few words and a colon ("Invite dialog v2, member: ..."), and one that is mostly a message quoted from the screen.
BEHAVIOUR_KEYS = ("statement", "situation")
LABEL_WORDS = 6
LABEL = re.compile(r"^\s*([^:\n]+?):\s+\S")
QUOTED = re.compile(r"\"[^\"\n]+\"|“[^”\n]+”")
# A title that names only who a row is about (the rules' "Titles that say what changes"): "Someone who picks their own
# sync interval, such as 6 hours". Collapsed, it says who is affected, not what changes for them. It opens with
# a person or caller and what makes them one ("who", "with", "calling" …), and nothing after that says what happens
# to them: no word of OUTCOME after the first word of that clause.
PERSONA = re.compile(
    r"^\W*(?:someone|anyone|anybody|everyone|everybody|people|those|(?:(?:a|an|any|every|each)\s+(?:[\w-]+\s+)?)?"
    r"(?:users?|persons?|customers?|members?|admins?|callers?|scripts?|clients?|operators?|integrators?|owners?))"
    r"\s+(?:who|whose|that|with|without|on|using|\w+ing)\b\s*(?:\S+\s*)?", re.I)
OUTCOME = re.compile(
    r"\b(?:now|no longer|instead|still|any ?more|never|again|unchanged|is|are|was|were|be|been|can|cannot|can't|could|"
    r"will|won't|must|may|should|does|do|did|doesn't|don't|has|have|had|gets?|got|sees?|saw|shows?|says?|tells?|"
    r"asks?|keeps?|stays?|stops?|starts?|loses?|finds?|learns?|notices?|hears?|receives?|meets?|needs?|waits?|pays?|"
    r"ends?\s+up|goes|went|takes?|returns?|answers?|reads?|opens?|lists?|refused|stopped|blocked|allowed|told)\b", re.I)
# The condition a title may open with ("If you set a long sync interval, …"): what follows it must say what changes.
# One with no comma is all condition.
CONDITION = re.compile(r"^\W*(?:if|when|whenever|once|for|while)\b(?:[^,]*,\s*|.*$)", re.I)
# Words that say what the code does rather than what a person notices: "The job runner queues a sync for when the
# order is due".
CODE_DOING = re.compile(r"\b(?:workers?|schedulers?|handlers?|callbacks?|cron(?:\s+jobs?)?|queues?|goroutines?|"
                        r"threads?|mutex(?:es)?|schedul(?:es|ed|ing)|enqueu\w*|re-?queu\w*|dispatch(?:es|ed|ing)|"
                        r"invok\w*|instantiat\w*|(?:de)?serializ\w*)\b", re.I)
PASSIVE_AUX = r"(?:am|is|are|was|were|be|been|being|gets|get|got|gotten)"
IRREGULAR = {"built", "sent", "shown", "given", "taken", "made", "kept", "left", "found", "written", "seen", "known",
             "held", "told", "thrown", "broken", "chosen", "drawn", "hidden", "stolen", "sold", "bought", "caught",
             "taught", "spent", "lost", "meant", "paid", "said", "stuck", "struck", "won", "brought", "done",
             "begun", "forgotten", "frozen", "spoken", "driven", "ridden", "torn", "shaken"}
# Participles that read as a state, not an action someone did: "the name is required".
STATE_WORDS = {"required", "unchanged", "based", "done", "signed", "logged", "supposed", "interested", "related",
               "located", "connected", "disabled", "enabled", "expired", "closed", "merged", "finished", "proven",
               "allowed", "untested", "unconfirmed", "confirmed", "detached", "nested", "named", "called", "used",
               "concerned", "involved", "scoped", "limited", "aligned", "focused", "prepared", "tired"}


def rules_text(path=None):
    try:
        return Path(path or RULES).read_text()
    except OSError:
        return ""


def section(text, heading):
    m = re.search(r"^## %s\n(.*?)(?=^## |\Z)" % re.escape(heading), text, re.M | re.S)
    return m.group(1) if m else ""


def vague_words(text=None):
    """[(word or phrase, what to write instead)] from the rules' "Words to leave out" list."""
    out = []
    for line in section(rules_text() if text is None else text, "Words to leave out").splitlines():
        m = re.match(r"\s*-\s+(.*?)\s*→\s*(.+)$", line)
        if m:
            out += [(w.strip().lower(), m.group(2).strip()) for w in re.findall(r"`([^`]+)`", m.group(1))]
    return out


def glossary(text=None):
    """{term: [its other words]} from the rules' glossary table."""
    out = {}
    for line in section(rules_text() if text is None else text, "Glossary").splitlines():
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        if len(cells) != 3 or cells[0] in ("Term", "") or set(cells[0]) <= set("-"):
            continue
        out[cells[0].lower()] = [w.strip().lower() for w in cells[2].split(",") if w.strip()]
    return out


def words(sentence):
    return re.findall(r"[A-Za-z0-9À-ɏ][\w’'./-]*", sentence)


def clip(text, n=160):
    text = " ".join(text.split())
    return text if len(text) <= n else text[:n - 1].rstrip() + "…"


def sentences(text):
    """A block of prose split into sentences, at a stop, question mark or exclamation mark followed by a capital."""
    text = " ".join(text.split())
    parts = re.split(r"(?<=[.!?])[\"”)]?\s+(?=[\"“(*]?[A-Z0-9])", text)
    return [p.strip() for p in parts if p.strip()]


def term_re(term):
    return re.compile(r"(?<![\w-])%s(?:s|es)?(?![\w-])" % re.escape(term).replace(r"\ ", r"\s+"), re.I)


def defined_ids(data):
    """The ids a plan's JSON block defines (PLAN_ID_LISTS), which its own prose may name: {"A1", "Q2", "T3", ...}."""
    if not isinstance(data, dict):
        return frozenset()
    return frozenset(str(x["id"]) for key in PLAN_ID_LISTS for x in data.get(key) or []
                     if isinstance(x, dict) and isinstance(x.get("id"), str) and x["id"])


VAGUE_PATTERNS = {}


def vague_pattern(word):
    """How a word or phrase to leave out is found in a sentence: whole, a single word with its endings too. Made once
    a word: a page is checked sentence by sentence."""
    if word not in VAGUE_PATTERNS:
        ending = r"(?:s|es|d|ed|ing)?" if " " not in word else ""
        VAGUE_PATTERNS[word] = re.compile(r"(?<![\w-])%s%s(?![\w-])" % (re.escape(word).replace(r"\ ", r"\s+"), ending))
    return VAGUE_PATTERNS[word]


def check_sentence(s, limit, plain, vague, own=frozenset()):
    """What the rules flag in one sentence. `own`: ids the text defines itself (defined_ids), never a leak."""
    flags = []
    n = len(words(s))
    if n > limit:
        flags.append({"kind": "long", "text": clip(s), "note": "%d words; keep it to %d" % (n, limit)})
    for m in re.finditer(r"\b%s\s+(?:\w+ly\s+)?([a-z]+)\b" % PASSIVE_AUX, s, re.I):
        word = m.group(1).lower()
        if word in STATE_WORDS or not (word in IRREGULAR or (word.endswith("ed") and len(word) > 4)):
            continue
        flags.append({"kind": "passive", "text": clip(s), "note": "“%s”: say who or what acts" % m.group(0)})
        break
    low = s.lower()
    for word, instead in vague:
        if vague_pattern(word).search(low):
            flags.append({"kind": "vague", "text": clip(s), "note": "“%s” → %s" % (word, instead)})
    ids = [m.group(0) for m in ENGINE_ID.finditer(s) if m.group(0) not in NOT_IDS and m.group(0).rstrip(":") not in own]
    if ids:
        flags.append({"kind": "leak", "text": clip(s), "note": "engine id %s: say what it is" % ", ".join(ids[:3])})
    if plain and "`" in s:
        flags.append({"kind": "leak", "text": clip(s), "note": "backticks show as backticks here: say it in words"})
    note = needs_context(s)
    if note:
        flags.append({"kind": "context", "text": clip(s), "note": note})
    return flags


def needs_context(s):
    """Why a sentence leans on context a reader without the code, the plan or the ticket lacks, or None: a formula
    (min(10s, interval), now+1h), test shorthand (6 ticks), a time as code writes it (10s), or a long time in seconds
    (3600.0 s)."""
    m = FORMULA.search(s) or TICKS.search(s)
    if m:
        return "“%s” is shorthand: say what it means in words, with its unit" % m.group(0)
    m = CODE_UNIT.search(s)
    if m:
        return "“%s”: write the unit as a word (10 seconds, 1 hour)" % m.group(0)
    for m in SECONDS.finditer(s):
        secs = float(m.group(1)) / (1000.0 if m.group(2).lower() == "ms" else 1.0)
        if secs >= LONG_SECONDS:
            return "“%s”: say a long time in minutes or hours, and what it is the time of" % m.group(0)
    return None


def prose_units(markdown):
    """(text, limit) for each piece of prose in Markdown: paragraphs and list items, table cells, and none of the
    code. Inline code becomes one word, so a path counts once and is never read as an id."""
    text = re.sub(r"^(```|~~~).*?^\1[^\n]*$", "", markdown, flags=re.M | re.S)
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"</?(?:details|summary|br|p|div|span|b|i|em|strong|code|sub|sup)[^>]*>", "\n", text)
    text = re.sub(r"`[^`\n]+`", "CODE", text)
    # A link's words and its address hold no opening mark of their own kind, so marks that never close are read once.
    text = re.sub(r"!?\[([^\[\]]*)\]\([^()]*\)", r"\1", text)
    text = re.sub(r"\*\*|__", "", text)
    units, para = [], []

    def flush():
        if para:
            units.append((" ".join(para), DESCRIPTION_WORDS))
            del para[:]
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or re.match(r"^\|?\s*:?-{3,}", line) or line.startswith(">"):
            flush()
            continue
        if line.startswith("|"):
            flush()
            units += [(c.strip(), DESCRIPTION_WORDS) for c in line.strip("|").split("|") if c.strip()]
            continue
        step = re.match(r"^\d+[.)]\s+(.*)", line)
        item = re.match(r"^[-*+]\s+(.*)", line)
        if step or item:
            flush()
            para.append((step or item).group(1))
            if step:
                units.append((para.pop(), STEP_WORDS))
            continue
        para.append(line)
    flush()
    return units


def json_strings(data, keys=None):
    """Every plain-text string in Flow's JSON: values of `keys` (PLAIN_KEYS by default), at any depth."""
    keys = PLAIN_KEYS if keys is None else keys
    if isinstance(data, dict):
        for k, v in data.items():
            if isinstance(v, str) and k in keys:
                yield v
            elif isinstance(v, (dict, list)):
                yield from json_strings(v, keys)
    elif isinstance(data, list):
        for v in data:
            yield from json_strings(v, keys)


def two_names(text, gloss):
    """A flag for each glossary term the text uses together with one of its other words."""
    flags = []
    for term, others in gloss.items():
        if not term_re(term).search(text):
            continue
        for other in others:
            m = term_re(other).search(text)
            if m:
                flags.append({"kind": "two-names", "text": clip(text[max(0, m.start() - 60):m.end() + 60]),
                              "note": "“%s” and “%s” name one thing: use “%s”"
                                      % (term, other, term)})
    return flags


def behaviour_texts(data):
    """Every behaviour in Flow's JSON, at any depth: a walkthrough row's `statement` or `situation`, and each plan
    criterion's `text`."""
    if isinstance(data, dict):
        for k, v in data.items():
            if isinstance(v, str) and k in BEHAVIOUR_KEYS:
                yield v
            elif k == "acceptance_criteria" and isinstance(v, list):
                yield from (c["text"] for c in v if isinstance(c, dict) and isinstance(c.get("text"), str))
            elif isinstance(v, (dict, list)):
                yield from behaviour_texts(v)
    elif isinstance(data, list):
        for v in data:
            yield from behaviour_texts(v)


def lint_behaviours(texts):
    """A `label` flag for each behaviour that is not a sentence about who does what: one that opens with a short
    label and a colon, or one that is mostly a quoted message."""
    flags = []
    for raw in [texts] if isinstance(texts, str) else texts:
        text = " ".join(str(raw or "").split())
        m = LABEL.match(text)
        if m and len(words(m.group(1))) <= LABEL_WORDS:
            flags.append({"kind": "label", "text": clip(text),
                          "note": "“%s:” reads as a label: write one sentence saying who does what and what happens, "
                                  "and keep the screen or role in it as words" % m.group(1)})
            continue
        quoted = sum(len(q) for q in QUOTED.findall(text))
        if text and quoted >= 0.6 * len(text):
            flags.append({"kind": "label", "text": clip(text),
                          "note": "a quoted message is not a behaviour: say who meets it and what happens; the "
                                  "message goes in the criterion's copy or the row's before and after"})
    return flags


def names_only_who(text):
    """Whether a title names only who it is about, and nothing of what happens to them: "Someone who omits the sync
    interval from the settings". "A member who invited people before now sees Invite disabled" says what changes."""
    text = " ".join(str(text or "").split())
    m = PERSONA.match(text)
    return bool(m) and not OUTCOME.search(text[m.end():])


def existing_rows(data):
    """Every case for existing users in Flow's JSON, at any depth: the rows of an `existing_users` list."""
    if isinstance(data, dict):
        for k, v in data.items():
            if k == "existing_users" and isinstance(v, list):
                yield from (r for r in v if isinstance(r, dict))
            elif isinstance(v, (dict, list)):
                yield from existing_rows(v)
    elif isinstance(data, list):
        for v in data:
            yield from existing_rows(v)


TITLE_NOTE = ("a title collapsed in a list must say who, what changes for them and what they notice (\"If you set "
              "a long sync interval like 6 hours, the app now also syncs when an order is due, not hours later\")")


def lint_titles(data):
    """A `label` flag for each title in Flow's JSON that names only who it is about (a `statement`), and for each case
    for existing users with no title of its own or one that says nothing changes for them; a `context` flag for a case
    whose before or after says what the code schedules or calls rather than what the person notices. Rows from
    before titles were asked for are only read, never checked, so this holds for what a writer writes now."""
    flags = []
    for text in json_strings(data, {"statement"}):
        if names_only_who(text):
            flags.append({"kind": "label", "text": clip(text), "note": "it names only who it is about: " + TITLE_NOTE})
    for row in existing_rows(data):
        who = " ".join(str(row.get("situation") or "").split())
        title = row.get("statement")
        if not isinstance(title, str) or not title.strip():
            flags.append({"kind": "label", "text": clip(who or str(row.get("id") or "")),
                          "note": "a case for existing users has no title (`statement`): " + TITLE_NOTE})
        elif not names_only_who(title) and not OUTCOME.search(CONDITION.sub("", " ".join(title.split()))):
            flags.append({"kind": "label", "text": clip(title),
                          "note": "it does not say what changes for them: " + TITLE_NOTE})
        for side in ("before", "after"):
            m = CODE_DOING.search(str(row.get(side) or ""))
            if m:
                flags.append({"kind": "context", "text": clip(str(row[side])),
                              "note": "“%s” is what the code does: say what the person notices (when they learn of "
                                      "it, what they see or get), and explain a setting the first time" % m.group(0)})
    return flags


def lint_units(units, plain=False, rules=None, own=frozenset()):
    vague, gloss = vague_words(rules), glossary(rules)
    own = frozenset(own)
    flags = []
    for text, limit in units:
        if plain and NOTHING.match(text):
            flags.append({"kind": "context", "text": clip(text),
                          "note": "a bare “%s” says nothing on its own: say what is true (\"The job prints nothing "
                                  "when it succeeds\")" % text.strip()})
            continue
        for s in sentences(text):
            flags += check_sentence(s, limit, plain, vague, own)
    flags += two_names("\n".join(t for t, _ in units), gloss)
    return flags


def lint_markdown(text, rules=None, own=frozenset()):
    """What the rules flag in a Markdown part: its prose, and the plain-text fields of a JSON block it ends with.
    `own`: ids the part defines itself (a plan's, defined_ids), never flagged as a leak in its prose."""
    flags = lint_units(prose_units(text), rules=rules, own=own)
    for block in re.findall(r"^```json[ \t]*\n(.*?)\n```", text, re.M | re.S):
        try:
            data = json.loads(block)
        except ValueError:
            continue
        flags += lint_units([(s, DESCRIPTION_WORDS) for s in json_strings(data)], plain=True, rules=rules)
        flags += lint_behaviours(behaviour_texts(data)) + lint_titles(data)
    return flags


def lint_plain(texts, rules=None):
    """What the rules flag in text the app shows as plain text: one string, or a list of them."""
    texts = [texts] if isinstance(texts, str) else list(texts)
    return lint_units([(t, DESCRIPTION_WORDS) for t in texts if t], plain=True, rules=rules)


def lint_json(data, keys=None, rules=None):
    return (lint_plain(list(json_strings(data, keys)), rules=rules) + lint_behaviours(behaviour_texts(data))
            + lint_titles(data))


def lint_file(path, rules=None):
    path = Path(path)
    text = path.read_text()
    if path.suffix == ".json":
        try:
            return lint_json(json.loads(text), rules=rules)
        except ValueError:
            return lint_plain(text, rules=rules)
    return lint_markdown(text, rules=rules)


def counts(flags):
    out = {k: 0 for k in KINDS}
    for f in flags:
        out[f["kind"]] = out.get(f["kind"], 0) + 1
    return out


def summary(flags):
    c = counts(flags)
    return ", ".join("%d %s" % (c[k], k) for k in KINDS if c[k]) or "nothing flagged"


def feedback(flags, limit=25):
    """What the check flagged, as a list for the writer's revision prompt; the longest list stays short."""
    lines = ["- %s: %s — “%s”" % (f["kind"], f["note"], f["text"]) for f in flags[:limit]]
    if len(flags) > limit:
        lines.append("- and %d more of the same kinds" % (len(flags) - limit))
    return "\n".join(lines)


def main(argv):
    as_json = "--json" in argv
    paths = [a for a in argv if a != "--json"]
    if not paths:
        print(__doc__.strip().splitlines()[-2].strip())
        return 2
    report = {}
    for p in paths:
        flags = lint_file(p)
        report[p] = {"counts": counts(flags), "flags": flags}
        if not as_json:
            print("%s: %s" % (p, summary(flags)))
            for f in flags:
                print("  %s: %s\n    %s" % (f["kind"], f["note"], f["text"]))
    if as_json:
        print(json.dumps(report, indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
