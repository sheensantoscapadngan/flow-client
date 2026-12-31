"""What an agent is doing, in plain words, as it happens (docs/shapes-progress.md, "The activity file").

Every unattended run Flow starts (bin/flow spawn) streams its tool's events, and each one goes through `actions` here
into the run's activity file, next to its log: `logs/<label>-<time>.activity.jsonl`, one JSON object a line,
appended and flushed as the events arrive:

    {"t": 1766052000.5, "text": "Editing orders.ts", "kind": "edit", "open": "toolu_1"}   an action
    {"t": 1766052001.2, "close": "toolu_1"}                                                 that tool call finished

`open` is the tool call's id while its result has not come yet (null for an action that is not a tool call). kind is
one of KINDS. An action from inside another tool call (a helper's, a skill run as one) also has `"in": "<that call's
id>"`, so the reader shows it rather than the call around it. lib/flowprogress.py reads the file for the card's latest action and for whether a quiet run is stuck.

The events are Claude Code's stream-json shape (system, assistant, user, result); another tool's adapter turns its
own output into that shape first (lib/flowrunners.py Runner.events), and Codex's plain output (a review run without
--json) goes through `codex_text`. This file is the one place the mapping lives: texts are plain words, never raw (no
JSON, no paths, no shell commands, no tool names): every text passes is_plain but for a file's base name, which is
shown only for a file in the card's worktrees. Stdlib only; never raises on odd input.
"""
import json
import os
import re
import shlex
import tempfile
import time

KINDS = ("read", "edit", "run", "search", "web", "browser", "say", "helper", "plan", "done", "error")
SAY_MAX = 100
# How much of an agent's own text is looked at for its first sentence.
SAY_READ = 4000
# How much of a tool call's command, path or other text is read to say what it does: what a command runs and the file
# it names are at its start, and a command that writes a file inline (a heredoc) can be as long as the file.
ARG_READ = 20000

# ------------------------------------------------------------------------------------------------ the plain-words gate

# An agent's own words (what it says, a command's description, its to-do) are a refinement, never the source: they are
# shown only when they read as plain words, else the action's structured reading is (the tool, the file as Flow names
# it). A word is letters, an apostrophe or a hyphen inside, and one stop after it: no underscore, no inner dot or
# slash, no digits, no capital after the first letter but the few acronyms a person knows.
PLAIN_TOKEN = re.compile(r"[A-Za-z][a-z’']*(?:-[a-z]+)*[,.;:]?")
ACRONYMS = {"API", "UI", "PR"}
# The machinery an agent talks about that a person has no use for.
MACHINERY = {"json", "yaml", "toml", "temp", "tmp", "stdout", "stderr", "regex", "argv", "env", "payload", "jsonl", "md"}
PLAIN_WORDS_MAX = 14


def is_plain(text):
    """Whether `text` reads as plain words a person can take in at a glance ("Running the orders tests", "Stopped:
    the sign-in has ended"): one to PLAIN_WORDS_MAX words, at most SAY_MAX characters, starting with a capital, every
    word a PLAIN_TOKEN or one of ACRONYMS, none of them MACHINERY, and no camelCase. A file name, a path, an id, a
    number, JSON or a command never is."""
    if not isinstance(text, str):
        return False
    words = text.split()
    return (1 <= len(words) <= PLAIN_WORDS_MAX and len(text) <= SAY_MAX and words[0][:1].isupper()
            and all(PLAIN_TOKEN.fullmatch(w) or w.rstrip(",.;:") in ACRONYMS for w in words)
            and not any(w.lower().rstrip(",.;:") in MACHINERY for w in words)
            and not re.search(r"[a-z][A-Z]", text))

# ------------------------------------------------------------------------------------------------ words

URL = re.compile(r"\b(?:https?|file|wss?)://([^/\s'\"`)<>]*)[^\s'\"`)<>]*")
# Anything with a slash in it, not inside a word.
SLASHED = re.compile(r"(?<![\w/.~-])[~.\w@-]*(?:/[\w@.+-]+)+/?")


def base(path):
    """A file's base name ("orders.ts" for /work/shop/src/orders.ts), or "" when there is none."""
    path = str(path or "").strip().strip("'\"`").rstrip("/")
    return path.rsplit("/", 1)[-1] if path else ""


def _path(m):
    """A file path cut to its base name. A short route or pair ("/orders/42", "and/or", "1/2") stays as it is; a home
    folder, a path with a file name or three or more folders deep is a path."""
    s = m.group(0)
    parts = [p for p in s.split("/") if p]
    if not parts:
        return s
    named = "." in parts[-1].strip(".") and not parts[-1][0].isdigit()
    if s.startswith(("~", "./", "../")) or named or len(parts) >= 3:
        return base(s)
    return s


def plain(text):
    """Text with every file path cut to its base name and every URL to its host, whitespace collapsed."""
    # An action's words are a line: what is read of a text is bounded, as the words made of it are (first_sentence).
    text = URL.sub(lambda m: m.group(1) or "a web page", str(text or "")[:SAY_READ])
    text = SLASHED.sub(_path, text)
    return " ".join(text.split())


