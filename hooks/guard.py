#!/usr/bin/python3
"""PreToolUse guard for the agents Flow starts.

Two rules (app/docs/design.md section 52):

  Flow's records change only through Flow. For every agent: the files Flow keeps of a card (its state, decisions,
  findings, plan, conversations), other cards' folders and Flow's own settings are never edited directly, by a file
  tool or by a command, and the `flow` commands that decide, approve, post or finish are Flow's to run
  (kept_by_flow, check_records, check_flow). A step still writes what it is told to write (CARD_OPEN).
  Unattended work stays inside its change: no pushing, posting, signing in, or Docker beyond its own slot. Not in the
  chat on the person's own change (FLOW_CHAT), where they asked: there only the first rule holds, the keys they gave
  stay out of sight, and the change's folder stays on its branch.

It is a tripwire against a misread task or injected instructions, not a sandbox: shell parsing is best effort.

Claude Code runs it as its PreToolUse hook. Antigravity runs it as one too, in that tool's own words (`--antigravity`;
lib/flowrunners.py Antigravity attaches it): the same checks, plus `--read-only` for a step that may change nothing,
where only the tools and commands named here run (with `--server=NAME` for each MCP server it may use), and `--no-web`
for one on someone else's code that doesn't search.
"""
import glob
import json
import os
import re
import shlex
import subprocess
import sys
import time

SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", ";;", "|&"}
REDIRECTS = {">", ">>", "<", ">&", "&>", "<<", "<<<", ">|", "&>>"}

# What runs the command after it, by name: its own flags that take the next word, and how many words of its own come
# before that command (timeout's seconds). strip_wrappers takes them off, so every check reads the command itself.
WRAPPERS = {
    "sudo": ("-u -g -h -p -C -T -R -D -r -t -U --user --group --host --prompt --chdir --chroot --role --type "
             "--close-from --command-timeout --other-user", 0),
    "doas": ("-u -C", 0), "nohup": ("", 0), "builtin": ("", 0), "command": ("", 0), "exec": ("-a", 0),
    "time": ("-f -o --format --output", 0), "env": ("-u -C -P --unset --chdir", 0),
    "timeout": ("-k -s --kill-after --signal", 1),
    "xargs": ("-a -d -E -I -J -L -n -P -R -S -s --arg-file --delimiter --max-args --max-chars --max-procs "
              "--process-slot-var", 0),
    "parallel": ("-a -d -I -j -L -n -N -P -S --arg-file --colsep --delay --delimiter --jobs --joblog --max-args --results "
                 "--retries --sshlogin --tag-string --timeout", 0),
    "nice": ("-n --adjustment", 0), "ionice": ("-c -n -p --class --classdata", 0), "taskset": ("", 1), "chrt": ("", 1),
    "stdbuf": ("-i -o -e --input --output --error", 0), "unbuffer": ("", 0), "setsid": ("", 0),
    "caffeinate": ("-t -w", 0), "arch": ("-arch -d -e", 0), "watch": ("-n -q --interval --equexit", 0),
    "script": ("-t -T -E -I -O -B -m -o", 1), "flock": ("-w -E --timeout --wait --conflict-exit-code", 1),
}
WRAPPERS.update({"g" + name: WRAPPERS[name] for name in ("timeout", "nice", "stdbuf", "env", "xargs", "time", "nohup")})
# The ones a flag of gives the command as one string, and the ones that hand what follows to a shell.
RUNS_STRING = {"env": ("-S", "--split-string"), "genv": ("-S", "--split-string"), "script": ("-c", "--command"),
               "flock": ("-c", "--command")}
RUNS_IN_SHELL = {"watch", "parallel"}
# The shell's own words a command can follow (`for f in *; do git push; done`).
SHELL_WORDS = {"if", "then", "elif", "else", "while", "until", "do", "!", "{", "coproc"}

# A sign-in is the user's own step (`gh auth login`, `codex login`, `gcloud auth login`, `npm login`, `ngrok config
# add-authtoken`...): an agent names the command for them to run.
SIGN_IN = {"login", "logout", "signin", "signout", "setup-token", "add-authtoken", "adduser"}

GH_READ_ONLY = {
    "pr": {"view", "list", "diff", "checks", "status"},
    "issue": {"view", "list", "status"},
    "run": {"view", "list", "watch"},
    "repo": {"view"},
    "release": {"view", "list"},
    "workflow": {"view", "list"},
    "auth": {"status"},
    "search": None,
}


def allowed_roots():
    roots = [os.environ.get("FLOW_WORKTREE"), os.environ.get("FLOW_TASK_DIR"),
             "/tmp", "/private/tmp", "/var/folders", "/private/var/folders"]
    roots += os.environ.get("FLOW_LINKED_WORKTREES", "").split(os.pathsep)
    return [os.path.realpath(r) for r in roots if r]


def under(path, cwd, roots):
    p = os.path.realpath(os.path.join(cwd, os.path.expanduser(path)))
    return any(p == r or p.startswith(r + os.sep) for r in roots)


def under_roots(path, cwd):
    return under(path, cwd, allowed_roots())


HEREDOC = re.compile(r"""<<-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))""")
SHELL = re.compile(r"\b(?:ba|z|da|k)?sh\b|\b(?:eval|source|ssh)\b")


def without_comments(command):
    """The command without what a shell skips as a comment: from a `#` that starts a word, outside quotes, to the end of
    that line and no further, so the lines after it are checked too. The text of a heredoc is left out unless a shell
    reads it: it is what a file will say, not commands."""
    out, i, quote, bodies, line = [], 0, None, [], 0
    while i < len(command):
        c = command[i]
        if c == "\\" and quote != "'":
            out.append(command[i:i + 2])
            i += 2
            continue
        if quote:
            quote = None if c == quote else quote
        elif c in "'\"":
            quote = c
        elif c == "#" and (i == 0 or command[i - 1] in " \t\n;|&()"):
            i = (command + "\n").index("\n", i)
            continue
        elif command.startswith("<<<", i):
            out.append("<<<")
            i += 3
            continue
        elif c == "<" and HEREDOC.match(command, i):
            m = HEREDOC.match(command, i)
            bodies.append(re.escape(m.group(1) or m.group(2) or m.group(3)))
            out.append(m.group(0))
            i = m.end()
            continue
        elif c == "\n":
            read = bool(SHELL.search(command[line:i]))
            for end in bodies:
                m = re.compile(r"^\t*%s$" % end, re.M).search(command, i + 1)
                if m:
                    body = command[i:m.start()]
                    out.append(without_comments(body) if read else "")
                    i = m.end()
            bodies, line = [], i + 1
            out.append("\n")
            i += 1
            continue
        out.append(c)
        i += 1
    return "".join(out)


def lexer(command):
    """The command's words and operators, a line's end as a `;`."""
    lex = shlex.shlex(without_comments(command).replace("\n", " ; "), posix=True, punctuation_chars=True)
    lex.whitespace_split, lex.commenters = True, ""
    return lex


def tokenize(command):
    segments, current, skip_next = [], [], False
    for tok in lexer(command):
        if skip_next:
            skip_next = False
            continue
        if tok in SEPARATORS:
            if current:
                segments.append(current)
            current = []
        elif tok in REDIRECTS:
            skip_next = True
        else:
            current.append(tok)
    if current:
        segments.append(current)
    return segments


def strip_wrappers(args):
    """The command itself, without what it is run through: variables set for it, WRAPPERS with their own flags, and the
    shell's words before it. One given as a string comes back as `sh -c <it>`; [] when nothing is run."""
    while args:
        head = os.path.basename(args[0])
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", args[0]) or args[0] in SHELL_WORDS:
            args = args[1:]
        elif head in WRAPPERS:
            args = unwrapped(head, args[1:])
        else:
            break
    return args


