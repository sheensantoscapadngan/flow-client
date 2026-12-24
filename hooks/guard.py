#!/usr/bin/python3
"""PreToolUse guard for Claude sessions started by flow.

Blocks the outward-facing or hard-to-reverse actions the workflow never needs an agent to take.
It is a tripwire against a misread task or injected instructions, not a sandbox: shell parsing is
best effort.

Claude Code runs it as its PreToolUse hook. Antigravity runs it as one too, in that tool's own words (`--antigravity`;
lib/flowrunners.py Antigravity attaches it): the same checks, plus `--read-only` for a step that may change nothing,
where only the tools and commands named here run (with `--server=NAME` for each MCP server it may use), and `--no-web`
for one on someone else's code that doesn't search.
"""
import json
import os
import re
import shlex
import sys
import time

SEPARATORS = {";", "&&", "||", "|", "&", "(", ")", ";;", "|&"}
REDIRECTS = {">", ">>", "<", ">&", "&>", "<<", "<<<", ">|", "&>>"}
WRAPPERS = {"sudo", "command", "nohup", "time", "exec", "builtin"}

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
    that line and no further, so the lines after it are checked too. The text of a heredoc is left as words with no
    quotes to pair, up to its first `#` (a heading, say), unless a shell reads it."""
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
                    out.append(without_comments(body) if read else re.split(r"(?:^|(?<=\s))#", body)[0].translate(
                        {ord(q): " " for q in "'\"\\"}))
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
    while args:
        head = args[0]
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", head):
            args = args[1:]
        elif os.path.basename(head) in WRAPPERS:
            args = args[1:]
        elif os.path.basename(head) == "env":
            args = args[1:]
            while args and (args[0].startswith("-") or "=" in args[0]):
                args = args[1:]
        else:
            break
    return args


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


def check_args(args, cwd):
    args = strip_wrappers(args)
    if not args:
        return None
    cmd, rest = os.path.basename(args[0]), args[1:]
    if cmd in ("bash", "sh", "zsh") and "-c" in rest:
        idx = rest.index("-c")
        if idx + 1 < len(rest):
            return check_command(rest[idx + 1], cwd)
    if cmd == "eval":
        return check_command(" ".join(rest), cwd)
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
    if cmd == "flow" and rest[:1] == ["storage"] and "clean" in rest:
        return "flow storage clean removes shared Docker state; flow home does it by itself"
    if cmd == "flow" and rest[:1] == ["rec"]:
        # `flow rec [options] -- COMMAND` runs COMMAND (on the base branch too, with --base), and nothing without the
        # `--`: it is checked as COMMAND is.
        return check_args(rest[rest.index("--") + 1:], cwd) if "--" in rest else None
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
    if segments is None or "`" in command:
        for pattern, reason in RAW_PATTERNS:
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
        elif detail and not under_roots(detail, cwd):
            reason = "file edits are limited to the task's worktrees and the task folder"
    if reason:
        log_block(reason, detail)
        sys.stderr.write("Blocked by flow guard: %s. Do the work another way, or record in your output "
                         "that this step needs the user.\n" % reason)
        return 2
    return 0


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
        if not path or not under(path, cwd, allowed_roots() + ([os.path.realpath(own)] if own else [])):
            return "file edits are limited to the task's worktrees and the task folder", path
        return (GIVEN if in_given([path], cwd) else None), path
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
    print(json.dumps({"decision": "deny", "reason": "Blocked by flow guard: %s. Do the work another way, or record in "
                      "your output that this step needs the user." % reason} if reason else {}))
    return 0


if __name__ == "__main__":
    sys.exit(antigravity_main(sys.argv[2:]) if sys.argv[1:2] == ["--antigravity"] else main())