def clip(text, size=SAY_MAX):
    text = " ".join(str(text or "").split())
    if len(text) <= size:
        return text
    cut = text[:size - 1]
    if " " in cut[size // 2:]:
        cut = cut[:cut.rindex(" ")]
    return cut.rstrip(" ,;:-") + "…"


# ------------------------------------------------------------------------------------------------ Flow's own names

# The engine's names, as app/src/shared/display.ts ENGINE_PATTERNS has them (keep the two alike): finding keys
# (BUG-1, CDX-1@8bcf29), question, scenario and item ids (Q1, T2, RP1, DC1, F3), decision subjects (plan:Q4,
# review_fix_loop:F2) and commit hashes. None of them reaches an action's words.
_PREFIX = r"(?:BUG|CDX|CNV|CON|GATE|IMP|INT|LN[A-Z]{1,2}|MNT|MRG|PLAN|QUA|ROB|SEC|SIM|TEST|UX|WRT|XR)"
_SUBJECT = (r"(?:plan-review|review_fix_loop|followup|rec|note|risk|raise|test|codex|ci|obs|walkthrough|triage|"
            r"deviation|merge|step|thread|plan):[\w@-]+")
_HASH = r"(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}"
# An action is one short line: a one-letter id (F3, R1) goes too, which display.ts keeps for a longer text. S3 stays.
_KEY = (r"(?:%s-\d+(?:@[0-9a-f]{4,})?|%s|Q\d+|T\d+|(?:AC|DC|FC|FS|FW|RK|RP)\d+|(?!S3\b)[ABCDFGJNPRSUX]\d{1,3}|%s)"
        % (_PREFIX, _SUBJECT, _HASH))
_LINK = r"(?:\s|[,;/&\u2013\u2014-]|\b(?:[Tt]o|[Ss]ee|[Aa]nd|[Oo]r|[Aa]lso|[Aa]t|[Ff]rom|[Oo]n|[Ii]n|base|commit|revision|sha)\b)*"
ID_BRACKET = re.compile(r"\s*[(\[]%s\b%s\b(?:%s\b%s\b)*%s[)\]]" % (_LINK, _KEY, _LINK, _KEY, _LINK))
ID_LABEL = re.compile(r"^\s*%s(?:\s*\([^)]{0,20}\))?(?:[:.]|\s+[·\u2013\u2014-])?\s+" % _KEY)
ID_AFTER = re.compile(r"\s+(?:for|on|in|of|from|about|see|at)\s+(?:(?:the\s+)?(?:base|commit|revision|sha)\s+)?\b%s\b"
                      r"(?:%s\b%s\b)*" % (_KEY, _LINK, _KEY))
ID_BARE = re.compile(r"\s*\b(?:(?:base|commit|revision|sha)\s+)?%s\b" % _KEY)


def unnamed(text):
    """Text without the engine's ids and commit hashes, the sentence mended: "Checked orders.js at base 7fbe269."
    reads "Checked orders.js.", "(from commit a6fc261)" and "(BUG-1, T2)" go, "F2: the total" reads "the total"."""
    s = ID_BRACKET.sub("", " ".join(str(text or "")[:SAY_READ].split()))
    s = ID_LABEL.sub("", s)
    s = ID_AFTER.sub("", s)
    s = ID_BARE.sub(" ", s)
    s = re.sub(r"\s+([.,;:!?)])", r"\1", s)
    s = re.sub(r"([(\[])\s+", r"\1", s)
    s = re.sub(r"[(\[]\s*[)\]]", "", s)
    # "and" or "or" whose ids went: "Fixed F3 and RP1." reads "Fixed."
    s = re.sub(r"(?:,\s*|\s+)(?:and|or)(?=\s*(?:[.,;:!?)]|$))", "", s)
    s = re.sub(r"^\s*(?:and|or)\s+", "", s)
    s = re.sub(r"[,;:](?:\s*[,;:])*\s*(?=[.!?]|\s*$)", "", s)
    s = re.sub(r"([,;:])(?:\s*[,;:])+", r"\1", s)
    return " ".join(s.split())


# Flow's own folders: its skills and the rules beside them. A task folder is the one above an agent's log folder
# (Writer); one under `.pending` is a task's too.
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OWN_FOLDERS = (os.path.join(ROOT, "skills") + os.sep, os.path.join(ROOT, "shared") + os.sep)
REVIEWING = re.compile(r"review|simplicity|gate|confirm|finding|security|bugs|maintainab|robust|usabil|integration|"
                       r"conventions|impact|writing")
# Flow's own files by name, each as what it is. Checked in order.
FLOW_FILES = [
    (re.compile(r"^review-common\.md$|^writing-rules\.md$"), "its review rules"),
    (re.compile(r"^manifest\.md$"), "the list of changed files"),
    (re.compile(r"^plan(?:-[\w.-]+)?\.(?:md|json)$|^plan-review[\w.-]*\.md$"), "the plan"),
    (re.compile(r"^deviations\.md$"), "what changed from the plan"),
    (re.compile(r"^confirmation-[\w.-]*\.json$|^candidates?[\w.-]*\.(?:md|json)$"), "the earlier findings"),
    (re.compile(r"^findings[\w.-]*\.(?:md|json)$|^review-[\w.-]+\.(?:md|json)$"), "the findings"),
    (re.compile(r"^test-report[\w.-]*\.(?:md|html|json)$|^test-reported[\w.-]*\.json$"), "the test report"),
    (re.compile(r"^test-record\.json$"), "the test record"),
    (re.compile(r"^test-progress\.md$"), "its test notes"),
    (re.compile(r"^[\w-]+-report\.md$|^report\.md$"), "its report"),
    (re.compile(r"^walkthrough[\w.-]*\.(?:md|json|html)$"), "the walkthrough notes"),
    (re.compile(r"^pr(?:-[\w-]+)?\.md$"), "the PR description"),
    (re.compile(r"^(?:progress|state|record|events|test-mcp)\.jsonl?$|\.activity\.jsonl$"), "its progress"),
    (re.compile(r"^(?:discuss-notes|ui-feedback|notes)\.md$"), "its notes"),
    (re.compile(r"^(?:claude|agents|gemini)\.md$"), "the repository's guidelines"),
]
# A base name that is mostly an id (a uuid, a long hash or number) says nothing: "a file".
IDLIKE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<![a-z])(?=[0-9a-f]*\d)"
                    r"(?=[0-9a-f]*[a-f])[0-9a-f]{8,}(?![a-z])|\d{9,}", re.I)


def own_file(path, task=None):
    """Flow's own file (its notes in a task folder, its skills and rules) as what it is ("the plan", "its review
    steps"), or None for any other file."""
    path = str(path or "").strip().strip("'\"`")
    name = base(path)
    low = name.lower()
    full = os.path.abspath(os.path.expanduser(path)) if path.startswith(("/", "~")) else path
    in_skills = any(full.startswith(f) for f in OWN_FOLDERS) or (low.endswith(".md") and "/skills/" in path)
    if low == "skill.md" or (in_skills and low.endswith(".md") and low not in ("review-common.md", "writing-rules.md")):
        folder = base(os.path.dirname(path)) if low == "skill.md" else os.path.splitext(name)[0]
        return "its review steps" if REVIEWING.search(folder.lower()) else "its instructions"
    for pattern, words in FLOW_FILES:
        if pattern.search(low):
            return words
    task = str(task or "")
    if in_skills or "/.pending/" in path or (task and full.startswith(task.rstrip(os.sep) + os.sep)):
        return "its notes"
    return None