def unwrapped(name, args):
    """What wrapper `name` runs, from the words after it."""
    valued, own = WRAPPERS[name][0].split(), WRAPPERS[name][1]
    strings, flags = RUNS_STRING.get(name, ()), True
    while args:
        a = args[0]
        if flags and a == "--":
            flags = False
        elif flags and a.startswith("-"):
            if name == "command" and re.match(r"^-p?[vV]", a):
                return []  # it only says where that command is
            # A flag's value is the rest of its word (-n1, --signal=KILL) or the next one; short flags share a word (-0n 1).
            flag, _, value = a.partition("=") if a.startswith("--") else (a, "", "")
            if not a.startswith("--") and a not in valued:
                at = next((i for i in range(1, len(a)) if "-" + a[i] in valued or "-" + a[i] in strings), 0)
                flag, value = ("-" + a[at], a[at + 1:]) if at else (a, "")
            if flag in strings:
                line = [value] if value else args[1:2]
                return ["sh", "-c", " ".join(line + [shlex.quote(x) for x in args[1 if value else 2:]])]
            if flag in valued and not value and "=" not in a:
                args = args[1:]
        elif own:
            own -= 1
        elif not (name in ("env", "genv") and "=" in a):
            break
        args = args[1:]
    return ["sh", "-c", " ".join(args)] if args and name in RUNS_IN_SHELL else args


# ------------------------------------------------------------------------------------------------- Flow's records

# What Flow keeps in a card's folder, by the name at its top. CARD_OPEN: what the steps are told to write there
# themselves, and their scratch. CARD_OWN: everything else Flow knows, which changes only through Flow. A file at the top
# that neither names is Flow's too, so one added later is locked until someone decides; a folder that neither names is
# the agent's own. tests/guard_records_test.py finds every name Flow's code uses there and fails on one missing here.
CARD_OPEN = {
    ".pending",             # where each step leaves its report and media for Flow to check and take in
    "chat-files", "files",  # what a chat makes for the person (files: a repository chat's)
    "logs", "unblock", "suite-env", "base-checkout", "browser-output",
    "address-briefs", "finding-briefs",
    "test-progress.md", "before-shots", "before-videos", "before-report.md", "early",
    "walkthrough-notes.md", "check-notes.md", "findings-notes.md",  # the notes of a session in a terminal, its own
    "screens", "screens.md", "ui-feedback.md",
    "fixed.json",           # a repair's own word that the stop is fixed (repair/)
}
CARD_OWN = {
    "state.json", "record.json", "record", "record-checks", "events.jsonl", "intents.json", "chats.json", "chat.json",
    "agent-sessions.json", "sessions", "conversations", "threads", "changes", "attachments", "from-chat.md", "ticket.md",
    "plan.md", "plan-review.md", "plan-review", "plan-review-answers.json", "plan-versions", "replan", "decided-fixes.json",
    "discuss-notes.md", "triage-notes.md", "address-notes.md", "replies.md", "earlier-decisions.md", "decisions-queue.json",
    "findings.md", "finding-confirmations", "settled-findings.json", "same-as.json", "passes.json", "auto.json", "autofix",
    "deviations.md", "finish-report.md", "fix-context.md", "check-findings.md", "manifest.md", "history", "followup",
    "comments.md", "threads.json", "images", "review-findings.md", "merge-check", "update-base", "links.json",
    "scenarios.json", "scenarios.added.json", "changed-parts.json", "unblocked.json", "test-failures", "test-failures.json",
    "test-report.md", "test-report.html", "test-record.json", "test-reported.json", "test-reported.spec.json",
    "test-marks.json", "test-capture.jsonl", "test-browser-mcp.json", "test-shots", "test-videos", "test-replays",
    "test-earlier", "test-http", "test-casts", "before-plan.json", "before-status.json", "before-reporting.json", "before-reported.json",
    "before-capture.jsonl", "before-replays", "early-status.json", "early-reported.json", "replays", "replay.json",
    "show-plan.json", "stack-setup.json", "given", "browser-use.json",
    "walkthrough.json", "walkthrough.html", "walk-outline", "doc-chapters", "marks", "writing.json", "captions.json",
    "plain-seen.json", "plain.json", "meaning.json", "meaning-todo.json",
    "pr.md", "pr-body.md", "pr-context.md", "pr-additions.json", "progress.json", "progress", "done.json",
    "status-final.json", "storage.json", "repair", "repair.json", "read", "ready.json",
}
# Names with a number or a repository in them, and Flow's own small files (locks, caches), which start with a dot.
OWN_NAMES = re.compile(r"^(?:\..+|(?:pr|review|report|progress|browser-mcp)-.+|.+\.round\d+(?:\.\w+)?)$")
# Of a turn's copy of the notes, what Flow merges it with (lib/flownotes.py): the copy is the turn's, these are not.
STAGED_OWN = re.compile(r"\.(?:base\.md|commits\.json|settles\.json)$")

SETTLE_CHAT = ("record what the user decided with the record_decision tool, propose a change to what is built with "
               "propose_change, or put Flow's own step under your reply with offer_step")
SETTLE_STEP = "write what this step found in the file it is told to write, and Flow takes it in"
FLOWS_OWN = "%s is Flow's own record, which changes only through Flow: %s"
OTHERS_OWN = "%s belongs to another change's card, which changes only through Flow"
SETTINGS_OWN = "%s is Flow's own settings, which the user changes in Flow's Settings"


def in_chat():
    """The chat on the person's own change, which they are there for (bin/flow chat_env)."""
    return os.environ.get("FLOW_CHAT") == "1"


def flows_way():
    return SETTLE_CHAT if in_chat() else SETTLE_STEP


def real(path):
    return os.path.realpath(path) if path else None


def inside(p, root):
    return bool(root) and (p == root or p.startswith(root + os.sep))


def own_trees():
    """The change's own worktrees: its own, and the linked repositories'."""
    return [real(r) for r in [os.environ.get("FLOW_WORKTREE")]
            + os.environ.get("FLOW_LINKED_WORKTREES", "").split(os.pathsep) if r]


def is_card(folder):
    return os.path.isfile(os.path.join(folder, "state.json"))


def flow_keeps(name, rest=()):
    """Whether what is called `name` at the top of a card's folder is Flow's (CARD_OPEN, CARD_OWN); `rest`: the path
    under it."""
    if name == ".pending":
        return len(rest) == 1 and bool(STAGED_OWN.search(rest[0]))
    if name in CARD_OPEN:
        return False
    if name == "plan.md":
        return os.environ.get("FLOW_PLAN_TURN") != "1"
    return name in CARD_OWN or bool(OWN_NAMES.match(name)) or not rest


def kept_by_flow(path, cwd, whole=False):
    """Why an agent may not write `path`, when it is one of Flow's own records, else None. `whole`: it would be moved or
    deleted with everything in it, so a folder that holds a record counts."""
    p = real(os.path.join(cwd, os.path.expanduser(path)))
    card, cards, private = (real(os.environ.get(k)) for k in ("FLOW_TASK_DIR", "FLOW_CARDS_DIR", "FLOW_PRIVATE_DIR"))
    if whole and any(inside(r, p) for r in (card, cards, private) if r):
        return FLOWS_OWN % (path, flows_way())
    if card and inside(p, card) and p != card:
        rest = os.path.relpath(p, card).split(os.sep)
        folder = len(rest) == 1 and os.path.isdir(p) and rest[0] not in CARD_OWN and not OWN_NAMES.match(rest[0])
        if is_card(card) and not folder and flow_keeps(rest[0], rest[1:]) or rest[0] in ("chat.json", "repair.json",
                                                                                        "conversations"):
            return FLOWS_OWN % (os.path.join(*rest), flows_way())
        return None
    if any(inside(p, tree) for tree in own_trees()):
        return None
    if inside(p, private):
        return SETTINGS_OWN % path
    if cards and inside(p, cards) and p != cards:
        top = os.path.relpath(p, cards).split(os.sep)[0]
        if top.startswith(".") or is_card(os.path.join(cards, top)):
            return OTHERS_OWN % path
    return None