# Scratch folders: what an agent puts there is its own notes, never the change's code.
TEMP = tuple(sorted({os.path.join(p, "") for d in ("/tmp", "/var/tmp", "/var/folders", tempfile.gettempdir())
                     for p in (d, os.path.realpath(d))}))


def _forms(path):
    """An absolute path as written and with its links resolved (/tmp is /private/tmp on a Mac)."""
    return {os.path.join(path, ""), os.path.join(os.path.realpath(path), "")}


def in_roots(path, roots):
    """Whether `path` is in one of `roots` (the card's worktrees). A relative path is where the agent runs, its
    worktree, unless it climbs out of it."""
    path = str(path or "").strip().strip("'\"`")
    if not any(roots or ()):
        return False
    if not path.startswith(("/", "~")):
        return not (path == ".." or path.startswith("../") or "/../" in path)
    full = os.path.abspath(os.path.expanduser(path))
    mine = _forms(full)
    return any(m.startswith(r) for r in (f for root in roots if root for f in _forms(os.path.abspath(str(root))))
               for m in mine)


def file_words(path, task=None, roots=None):
    """(words, own) for a file as an action names it. `own`: the file is not the change's code, so an action on it
    is Flow's or the agent's own bookkeeping. Flow's own file is what it is ("the plan"), a scratch file "its notes";
    any other is named by its base name only inside `roots`, the card's worktrees (which win over a scratch folder:
    a test's card lives in one), and else is "a file". One whose name is an id is "a file" too.
    With no roots known (a run outside a card), a file is named unless it is in a hidden folder (a tool's settings,
    ~/.config): a guess, kept only where it is safe."""
    # A worktree inside the task folder (a chat reading a branch) is the code, not Flow's notes.
    path = str(path or "")[:ARG_READ]
    own = own_file(path, None if roots and in_roots(path, roots) else task)
    if own:
        return own, True
    path = path.strip().strip("'\"`")
    full = os.path.abspath(os.path.expanduser(path)) if path.startswith(("/", "~")) else None
    if roots is None or not in_roots(path, roots):
        if full and any(f.startswith(TEMP) for f in _forms(full)):
            return "its notes", True
        if roots is not None:
            return "a file", True
        if full and any(p.startswith(".") and p not in (".", "..") for p in full.split(os.sep)):
            return "a file", True
    name = base(path)
    if not name or IDLIKE.search(os.path.splitext(name)[0]):
        return "a file", False
    return name, False


# Flow's own file names inside a sentence, after plain() cut paths to base names.
NAMED_FILE = re.compile(r"(?:\bthe\s+)?(?<![\w/.-])([\w.-]+\.(?:md|json|jsonl|html))\b", re.I)


def own_words(text):
    """A sentence with Flow's own files named as what they are and its skills as steps: "Read the confirm-findings
    skill body" reads "Read its review steps", "review-bugs.md" reads "the findings"."""
    def named(m):
        own = own_file(m.group(1))
        if own:
            return own
        if IDLIKE.search(os.path.splitext(m.group(1))[0]):
            return "a file"
        return m.group(0)
    text = NAMED_FILE.sub(named, str(text or "")[:SAY_READ])

    def skill(m):
        # A skill's name ("confirm-findings", "maintainability"); "Read skill, plan" is no name, and stays.
        word = m.group(1).lower()
        if "-" not in word and not REVIEWING.search(word):
            return m.group(0)
        return "its review steps" if REVIEWING.search(word) else "its instructions"
    text = re.sub(r"\b(?:(?:the|its|a|this)\s+)?(?:requested\s+)?([\w-]+)\s+skill(?:'s|’s)?\b"
                  r"(?:\s+(?:body|instructions|text|file|tail|steps))?", skill, text)
    text = re.sub(r"\b(?:the\s+)?manifest(?:\s+files)?\b",
                  lambda m: "changed files" if m.group(0).endswith("files") else "the list of changed files", text)
    text = re.sub(r"\b(?:the\s+)?pending(?:\s+findings)?\s+folder\b", "its notes folder", text)
    text = re.sub(r"\b(?:the\s+)?task folder\b", "its notes", text)
    text = re.sub(r"\b(?:the\s+)?autofix\s+report\b", "its report", text)
    text = re.sub(r"\borigin/HEAD\b|\borigin/[\w./-]+|\bthe default branch\b", "the base branch", text)
    text = re.sub(r"\b[\w./-]+\.\.\.?HEAD\b", "the change", text)
    text = re.sub(r"\bHEAD(?:~\d+|\^+)(?![\w/])", "an earlier commit", text)
    text = re.sub(r"\bHEAD(?![\w/~^])", "the latest commit", text)
    text = re.sub(r"\bvs\.?(?=\s)", "against", text)
    return text


FENCE = re.compile(r"```.*?(?:```|\Z)|~~~.*?(?:~~~|\Z)", re.S)
LEAD = re.compile(r"^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)+")
SENTENCE = re.compile(r"(?<=[^\s.][.!?…])[\"')\]]?\s+(?=\S)")
ABBREV = re.compile(r"\b(?:e\.g|i\.e|etc|vs|cf|approx|incl)\.$", re.I)


def first_sentence(text):
    """The first sentence of an agent's own words, markdown and code stripped, at most SAY_MAX characters, or None
    when there are no words (only code, JSON, a table)."""
    if not isinstance(text, str):
        return None
    text = FENCE.sub("\n", text[:SAY_READ])
    lines = [l.strip() for l in text.splitlines()]
    # A heading says less than the sentence under it: it counts only when there is nothing else.
    # A title in plain form ("Simplicity gate" over its text) counts as one too.
    titled = [bool(l) and (l.startswith("#") or heading(l)) for l in lines] if len([l for l in lines if l]) > 1 else \
        [l.startswith("#") for l in lines]
    lines = [l for l, h in zip(lines, titled) if not h] + [l for l, h in zip(lines, titled) if h]
    for line in lines:
        if not line or line[0] in "|{[<" or re.match(r"^[-=_*~`#\s]+$", line):
            continue
        line = LEAD.sub("", line)
        line = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", line)             # links and images: their words
        line = re.sub(r"`+([^`]*)`+", r"\1", line)                           # inline code: its words
        line = re.sub(r"(\*\*|__|~~)(.+?)\1", r"\2", line)                   # bold, strikethrough
        line = re.sub(r"(?<![\w*])([*_])(?=\S)(.+?)(?<=\S)\1(?![\w*])", r"\2", line)  # italics
        line = re.sub(r"</?[A-Za-z][^>]*>", "", line)
        line = line.replace("`", "")
        # Flow's own files by their whole path first (a skill's folder says which steps they are), then the rest.
        line = SLASHED.sub(lambda m: own_file(m.group(0)) or m.group(0), line)
        line = unnamed(own_words(plain(line)))
        if not re.search(r"[^\W\d_]", line):
            continue
        for m in SENTENCE.finditer(line):
            if not ABBREV.search(line[:m.start()]):
                line = line[:m.start()].rstrip()
                break
        line = line.rstrip(" :,;")
        return clip(line) or None
    return None


# ------------------------------------------------------------------------------------------------ commands

SHELLS = {"sh", "bash", "zsh", "dash", "fish"}
TEST_TOOLS = {"pytest", "py.test", "vitest", "jest", "mocha", "ava", "rspec", "phpunit", "karma", "cypress", "tap",
              "nosetests", "tox", "nox"}
TEST_VERBS = {"test", "t", "e2e", "spec"}
JS_PMS = {"npm", "yarn", "pnpm", "bun"}
READERS = {"cat", "head", "tail", "less", "more", "nl", "bat", "sed", "awk", "wc", "jq", "od", "xxd"}
SEARCHERS = {"grep", "egrep", "rg", "ag", "ack", "find", "fd", "ls", "tree", "locate"}
BUILDERS = {"tsc", "webpack", "esbuild", "rollup", "parcel", "vite", "next", "swc"}


def unwrap(command):
    """The command a shell wrapper runs (`/bin/zsh -lc 'npm test'` is `npm test`), as one string."""
    command = str(command or "")[:ARG_READ].strip()
    for _ in range(3):
        try:
            words = shlex.split(command)
        except ValueError:
            return command
        if len(words) >= 3 and base(words[0]) in SHELLS and re.match(r"^-[a-z]*c[a-z]*$", words[1]):
            command = words[2]
            continue
        break
    return command


def segments(command):
    """Each simple command in a shell line, as its words without leading variable assignments or sudo."""
    out = []
    for part in re.split(r"&&|\|\||;|\||\n", command[:ARG_READ]):
        try:
            words = shlex.split(part, comments=True)
        except ValueError:
            words = part.split()
        words = [w for w in words if not re.match(r"^\d?[<>]", w)]  # redirections are not arguments
        while words and (re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]) or words[0] in ("sudo", "env", "time",
                                                                                           "command", "exec", "nice")):
            words = words[1:]
        if words:
            out.append(words)
    return out


def _file_arg(words):
    """The file a reading command reads: its last argument that looks like a file (not a flag or a sed script)."""
    for w in reversed(words[1:]):
        # A brace list of files ("/flow/{skills/review-bugs/SKILL.md,shared/review-common.md}"): its first.
        w = re.sub(r"\{([^{},]+),[^{}]*\}", r"\1", w)
        if w.startswith("-") or re.match(r"^(?:\d+(?:,\d+)?|\$)[pd]?$|^s(.).*\1.*\1\w*$", w) or "{" in w or " " in w:
            continue
        if "." in base(w).strip(".") or "/" in w:
            return w
    return None


def _kind_of(words, task=None, roots=None):
    """(kind, text) for one simple command's words, or None when it says nothing particular. `task`: the task folder,
    whose files are Flow's own; `roots`: the card's worktrees (file_words)."""
    tool = base(words[0])
    rest = words[1:]
    sub = rest[0] if rest else ""
    if tool in ("python", "python3", "python2", "py"):
        if rest[:2] in (["-m", "pytest"], ["-m", "unittest"], ["-m", "nose"]) or any(
                re.search(r"(?:^|/)tests?/[^/]*\.py$|(?:^|/)test_[^/]*\.py$|_test\.py$|(?:^|/)run_tests?\.py$", a)
                for a in rest if not a.startswith("-")):
            return "run", "Running the tests"
        if rest[:2] in (["-m", "pip"],) and "install" in rest:
            return "run", "Installing packages"
        return None
    if tool in TEST_TOOLS or (tool == "playwright" and sub == "test"):
        return "run", "Running the tests"
    if tool in JS_PMS or tool in ("npx", "pnpx", "bunx"):
        args = [a for a in rest if not a.startswith("-")]
        if tool in ("npx", "pnpx", "bunx") or args[:1] in (["exec"], ["dlx"]):
            args = args[1:] if args[:1] in (["exec"], ["dlx"]) else args
            first = base(args[0]) if args else ""
            if first in TEST_TOOLS or first == "playwright" and "test" in args:
                return "run", "Running the tests"
            if first in BUILDERS:
                return "run", "Building the app"
            return None
        verb = args[0] if args else ("install" if tool == "yarn" else "")
        script = args[1] if verb == "run" and len(args) > 1 else verb
        if verb in ("install", "i", "ci", "add") or (tool == "yarn" and not args):
            return "run", "Installing packages"
        if script in TEST_VERBS or re.match(r"^(?:test|e2e)(?:[:_-]|$)", script):
            return "run", "Running the tests"
        if re.match(r"^build(?:[:_-]|$)", script):
            return "run", "Building the app"
        return None
    if tool in ("pip", "pip3", "poetry", "bundle", "gem", "composer", "brew", "apt", "apt-get", "uv", "pipenv"):
        if sub in ("install", "add", "sync", "require") or (tool == "uv" and rest[:2] == ["pip", "install"]):
            return "run", "Installing packages"
        if tool == "uv" and sub == "run":
            return _kind_of(rest[1:], task, roots) if len(rest) > 1 else None
        return None
    if tool in ("go", "cargo", "mvn", "gradle", "gradlew", "dotnet", "mix", "swift", "deno", "make", "just"):
        if sub in ("test", "check") and tool in ("make", "just") or sub == "test":
            return "run", "Running the tests"
        if sub in ("build", "package", "compile", "assemble") or tool in ("make", "just") and (not sub or sub in ("all", "build")):
            return "run", "Building the app"
        if sub in ("get", "fetch") or rest[:2] == ["mod", "download"]:
            return "run", "Installing packages"
        return None
    if tool in BUILDERS and tool != "next" or tool == "next" and sub == "build" or tool == "vite" and sub == "build":
        return "run", "Building the app"
    if tool in ("docker", "podman") and "build" in rest:
        return "run", "Building the app"
    if tool == "git":
        args = [a for a in rest if not a.startswith("-")]
        verb = args[0] if args else ""
        if verb in ("commit", "add", "rm", "mv", "restore", "stash"):
            return "run", "Committing"
        if verb in ("grep", "ls-files"):
            return "search", "Searching the code"
        return "run", "Checking the history"
    if tool == "apply_patch":
        return "edit", "Editing the code"
    if tool in ("sed", "perl") and any(re.match(r"^-[a-zA-Z]*i", w) for w in rest) or tool == "tee" and rest:
        return "edit", editing(_file_arg(words), task, roots)
    if tool in READERS:
        return "read", reading(_file_arg(words), task, roots)
    if tool in SEARCHERS:
        return "search", "Searching the code"
    return None