def held_code(path, cwd):
    """While Flow itself is working on the change's code (FLOW_CODE_HELD), the chat leaves it alone."""
    if os.environ.get("FLOW_CODE_HELD") != "1":
        return None
    p = real(os.path.join(cwd, os.path.expanduser(path)))
    return HELD if any(inside(p, tree) for tree in own_trees()) else None


HELD = ("Flow is working on this change's code right now, so an edit here would clash with it: keep what the user asked "
        "for with the edit_later tool, and Flow has this chat make it as soon as the code is free")

# Commands that change every path they are given; ones that write only their last one; and what runs code of its own.
WRITES_ALL = {"rm", "rmdir", "unlink", "shred", "mv", "truncate", "touch", "tee", "chmod", "chown", "sponge", "ed", "ex",
              "vi", "vim", "nano"}
MOVES = {"rm", "rmdir", "mv", "shred", "chmod", "chown"}
WRITES_LAST = {"cp", "ln", "install", "rsync", "scp", "ditto"}
IN_PLACE = {"sed", "gsed", "perl", "ruby", "yq", "awk", "gawk"}
CODE = re.compile(r"^(?:python[\d.]*|node|deno|bun|ruby|perl|php|osascript|sqlite3|tsx|ts-node)$")
CODE_WRITES = re.compile(
    r"open\([^)]*,\s*(?:mode\s*=\s*)?['\"][^'\"]*[wax+]|\bwrite(?:_text|_bytes|File|FileSync|lines)?\s*\(|appendFile|createWriteStream|"
    r"json\.dump\s*\(|\b(?:os|fs|fsPromises|shutil|File|FileUtils|Path)\.(?:remove|rename|replace|unlink|rmtree|rm|move|"
    r"copy\w*|write|truncate|delete)|\.unlink\s*\(|\bunlink\b|\btruncate\b|\b(?:UPDATE|INSERT|DELETE)\b")
SAVES_TO = {"curl": ("-o", "--output"), "wget": ("-O", "--output-document"), "sort": ("-o", "--output")}


def expanded(command):
    """The command with the variables it can name a record by filled in: Flow's folders, home, and ones it sets itself
    on the way (`d=$FLOW_TASK_DIR; echo x > $d/state.json`)."""
    known = {k: os.environ[k] for k in ("FLOW_TASK_DIR", "FLOW_WORKTREE", "FLOW_CARDS_DIR", "FLOW_PRIVATE_DIR", "HOME")
             if os.environ.get(k)}

    def fill(text):
        return re.sub(r"\$(?:\{(\w+)\}|(\w+))", lambda m: known.get(m.group(1) or m.group(2), m.group(0)), text)
    out, at = "", 0
    for m in re.finditer(r"(?:^|(?<=[\s;&|(]))(\w+)=(\"[^\"\n]*\"|'[^'\n]*'|[^\s;&|()]*)", command):
        out += fill(command[at:m.start()])
        known[m.group(1)] = fill(m.group(2).strip("\"'"))
        out, at = out + "%s=%s" % (m.group(1), fill(m.group(2))), m.end()
    return out + fill(command[at:])


def steps_of(command):
    """[(words, files written with > or >>)] of each part of a command."""
    out, words, files, into = [], [], [], None
    for tok in lexer(command):
        if into is not None:
            if into:
                files.append(tok)
            into = None
        elif tok in SEPARATORS:
            out.append((words, files))
            words, files = [], []
        elif tok in REDIRECTS:
            into = ">" in tok and tok != ">&"
        else:
            words.append(tok)
    out.append((words, files))
    return [(w, f) for w, f in out if w or f]


def writes(args, cwd):
    """[(path, whole)] a command writes, as far as its words say; `whole`: it moves or deletes what is in it too."""
    if not args:
        return []
    cmd, rest = os.path.basename(args[0]), args[1:]
    plain = [a for a in rest if not a.startswith("-")]
    out = [(a.split("=", 1)[1], False) for a in rest if a.startswith("--output=")]
    if cmd in WRITES_ALL:
        out += [(p, cmd in MOVES) for p in plain]
    elif cmd == "mkdir":
        out += [(os.path.join(p, "new"), False) for p in plain]
    elif cmd in WRITES_LAST and plain:
        to = next((a.split("=", 1)[1] for a in rest if a.startswith("--target-directory=")),
                  next((rest[j + 1] for j, a in enumerate(rest[:-1]) if a == "-t"), plain[-1]))
        folder = os.path.isdir(os.path.join(cwd, os.path.expanduser(to))) or to.endswith("/")
        out += [(os.path.join(to, os.path.basename(p.rstrip("/"))), False) for p in plain[:-1]] if folder else [(to, False)]
    elif cmd in IN_PLACE and any(re.match(r"-[A-Za-z]*i|--in-place|--inplace", a) for a in rest):
        out += [(p, False) for p in plain]
    elif cmd == "find" and any(a in ("-delete", "-exec", "-execdir", "-ok") for a in rest):
        j = rest.index(next(a for a in rest if a in ("-delete", "-exec", "-execdir", "-ok")))
        does = [os.path.basename(a) for a in rest[j:j + 3]]
        if "-delete" in rest or any(d in WRITES_ALL or d in ("sh", "bash", "zsh", "sed", "perl") for d in does):
            out += [(p, True) for p in ([a for a in rest[:1] if not a.startswith("-")] or ["."])]
    elif cmd == "dd":
        out += [(a[3:], False) for a in rest if a.startswith("of=")]
    elif cmd in SAVES_TO:
        out += [(rest[j + 1], False) for j, a in enumerate(rest[:-1]) if a in SAVES_TO[cmd]]
    return out


def globbed(path, cwd):
    """The paths a pattern stands for now, or the path itself."""
    if not re.search(r"[*?\[]", path):
        return [path]
    return glob.glob(os.path.join(cwd, os.path.expanduser(path))) or [path]


def code_names_record(text, cwd):
    """The record a program given on the command line names, when it also writes something: which of the two it does to
    it can't be told, so it reads the record in a command of its own."""
    if not CODE_WRITES.search(text):
        return None
    card = os.environ.get("FLOW_TASK_DIR") or ""
    here = [r for r in {card, real(card)} if r]
    near = any(r in text for r in here) or "FLOW_TASK_DIR" in text or any(inside(real(cwd), real(r)) for r in here)
    if near and is_card(card):
        for name in re.findall(r"[\w.-]+", text):
            if name in CARD_OWN and flow_keeps(name) and (
                    "." in name or re.search(r"[/'\"]%s[/'\"]" % re.escape(name), text)):
                return FLOWS_OWN % (name, flows_way())
    cards, private = os.environ.get("FLOW_CARDS_DIR"), os.environ.get("FLOW_PRIVATE_DIR")
    for path in re.findall(r"(?<![\w.])[~/][\w./~+@-]+", text):
        if any(r and inside(real(os.path.expanduser(path)), real(r)) for r in (cards, private)):
            reason = kept_by_flow(path, cwd)
            if reason:
                return reason
    return None


def check_records(command, cwd):
    """Why a command may not run because it would write one of Flow's records (or, while Flow works on the change's code,
    that code); None when it only reads them, or leaves them alone."""
    text = expanded(command)
    try:
        steps = steps_of(text)
    except ValueError:
        return None
    runs_code = False
    for words, files in steps:
        args = strip_wrappers(words)
        runs_code = runs_code or bool(args) and bool(CODE.match(os.path.basename(args[0])))
        for path, whole in [(f, False) for f in files] + writes(args, cwd):
            for p in globbed(path, cwd):
                reason = kept_by_flow(p, cwd, whole) or held_code(p, cwd)
                if reason:
                    return reason
        if len(args) == 2 and args[0] in ("cd", "pushd"):
            cwd = real(os.path.join(cwd, os.path.expanduser(args[1])))
    return code_names_record(text, cwd) if runs_code else None


# The `flow` commands an agent may run: they read, or run the change's own app and record what a step shows. None: with
# anything after it. A set: only with these flags. Every other command decides, approves, posts, finishes, starts Flow's
# own work or changes its settings, so Flow runs it: from a button, or for one of the chat's tools.
FLOW_OPEN = {
    "stack": None, "rec": None, "http": None, "browser": None, "status": None, "doctor": None, "diff": None, "logs": None,
    "version": None, "--version": None, "ticket": None, "tickets": None, "capacity": None, "storage": None, "repos": None,
    "support-bundle": None, "--help": None, "-h": None,
    "record": {"--json", "--page", "--attention", "--recent", "--since", "--limit", "--repo", "--here", "--help"},
    "models": {"--json", "--help"}, "lanes": {"--json", "--repo", "--help"}, "connections": {"--json", "--help"},
    "logins": {"--json", "--help"}, "chat": {"--list", "--json", "--help"},
}
# The word after one of them that makes it change something.
FLOW_SETS = {"storage": {"clean"}, "repos": {"clone"}, "models": {"set"}, "lanes": {"set"},
             "connections": {"connect", "disconnect"}}
# What each of Flow's own steps is called where the person takes it, for a refusal to name.
FLOW_STEPS = {
    "approve": "approving the plan is the user's own step", "run": "Flow starts the build itself",
    "decide": "a finding's decision goes through Flow", "change": "a change to what is built goes through Flow",
    "plan-answer": "the plan review's answers go through Flow", "revise-plan": "Flow revises the plan itself",
    "finish": "Flow finishes the change itself", "pr": "Flow pushes the change and opens its PR",
    "comments": "review comments go through Flow", "replies": "replies to reviewers go through Flow",
    "address": "review comments go through Flow", "update-base": "Flow brings the branch up to date itself",
    "test": "Flow runs the tests itself", "discuss": "Flow holds its conversations itself",
    "thread": "Flow holds its conversations itself", "chat": "Flow holds its conversations itself",
    "record": "the change's record is written through Flow", "title": "the card's title is changed in Flow",
    "dismiss": "Flow's cards are closed in Flow", "done": "Flow's cards are closed in Flow",
    "storage": "Flow clears its own storage itself", "repos": "Flow clones a repository when a card starts in it",
    "delete": "Flow's cards are deleted in Flow", "merge": "merging the PR is the user's own step, in Flow",
    "models": "Flow's settings are changed in Flow", "lanes": "Flow's settings are changed in Flow",
    "connections": "Flow's settings are changed in Flow", "logins": "Flow's settings are changed in Flow",
}


def check_flow(rest):
    """Why an agent may not run this `flow` command itself, or None (FLOW_OPEN)."""
    sub, after = (rest[0], rest[1:]) if rest else ("--help", [])
    if sub in FLOW_OPEN:
        only, flags = FLOW_OPEN[sub], {a.split("=", 1)[0] for a in after if a.startswith("-")}
        words = [a for a in after if not a.startswith("-")]
        if (only is None or flags <= only) and not set(words[:1]) & FLOW_SETS.get(sub, set()) \
                and not (sub == "chat" and words):
            return None
    return "%s: %s" % (FLOW_STEPS.get(sub, "`flow %s` is Flow's own step" % sub), flows_way())


# ------------------------------------------------------------------------------ the chat on the person's own change

BRANCH_KEPT = ("this folder is the change's own, and Flow finds the change by its branch, so it stays on it: work on "
               "another branch in a folder of its own (git worktree add <folder> <branch>)")
CODE_CHANGES = {"add", "am", "apply", "checkout", "cherry-pick", "clean", "commit", "merge", "mv", "pull", "rebase",
                "reset", "restore", "revert", "rm", "stash", "switch"}


def git_at(rest, cwd):
    """(the folder a git command works in, its subcommand and arguments)."""
    i = 0
    while i < len(rest) and rest[i].startswith("-"):
        if rest[i] == "-C" and i + 1 < len(rest):
            cwd = os.path.join(cwd, os.path.expanduser(rest[i + 1]))
        i += 2 if rest[i] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
    return real(cwd), rest[i:]