# Most telling first: a line that installs and then tests is running the tests; one that writes a file and then shows
# the diff is editing it.
RANK = {"Running the tests": 0, "Building the app": 1, "Installing packages": 2, "edit": 3, "Committing": 4}
# Output written to a file (`printf ... >> orders.ts`), not to /dev/null or another stream.
REDIRECT = re.compile(r"(?<![<>&\d])\d?>{1,2}\s*(?!&|/dev/)([\w./~@+-]*\w)")


def reading(path, task=None, roots=None):
    """"Reading orders.ts", "Reading the plan" (Flow's own file), "Reading a file"."""
    return "Reading %s" % file_words(path, task, roots)[0] if path else "Reading a file"


def editing(path, task=None, roots=None):
    """"Editing orders.ts"; a file that is not the change's code is written ("Writing its report", "Writing its
    notes" for a scratch file), never edited code."""
    if not path:
        return "Editing a file"
    words, own = file_words(path, task, roots)
    return ("Writing %s" if own else "Editing %s") % words


def _paths(words):
    """The paths a simple command names beyond its tool (an argument, a flag's value, where it goes with cd) that
    could be outside the change's code: absolute, in the home folder, climbing out, or Flow's .pending."""
    out = []
    for w in words[1:]:
        for p in ([w.split("=", 1)[1]] if w.startswith("-") and "=" in w else [] if w.startswith("-") else [w]):
            if "://" not in p and (p.startswith(("/", "~", "../")) or "/.pending/" in p or p.startswith(".pending/")):
                out.append(p)
    return out


def command_reading(command, task=None, roots=None):
    """(kind, text, own) for a shell command, by what it runs (never the command itself). `own`: it names a file
    or a path that is not the change's code (Flow's own, its task folder, a scratch folder, .pending, anywhere outside
    `roots`), so what it is doing is said by this reading, never by the agent's description of it."""
    command = unwrap(command)
    patched = re.search(r"\*\*\* (?:Update|Add) File: (\S+)", command)
    if patched:
        return ("edit", editing(patched.group(1), task, roots), file_words(patched.group(1), task, roots)[1])
    parts = segments(command)
    found = [k for k in (_kind_of(w, task, roots) for w in parts) if k]
    written = [m.group(1) for m in REDIRECT.finditer(re.sub(r"'[^']*'|\"[^\"]*\"", "''", command))]
    found += [("edit", editing(w, task, roots)) for w in written[:1] if "." in base(w)]
    named = written + [p for w in parts for p in _paths(w) + ([_file_arg(w)] if _file_arg(w) else [])]
    own = any(file_words(p, task, roots)[1] for p in named)
    if not found:
        return "run", "Running a command", own
    kind, text = min(found, key=lambda k: (RANK.get(k[1], RANK.get(k[0], 9)), found.index(k)))
    return kind, text, own


# ------------------------------------------------------------------------------------------------ tools

BROWSER = re.compile(r"^mcp__(?:claude-in-chrome|playwright|chrome[\w-]*|browser[\w-]*|puppeteer)__|^chrome\.", re.I)


def todo_text(inp):
    todos = inp.get("todos") if isinstance(inp, dict) else None
    if not isinstance(todos, list):
        return None
    for t in todos:
        if isinstance(t, dict) and t.get("status") == "in_progress":
            return agent_words(first_sentence(str(t.get("activeForm") or t.get("content") or "")))
    return None


# The verbs a command's description starts with ("Run the unit tests"), said as what it is doing ("Running the unit
# tests"), like every other action. A few read better as another word.
VERBS = {"add", "analyse", "analyze", "apply", "build", "call", "capture", "check", "clean", "collect", "commit",
         "compare", "compile", "confirm", "copy", "count", "create", "delete", "diff", "display", "download", "dump",
         "edit", "ensure", "examine", "execute", "exercise", "extract", "fetch", "find", "fix", "format", "gather",
         "generate", "get", "grep", "inspect", "install", "kill", "launch", "lint", "list", "load", "locate", "look",
         "make", "measure", "merge", "move", "open", "parse", "patch", "ping", "prepare", "print", "probe", "pull",
         "push", "query", "re-run", "read", "rebuild", "record", "remove", "rename", "render", "replace", "reproduce",
         "rerun", "reset", "restart", "restore", "retry", "review", "run", "sample", "save", "scan", "search", "see",
         "seed", "serve", "set", "show", "simulate", "spot-check", "start", "stop", "tail", "test", "time", "trace",
         "try", "type-check", "typecheck", "update", "upload", "use", "validate", "verify", "view", "wait", "watch",
         "write"}