def is_commit(word, folder):
    """Whether git takes `word` for a branch, a tag or a commit in this folder."""
    try:
        return subprocess.run(["git", "-C", folder, "rev-parse", "-q", "--verify", word + "^{commit}"], timeout=5,
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


def check_chat_git(rest, cwd):
    """In the chat on the person's own change git is theirs to use, but for one thing: the change's worktrees stay on
    their branch. While Flow works on the code, what would change it waits."""
    here, call = git_at(rest, cwd)
    trees = own_trees()
    if not call:
        return None
    sub, args = call[0], call[1:]
    plain = [a for a in args if not a.startswith("-")]
    if sub == "worktree" and plain[:1] and plain[0] in ("remove", "move"):
        return BRANCH_KEPT if any(real(os.path.join(here, os.path.expanduser(a))) in trees for a in plain[1:]) else None
    if not any(inside(here, tree) for tree in trees):
        return None
    if os.environ.get("FLOW_CODE_HELD") == "1" and sub in CODE_CHANGES and not (
            sub == "stash" and plain[:1] and plain[0] in ("list", "show")):
        return HELD
    if sub == "checkout" and "--" not in args:
        # As git reads it: one word is a branch or commit to go to, before it is a file; more are files, taken from the
        # first when that is a commit (`git checkout HEAD~1 a.js`), and the branch stays.
        makes = any(a in ("-b", "-B", "--orphan", "--detach", "-d", "-t", "--track") for a in args)
        if makes or not plain or len(plain) == 1 and (
                not os.path.exists(os.path.join(here, plain[0])) or is_commit(plain[0], here)):
            return BRANCH_KEPT + "; to put a file back, use git checkout -- <file>"
    if sub in ("switch", "bisect") or sub == "stash" and plain[:1] == ["branch"] \
            or sub == "symbolic-ref" and len(plain) > 1 \
            or sub == "branch" and any(a in ("-m", "-M", "--move") for a in args):
        return BRANCH_KEPT
    return None


def check_chat(cmd, rest, cwd):
    """What the chat on the person's own change is refused besides Flow's records: nearly nothing (FLOW_CHAT)."""
    if cmd == "git":
        return check_chat_git(rest, cwd)
    if cmd == "gh" and rest[:2] == ["pr", "checkout"] and any(inside(real(cwd), tree) for tree in own_trees()):
        return BRANCH_KEPT
    if cmd == "flow" and rest[:1] == ["stack"]:
        if rest[1:2] and rest[1] in ("baseline", "purge") and len(rest) > 2:
            return "flow stack %s changes data every change's app starts from" % rest[1]
        return next(("flow stack %s reaches another change's app; Flow gives each change its own" % flag for flag in (
            "--slot", "--prefer-slot", "--path") if any(a == flag or a.startswith(flag + "=") for a in rest)), None)
    return None



def check_git(rest):
    i = 0
    while i < len(rest) and rest[i].startswith("-"):
        i += 2 if rest[i] in ("-C", "-c", "--git-dir", "--work-tree", "--namespace") else 1
    if i >= len(rest):
        return None
    sub, args = rest[i], rest[i + 1:]
    if sub in {"push", "commit", "rebase", "merge", "cherry-pick", "revert", "tag", "am",
               "filter-branch", "filter-repo", "update-ref", "switch"}:
        return "git %s is reserved for you; flow agents never change history, branches, or remotes" % sub
    if sub == "reset" and any(a in ("--hard", "--keep", "--merge") for a in args):
        return "git reset --hard discards work"
    if sub == "branch" and any(a in ("-d", "-D", "--delete", "-m", "-M", "--move", "-f", "--force") for a in args):
        return "deleting, moving, or forcing branches is reserved for you"
    if sub == "clean" and any(a == "--force" or (a.startswith("-") and not a.startswith("--") and "f" in a) for a in args):
        return "git clean -f deletes untracked files"
    if sub == "stash" and args[:1] and args[0] in ("drop", "clear"):
        return "dropping stashes discards work"
    if sub == "remote" and args[:1] and args[0] in ("add", "remove", "rm", "set-url", "rename"):
        return "changing remotes is reserved for you"
    if sub == "worktree" and args[:1] and args[0] in ("remove", "prune", "move"):
        return "changing worktrees is reserved for you"
    if sub == "checkout" and "--" not in args:
        return "git checkout without '--' can switch branches; use 'git checkout -- <path>' to restore files"
    return None


def check_gh(rest):
    if not rest:
        return None
    sub = rest[0]
    if sub == "api":
        args = rest[1:]
        for j, a in enumerate(args):
            # gh takes a short flag's value attached (`-fquery=...`, `-XPOST`), also after -i (`-iXPOST`).
            short = re.match(r"^-i*([fFX])=?(.*)$", a)
            if short and short.group(1) in "fF":
                return "gh api with fields sends a write request; reserved for you"
            if short and short.group(2) and short.group(2).upper() != "GET":
                return "gh api with a write method is reserved for you"
            if short and not short.group(2) and j + 1 < len(args) and args[j + 1].upper() != "GET":
                return "gh api with a write method is reserved for you"
            if a in ("-X", "--method") and j + 1 < len(args) and args[j + 1].upper() != "GET":
                return "gh api with a write method is reserved for you"
            if re.match(r"^(-X|--method=)(?!GET$)", a, re.I) and a not in ("-X", "--method"):
                return "gh api with a write method is reserved for you"
            if a in ("-f", "-F", "--field", "--raw-field", "--input") or a.startswith(("--field=", "--raw-field=", "--input=")):
                return "gh api with fields sends a write request; reserved for you"
        return None
    if sub in GH_READ_ONLY:
        allowed = GH_READ_ONLY[sub]
        if allowed is None or (len(rest) > 1 and rest[1] in allowed):
            return None
    return "gh %s is outward-facing; flow agents only read from GitHub" % " ".join(rest[:2])


def own_container_prefix():
    """Containers of this task's slot are named `<compose project>-<service>-<n>`; flow passes the project."""
    project = os.environ.get("FLOW_SLOT_PROJECT")
    return project + "-" if project else None


def setup_projects():
    """In a session setting up stacks (`flow stack-init`; FLOW_STACK_SETUP lists the repos/<name> folders it
    writes), the compose projects of the throwaway slots it starts to prove them: named after each folder, or after
    the profile's `name` once it has one."""
    names = set()
    for d in filter(None, os.environ.get("FLOW_STACK_SETUP", "").split(os.pathsep)):
        names.add(os.path.basename(d.rstrip("/")))
        try:
            with open(os.path.join(d, "stack", "stack.json")) as f:
                names.add(str(json.load(f).get("name") or ""))
        except (OSError, ValueError, AttributeError):
            pass
    slugs = (re.sub(r"[^a-z0-9]+", "-", n.lower()).strip("-")[:40].rstrip("-") for n in names)
    return {s for s in slugs if s}


def unblock_prefix():
    """In a setup for one blocked test (Let Flow set it up, lib/flowunblock.py), what every container and cluster it
    starts is named with: those are its own to stop, remove and use, as the slot's are."""
    return os.environ.get("FLOW_UNBLOCK") or None


def test_prefix():
    """In a card's test pass, what a container it starts itself is named with (FLOW_TEST_CONTAINERS,
    lib/flowunblock.py test_prefix): its own to stop and remove, and removed when the pass ends."""
    return os.environ.get("FLOW_TEST_CONTAINERS") or None


def container_name(args):
    """The name `docker run`/`create` gives its container (--name x, --name=x), or None."""
    for j, a in enumerate(args):
        if a == "--name" and j + 1 < len(args):
            return args[j + 1]
        if a.startswith("--name="):
            return a[len("--name="):]
    return None


def own_container(name):
    prefix = own_container_prefix()
    if prefix and name.startswith(prefix):
        return True
    mine = unblock_prefix()
    if mine and name.startswith(mine + "-"):
        return True
    passes = test_prefix()
    if passes and name.startswith(passes + "-"):
        return True
    return any(re.match(r"flow-%s-slot\d+-" % re.escape(p), name) for p in setup_projects())


def helper_allowed(files, verbs):
    """`docker compose -f <file> up -d <service>` for a helper service the stack profile lists (a mail catcher
    in another compose stack, say): starting it never touches the slot's data."""
    try:
        helpers = json.loads(os.environ.get("FLOW_GUARD_HELPERS") or "[]")
    except ValueError:
        return False
    return verbs[:1] == ["up"] and any(h.get("compose") in files and verbs[1:] == [h.get("service")] for h in helpers)


def check_docker(rest, cwd):
    if not rest:
        return None
    sub, args = rest[0], rest[1:]
    if sub == "container" and args:
        sub, args = args[0], args[1:]
    if sub in ("system", "volume", "network", "image", "builder", "buildx") and args[:1] and args[0] in ("prune", "rm", "remove"):
        return "docker %s %s removes shared Docker state" % (sub, args[0])
    if sub == "rmi":
        return "removing images can break the main stack"
    prefix = own_container_prefix() or "<no slot>-"
    mine = unblock_prefix()
    if mine and sub in ("run", "create"):
        # A setup's containers carry its name, so Done finds and removes exactly them.
        j, name = 0, None
        while j < len(args):
            if args[j] == "--name" and j + 1 < len(args):
                name = args[j + 1]
                break
            if args[j].startswith("--name="):
                name = args[j][len("--name="):]
                break
            j += 1
        if not name or not name.startswith(mine + "-"):
            return "a container this setup starts is named %s-<what it is>, so it can be removed with the card" % mine
        return None
    passes = test_prefix()
    if passes and sub in ("run", "create"):
        # A test pass's own containers carry its name, so the pass removes exactly them when it ends or is stopped. A
        # one-off `docker run --rm` in the foreground removes itself.
        name = container_name(args)
        detached = any(a in ("--detach", "--detach=true") or re.match(r"^-[A-Za-z]*d[A-Za-z]*$", a) for a in args)
        if name is None and "--rm" in args and not detached:
            return None
        if not name or not name.startswith(passes + "-"):
            return ("a container the test pass starts is named %s-<what it is> (docker run --name %s-…), so it is "
                    "removed when the pass ends" % (passes, passes))
        return None
    if sub in ("rm", "stop", "kill", "restart", "start", "pause", "unpause", "update", "rename"):
        targets = [a for a in args if not a.startswith("-")]
        if any(not own_container(t) for t in targets):
            return "docker %s is limited to this task's slot containers (%s*)" % (sub, prefix)
        return None
    if sub == "exec":
        j = 0
        while j < len(args) and args[j].startswith("-"):
            j += 2 if args[j] in ("-e", "--env", "-u", "--user", "-w", "--workdir", "--env-file") else 1
        if j < len(args) and not own_container(args[j]):
            return "docker exec is limited to this task's slot containers (%s*)" % prefix
        return None
    if sub == "cp":
        refs = [a.split(":", 1)[0] for a in args if ":" in a and not a.startswith("-")]
        if any(not own_container(r) for r in refs):
            return "docker cp is limited to this task's slot containers (%s*)" % prefix
        return None
    if sub == "compose":
        files, j, verb_args = [], 0, []
        while j < len(args):
            a = args[j]
            if a in ("-f", "--file") and j + 1 < len(args):
                files.append(os.path.realpath(os.path.join(cwd, os.path.expanduser(args[j + 1]))))
                j += 2
                continue
            if a.startswith("--file="):
                files.append(os.path.realpath(os.path.join(cwd, os.path.expanduser(a[len("--file="):]))))
                j += 1
                continue
            if a in ("-p", "--project-name", "--project-directory", "--env-file", "--profile") :
                j += 2
                continue
            verb_args.append(a)
            j += 1
        verbs = [a for a in verb_args if not a.startswith("-")]
        verb = verbs[0] if verbs else ""
        if verb in ("ps", "logs", "config", "ls", "images", "top", "version", ""):
            return None
        if helper_allowed(files, verbs):
            return None
        return "docker compose %s changes a stack; slots are managed by flow stack" % verb
    return None


def own_slot_reset(rest, cwd):
    """A test pass (FLOW_TEST_PASS) resetting the change's own slot, `flow stack reset` run in its own worktree, for a
    scenario that needs a fresh one (skills/implement-plan, needs-you): Flow does that itself, not the person. Or a
    card's Fix it with Flow (FLOW_REPAIR_SLOT, the card's worktrees) resetting or stopping that card's slot, which the
    flow-repair skill runs only once the person said yes in the conversation."""
    if not cwd:
        return False
    if os.environ.get("FLOW_REPAIR_SLOT") and rest[:1] in (["reset"], ["down"]):
        own = os.environ["FLOW_REPAIR_SLOT"].split(os.pathsep)
    elif rest[:1] == ["reset"] and os.environ.get("FLOW_TEST_PASS"):
        own = [os.environ.get("FLOW_WORKTREE")] + os.environ.get("FLOW_LINKED_WORKTREES", "").split(os.pathsep)
    else:
        return False
    here = os.path.realpath(cwd)
    return any(here == r or here.startswith(r + os.sep) for r in (os.path.realpath(w) for w in own if w))


def cluster_flag(rest, flags):
    """The value of the first of `flags` in `rest` (`--context x` or `--context=x`), else None."""
    for j, a in enumerate(rest):
        for f in flags:
            if a == f and j + 1 < len(rest):
                return rest[j + 1]
            if a.startswith(f + "="):
                return a[len(f) + 1:]
    return None


def own_cluster(rest, cwd):
    """In a setup for one blocked test: kubectl or helm aimed at the cluster it made (a kind or k3d context named with
    its prefix, or a kubeconfig in the card's folder), never the person's own clusters."""
    mine = unblock_prefix()
    if not mine:
        return False
    context = cluster_flag(rest, ("--context", "--kube-context"))
    if context and re.match(r"^(kind|k3d)-%s(-|$)" % re.escape(mine), context):
        return True
    config = cluster_flag(rest, ("--kubeconfig",))
    task_dir = os.environ.get("FLOW_TASK_DIR")
    return bool(config and task_dir and under(config, cwd, [os.path.realpath(task_dir)]))


def check_cluster_tool(cmd, rest, cwd):
    """kind and k3d in a setup for one blocked test: it makes and removes only clusters named with its prefix, and
    one it makes writes its kubeconfig in the card's folder, never into the person's own (~/.kube/config)."""
    mine = unblock_prefix()
    if not mine:
        return None
    if cmd == "kind" and rest[:1] in (["create"], ["delete"]) and rest[1:2] == ["cluster"]:
        name = cluster_flag(rest, ("--name", "-n")) or "kind"
        config = cluster_flag(rest, ("--kubeconfig",))
        task_dir = os.environ.get("FLOW_TASK_DIR")
        own_config = bool(config and task_dir and under(config, cwd, [os.path.realpath(task_dir)]))
    elif cmd == "k3d" and rest[:1] == ["cluster"] and rest[1:2] and rest[1] in ("create", "delete", "start", "stop"):
        name = next((a for a in rest[2:] if not a.startswith("-")), "k3s-default")
        own_config = rest[1] != "create" or "--kubeconfig-update-default=false" in rest
    else:
        return None
    if not name.startswith(mine):
        return "a cluster this setup makes is named %s-<what it is>, so it can be removed with the card" % mine
    if rest[:1] == ["create"] or rest[1:2] == ["create"]:
        if not own_config:
            return ("a cluster this setup makes keeps its kubeconfig in the card's folder (kind --kubeconfig <file "
                    "there>, k3d --kubeconfig-update-default=false), never in the person's own")
    return None


def check_stack(rest, tool="flow stack", cwd=None):
    # A setup session loads the baseline the user points it to, and resets or stops the throwaway slot it started
    # while it fixes the profile.
    setup = os.environ.get("FLOW_STACK_SETUP")
    if rest[:1] and rest[0] in ("baseline", "purge") and len(rest) > 1 and not (setup and rest[0] == "baseline"):
        return "%s %s changes data shared by every slot" % (tool, rest[0])
    if rest[:1] and rest[0] in ("reset", "down") and not setup and not own_slot_reset(rest, cwd):
        return "%s %s would wipe or stop the slot the user may be testing in by hand" % (tool, rest[0])
    # The Before pass's agent works on the old app Flow started for it and stops after it: starting an app itself
    # (from the worktree, the change's) would run a second app of the card, maybe on someone's data.
    if os.environ.get("FLOW_BEFORE_PASS") and rest[:1] in (["up"], ["restart"]):
        return ("%s %s starts an app, and the old app is already running for the Before pass: Flow started it from "
                "the base branch's checkout and stops it after. If it doesn't answer, say so in the report" % (
                    tool, rest[0]))
    # Fix it with Flow keeps the slot's data unless the person said otherwise: starting a slot without --keep-data
    # resets it to the baseline, which is `flow stack reset`'s to do once they agreed.
    if os.environ.get("FLOW_REPAIR_SLOT") and rest[:1] == ["up"] and "--keep-data" not in rest:
        return ("%s up without --keep-data resets the slot's data; add --keep-data, or ask the person and, once they "
                "agree, run %s reset" % (tool, tool))
    if unblock_prefix() and rest[:2] == ["mocks", "add"]:
        return ("%s mocks add changes the repository's stack profile; a setup for one test starts what it needs for "
                "this card, and proposes a profile change for the person to keep" % tool)
    for flag in ("--slot", "--prefer-slot", "--if-free", "--path", "--https", "--no-https"):
        if any(a == flag or a.startswith(flag + "=") for a in rest):
            return "%s %s affects other slots or the shared https domain; flow manages the slot" % (tool, flag)
    return None


def check_rm(cmd, rest, cwd):
    paths = [a for a in rest if not a.startswith("-") or a == "-"]
    if cmd == "find":
        if "-delete" not in rest and "-exec" not in rest:
            return None
        paths = [a for a in rest[:1] if not a.startswith("-")] or ["."]
    for p in paths:
        if not under_roots(p, cwd):
            return "%s outside the task's worktrees and task folder: %s" % (cmd, p)
    return None


def check_part(args, cwd):
    """One command run through another (flow rec): Flow's records first, as in a command of its own."""
    return check_records(" ".join(shlex.quote(a) for a in args), cwd) or check_args(args, cwd)


def check_args(args, cwd):
    args = strip_wrappers(args)
    if not args:
        return None
    cmd, rest = os.path.basename(args[0]), args[1:]
    if cmd in ("bash", "sh", "zsh", "dash", "ksh"):
        # -c, alone or with others (bash -lc).
        idx = next((i for i, a in enumerate(rest) if re.match(r"^-[A-Za-z]*c[A-Za-z]*$", a)), None)
        if idx is not None and idx + 1 < len(rest):
            return check_command(rest[idx + 1], cwd)
    if cmd == "eval":
        return check_command(" ".join(rest), cwd)
    if cmd == "find":
        # What it runs on each file is a command too.
        runs = next((i for i, a in enumerate(rest) if a in ("-exec", "-execdir", "-ok", "-okdir")), None)
        reason = check_part(rest[runs + 1:], cwd) if runs is not None else None
        if reason:
            return reason
    if CODE.match(cmd) and rest and os.path.basename(rest[0]) in ("flow", "flowboot.py"):
        # Flow started by its path (python3 <flow>/bin/flow approve).
        rest = rest[2:] if os.path.basename(rest[0]) == "flowboot.py" else rest[1:]
        cmd = "flow"
    if cmd == "flow":
        reason = check_flow(rest)
        if reason:
            return reason
        if rest[:1] == ["rec"]:
            # `flow rec [options] -- COMMAND` runs COMMAND (on the base branch too, with --base), and nothing without the
            # `--`: it is checked as COMMAND is.
            return check_part(rest[rest.index("--") + 1:], cwd) if "--" in rest else None
    if in_chat():
        return check_chat(cmd, rest, cwd)
    if cmd == "security" and secret_paths() and rest[:1] and (
            rest[0].startswith("find-") or rest[0] in ("dump-keychain", "export", "unlock-keychain")):
        return "reading the keychain is not for agents on someone else's PR"
    if any(a in SIGN_IN for a in rest[:3]):
        return "signing in is the user's own step; name the command for them to run"
    if cmd == "git":
        return check_git(rest)
    if cmd == "gh":
        return check_gh(rest)
    if cmd == "docker":
        return check_docker(rest, cwd)
    if cmd == "flow" and rest[:1] == ["stack"]:
        return check_stack(rest[1:], cwd=cwd)
    if cmd in ("rm", "rmdir", "unlink", "shred", "find"):
        return check_rm(cmd, rest, cwd)
    if cmd in ("npm", "pnpm", "yarn") and rest[:1] and rest[0] in ("publish", "unpublish", "deprecate"):
        return "%s %s publishes packages" % (cmd, rest[0])
    if cmd == "kubectl" and not (rest[:1] and rest[0] in ("get", "describe", "logs", "explain", "version", "config")) \
            and not own_cluster(rest, cwd):
        return "kubectl changes are outside the workflow"
    if cmd == "helm" and not (rest[:1] and rest[0] in ("list", "status", "get", "template", "show", "version", "lint")) \
            and not own_cluster(rest, cwd):
        return "helm changes are outside the workflow"
    if cmd in ("kind", "k3d"):
        return check_cluster_tool(cmd, rest, cwd)
    return None


RAW_PATTERNS = [
    (r"\bgit\s+(push|commit|rebase|reset\s+--hard)\b", "git history changes are reserved for you"),
    (r"\bgh\s+(pr|issue)\s+(create|merge|comment|close|edit|review)\b", "GitHub writes are reserved for you"),
    (r"\bdocker\s+(system|volume)\s+prune\b", "removes shared Docker state"),
    (r"\bflow\s+stack\s+(baseline\s+(refresh|import)|purge)\b", "changes data shared by every slot"),
    (r"\bflow\s+storage\s+clean\b", "removes shared Docker state"),
]


# The same for Flow's own steps, in a chat too.
RAW_RECORDS = [(r"\bflow\s+(approve|decide|plan-answer|change|finish|pr|comments|replies|update-base|done|title|dismiss)\b",
                "that is Flow's own step, which the user takes in Flow")]


GIVEN = "the keys and logins the person gave stay out of sight; `flow stack env set <NAME> --given <id>` uses one"


def given_dir():
    """The card's given/ folder: the keys and logins the person gave, which only `flow stack env set <NAME> --given
    <id>` reads, so the agent never sees one."""
    task_dir = os.environ.get("FLOW_TASK_DIR")
    return os.path.realpath(os.path.join(task_dir, "given")) if task_dir else None


def names_given(command):
    task_dir = os.environ.get("FLOW_TASK_DIR")
    return bool(task_dir) and (bool(re.search(r"FLOW_TASK_DIR\}?/+given\b", command))
                               or os.path.join(task_dir, "given") in command or given_dir() in command)


def in_given(args, cwd):
    given = given_dir()
    paths = [os.path.realpath(os.path.join(cwd, os.path.expanduser(a))) for a in args] if given else []
    return any(p == given or p.startswith(given + os.sep) for p in paths)


def secret_paths():
    """The person's credentials (FLOW_GUARD_SECRETS, set by flow on a card reviewing someone else's PR), or []."""
    try:
        paths = json.loads(os.environ.get("FLOW_GUARD_SECRETS") or "[]")
    except ValueError:
        return []
    return [p for p in paths if isinstance(p, str) and p] if isinstance(paths, list) else []


def check_secrets(command, cwd):
    """A command that names one of the person's credentials, by absolute path, from the home folder (~, $HOME), or
    relative to where it runs: Claude's permission rules cover its own file tools, this covers the shell."""
    secrets = secret_paths()
    if not secrets:
        return None
    home = os.path.expanduser("~")
    text = re.sub(r"\$\{HOME\}|\$HOME\b|(?<![\w.~/-])~(?=/)", lambda _: home, command)
    try:
        words = [w for w in lexer(text) if w not in SEPARATORS and w not in REDIRECTS]
    except ValueError:
        words = []
    resolved = {os.path.realpath(os.path.join(cwd, w)) for w in words if w}
    for path in secrets:
        real = os.path.realpath(path)
        named = any(re.search(re.escape(p) + r"(?![\w.-])", text) for p in {path, real})
        if named or any(r == real or r.startswith(real + os.sep) for r in resolved):
            return "the person's credentials (%s) are not for agents on someone else's PR" % path
    return None


def check_command(command, cwd):
    reason = check_secrets(command, cwd)
    if reason:
        return reason
    try:
        segments = tokenize(command)
    except ValueError:
        segments = None
    if names_given(command):
        return GIVEN
    reason = check_records(command, cwd)
    if reason:
        return reason
    if segments is None or "`" in command:
        for pattern, reason in RAW_RECORDS + ([] if in_chat() else RAW_PATTERNS):
            if re.search(pattern, command):
                return reason
    for seg in segments or []:
        reason = GIVEN if in_given(seg, cwd) else check_args(seg, cwd)
        if reason:
            return reason
        # `cd ~/app && docker compose -f compose.yml ...`: later segments resolve relative paths from there.
        args = strip_wrappers(seg)
        if len(args) == 2 and args[0] in ("cd", "pushd"):
            cwd = os.path.realpath(os.path.join(cwd, os.path.expanduser(args[1])))
    return None


def log_block(reason, detail):
    task_dir = os.environ.get("FLOW_TASK_DIR")
    if not task_dir:
        return
    try:
        os.makedirs(os.path.join(task_dir, "logs"), exist_ok=True)
        with open(os.path.join(task_dir, "logs", "guard.log"), "a") as f:
            f.write(json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%S"), "reason": reason, "detail": detail}) + "\n")
    except OSError:
        pass


def main():
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return 0
    tool = event.get("tool_name", "")
    tool_input = event.get("tool_input") or {}
    cwd = event.get("cwd") or os.getcwd()
    reason, detail = None, ""
    if tool in ("Bash", "Monitor"):
        # Monitor runs a shell command in the background, as Bash does.
        detail = tool_input.get("command", "")
        reason = check_command(detail, cwd)
    elif tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        detail = tool_input.get("file_path") or tool_input.get("notebook_path") or ""
        only = os.environ.get("FLOW_EDIT_ONLY")
        if only:
            # A chat that edits nothing writes only its own folder of files (bin/flow run_turn `files`).
            if not detail or not under(detail, cwd, [os.path.realpath(only)]):
                reason = "this chat edits no file but those in its own folder, %s" % only
        elif detail:
            reason = check_edit(detail, cwd)
    if reason:
        log_block(reason, detail)
        sys.stderr.write("Blocked by flow guard: %s. %s\n" % (reason, refused_says()))
        return 2
    return 0


def check_edit(path, cwd):
    """Why a file tool may not write `path`, or None: Flow's records never; else, in unattended work, only the change's
    worktrees and what a step writes in the card's folder."""
    reason = kept_by_flow(path, cwd) or held_code(path, cwd) or (GIVEN if in_given([path], cwd) else None)
    if reason or in_chat() or under_roots(path, cwd):
        return reason
    return "file edits are limited to the task's worktrees and the task folder"


def refused_says():
    return ("The user is in this conversation: do it Flow's way, or tell them in a line." if in_chat() else
            "Do the work another way, or record in your output that this step needs the user.")


# ------------------------------------------------------------------------------------------- Antigravity's own hook

# Its tools that change a file, under the names it has given them.
AGY_WRITERS = {"write_file", "edit_file", "write_to_file", "replace_file_content", "multi_replace_file_content",
               "sed_file", "notebook_edit"}
# Its tools that run code Flow's checks can't read.
AGY_SCRIPTS = {"run_workflow", "notebook_execution"}
AGY_READERS = {"read_file", "view_file", "list_dir", "find_by_name", "grep_search", "list_resources", "read_resource"}
AGY_WEB = {"search_web", "read_url_content", "read_url"}
# What a read-only step has besides them: its own lists, tasks and helpers (each helper's calls come through here too).
AGY_PLAIN = {"update_steps", "manage_task", "command_status", "ask_question", "finish", "wait", "define_subagent",
             "manage_subagents", "send_message", "call_mcp_tool"}
# The commands a read-only step may run, each only able to read (lib/flowrunners.py allows the same ones in
# Antigravity's own rules, so a command needs both).
READ_COMMANDS = ("cat", "cut", "diff", "echo", "grep", "head", "jq", "ls", "nl", "pwd", "rg", "tail", "tr", "wc")
READ_GIT = ("blame", "cat-file", "describe", "diff", "grep", "log", "ls-files", "ls-tree", "merge-base", "name-rev",
            "rev-list", "rev-parse", "shortlog", "show", "status")
READ_ONLY_SAYS = "this step only reads: it changes nothing, and runs only commands that read (git log, git diff, grep, ls, cat...)"
WRITTEN_OUT = "in a step that only reads, a command says what it does as written: no redirects, $, { }, # or backquotes " \
              "outside single quotes, and quotes around a pattern"


def reads_only(command):
    """Why a read-only step may not run `command`, or None: every part of it is one of READ_COMMANDS or git's READ_GIT,
    with nothing in it that writes a file, starts something else, or that the shell would make into something else."""
    parts = as_written(command)
    if parts is None:
        return WRITTEN_OUT
    return None if parts and all(only_reads(p) for p in parts) else READ_ONLY_SAYS


def as_written(command):
    """The commands in a line of shell, each as its words, when those are the words the shell would run: None for a line
    with anything it would replace (a variable but Flow's own folders, a substitution, braces, a file's name standing in
    for a pattern where a flag could), a redirect, a group or a comment. For steps that only read: refusing a harmless
    one costs a second try, and letting one through that reads as harmless and isn't would break the promise."""
    parts, word, wild, quote, i = [[]], None, False, None, 0

    def end():
        """The word so far is whole. A pattern becomes files' names, and one named like a flag would be taken as one."""
        if word is not None:
            parts[-1].append(word)
        return not (wild and parts[-1][0] in ("git", "rg"))

    while i < len(command):
        c, rest = command[i], command[i:]
        if quote == "'":
            quote, word = (None, word) if c == "'" else (quote, word + c)
        elif c == "\\":
            if len(rest) < 2:
                return None
            plain = quote == '"' and rest[1] not in '$`"\\\n'
            word = (word or "") + ("\\" if plain else "") + rest[1] if rest[1] != "\n" else word
            i += 1
        elif c == "`":
            return None
        elif c == "$":
            own = re.match(r"\$(?:FLOW_WORKTREE|FLOW_TASK_DIR)(?!\w)", rest)
            if own:
                word, i = (word or "") + "/flow", i + own.end() - 1
            elif re.match(r"\$[\w{(\[@*#?!$-]", rest) or quote is None and re.match(r"\$['\"]", rest):
                return None
            else:
                word = (word or "") + c
        elif quote:
            quote, word = (None, word) if c == quote else (quote, word + c)
        elif c in "'\"":
            quote, word = c, word or ""
        elif c in " \t\n;|&":
            if not end():
                return None
            word, wild = None, False
            if c not in " \t":
                parts.append([])
        elif c in "<>()" or c == "#" and word is None or c == "{" and not re.match(r"\{[\w-]*\}", rest):
            return None
        else:
            wild = wild or c in "*?[" and (word or "-").startswith("-")
            word = (word or "") + c
        i += 1
    if quote or not end():
        return None
    return [p for p in parts if p]


def only_reads(args):
    cmd, rest = args[0], args[1:]
    if cmd == "cd":
        return True
    if cmd == "rg":
        # --pre runs a command on every file it searches.
        return not any(re.match(r"--(?:pre|hostname-bin)(?:=|$)", a) for a in rest)
    if cmd != "git":
        return cmd in READ_COMMANDS
    while rest[:1] in (["-C"], ["--no-pager"]):
        rest = rest[2:] if rest[0] == "-C" else rest[1:]
    if not rest or rest[0] not in READ_GIT:
        return False
    # git takes any beginning of a long flag that is clear: --output writes a file, the others start a program.
    return not any(re.match(r"--(?:ou|op|ext|textc|filt)", a) or (rest[0] == "grep" and re.match(r"-[A-Za-z]*O", a))
                   for a in rest[1:])


def antigravity_blocks(event, read_only=False, no_web=False, servers=()):
    """(why this tool call may not run, what it was about), or (None, ...). `servers`: the MCP servers Flow gave a
    read-only step; the person's own could change anything."""
    call = event.get("toolCall") or {}
    name, args = call.get("name") or "", call.get("args") or {}
    cwd = event.get("cwd") or os.getcwd()
    path = args.get("Path") or args.get("AbsolutePath") or args.get("TargetFile") or ""
    if name in AGY_SCRIPTS:
        return "a workflow script runs outside Flow's checks; use the ordinary tools", name
    if name in AGY_WRITERS:
        if read_only:
            return READ_ONLY_SAYS, path
        # Its own folder for this conversation (its plans and notes) is its to write.
        own = event.get("artifactDirectoryPath")
        if path and own and under(path, cwd, [os.path.realpath(own)]):
            return None, path
        return (check_edit(path, cwd) if path else "a file edit names its file"), path
    if name == "run_command":
        command = args.get("CommandLine") or ""
        return check_command(command, cwd) or (reads_only(command) if read_only else None), command
    if name in ("manage_task", "send_command_input") and args.get("Input"):
        return (READ_ONLY_SAYS if read_only else check_command(args["Input"], cwd)), args["Input"]
    if name in AGY_WEB and no_web:
        return "this step reads someone else's code, and has no web", name
    if name in AGY_READERS:
        return (check_secrets(shlex.quote(path), cwd) or (GIVEN if in_given([path], cwd) else None) if path else None), path
    if name == "invoke_subagent" and args.get("Workspace") not in (None, "", "inherit"):
        return "a helper works in the same folder: a copy of the repository is Flow's to make", name
    if read_only and name == "call_mcp_tool" and args.get("ServerName") not in servers:
        return READ_ONLY_SAYS, name
    if read_only and name not in AGY_PLAIN | AGY_WEB | {"invoke_subagent"}:
        return READ_ONLY_SAYS, name
    return None, name


def antigravity_main(flags):
    """Its hook: a refusal is JSON on stdout. Antigravity lets a call through when its hook fails, so one this can't
    read is refused here."""
    try:
        reason, detail = antigravity_blocks(json.load(sys.stdin), "--read-only" in flags, "--no-web" in flags,
                                            [f[len("--server="):] for f in flags if f.startswith("--server=")])
    except Exception as e:  # noqa: BLE001 - never a way through
        reason, detail = "Flow couldn't read this call (%s)" % type(e).__name__, ""
    if reason:
        log_block(reason, detail)
    print(json.dumps({"decision": "deny", "reason": "Blocked by flow guard: %s. %s" % (reason, refused_says())}
                     if reason else {}))
    return 0


if __name__ == "__main__":
    sys.exit(antigravity_main(sys.argv[2:]) if sys.argv[1:2] == ["--antigravity"] else main())