VERB_WORDS = {"diff": "comparing", "grep": "searching", "see": "seeing", "re-run": "re-running", "rerun": "rerunning",
              "spot-check": "spot-checking", "type-check": "type-checking", "typecheck": "type-checking"}
DOUBLED = {"run", "get", "set", "stop", "put", "cut", "plan", "scan", "skip", "drop", "log", "tag", "pin", "trim",
           "map", "ship", "step", "wrap", "swap", "chop", "shop", "begin"}
# What an action's leading word says it is, for a description whose command alone would say otherwise.
SAID_KINDS = {"running": "run", "rerunning": "run", "re-running": "run", "installing": "run", "building": "run",
              "committing": "run", "reading": "read", "showing": "read", "viewing": "read", "printing": "read",
              "editing": "edit", "writing": "edit", "patching": "edit", "fixing": "edit", "searching": "search",
              "finding": "search", "listing": "search", "locating": "search", "grepping": "search"}
# Words that leave a description internal even in -ing form: a skill, a ref, Flow's own folders and tools, code.
# Verbs that are as often a thing ("and test files", "and diff stat"): only the first word of a description is taken
# for a verb among them.
NOUN_TOO = {"test", "time", "record", "diff", "list", "review", "set", "trace", "view", "watch", "fix", "build",
            "update", "count", "print", "copy", "edit", "merge", "patch", "query", "scan", "search", "dump", "load"}
INTERNAL = re.compile(r"\b(?:npm|npx|pnpm|yarn|node|git|pytest|vitest|jest|grep|sed|awk|cat|curl|jq|python3?|"
                      r"skills?|origin|HEAD|candidates?|stages?|lanes?|subagents?|prompts?|codex|claude|antigravity|gemini|"
                      r"flow|autofix|worktrees?|\.pending|repo-?root)\b|[`${}<>|]|\s--?\w|\w\.\.\.?\w|"
                      r"\b[\w-]+\.(?:md|json|jsonl)\b", re.I)
# (summarise-chat is a skill Flow no longer has: logs and messages from before still name it.)
SKILL_NAMES = re.compile(r"\b(?:walkthrough-doc|raise-pr|triage-findings|draft-[a-z]+|plain-words|explain-failure|"
                         r"glance-pr|address-comments|check-decision|confirm-findings|implement-plan|plan-task|"
                         r"simplicity-gate|same-finding|same-meaning|second-look|summarise-chat|link-behaviours|"
                         r"stack-init|walk-review|private-details|"
                         r"discuss-change|ui-review|flow-repair|code-review|review-[a-z-]+)\b")


def agent_words(said):
    """The agent's own words (what it says, a command's description, its to-do) when they may be shown, else None:
    plain (is_plain), and, the second net, naming nothing internal (a tool, a skill, Flow's machinery)."""
    if not is_plain(said) or INTERNAL.search(said) or SKILL_NAMES.search(said):
        return None
    return said


def _ing(word):
    low = word.lower()
    if low in VERB_WORDS:
        out = VERB_WORDS[low]
    elif low in DOUBLED:
        out = low + low[-1] + "ing"
    elif low.endswith("ie"):
        out = low[:-2] + "ying"
    elif low.endswith("e") and not low.endswith(("ee", "ye", "oe")):
        out = low[:-1] + "ing"
    else:
        out = low + "ing"
    return out[:1].upper() + out[1:] if word[:1].isupper() else out


def described(text):
    """A command's description as an action ("Run the unit tests" reads "Running the unit tests"; "Read the
    confirm-findings skill body" reads "Reading its review steps"), or None when it says nothing plain (is_plain, and
    nothing internal besides): it then goes by the command."""
    said = first_sentence(text) if isinstance(text, str) else None
    if not said:
        return None
    words = said.split(" ")
    if words[0].lower() in VERBS:
        words[0] = _ing(words[0])
        # The verbs it goes on to, in a list ("Run tests and probe edge cases"): the same mood.
        for i in range(1, len(words)):
            prev = words[i - 1]
            if words[i].lower() in VERBS and words[i].lower() not in NOUN_TOO and (
                    prev.endswith(",") or prev.lower() in ("and", "then", "or")):
                words[i] = _ing(words[i])
        said = " ".join(words)
    return agent_words(said)


def tool_action(name, inp, task=None, roots=None):
    """(kind, text) for one tool call. `task`: the task folder, whose files are Flow's own; `roots`: the card's
    worktrees, the only folders whose files are named (file_words)."""
    name = str(name or "")
    inp = {k: v[:ARG_READ] if isinstance(v, str) else v for k, v in inp.items()} if isinstance(inp, dict) else {}
    path = inp.get("file_path") or inp.get("notebook_path") or inp.get("path")
    if name == "Read":
        return "read", reading(path, task, roots)
    if name in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        return "edit", editing(path, task, roots)
    if name == "Bash":
        kind, text, own = command_reading(inp.get("command"), task, roots)
        said = None if own else described(inp.get("description"))
        if not said:
            return kind, text
        return SAID_KINDS.get(said.split(" ", 1)[0].lower(), kind), said
    if name in ("Grep", "Glob", "LS"):
        return "search", "Searching the code"
    if name == "WebSearch":
        return "web", "Searching the web"
    if name == "WebFetch":
        return "web", "Reading a web page"
    if BROWSER.match(name):
        return "browser", "Using the app in the browser"
    if name in ("Task", "Agent"):
        return "helper", "Handing part of it to a helper"
    if name == "TodoWrite":
        return "plan", todo_text(inp) or "Updating its plan"
    if name in ("BashOutput", "TaskOutput", "Monitor", "KillShell", "KillBash", "TaskStop"):
        return "run", "Checking on a command"
    if name == "Skill":
        # A skill run is the steps it follows; its own actions come as it goes (`in`, see actions()).
        skill = str(inp.get("skill") or inp.get("name") or inp.get("command") or "")
        return "plan", "Following the review steps" if REVIEWING.search(skill.lower()) else "Following its instructions"
    if name == "ToolSearch":
        return "helper", "Getting a tool ready"
    if name == "ReportFindings":
        return "say", "Writing up what it found"
    if name.startswith("mcp__"):
        return "run", "Using a connected tool"
    return "run", "Working"


# ------------------------------------------------------------------------------------------------ errors

ERROR_WORDS = {"signin": "Stopped: the sign-in has ended", "limit": "Stopped: the usage limit is reached",
               "model": "Stopped: the model isn't available", "overloaded": "Stopped: the service is too busy",
               "timeout": "Stopped: the service timed out", "root": "Stopped: it can't run as root here"}


def error_words(text, tool=None):
    """An error a run ended on, in plain words: what it was when Flow knows (lib/flowfailure.py), else that it stopped."""
    text = str(text or "")
    if re.match(r"^\W*Reconnecting\b", text):
        return "Reconnecting to the service"
    try:
        import flowfailure
        code, _ = flowfailure.cause(text, tool)
    except Exception:  # noqa: BLE001 - a missing or changed helper only loses the detail
        code = None
    return ERROR_WORDS.get(code, "Stopped on an error")


# ------------------------------------------------------------------------------------------------ the mapping

# The tools by name: an action never says which tool runs it.
TOOL_NAME = re.compile(r"\b(?:codex|claude|antigravity|gemini)\b", re.I)


def actions(ev, state=None):
    """The activity lines for one Claude-shaped event, without their time: actions ({text, kind, open}) and closes
    ({close: id}). `state` is a dict kept across one run's events: the tool calls still open (state["open"]), the
    task folder (state["task"]), whose files are Flow's own, and the card's worktrees (state["roots"]), the only
    folders whose files are named; without them, file_words guesses where it is safe.
    Every text is plain (is_plain), but a file's base name inside the card's worktrees: the agent's own words that
    are not are left out, for the action's structured reading.

    An event from inside a tool call (a helper's, or a skill run as one: its `parent_tool_use_id`) marks its actions
    `in` that call: the reader shows them, not the call around them, as what the agent is doing."""
    state = {} if state is None else state
    opened = state.setdefault("open", [])
    if not isinstance(ev, dict):
        return []
    kind = ev.get("type")
    out = []
    msg = ev.get("message") if isinstance(ev.get("message"), dict) else {}
    content = msg.get("content")
    parent = ev.get("parent_tool_use_id")
    inside = {"in": str(parent)} if parent not in (None, "") else {}
    if kind == "assistant":
        # Claude Code's own error put as a message ("Not logged in · Please run /login"): not the agent's words; the
        # result that follows says it in plain words.
        synthetic = bool(ev.get("is_api_error_message") or ev.get("error") or msg.get("model") == "<synthetic>")
        for c in content if isinstance(content, list) else []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "text" and synthetic:
                continue
            if c.get("type") == "text":
                said = agent_words(first_sentence(c.get("text")))
                if said:
                    out.append(dict({"text": said, "kind": "say", "open": None}, **inside))
            elif c.get("type") == "tool_use":
                k, text = tool_action(c.get("name"), c.get("input"), state.get("task"), state.get("roots"))
                tid = str(c["id"]) if c.get("id") not in (None, "") else None
                if tid and tid not in opened:
                    opened.append(tid)
                out.append(dict({"text": text, "kind": k, "open": tid}, **inside))
    elif kind == "user":
        for c in content if isinstance(content, list) else []:
            if isinstance(c, dict) and c.get("type") == "tool_result" and c.get("tool_use_id") not in (None, ""):
                tid = str(c["tool_use_id"])
                if tid in opened:
                    opened.remove(tid)
                out.append({"close": tid})
    elif kind == "result":
        out += [{"close": tid} for tid in opened]
        del opened[:]
        failed = ev.get("is_error") or (ev.get("subtype") not in (None, "success"))
        if failed:
            errors = ev.get("errors") if isinstance(ev.get("errors"), list) else []
            why = ev.get("result") if isinstance(ev.get("result"), str) else "\n".join(str(e) for e in errors)
            out.append({"text": error_words(why, state.get("tool")), "kind": "error", "open": None})
        else:
            out.append({"text": "Finished", "kind": "done", "open": None})
    return out


def card_roots(task):
    """The card's worktrees, from its task folder's state.json (`worktree`, and each linked repository's), or None
    when the folder has none to read (a run outside a card)."""
    if not task:
        return None
    try:
        with open(os.path.join(str(task), "state.json"), encoding="utf-8") as fh:
            state = json.load(fh)
    except (OSError, ValueError, TypeError):
        return None
    if not isinstance(state, dict):
        return None
    linked = state.get("linked") if isinstance(state.get("linked"), list) else []
    roots = [state.get("worktree")] + [l.get("worktree") for l in linked if isinstance(l, dict)]
    return [r for r in roots if isinstance(r, str) and r]


class Writer:
    """The activity file of one run: each event's lines appended and flushed as they come. Never raises."""

    def __init__(self, path, tool=None, clock=time.time, roots=None, append=False):
        """`roots`: the card's worktrees, whose files alone are named (file_words); by default the ones its task
        folder's state.json names. `append`: the file is a run's that is already being written (say)."""
        self.path, self.clock = str(path), clock
        # The task folder holds the log folder: its files are Flow's own notes, named as what they are.
        logs = os.path.dirname(os.path.abspath(self.path))
        task = os.path.dirname(logs) if os.path.basename(logs) == "logs" else None
        self.state = {"tool": tool, "task": task, "roots": list(roots) if roots is not None else card_roots(task)}
        self.fh, self.started = None, append
        # Reads the same events as they come (the run's reported model, lib/flowmodels.py Reported.event), or None.
        self.watch = None

    def write(self, rec):
        try:
            if self.fh is None:
                # A run's own file, started afresh as its log is (a run of the same step in the same second has the
                # same name).
                self.fh = open(self.path, "a" if self.started else "w", encoding="utf-8")
                self.started = True
            self.fh.write(json.dumps(dict({"t": round(self.clock(), 3)}, **rec), ensure_ascii=False) + "\n")
            self.fh.flush()
            return True
        except (OSError, ValueError, TypeError):
            return False

    def event(self, ev):
        if self.watch is not None:
            self.watch(ev)
        try:
            recs = actions(ev, self.state)
        except Exception:  # noqa: BLE001 - an event Flow can't read is left out, never the run
            recs = []
        for rec in recs:
            self.write(rec)

    def line(self, raw, convert=None):
        """One line the tool printed: through `convert` (a runner's events(line, state)) when given, else as JSON.
        Returns its events."""
        if convert is not None:
            try:
                evs = convert(raw, self.state.setdefault("runner", {}))
            except Exception:  # noqa: BLE001
                evs = []
        else:
            try:
                evs = [json.loads(raw)]
            except ValueError:
                evs = []
        evs = [ev for ev in evs or [] if isinstance(ev, dict)]
        for ev in evs:
            self.event(ev)
        return evs

    def end(self):
        """The run is over: every tool call still open is closed."""
        for tid in list(self.state.get("open") or []):
            self.write({"close": tid})
        self.state["open"] = []
        if self.fh is not None:
            try:
                self.fh.close()
            except OSError:
                pass
            self.fh = None


def path_for(log):
    """The activity file of the run whose log is `log`: logs/<label>-<time>.activity.jsonl."""
    root, _ = os.path.splitext(str(log))
    return root + ".activity.jsonl"


def say(logs, label, text, kind="error"):
    """A line Flow itself says on a run under way that it does not drive (lib/flowmcpwatch.py: the test browser
    restarted during a test pass): appended to the newest activity file of the runs labelled `label` in the folder
    `logs`, as an action that is not a tool call. Only plain words (is_plain) are written: any other text is left out.
    Returns whether it was written. Never raises."""
    if kind not in KINDS or not is_plain(text):
        return False
    name = re.compile(r"^%s-\d{8}-\d{6}\.activity\.jsonl$" % re.escape(label))
    try:
        runs = [e for e in os.scandir(logs) if name.match(e.name)]
        newest = max(runs, key=lambda e: e.stat().st_mtime).path if runs else None
    except OSError:
        newest = None
    if not newest:
        return False
    writer = Writer(newest, roots=[], append=True)
    written = writer.write({"text": text, "kind": kind, "open": None})
    writer.end()
    return written


# ------------------------------------------------------------------------------------------------ Codex, plain

HEADINGS_MAX = 3
# Words a sentence has and a title does not: a person, a verb that says something happened or is so.
SENTENCE_WORDS = re.compile(r"\b(?:i|i[’']m|i[’']ll|i[’']ve|i[’']d|we|it|it[’']s|they|this|there|is|are|was|were|"
                            r"has|have|had|will|can|could|should|would|does|do|did|found|finds|passes|passed|fails|"
                            r"failed|looks?|needs?|reviewed|checked|ran|no|not|none)\b", re.I)


def heading(line):
    """Whether a line of a message is only its title: a markdown heading, a short line in title form that says
    nothing happened ("Simplicity gate", "Open bug review"), or a short one naming the tool."""
    s = line.strip()
    if s.startswith("#"):
        return True
    s = re.sub(r"[*_`]", "", s).strip()
    words = s.split()
    if not words or len(words) > 6 or re.search(r"[.!?:;…]$", s):
        return False
    return bool(TOOL_NAME.search(s)) or (s[:1].isupper() and not SENTENCE_WORDS.search(s))


CODEX_DONE = re.compile(r"^\s*(?:succeeded|exited -?\d+|failed|declined)\b.*\bin \d+(?:\.\d+)?m?s:?\s*$")
CODEX_FILE = re.compile(r"^\s*([MADR])\s+(\S.*)$")


def codex_text(line, state):
    """Claude-shaped events for one line of what `codex exec` prints without --json (a review: its session, on
    stderr, in its own words): its messages ("codex", then the text), commands ("exec", then the command, then
    "succeeded in 3ms:" or "exited 1 in 3ms:") and file changes ("file update:", then "M path" lines)."""
    text = line.rstrip("\n")
    word = text.strip()
    want = state.get("want")
    n = state["n"] = state.get("n", 0) + 1
    if word == "tokens used":
        # Its last words on a turn that finished.
        state["want"] = None
        return [{"type": "result", "subtype": "success", "is_error": False}]
    if word.startswith("ERROR:"):
        state["want"] = None
        return [{"type": "result", "subtype": "error", "is_error": True, "result": word[len("ERROR:"):].strip()}]
    if word in ("codex", "exec", "file update", "file update:", "thinking") or re.match(r"^apply_patch\b.*:$", word):
        state["want"] = "say" if word == "codex" else "cmd" if word == "exec" else "file" if (
            word.startswith("file update") or word.startswith("apply_patch")) else None
        return []
    if want == "say" and word:
        if heading(word):
            # A message's title ("# Security review") is not what it is doing: its first sentence under it is, a
            # few lines on at most.
            state["heads"] = state.get("heads", 0) + 1
            if state["heads"] >= HEADINGS_MAX:
                state["want"], state["heads"] = None, 0
            return []
        state["want"], state["heads"] = None, 0
        return [{"type": "assistant", "message": {"content": [{"type": "text", "text": word}]}}]
    if want == "cmd" and word:
        state["want"] = None
        cmd = re.sub(r"\s+in\s+\S+$", "", word)
        state["exec"] = "x%d" % n
        return [{"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": state["exec"], "name": "Bash", "input": {"command": cmd}}]}}]
    if state.get("exec") and CODEX_DONE.match(text):
        tid, state["exec"] = state["exec"], None
        return [{"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid}]}}]
    if want == "file":
        m = CODEX_FILE.match(text)
        if m:
            tid = "f%d" % n
            return [{"type": "assistant", "message": {"content": [
                {"type": "tool_use", "id": tid, "name": "Edit", "input": {"file_path": m.group(2).strip()}}]}},
                {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": tid}]}}]
        if word:
            state["want"] = None
    return []
