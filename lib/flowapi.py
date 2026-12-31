"""The JSON API `flow home` serves under /api/ for the desktop app.

It is a thin layer over the flow CLI: reads come from `flow status --json` and the task folder's files, and every
action runs a flow command in the task's worktree, so no workflow logic lives here. Every request needs the bearer
token `flow home start --json` prints, and a Host of 127.0.0.1 or localhost: other pages open in a browser on this
machine can neither read the token nor reach the API through a rebound domain name. The pages flow home serves
outside /api/ need the same Host and a page key in their path (see page_key).
"""
import contextlib
import hashlib
import hmac
import json
import os
import queue
import re
import secrets
import signal
import subprocess
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import unquote

import flowattach
import flowcommits
import flowintent
import flowmeaning
import flowpid
import flowprogress
import flowreasons
import flowres

# How many cards a machine works on at a time (machine.json `changes_at_a_time`; bin/flow AT_A_TIME is the same number),
# and the most the app lets it be set to.
LINE_SETTING = "changes_at_a_time"
LINE_DEFAULT = 3
LINE_MAX = 12
import flowtrust

# Commands the app starts with a button. Each runs detached in the task's worktree and reports through the task's
# events.jsonl; its output goes to logs/app-<command>-<time>.log.
ACTIONS = {"approve": ["approve"], "run": ["run"], "test": ["test"], "finish": ["finish"], "next": ["next"],
           # Open the pull request once final checks passed, where Flow does not open it by itself (autopilot off). The
           # click in the app is the confirmation the terminal asks for.
           "pr": ["pr", "--yes"],
           # Open the PR now (design.md section 24): commit, push and open it while Flow's checks still run, which carry
           # on beside it and only report from then on. It holds a lock of its own, `pr`, so it never waits on the run.
           "pr-now": ["pr", "--now", "--yes"],
           # Reviews of someone else's PR.
           "review": ["review", "--yes", "--no-triage"], "draft-comments": ["comments", "--draft-only"],
           "post-comments": ["comments", "--yes"], "followup": ["followup"],
           # Run their code: the person allows Flow to run a PR whose author it does not trust (lib/flowtrust.py),
           # then the review goes on with the test pass. Later pushes are checked by themselves, never tested: a test
           # pass runs only when the person asks (design.md section 18).
           "run-code": ["review", "--run-code", "--yes", "--no-triage"],
           # The walkthrough, written again for the code as it is now (the Behaviour view's Update).
           "doc": ["doc"],
           # Merges from the base branch, checked for what they broke or left stale (Check the merge; the git hook
           # runs it by itself after a merge). It holds a lock of its own, `merge-check`.
           "merge-check": ["merge-check"],
           # The change's branch brought up to date with its base branch (design.md section 36): Update or Resolve,
           # then the person's Push or Undo of an update that waits for them. The click is the confirmation.
           "update-base": ["update-base"], "update-base-push": ["update-base", "--push"],
           "update-base-undo": ["update-base", "--undo"], "update-base-accept": ["update-base", "--accept"],
           # Changing an approved plan (design.md section 25): open it to change, or keep the one approved before. After
           # the build this is the rare Re-plan from scratch; a change in what it does is a decision instead.
           "reopen-plan": ["plan", "--reopen", "--open-only"], "keep-plan": ["plan", "--keep"],
           # After the build (design.md section 25): a hand edit of the plan's criteria made into a decision and a fix
           # (Make the code match), or put back (Undo my edit); a change that changes what the change is for, made
           # here anyway or left for a new change. Change what's built itself is POST /api/decisions.
           "change-match": ["change", "--match-plan"], "change-undo": ["change", "--undo-plan-edit"],
           "change-here": ["change", "--here"], "change-new-card": ["change", "--new-card"],
           # The plan revised with the person's answers to the plan review's findings, then reviewed again (design.md
           # section 24): started by itself as the last answer lands (plan_review_answer), or by Revise the plan.
           "revise-plan": ["revise-plan"]}
# Drafting and posting a review's comments, which run beside whatever else runs on the card.
COMMENT_ACTIONS = ("draft-comments", "post-comments")
ACTION_ARGS = ("--skip-plan-review", "--again", "--accept-findings", "--no-run", "--light", "--no-test", "--force",
               "--redraft", "--anyway")
# The flags an action takes when it takes fewer than ACTION_ARGS: the rest are dropped, as unknown ones are.
ACTION_ONLY_ARGS = {"merge-check": ("--again",), "reopen-plan": (), "keep-plan": (), "revise-plan": (), "update-base": (),
                    "change-match": (), "change-undo": (), "change-here": (), "change-new-card": (),
                    "update-base-push": (), "update-base-undo": (), "update-base-accept": (), "run-code": (), "pr-now": ("--anyway",)}
# One merge to check (`merge` in the body of merge-check): a commit by its hash, never a ref or an option.
MERGE_SHA = re.compile(r"^[0-9a-f]{7,40}$")
# A test scenario by its id: the plan's T3, a pass's X1, a case the person added H1.
SCENARIO_ID = re.compile(r"^[A-Z]{1,3}\d{1,4}$")
# A decision on the card's record by its id (lib/flowrecord.py: rec:3), never an option.
DECISION_ID = re.compile(r"^[A-Za-z][A-Za-z0-9:._-]{0,60}$")
TASK_NAME = re.compile(r"^[A-Za-z0-9._@-]+$")
EVENT_WAIT_MAX = 30
PR_CACHE = ".pr.json"
TICKET_CACHE = ".ticket.json"
PR_MAX_AGE = 300
# How often a card's reads check, in the background, whether its PR or ticket is due a lookup (Api.lookups_later).
LOOKUP_CHECK_EVERY = 5
# Reviewers said: GitHub is asked for a card's review threads at most this often (in the background), the threads it
# saved are served in between (Api.address); and a saved read is trusted this long while nothing local changed.
ADDRESS_NET_EVERY = 60
ADDRESS_LOCAL_MAX_AGE = 30
# What the last read of GitHub saved in the address task (bin/flow address_save_threads, app/docs/shapes-address.md).
ADDRESS_THREADS = "threads.json"
# Said on the threads when the background read of GitHub failed: they show as of when it last worked.
ADDRESS_REFRESH_FAILED = "Flow couldn't check GitHub for new comments just now."
# How long a card's status is trusted while nothing it is built from changed (Api.stamp): what the stamp cannot see,
# such as a slot stopped outside the service, shows within this long.
STATUS_TRUST = 30
# A read inside the service (Api.engine_read) slower than READ_SLOW_S this many times in a row for one card makes that
# card's reads `flow` commands again for READ_OFF_S.
READ_SLOW_S = 8
READ_SLOW_TIMES = 3
READ_OFF_S = 600
# A worktree's tree_stamp (git status) is taken at most this often for a read; a newer one comes in the background.
TREE_EVERY = 2
# GET /api/feed says it is alive this often, with nothing else to say (app/src/shared/feed.ts BEAT_DEAD_MS).
FEED_BEAT_S = 10
# The card's last built status, saved by the service with what its card folder was then and the git answers it used
# (Api.keep_status), so the first read after `flow home` starts answers at once (kept_status).
KEPT_STATUS = ".status-kept.json"
# What a status read keeps of its own work in the card's folder, from the card's other files (bin/flow: the answers
# already given, the base's last comparison, what the walkthrough rests on, the status itself): never a reason to build
# it again, and never a change the app is told of.
STATUS_CACHES = (".answers.json", ".base.json", ".rests-on.json", KEPT_STATUS)
# The main checkout of each worktree the service saw a card's app run from (retire_app).
APP_DONE = ".app-done.json"
# The cards that wait on someone else, by (kind, phase): a build card whose PR is open, a review whose comments are
# posted. Their app stops whenever nothing uses it (retire_app).
WAITS_ON_OTHERS = {("build", "finished"): "its PR is open", ("review", "waiting_on_author"): "its review is done"}
# Making room for an app about to start (app_room): how long all of it may take before the app starts regardless, how
# long one app's stop may, and how long the other cards' slots are listed for before only those already listed count.
ROOM_DEADLINE_S = 120
ROOM_STOP_S = 90
ROOM_LIST_S = 20


def card_worktrees(state):
    """The worktrees a card's state.json names: its own and each linked repository's. Empty for a state that is no
    task."""
    if not isinstance(state, dict):
        return []
    trees = [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or [] if isinstance(l, dict)]
    return [wt for wt in trees if isinstance(wt, str) and wt]
# The conversations the app holds turn by turn, and the name each one's turns go by on the card's registry (an old
# lock's, lib/flowres.py lock_holders).
SESSIONS = {"plan": ".lock", "discuss": ".lock-discuss", "stack-init": ".lock-stack-init"}
# A main-chat turn that only reads, while something else writes the code (bin/flow discuss_busy_turn), goes by this
# name instead. It is the same conversation, so it counts wherever the main chat's turn is looked for (session_locks).
MAIN_CHAT_READ = ".lock-main-chat"


def session_locks(kind):
    """The names a conversation's turns go by: its own, and for the main chat also the one its reading turns go by."""
    return (SESSIONS[kind], MAIN_CHAT_READ) if kind == "discuss" else (SESSIONS[kind],)
DECISIONS = ("fix", "drop", "note", "defer", "comment", "ask", "undecided")
# What "Fix it" says to the discussion; the discussion's prompt already lists the fixes decided and not made.
FIX_MESSAGE = "Make the fixes I decided now, then tell me in a few lines what you changed."
# How the edits kept for when the code is free are asked for in their chat (Api.kept_edits); the app shows the turn as this.
WAITED_MESSAGE = "The code is free now, so make what I asked for:"
WAITING_MAX_AGE = 120
# How long when a card's code last changed is kept, beside its stages (Api.doc_later).
DOC_LAST_MAX_AGE = 15
BRANCH = re.compile(r"^(?!-)(?!.*\.\.)(?!.*//)[A-Za-z0-9._/-]{1,100}(?<![./])$")


# Whether a process runs (a zombie counts as gone): lib/flowpid.py, Flow's one check.
pid_alive = flowpid.alive


def install_stamp(home=None):
    """Flow's links on this machine as they are now (~/bin/flow and the skill folders, from install.sh), cheaply: the
    link's target and when each was last changed. Doctor's and the machines' answers are kept while it stays the same,
    so relinking (the app after an update, Fix, install.sh in a terminal) is seen on the next ask, not 30 s later."""
    home = Path(home or Path.home())
    out = []
    for p in (home / "bin" / "flow", home / ".claude" / "skills", home / ".codex" / "skills"):
        try:
            st = os.lstat(str(p))
            out.append((str(p), st.st_mtime_ns, os.readlink(str(p)) if os.path.islink(str(p)) else None))
        except OSError:
            out.append((str(p), None, None))
    return tuple(out)


def tree_stamp(worktree):
    """A worktree as its status sees it, cheaply (lib/flowrepos.py tree_stamp, the same stamp a status build keys its
    git answers on): HEAD and the repository's refs, and each changed, staged or untracked file stat'ed, so an edit to
    an already changed file counts too."""
    import flowrepos
    return flowrepos.tree_stamp(worktree) or (str(worktree), None)


def load_token(path):
    """The API token, created (mode 0600) the first time. Two processes creating it at once agree on one: the token
    is written to a file of its own (O_EXCL, 0600) and linked into place, which fails when another got there first,
    and then that one's token is read."""
    path = Path(path)
    try:
        token = path.read_text().strip()
        if token:
            return token
    except OSError:
        pass
    path.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_urlsafe(32)
    tmp = path.with_name("%s.%d.%s" % (path.name, os.getpid(), secrets.token_hex(4)))
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w") as f:
            f.write(token + "\n")
        try:
            os.link(str(tmp), str(path))
            return token
        except FileExistsError:
            winner = path.read_text().strip()
            if winner:
                return winner
            # An empty token file (left by a crash): ours replaces it.
            os.replace(str(tmp), str(path))
            return token
    finally:
        try:
            os.unlink(str(tmp))
        except OSError:
            pass


# Pages (the home page, task pages, attachments) open in a browser or the app's webviews, which cannot send the
# bearer token. They take a page key instead: `<expiry>.<HMAC of the token>`, given once as ?k= (from
# GET /api/page-key, or the link `flow home url` prints), which flow home swaps for a key at the start of the path
# (/k/<key>/...) that the page's relative links carry, good for PAGE_SESSION_TTL. No cookie: a browser would send it
# to every server on localhost, whatever its port.
PAGE_KEY_TTL = 3600
PAGE_SESSION_TTL = 12 * 3600
LOOPBACK = ("127.0.0.1", "localhost")


def page_key(token, ttl=PAGE_KEY_TTL, now=None):
    expires = int((now or time.time()) + ttl)
    sig = hmac.new(token.encode(), b"flow-home-page|%d" % expires, hashlib.sha256).hexdigest()
    return "%d.%s" % (expires, sig)


def page_key_ok(token, key, now=None):
    try:
        expires, sig = str(key).split(".", 1)
        expires = int(expires)
    except ValueError:
        return False
    if not token or expires < (now or time.time()):
        return False
    want = hmac.new(token.encode(), b"flow-home-page|%d" % expires, hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig.encode(), want.encode())


def loopback_host(headers):
    """Whether the request names this machine (127.0.0.1 or localhost): a rebound domain name never does."""
    host = (headers.get("Host") or "").strip().lower()
    name = host.rsplit(":", 1)[0] if not host.startswith("[") else host.split("]")[0] + "]"
    return name in LOOPBACK


def bearer_ok(headers, token):
    auth = headers.get("Authorization") or ""
    given = auth[len("Bearer "):].strip() if auth.startswith("Bearer ") else ""
    return bool(given and token) and hmac.compare_digest(given.encode(), token.encode())


def gone_within(holders, wait):
    """The holders whose process is still there after up to `wait` seconds."""
    deadline = time.time() + wait
    while True:
        left = [h for h in holders if flowpid.alive(h["pid"])]
        if not left or time.time() >= deadline:
            return left
        time.sleep(0.1)


def interrupt(holders, wait, chose=None):
    """Stops each holder's process as Ctrl+C would (SIGINT), then SIGTERM, to its process group when it leads one,
    for one that is still there after `wait` seconds (a command under nohup ignores SIGINT). An ApiError when one
    outlives both. `chose`: the card's folder when the person chose this stop (their Stop on the card, the pane or a
    row, or Cancel on a running request): noted for each process first (flowprogress.note_stop), which is what tells
    it from an end nobody chose (Flow quit, the machine slept, an error). The one place a card's work is stopped."""
    for h in holders:
        if chose is not None:
            flowprogress.note_stop(chose, h["pid"])
        try:
            os.kill(h["pid"], signal.SIGINT)
        except OSError:
            pass
    left = gone_within(holders, wait)
    for h in left:
        try:
            os.killpg(h["pid"], signal.SIGTERM)
        except OSError:
            try:
                os.kill(h["pid"], signal.SIGTERM)
            except OSError:
                pass
    left = gone_within(left, wait)
    if left:
        raise ApiError(500, "flow %s (pid %d) did not stop" % (left[0]["command"], left[0]["pid"]))


# Google Chrome and Chromium on Linux, by the names their packages put on PATH.
LINUX_CHROMES = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")

class ApiError(Exception):
    def __init__(self, code, message, reason=None, source=None, fields=None, refusal=None):
        Exception.__init__(self, message)
        self.code = code
        # `refusal`: the refusal's code of lib/flowreasons.json. It is the answer's `reason` unless an older word the
        # app reads is given there (no_browser); an intent that fails on it records the code either way
        # (flowowner.reason_of).
        self.reason = reason or refusal
        self.refusal = refusal
        self.source = source
        # The reason's fields, when `reason` is a code of lib/flowreasons.json the app words itself.
        self.fields = fields

    @classmethod
    def refused(cls, r, code=422):
        """A Refusal (lib/flowreasons.py) as an answer: its reason code and fields, its words for older apps."""
        return cls(code, str(r), r.code, fields=r.fields)


# A ticket problem as an HTTP answer; `reason` says which, since a 401 here is the tracker's, not the app's token.
TICKET_STATUS = {"no_source": 400, "not_connected": 409, "rejected": 401, "not_found": 404, "unreachable": 502}
TICKET_MAX_AGE = 300
MINE_MAX_AGE = 60
PR_DETAILS_MAX_AGE = 60
# A pasted pull request GitHub did not give (chat_pull), and whether a chat's branches have commits it has not read.
CHAT_PULL_RETRY_AGE = 3
CHAT_NEWER_MAX_AGE = 45
# A repository problem (lib/flowrepos.py RepoError) as an HTTP answer.
REPO_STATUS = {"bad_repo": 400, "not_found": 404, "gh_missing": 409, "gh_failed": 502, "clone_failed": 502}
# Files the app uploads for a card that does not exist yet (New card's notes), until the card's first turn takes them.
UPLOADS = ".app-uploads"
CAPACITY_MAX_AGE = 10
# The machines' registry probes each one over SSH; the board and New card read it often.
MACHINES_MAX_AGE = 30
# How long GET /api/machine keeps `flow doctor`'s answer (its sign-in checks run claude, codex and the keychain).
DOCTOR_MAX_AGE = 60
# How often the service reads the machines again on its own while something waits on them (Api.watch_machines): a
# queued card looks for room (besides when a card's app stops), and a machine behind this Flow for its update.
MACHINES_CHECK = 60
UPLOAD_MAX = flowattach.UPLOAD_MAX  # the largest attachment, checked before the service reads the body


def ticket_error(e, source=None):
    return ApiError(TICKET_STATUS.get(e.reason, 502), str(e), e.reason, e.source or source)


def repo_error(e):
    return ApiError(REPO_STATUS.get(e.reason, 502), str(e), e.reason)


def record_needs(record):
    """What in a card's record waits on the person, as its Next panel says it: open decisions, decisions that conflict
    with earlier ones, and decisions what was built does not follow. The board's tile says Needs you for these too."""
    summary = (record or {}).get("summary") or {}
    followed = summary.get("decisions_followed") or {}
    return int(summary.get("open") or 0) + int(summary.get("conflicts") or 0) + int(followed.get("not_followed") or 0)


def board_pr(pr):
    """A card's PR as the board's tile needs it: the details without the description, the comments' text and each
    check, which the card itself shows."""
    if not isinstance(pr, dict) or not isinstance(pr.get("details"), dict):
        return pr
    d = pr["details"]
    return dict(pr, details=dict({k: v for k, v in d.items() if k not in ("body", "comments", "checks")},
                                 checks={k: v for k, v in (d.get("checks") or {}).items() if k != "items"},
                                 comments={"count": (d.get("comments") or {}).get("count")}))


def board_ticket(ticket):
    """A card's ticket as the board's tile needs it: the details without the description."""
    if not isinstance(ticket, dict) or not isinstance(ticket.get("details"), dict):
        return ticket
    return dict(ticket, details={k: v for k, v in ticket["details"].items() if k != "body"})


def cloned(progress, event):
    """A clone's progress line ({phase, percent, message}) as the start's: its percent, and its words."""
    if event.get("message"):
        progress.output()
    if isinstance(event.get("percent"), (int, float)):
        progress.count(int(event["percent"]), 100, "percent")


def flow_reason(r):
    """The reason code a flow command refused with ({code, fields}, its `flow-reason:` line), or None."""
    for line in reversed((r.stderr or "").splitlines()):
        if line.startswith(REASON_LINE):
            try:
                found = json.loads(line[len(REASON_LINE):])
            except ValueError:
                return None
            return found if isinstance(found, dict) and flowreasons.is_known(found.get("code")) else None
    return None


def command_failed(r, status, default):
    """A failed flow command as an answer: its reason code and fields when it refused with one (the app words it),
    and its words (flow_error) for older apps."""
    found = flow_reason(r)
    return ApiError(status, flow_error(r) or default, found["code"] if found else None,
                    fields=found.get("fields") if found else None)


REASON_LINE = "flow-reason: "


def end_group(proc, grace=5):
    """Ends a command flow home started and everything it started (its process group), as Stop does: asked first, and
    killed when it has not gone `grace` seconds later."""
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except OSError:
            return
        try:
            proc.wait(timeout=grace)
            return
        except subprocess.TimeoutExpired:
            pass


def flow_error(r):
    """Why a flow command failed, for the app, which shows the first line: from its `flow: ` error on, when it printed
    one, so a line printed before it (a note) cannot stand in for the reason; else all it printed."""
    lines = [l for l in (r.stderr or r.stdout).strip().splitlines() if not l.startswith(REASON_LINE)]
    start = next((i for i, line in enumerate(lines) if line.startswith("flow: ")), 0)
    return "\n".join(lines[start:]).replace("flow: ", "", 1)[-500:]


def fix_turn(progress, line):
    """What one line of a "Fix it" step's stream says of its turn: its own waiting line (bin/flow waiting_line) has the
    fix wait, with no step and no clock (lib/flowprogress.py); any other line is work, so it goes on."""
    if line.get("type") == "flow" and line.get("event") == "waiting":
        reason = line.get("reason") or {}
        fields = reason.get("fields") or {}
        progress.wait({"res": str(reason.get("code") or "").partition(".")[2] or "entry", "what": fields.get("what"),
                       "eta_s": fields.get("eta_s"), "behind": line.get("behind")})
        return
    progress.go()
    progress.begin()
    progress.output()


def address_prs_read(view):
    """The PRs on a card a read of its review threads reached (`flow address --threads`: its `prs`, without the ones it
    could not read; an engine before them lists the card's own `pr` alone), each as {url, repo}: `repo` what its
    threads carry (none for the card's own, a linked repository's name)."""
    prs = [p for p in view.get("prs") or [] if isinstance(p, dict)]
    if not prs:
        return [{"url": (view.get("pr") or {}).get("url"), "repo": None}]
    return [{"url": p.get("url"), "repo": None if p.get("primary") else p.get("name")}
            for p in prs if p.get("url") and not p.get("error")]


def legacy_intent(method, parts, body):
    """The intent an older route stands for, when the app asks for intents (X-Flow-Intents: 1): (card, kind, args), or
    None for a route that is not one. Its args are the route's body, with what its path named."""
    body = body if isinstance(body, dict) else {}
    if len(parts) < 3 or parts[0] != "tasks" or method not in ("POST", "PUT", "DELETE"):
        return None
    name, rest = parts[1], [unquote(p) for p in parts[2:]]
    args = {k: v for k, v in body.items() if k != "intent_id"}
    if len(rest) == 2 and rest[0] == "actions":
        if rest[1] == "stop":
            return name, "stop", {}
        if rest[1] == "test" and args.get("show") is not None:
            return name, "test.show", {"show": args["show"], **({"only": args["only"]} if args.get("only") else {})}
        return (name, "start." + rest[1], args) if "start." + rest[1] in flowintent.KINDS else None
    if rest == ["retest"]:
        return name, "test.again", {"scenarios": args["scenarios"]} if args.get("scenarios") else {}
    if rest == ["doc"]:
        return name, "start.doc", args
    if rest == ["fix"]:
        return name, "fix.make", args
    if rest == ["decisions"]:
        return name, "decide", args
    if rest == ["address", "post"]:
        return name, "post.replies", args
    if rest == ["comments", "post"]:
        return name, "post.comments", args
    if rest == ["replay"]:
        return name, "replay.start", args
    if len(rest) == 3 and rest[0] == "sessions" and rest[2] == "turn":
        return name, ("repair.send" if rest[1] == "repair" else "chat.send"), dict(args, session=rest[1])
    if len(rest) == 3 and rest[0] == "sessions" and rest[2] == "done" and rest[1] == "discuss":
        return name, "check.edits", {}
    if len(rest) == 3 and rest[0] == "threads" and rest[2] == "turn":
        return name, "go_ahead", dict(args, thread=rest[1])
    if len(rest) == 3 and rest[0] == "chats" and rest[2] in ("turn", "done"):
        return name, "chat.card_" + ("send" if rest[2] == "turn" else "done"), dict(args, chat=rest[1])
    if len(rest) == 3 and rest[0] == "scenarios" and rest[2] in ("unblock", "mark"):
        return name, "step." + rest[2], dict(args, case=rest[1])
    if len(rest) == 3 and rest[:2] == ["address", "threads"]:
        return name, "address.decide", dict(args, key=rest[2])
    if len(rest) == 4 and rest[:2] == ["address", "threads"] and rest[3] in ("undo", "redraft", "push-back"):
        return name, "address." + rest[3].replace("-", "_"), dict(args, key=rest[2])
    return None


# What a command this service starts gets that a replay in the person's terminal doesn't: it is theirs, not the app's.
TERMINAL_LEAVES = {"FLOW_SETUP", "FLOW_OWNER_CALL", "FLOW_RUN_DOC", "FLOW_SESSIONS_SOCK", "FLOW_INTENT", "FLOW_BY",
                   "FLOW_INTENT_AT", "FLOW_APP_TASK", "FLOW_TASK_DIR", "FLOW_WORKTREE"}


class Api:
    def __init__(self, flow_cmd, work_dir, token, version, port=None, env=None, browser_dir=None, settings=None,
                 config_dir=None, engine=None):
        """`flow_cmd` is the argv that runs this flow ([python, lib/flowboot.py, bin/flow]: bin/flow FLOW_CMD), ending
        in bin/flow; `env` adds variables to every command;
        `browser_dir` holds the agent browser's profile and state; `settings()` gives flow's settings as they are now
        (clones_dir, cache_dir...) and `config_dir` is the private folder, for New card's repository picker. `engine`
        reads inside this process (bin/flow EngineReads: a card's status, its PR's comments) instead of a `flow`
        command per read; without it (tests with a stand-in flow), every read is a command (engine_read)."""
        self.flow_cmd = list(flow_cmd)
        self.engine = engine
        # Per card: how many reads in a row ran slow inside the process, and until when its reads are commands instead
        # (engine_read's breaker).
        self._slow_reads = {}
        self._reads_off = {}
        # Each worktree's tree_stamp and when it was taken (tree_stamp_now): a read uses the last one for TREE_EVERY.
        self._trees = {}
        self._trees_reading = set()
        # Each card's saved status (keep_status): when the last one saved was built, and the cards whose saved git
        # answers were put back already (restore_facts).
        self._keep_lock = threading.Lock()
        self._kept_at = {}
        self._facts_restored = set()
        # Per card: what Flow decided by itself (review_later, doc_later) from its last current status, shown while a
        # newer one is built (status).
        self._auto_views = {}
        self.work = Path(work_dir).resolve() if Path(work_dir).exists() else Path(work_dir)
        self.token = token
        self.version = version
        self.port = port
        self.env = dict(env or {})
        self._cache = {}
        self._flights = {}
        # latest_flight's lanes: {lane: {lock, waiting: {key: flight}}}.
        self._lanes = {}
        # The base fetches in flight, by card, and when each repository's base was last fetched (base_fetch_later).
        self._fetching = set()
        self._fetched = {}
        # Reviewers said (Api.address): each card's address task folder, the cards whose threads are being read from
        # GitHub in the background, and why the last such read failed.
        self._address_folders = {}
        self._address_refreshing = set()
        self._address_errors = {}
        # The PR and ticket lookups in the background, by (kind, card), and when each last started (lookups_later).
        self._looking = set()
        self._looked = {}
        # The reviews started from the inbox, by PR key (inbox_start). Made here, not with the inbox: another machine's
        # Flow is asked to start a review without ever having read its own inbox.
        self._inbox_starts = {}
        self._retiring = set()
        # {card: the newest mark of its app's start when the app was last seen not running} (app_upkeep).
        self._app_seen = {}
        # Apps give way (app_room): one start makes room at a time, and when a window last followed each card
        # (feed), kept while the service runs.
        self._room_lock = threading.Lock()
        self._followed = {}
        self._lock = threading.Lock()
        self.browser_dir = Path(browser_dir) if browser_dir else None
        self._browser_lock = threading.Lock()
        self._stopping = set()
        # Cards made from a chat's changes get their branches one after another: a free branch name is chosen before
        # the branch exists (repo_chat_build).
        self._chat_starting = threading.Lock()
        self.settings = settings or dict
        # `flow address --prepare` per PR url, started on new comments (address_prepare_start): the thread keys each
        # read started on, and its process.
        self._prepare_lock = threading.Lock()
        self._prepare_seen = {}
        self._prepare_procs = {}
        self.config_dir = Path(config_dir) if config_dir else None
        self._clones = {}
        self._apps = None
        self._queue_lock = threading.Lock()
        self._machines_watch = None
        # The other machines' Flow kept on this one's (machine_updates), made on first use.
        self._updates = None
        # When this machine's Docker storage is due a clean-up (machine_upkeep), made on first use.
        self._storage = None
        # Try it's terminal: the command running for each card (try_run), so Stop can end it.
        self._tries = {}
        # The walkthrough written again by itself (doc_later): one card at a time on this machine.
        self._doc_lock = threading.Lock()
        self._doc_pid = None
        # A PR under review checked again by Flow itself after its author pushed (review_later): one card at a time.
        self._review_pid = None
        # Show it working asked while the card was busy (show_queue.json): kept per card, started once it is free.
        self._show_lock = threading.Lock()
        # The run each card's Show it working started, which holds the card from the start (its lock comes a moment
        # later, once the command is up).
        self._show_pids = {}
        # What each such run reruns (test_covers): a set of scenario ids, or "all".
        self._test_runs = {}
        # Search inside the cards (GET /api/search, lib/flowsearch.py): what each card's files said, by their stamp.
        self._search = None
        # The owner of each card's live state: the person's requests (intents), what runs on the card, its rev
        # (lib/flowowner.py).
        import flowowner
        self.owner = flowowner.Owner(self)
        # What an intent being carried out adds to the environment of the commands it starts (intent_env).
        self._local = threading.local()
        # The commands this service started, by pid ((process, when)), so the owner can follow one to its exit code.
        self._procs = {}
        # Live sessions (lib/flowsessions.py, design.md section 45), while `live_sessions` is on: the agents kept
        # running between messages, and the turn commands started before the person sends. Made on first use.
        self._live_lock = threading.Lock()
        self._sessions = None
        self._sessions_failed = False
        self._prepared = None

    # ---------------------------------------------------------------------------------------- checks

    def allowed(self, headers):
        """Whether a request carries the token and a loopback Host."""
        return loopback_host(headers) and bearer_ok(headers, self.token)

    def page_key(self):
        """A key that opens the pages for PAGE_KEY_TTL seconds: add ?k=<key> to a page's URL."""
        key = page_key(self.token)
        return {"key": key, "param": "k", "expires": int(key.split(".")[0])}

    # ---------------------------------------------------------------------------------------- helpers

    def task_dir(self, name):
        if not TASK_NAME.match(name or ""):
            raise ApiError(404, "no such task")
        d = (self.work / name)
        if d.resolve().parent != self.work.resolve() or not (d / "state.json").is_file():
            raise ApiError(404, "no such task")
        return d

    def cards(self):
        """The state.json of every card, oldest name first: a card's helper folders (a follow-up round's review, its
        `flow address` and fixes tasks) are part of it and never a card (lib/flowres.py cards). Everything that lists
        cards lists these."""
        return [d / "state.json" for d in sorted(flowres.cards(self.work))]

    def card_name(self, name):
        """The card a request's task name means: a helper folder's name is its card's (lib/flowres.py shown_on), so
        nothing is ever read from or run on a helper folder as if it were a card."""
        if not TASK_NAME.match(name or "") or not (self.work / name / "state.json").is_file():
            return name
        return flowres.shown_on(self.work / name).name

    def task_state(self, d):
        try:
            return json.loads((d / "state.json").read_text())
        except (OSError, ValueError):
            raise ApiError(500, "state.json of %s cannot be read" % d.name)

    def worktree(self, d):
        wt = self.task_state(d).get("worktree") or ""
        if not wt or not Path(wt).is_dir():
            raise ApiError(409, "the task's worktree %s no longer exists" % (wt or "(none)"),
                           refusal="failed.worktree_gone")
        return wt

    def command_env(self, task=None):
        env = dict(os.environ, **self.env)
        env["FLOW_SETUP"] = "0"
        # A terminal's reminders (`run flow sync push`, `run flow update`) are for a terminal, not the app: the app
        # sends the private folder to a machine itself before a card is placed there (`flow machine prepare`), and on
        # stderr such a note came first and the app showed it in place of the reason a command failed.
        env["FLOW_NO_UPDATE_NOTICE"] = "1"
        # The owner's own commands write their records themselves: they never ask the owner back (lib/flowclient.py).
        env["FLOW_OWNER_CALL"] = "1"
        # The app's Behaviour view is the walkthrough, so the runs it starts write one (`run_doc`, off in a terminal).
        env.setdefault("FLOW_RUN_DOC", "1")
        # Their output goes to `.app-logs` files, which stay empty until exit when Python buffers it.
        env.setdefault("PYTHONUNBUFFERED", "1")
        live = self.browser_status()
        if live["running"]:
            env.update({"FLOW_BROWSER": "cdp-local", "FLOW_CDP_ENDPOINT": live["endpoint"]})
        if task:
            env["FLOW_APP_TASK"] = task
        if self._sessions is not None:
            # A turn's agent is the live one flow home keeps for its conversation (bin/flow run_turn).
            env["FLOW_SESSIONS_SOCK"] = str(self._sessions.path)
        env.update(getattr(self._local, "intent", None) or {})
        return env

    @contextlib.contextmanager
    def intent_env(self, intent_id, by="you", at=None):
        """Commands started in the block carry out intent `intent_id` (FLOW_INTENT): they take over its reservation
        on the card's registry (lib/flowres.py) instead of waiting behind it, and keep its place in line (`at`)."""
        self._local.intent = dict({"FLOW_INTENT": intent_id, "FLOW_BY": by}, **({"FLOW_INTENT_AT": str(at)} if at else {}))
        try:
            yield
        finally:
            self._local.intent = None

    def res_scopes(self, d):
        """Where the card's resources outside its folder keep their claims: the machine's browser and its turns, the
        repository's stack profile (lib/flowres.py)."""
        out = {"turn": self.turn_scope()}
        if self.browser_dir:
            out["browser"] = flowres.browser_scope(self.browser_dir)
        try:
            repo = self.task_state(d).get("repo")
        except ApiError:
            repo = None
        if repo:
            out["profile"] = flowres.profile_scope(self.cache_dir(), repo)
        return out

    def cache_dir(self):
        """Flow's cache folder on this machine, as the engine reads it (bin/flow res_scopes)."""
        return os.path.expanduser(os.environ.get("FLOW_CACHE_DIR") or (self.settings() or {}).get("cache_dir")
                                  or "~/.cache/flow")

    def turn_scope(self):
        """Where this machine's turns are kept (lib/flowres.py turn_scope): one place for every card on it."""
        return flowres.turn_scope(self.cache_dir())

    # ---------------------------------------------------------------------------------------- the line
    # A machine works on so many cards at a time (machine.json `changes_at_a_time`); a build, a review or a round asked
    # for beyond that waits its turn and starts by itself (design.md section 55). The turns are lib/flowres.py's
    # `turn`; here is what the app reads and changes of them.

    def line(self, patch=None):
        """GET /api/machine/line: {limit, working, waiting}: how many cards this machine works on at a time, the cards
        that hold a turn now and the ones waiting for one in the order they go, each {name, title, kind}. POST {limit:
        n} (1 to LINE_MAX) changes the number for this machine, and answers the same; the cards waiting start at once
        when it grew."""
        if patch is not None:
            n = patch.get("limit") if isinstance(patch, dict) else None
            if isinstance(n, bool) or not isinstance(n, int) or not 1 <= n <= LINE_MAX:
                raise ApiError(400, "send {\"limit\": a whole number from 1 to %d}" % LINE_MAX)
            if not self.config_dir:
                raise ApiError(500, "this Flow has no settings folder to keep it in")
            import flowunblock
            try:
                flowunblock.set_value(self.config_dir, LINE_SETTING, n)
            except (flowunblock.UnblockError, OSError) as e:
                raise ApiError(500, str(e))
            with self._lock:
                self._cache.pop("machines", None)
                self._cache.pop("capacity", None)
        return self.line_view(limit=(patch or {}).get("limit"))

    def line_view(self, limit=None):
        found = flowres.line(self.turn_scope())

        def card(name):
            try:
                state = self.task_state(self.work / name)
            except ApiError:
                state = {}
            import flowtickets
            title = flowtickets.card_title(state, self.work / name) or state.get("ticket") or state.get("branch") or name
            return {"name": name, "title": title, "kind": state.get("kind") or "build"}
        at_a_time = (self.settings() or {}).get(LINE_SETTING)
        return {"limit": limit or found["limit"] or (at_a_time if isinstance(at_a_time, int) else LINE_DEFAULT),
                "working": [card(n) for n in found["working"]], "waiting": [card(n) for n in found["waiting"]]}

    def card_line(self, d):
        """Where a card stands while its work waits for one of the machine's turns: {n: its place in line, of: how many
        cards the machine works on at a time}, or None when it waits for none."""
        for h in flowres.holders(d):
            waits = h.get("waits") or {}
            if waits.get("res") == flowres.TURN and not h.get("holds"):
                return {"n": waits.get("n"), "of": waits.get("of")}
        return None

    def line_first(self, name):
        """POST /api/tasks/<card>/line/first: Build next. The card goes first among the ones waiting for a turn on this
        machine; nothing that works is stopped for it. Answers the line (line_view). One that waits for no turn is told
        so (`not_waiting`)."""
        d = self.task_dir(name)
        if self.card_line(d) is None:
            raise ApiError(409, "it is not waiting for a turn", "not_waiting")
        flowres.first_in_line(self.turn_scope(), flowres.card_of(d).name)
        return self.line_view()

    def proc_of(self, pid):
        """The process this service started with that pid (Api.start), or None."""
        with self._lock:
            got = self._procs.pop(pid, None)
        return got[0] if got else None

    def flow(self, args, cwd, task=None, timeout=120):
        r = subprocess.run(self.flow_cmd + list(args), cwd=str(cwd), env=self.command_env(task), capture_output=True,
                           text=True, timeout=timeout)
        return r

    def flow_json(self, args, cwd, task=None, timeout=120):
        r = self.flow(args, cwd, task, timeout)
        try:
            return json.loads(r.stdout)
        except ValueError:
            raise ApiError(500, "flow %s failed: %s" % (" ".join(args), (r.stderr or r.stdout).strip()[-500:]))

    def single_flight(self, key, compute):
        """compute() once for every caller asking for `key` at the same time: one that arrives while it runs waits and
        gets the same value (or the same error). The app's polls ask for the same card, PR and machine many times at
        once, and each answer can take seconds under load; without this every one of them ran its own `flow doctor`,
        `flow status` or `gh pr view`, which made the load worse."""
        with self._lock:
            flight = self._flights.get(key)
            leader = flight is None
            if leader:
                flight = self._flights[key] = {"done": threading.Event()}
        if not leader:
            flight["done"].wait()
            if "error" in flight:
                raise flight["error"]
            return flight["value"]
        try:
            flight["value"] = compute()
        except BaseException as e:
            flight["error"] = e
            raise
        finally:
            with self._lock:
                self._flights.pop(key, None)
            flight["done"].set()
        return flight["value"]

    def latest_flight(self, lane, key, compute):
        """compute() for `key`, one at a time per `lane`, and never queued twice: a call that comes while another of
        the lane runs waits for it to end and then runs once, and every call for the same `key` that comes while
        that one waits shares its run and its answer (or its error). So work asked for again and again while it
        runs (the check after each reply of a card's chat) runs once more with the latest there is to read, never
        once per ask, as a card's status is built again (lib/flowowner.py rebuild)."""
        with self._lock:
            turn = self._lanes.setdefault(lane, {"lock": threading.Lock(), "waiting": {}})
            flight = turn["waiting"].get(key)
            leader = flight is None
            if leader:
                flight = turn["waiting"][key] = {"done": threading.Event()}
        if not leader:
            flight["done"].wait()
            if "error" in flight:
                raise flight["error"]
            return flight["value"]
        try:
            with turn["lock"]:
                with self._lock:
                    # From here it runs: one that asks now reads what this run may not, and runs after it.
                    del turn["waiting"][key]
                flight["value"] = compute()
        except BaseException as e:
            flight["error"] = e
            raise
        finally:
            flight["done"].set()
        return flight["value"]

    def start_command(self, what, args, cwd, kind, name=None, log=None, env=None, capture=False):
        """The one place flow home starts a flow command that runs in the background: detached, its output in a log
        (the card's logs/app-<what>-<time>.log unless `log` names another file), its start and end in the card's
        events (a `background` event each: {what, command, group (its kind), status: start|exit, pid, log, and at its end code,
        seconds, error?}), and never left running silently: a kind with a deadline (lib/flowprogress.py LIMITS: a
        short check nobody waits on) is ended once it passes it, and its end says so. Work a person started has no
        deadline and is never ended for them: its own progress says when it shows no sign of work, with Stop
        (lib/flowprogress.py judge). `name` is the card it runs for (none yet for a review being started).

        Returns the process; with `capture`, waits for it and returns how it ended instead (a CompletedProcess: what
        it printed, and its errors, which the log keeps too)."""
        d = self.work / name if name else None
        log = Path(log) if log else self.app_log(d, what)
        log.parent.mkdir(parents=True, exist_ok=True)
        deadline = flowprogress.LIMITS[kind]["deadline_s"]
        try:
            shown = str(log.relative_to(d)) if d is not None else log.name
        except ValueError:
            shown = log.name
        with open(str(log), "a") as out:
            # FLOW_LOG: the command's progress names its log, so the card can open what an attempt got through.
            proc = subprocess.Popen(self.flow_cmd + list(args), cwd=str(cwd),
                                    env=dict(self.command_env(name), FLOW_LOG=shown, **(env or {})),
                                    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE if capture else out,
                                    stderr=subprocess.PIPE if capture else subprocess.STDOUT, universal_newlines=True,
                                    start_new_session=True)
        began = time.time()
        said = {"what": what, "command": " ".join(a for i, a in enumerate(args[:2]) if not i or a.startswith("--")),
                "group": kind, "pid": proc.pid}

        def record(status, **fields):
            if d is not None and d.is_dir():
                import flowdone
                flowdone.emit(d, "background", status=status, **dict(said, **fields))

        def finish():
            error = None
            try:
                printed, errors = proc.communicate(timeout=deadline)
            except subprocess.TimeoutExpired:
                error = "ended after %d s with no answer, the longest it may take" % deadline
                end_group(proc)
                printed, errors = proc.communicate()
            record("exit", code=proc.returncode, seconds=int(time.time() - began), **({"error": error} if error else {}))
            if errors or error:
                with open(str(log), "a") as f:
                    f.write((errors or "") + ("\nflow home: %s\n" % error if error else ""))
            if error:
                print("flow home: %s (%s, pid %d) %s; see %s" % (what, name or "no card", proc.pid, error, log),
                      file=sys.stderr, flush=True)
            return subprocess.CompletedProcess(proc.args, proc.returncode, printed or "", (errors or "") + (
                "\nflow: the check %s" % error if error else ""))

        record("start", log=shown, **({"deadline_s": deadline} if deadline else {}))
        if capture:
            return finish()
        threading.Thread(target=finish, daemon=True, name="flow-command-%s" % what).start()
        return proc

    def cached(self, key, stamp, compute, max_age):
        """compute()'s value for `key`, kept `max_age` seconds while `stamp` stays the same, and built once for
        callers that ask at the same time (single_flight)."""
        with self._lock:
            hit = self._cache.get(key)
            if hit and hit[0] == stamp and time.time() - hit[1] < max_age:
                return hit[2]

        def build():
            value = compute()
            with self._lock:
                self._cache[key] = (stamp, time.time(), value)
            return value
        return self.single_flight(("cached", key, repr(stamp)), build)

    def stamp(self, d):
        """What a task's status is built from, as it is now: its folder (folder_stamp) and each of the card's worktrees
        (tree_stamp). Reading it takes milliseconds; `flow status` takes a second or more."""
        state = self.task_state(d)
        trees = [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or [] if isinstance(l, dict)]
        return (self.folder_stamp(d),) + tuple(self.tree_stamp_now(wt) for wt in trees if wt)

    def folder_stamp(self, d):
        """What a task's status is built from in its folder: every file in it (its mtime and size), and who runs what
        on the card (its registry: each live entry with what it holds, waits for and does)."""
        parts = []
        try:
            entries = sorted(os.scandir(str(d)), key=lambda e: e.name)
        except OSError:
            entries = []
        for e in entries:
            try:
                # progress.json changes every few seconds while a command runs; status() reads it fresh instead.
                # The card's intents are read live from its owner (status), never from a cached build.
                # What the status keeps of its own work (STATUS_CACHES), lock files and temporary ones (a file being
                # written into place) say nothing new either.
                if e.is_file() and e.name not in (flowprogress.FILE, flowprogress.DRAFTING_FILE, flowintent.FILE,
                                                  flowintent.LOCK) + STATUS_CACHES \
                        and not e.name.endswith((".lock", ".tmp")):
                    st = e.stat()
                    parts.append((e.name, st.st_mtime_ns, st.st_size))
            except OSError:
                pass
        # The meaning check's verdicts, which the record's walkthrough choices stand on (lib/flowcarry.py
        # choice_standing): a verdict that comes changes what the Decisions tab asks.
        try:
            st = os.stat(str(d / "marks" / flowmeaning.CACHE))
            parts.append(("marks/" + flowmeaning.CACHE, st.st_mtime_ns, st.st_size))
        except OSError:
            pass
        # Who runs what on the card, from its registry (lib/flowres.py): an entry starting, moving on, waiting behind
        # another or ending. The owner's watcher counts on it seeing every change its look at the registry sees
        # (lib/flowowner.py tick), so it builds the status once for each.
        for h in flowres.holders(d):
            parts.append((h.get("id"), h.get("legacy"), json.dumps(h.get("holds"), sort_keys=True),
                          json.dumps(h.get("what"), sort_keys=True), json.dumps(h.get("waits"), sort_keys=True)))
        return tuple(parts)

    def tree_stamp_now(self, wt):
        """tree_stamp(wt) as a read uses it: the last one taken, while it is under TREE_EVERY old; an older one is
        taken again in the background (the next read sees it), so a read never waits on git once a card was read.
        The owner's watcher takes it every TREE_EVERY for the cards the app follows (lib/flowowner.py)."""
        with self._lock:
            known = self._trees.get(wt)
            due = known is not None and time.time() - known[0] >= TREE_EVERY and wt not in self._trees_reading
            if due:
                self._trees_reading.add(wt)
        if known is None:
            return self.tree_stamp_fresh(wt)
        if due:
            def run():
                try:
                    self.tree_stamp_fresh(wt)
                finally:
                    with self._lock:
                        self._trees_reading.discard(wt)
            threading.Thread(target=run, daemon=True).start()
        return known[1]

    def tree_stamp_fresh(self, wt):
        value = tree_stamp(wt)
        with self._lock:
            self._trees[wt] = (time.time(), value)
        return value

    # ---------------------------------------------------------------------------------------- reads

    def machine(self):
        def doctor():
            r = subprocess.run(self.flow_cmd + ["doctor", "--json", "--offline"], env=self.command_env(),
                               capture_output=True, text=True, timeout=120)
            try:
                return json.loads(r.stdout)
            except ValueError:
                return [{"level": "fail", "area": "flow", "message": "flow doctor failed: %s"
                         % (r.stderr or r.stdout).strip()[-300:]}]
        items = self.cached("doctor", install_stamp(), doctor, DOCTOR_MAX_AGE)
        return {"version": self.version, "work_dir": str(self.work), "flow": self.flow_cmd[-1],
                "doctor": items, "ready": not any(i.get("level") == "fail" for i in items)}

    def lanes(self, patch=None, repos=()):
        """GET /api/machine/lanes?repo=owner/name...: the Review lanes page (`flow lanes --json`, lib/flowlanes.py);
        POST with one change ({"preset"|"on"|"inherit"|"add"|"edit"|"remove", "scope"}) makes it first (`flow lanes
        set`). A refusal is a 400 with what is wrong."""
        if patch is not None and not isinstance(patch, dict):
            raise ApiError(400, "send one change, such as {\"preset\": \"quick\", \"scope\": \"default\"}")
        argv = ["lanes"] + (["set", json.dumps(patch)] if patch is not None else []) + ["--json"]
        for r in repos:
            if isinstance(r, str) and re.match(r"^[A-Za-z0-9_.-]{1,100}(/[A-Za-z0-9_.-]{1,100})?$", r):
                argv += ["--repo", r]
        r = subprocess.run(self.flow_cmd + argv, env=self.command_env(), capture_output=True, text=True, timeout=60)
        if r.returncode != 0:
            raise ApiError(400 if r.returncode == 2 else 500,
                           (r.stderr or r.stdout).strip().replace("flow lanes set: ", "")[-300:] or "flow lanes failed")
        try:
            view = json.loads(r.stdout)
        except ValueError:
            raise ApiError(500, "flow lanes answered in an unexpected form")
        if not isinstance(view, dict) or "lanes" not in view:
            raise ApiError(500, "flow lanes answered in an unexpected form")
        return view

    def models(self, patch=None):
        """GET /api/machine/models: the Models page (`flow models --json`, lib/flowrunners.py view); POST with
        {"roles": {...}, "tools": [...]} changes this machine's choice first (`flow models set`)."""
        if patch is not None and not isinstance(patch, dict):
            raise ApiError(400, "send {\"roles\": {...}, \"tools\": [...]}")
        argv = ["models"] + (["set", json.dumps(patch)] if patch is not None else []) + ["--json"]
        r = subprocess.run(self.flow_cmd + argv, env=self.command_env(), capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            raise ApiError(400 if r.returncode == 2 else 500,
                           (r.stderr or r.stdout).strip().replace("flow models set: ", "")[-300:] or "flow models failed")
        if patch is not None:
            # The checks follow the tools the person uses: doctor's next answer is asked again.
            with self._lock:
                self._cache.pop("doctor", None)
        try:
            return json.loads(r.stdout)
        except ValueError:
            raise ApiError(500, "flow models answered in an unexpected form")

    def model_check(self, ask):
        """POST /api/machine/models/check {"runner", "model"}: whether that tool accepts that model here (`flow models
        check`, lib/flowmodels.py probe): {runner, model, outcome, says, runs_as}. A model the tool lists is answered at
        once; any other takes one small real run."""
        if not (isinstance(ask, dict) and isinstance(ask.get("runner"), str) and isinstance(ask.get("model"), str)):
            raise ApiError(400, "send {\"runner\": \"...\", \"model\": \"...\"}")
        argv = ["models", "check", json.dumps({"runner": ask["runner"], "model": ask["model"]}), "--json"]
        try:
            r = subprocess.run(self.flow_cmd + argv, env=self.command_env(), capture_output=True, text=True, timeout=150)
        except subprocess.TimeoutExpired:
            raise ApiError(500, "The check took too long. Try again.")
        if r.returncode != 0:
            raise ApiError(400 if r.returncode == 2 else 500,
                           (r.stderr or r.stdout).strip().replace("flow models check: ", "")[-300:] or "flow models failed")
        try:
            return json.loads(r.stdout)
        except ValueError:
            raise ApiError(500, "flow models answered in an unexpected form")

    def testing(self, patch=None):
        """GET /api/machine/testing: how Flow tests here, {auto_setup}: whether it sets up a blocked test by itself after
        a test pass (lib/flowunblock.py, machine.json `auto_setup`), on unless set false; it stops once set up, and the
        person's Test again checks it. POST {auto_setup: bool} changes it for this machine, and answers it."""
        import flowunblock
        if patch is not None:
            if not isinstance(patch, dict) or not isinstance(patch.get("auto_setup"), bool):
                raise ApiError(400, "send {\"auto_setup\": true or false}")
            if not self.config_dir:
                raise ApiError(500, "this Flow has no settings folder to keep it in")
            try:
                return flowunblock.set_setting(self.config_dir, patch["auto_setup"])
            except (flowunblock.UnblockError, OSError) as e:
                raise ApiError(500, str(e))
        return {"auto_setup": (self.settings() or {}).get("auto_setup", True) is not False}

    def stack_state(self):
        """The stacks' state folder on this machine (bin/flow stack_dirs)."""
        return Path(os.path.expanduser((self.settings() or {}).get("stack_state_dir", "~/.local/state/flow/stack")))

    def storage(self, patch=None):
        """GET /api/machine/storage: what the clean-up of Docker's storage here last did and what uses it, with whether
        it trims the build cache (lib/flowstorage.py view, machine.json `trim_build_cache`; the same as `flow
        capacity`'s `storage`), null where no stack was ever set up. POST {trim: bool} changes that for this machine,
        and answers the view."""
        import flowstorage
        config = self.settings() or {}
        if patch is not None:
            if not isinstance(patch, dict) or not isinstance(patch.get("trim"), bool):
                raise ApiError(400, "send {\"trim\": true or false}")
            if not self.config_dir:
                raise ApiError(500, "this Flow has no settings folder to keep it in")
            import flowunblock
            try:
                config = dict(config, **flowunblock.set_setting(self.config_dir, patch["trim"], flowstorage.SETTING))
            except (flowunblock.UnblockError, OSError) as e:
                raise ApiError(500, str(e))
            with self._lock:
                self._cache.pop("machines", None)
                self._cache.pop("capacity", None)
        return flowstorage.view(self.stack_state(), config)

    def machine_upkeep(self):
        """What the service does by itself for the machine rather than for a card, on the owner's schedule (lib/flowowner.py
        _upkeep_tick): `flow storage clean`, once a day and once a card's worktree went (lib/flowstorage.py Keeper)."""
        import flowstorage
        if self._storage is None:
            def start():
                log = self.work / ".app-logs" / ("storage-%s.log" % time.strftime("%Y%m%d-%H%M%S"))
                return self.start_command("storage", ["storage", "clean", "--json"],
                                          self.work if self.work.is_dir() else Path.home(), "upkeep", log=log)
            self._storage = flowstorage.Keeper(self.stack_state(), self.work, start)
        return self._storage.tick()

    # ---------------------------------------------------------------------------------------- repair with Claude

    def repair_dir(self):
        """Where `flow fix --turn` keeps the app's repair conversation (bin/flow REPAIR_FOLDER)."""
        return self.work / ".repair"

    def repair(self):
        """GET /api/machine/repair: Repair with Claude so far: its session, every line of its transcript, the backup
        its first turn made of the private folder, and whether Undo put it back."""
        d = self.repair_dir()
        try:
            state = json.loads((d / "repair.json").read_text())
        except (OSError, ValueError):
            state = {}
        sid = state.get("session_id")
        return {"kind": "repair", "session": sid, "status": state.get("status"), "backup": state.get("backup"),
                "undone": state.get("undone"), "lines": self.transcript(d, "repair", sid) if sid else []}

    def repair_route(self, method, rest, body):
        """/api/machine/repair[/turn|/stop|/done|/undo|/attachments]: `flow fix` as a conversation (Repair with Claude
        on This Mac or another machine's page). Its turns stream as a card's do; done runs `flow doctor` again; undo
        is `flow fix --undo`, only for the backup this repair made. Nothing here signs in or reaches another machine."""
        d = self.repair_dir()
        cwd = self.work if self.work.is_dir() else Path.home()
        if method == "GET" and not rest:
            return 200, self.repair()
        if method == "POST" and rest == ["stop"]:
            return 200, self.stop_turn(d, ".lock-repair", "fix")
        if method == "POST" and rest == ["attachments"]:
            d.mkdir(parents=True, exist_ok=True)
            return 200, self.attach_to(d, body)
        if method != "POST" or rest not in (["turn"], ["done"], ["undo"]):
            raise ApiError(404, "no such route")
        # A turn sent while the last one still answers waits for it (bin/flow repair_app), never refused.
        with self._lock:
            self._cache.pop("doctor", None)
        if rest == ["turn"]:
            attached = self.turn_attachments(d, body) if d.is_dir() else []
            msg = self.message_file((body or {}).get("message"), allow_empty=bool(attached))
            args = ["fix", "--turn", "--message-file", msg] + (["--new"] if (body or {}).get("new") else []) + attached
            return 200, self.stream(args, cwd, None, self.app_log(d, "repair-turn"), [msg])
        if rest == ["done"]:
            return 200, self.stream(["fix", "--done"], cwd, None, self.app_log(d, "repair-done"))
        backup = self.repair().get("backup")
        if not backup:
            raise ApiError(409, "this repair has not changed anything to undo", refusal="failed.nothing_to_undo")
        r = self.flow(["fix", "--undo", "--json", "--if-latest", backup], cwd)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(409, (why[-1] if why else "flow fix --undo failed").replace("flow fix: ", "", 1)[-500:])
        try:
            return 200, json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow fix --undo printed no JSON: %s" % r.stdout[-300:])

    def card_repair(self, name):
        """GET /api/tasks/<t>/sessions/repair: the card's Fix it with Flow so far (bin/flow CardRepair, in the card's
        repair/ folder): its session, every line, its backup, whether Undo put it back, and when the agent said the
        stop is fixed. Read from the files: nothing starts."""
        d = self.task_dir(name) / "repair"
        try:
            state = json.loads((d / "repair.json").read_text())
        except (OSError, ValueError):
            state = {}
        sid = state.get("session_id")
        return {"kind": "repair", "session": sid, "status": state.get("status"), "backup": state.get("backup"),
                "undone": state.get("undone"), "fixed": state.get("fixed"), "stop": state.get("stop"),
                "lines": self.transcript(d, "repair", sid) if sid else []}

    def card_repair_route(self, name, method, rest, body):
        """/api/tasks/<t>/sessions/repair[/turn|/stop|/done|/undo]: Fix it with Flow on a card's failure stop, `flow fix
        --task <t>` run in the card's worktree on its own machine. Its turns stream as Repair's do; done ends the
        conversation and leaves the card's stop as it was; undo is `flow fix --undo` for this conversation's backup
        only. A turn may name the stop (`stop`); without one it is the card's first failure stop."""
        td = self.task_dir(name)
        if method == "GET" and not rest:
            return 200, self.card_repair(name)
        if method == "POST" and rest == ["stop"]:
            # Its turns are entries on the card itself (bin/flow repair_app).
            return 200, self.stop_turn(td, ".lock-repair", "fix")
        if method != "POST" or rest not in (["turn"], ["done"], ["undo"]):
            raise ApiError(404, "no such route")
        # A turn waits for the last one, and for a test pass driving the card's app, said once in its stream; a test
        # pass waits for the turn the same way (bin/flow repair_app). Never refused.
        wt = self.worktree(td)
        if rest == ["turn"]:
            stop = (body or {}).get("stop")
            if stop is not None and not (isinstance(stop, str) and re.match(r"^[a-z_]{1,40}$", stop)):
                raise ApiError(400, "stop is a stop's code")
            attached = self.turn_attachments(td, body)
            msg = self.message_file((body or {}).get("message"), allow_empty=bool(attached))
            args = ["fix", "--task", name, "--turn", "--message-file", msg] + (["--stop", stop] if stop else []) \
                + (["--new"] if (body or {}).get("new") else []) + attached
            return 200, self.stream(args, wt, name, self.app_log(td, "repair-turn"), [msg])
        if rest == ["done"]:
            return 200, self.stream(["fix", "--task", name, "--done"], wt, name, self.app_log(td, "repair-done"))
        backup = self.card_repair(name).get("backup")
        if not backup:
            raise ApiError(409, "this conversation has not changed anything to undo", refusal="failed.nothing_to_undo")
        r = self.flow(["fix", "--task", name, "--undo", "--json", "--if-latest", backup], wt, name)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(409, (why[-1] if why else "flow fix --undo failed").replace("flow fix: ", "", 1)[-500:])
        try:
            return 200, json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow fix --undo printed no JSON: %s" % r.stdout[-300:])

    # ---------------------------------------------------------------------------------------- chats
    # More chats on a card beside its main one, and chats about repositories before there is a card (lib/flowchats.py,
    # design.md section 37). Lists and transcripts are read from the files; everything that changes a chat runs `flow
    # chat` or `flow repo-chat`, as the other conversations do.

    def flow_out(self, args, cwd, task=None, timeout=120, code=400):
        """The JSON object the last line of `flow ARGS` printed; its error as an ApiError (`code`) when it failed."""
        r = self.flow(args, cwd, task, timeout)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(404 if why and "no chat" in why[-1] else code,
                           (why[-1] if why else "flow %s failed" % args[0]).replace("flow: ", "", 1)[-500:])
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow %s printed no JSON: %s" % (args[0], r.stdout[-300:]))

    def card_chat(self, d, cid):
        import flowchats
        try:
            return flowchats.card_get(d, cid)
        except flowchats.ChatError as e:
            raise ApiError(e.code, str(e), e.reason)

    def card_chats_route(self, method, name, rest, body):
        """/api/tasks/<task>/chats[/<id>[/turn|/stop|/done|/rename|/close|/reopen]]: the card's other chats, and
        /close and /reopen of its own conversations the app shows as chats (plan, review)."""
        import flowchats
        d = self.task_dir(name)
        kind = self.task_state(d).get("kind")
        if not rest and method == "GET":
            return 200, {"chats": flowchats.card_shown(d, kind)}
        if not rest and method == "POST":
            title = (body or {}).get("title")
            if title is not None and (not isinstance(title, str) or not title.strip()):
                raise ApiError(400, "title is text")
            return 201, self.flow_out(["chat", "--new", "--json"] + (["--title=" + title] if title else []),
                                      self.worktree(d), name)
        cid = rest[0]
        if cid in flowchats.conversations(kind) and method == "POST" and rest[1:] in (["close"], ["reopen"]):
            return 200, self.flow_out(["chat", cid, "--json", "--" + rest[1]], self.worktree(d), name)
        if rest[1:] == ["edits"] and method == "POST":
            return 200, self.kept_edits(name, cid, body)
        chat = self.card_chat(d, cid)
        if len(rest) == 1 and method == "GET":
            return 200, {"chat": flowchats.card_public(d, chat), "lines": flowchats.lines(d, chat.get("session_id"))}
        if len(rest) != 2 or method != "POST":
            raise ApiError(404, "no such endpoint")
        what = rest[1]
        lock = flowchats.CARD_TURN_LOCK % cid
        if what == "stop":
            return 200, self.stop_turn(d, lock, "chat")
        if what in ("rename", "close", "reopen"):
            title = (body or {}).get("title")
            if what == "rename" and (not isinstance(title, str) or not title.strip()):
                raise ApiError(400, "rename takes {title}")
            return 200, self.flow_out(["chat", cid, "--json"] + (["--rename=" + title] if what == "rename"
                                                                 else ["--" + what]), self.worktree(d), name)
        if what == "warm":
            return 200, self.warm(name, ["chat", cid, "--turn"])
        if what not in ("turn", "done"):
            raise ApiError(404, "no such endpoint")
        wt = self.worktree(d)
        # A message to a closed chat reopens it and is sent (bin/flow chat_turn). A message sent while the chat still
        # answers waits for that reply, said once in its stream; Done discussing
        # waits for a check of the edits already running. A turn that finds the code taken answers reading only
        # (bin/flow chat_turn), so the person is never turned away.
        if what == "done":
            return 200, self.then_resume(name, d, self.stream(["chat", cid, "--done"], wt, name,
                                                              self.app_log(d, "chat-done")))
        attached = self.turn_attachments(d, body)
        pane = self.chat_browser_up(d, body, chat.get("session_id"))
        msg = self.message_file((body or {}).get("message"), allow_empty=bool(attached))
        rest = ["--message-file", msg] + (["--new"] if (body or {}).get("new") else []) + attached + pane
        return 200, self.turn_stream(name, ["chat", cid, "--turn"], rest, wt, self.app_log(d, "chat-turn"), [msg])

    def kept_edits(self, name, cid, body):
        """The edits asked for in a chat while Flow was working on the code, made there now that it is free (the request
        chat.edit, lib/flowintent.py): one turn of that chat, which waits for the code should something take it first."""
        edits = [e.strip() for e in (body or {}).get("edits") or [] if isinstance(e, str) and e.strip()]
        if not edits:
            raise ApiError(400, "edits is a list of what to change")
        d = self.task_dir(name)
        base = ["discuss", "--turn"] if cid == "discuss" else ["chat", self.card_chat(d, cid)["id"], "--turn"]
        msg = self.message_file("%s %s" % (WAITED_MESSAGE, edits[0]) if len(edits) == 1 else
                                "\n".join([WAITED_MESSAGE] + ["- " + e for e in edits]))
        return self.turn_stream(name, base, ["--waited", "--message-file", msg], self.worktree(d),
                                self.app_log(d, "%s-turn" % base[0]), [msg])

    def chat_browser_up(self, d, body, session=None):
        """Before a turn of a card's chat: Flow's browser opened for a turn that needs it, while the card's app runs and
        Flow may run its code, so the chat drives the browser the pane shows live (bin/flow chat_browser, design.md
        section 16). Returns the turn's --pane-url arguments for the page the pane shows (`at` in the body).

        Never holds the turn up: a turn that goes without the browser (lib/flowchatbrowser.py wanted, the engine's own
        decision, from the message and the conversation's `session`; None for a new one) opens nothing, and for one
        that gets it Chrome opens in the background, with BROWSER_STARTING beside its state for the engine to wait on
        a few seconds (bin/flow service_browser). A browser that does not open leaves the chat without one, never the
        turn failed. The pane opens the browser itself when the person opens it, as before."""
        import flowchatbrowser
        at = (body or {}).get("at")
        pane = ["--pane-url", at] if isinstance(at, str) and re.match(r"^https?://", at) and len(at) <= 2048 else []
        if not self.browser_dir:
            return pane
        words = (body or {}).get("message")
        if not flowchatbrowser.wanted(d, words if isinstance(words, str) else "",
                                      None if (body or {}).get("new") else session):
            return pane
        starting = self.browser_dir / flowchatbrowser.STARTING
        try:
            self.browser_dir.mkdir(parents=True, exist_ok=True)
            starting.write_text("%d\n" % os.getpid())
        except OSError:
            return pane
        threading.Thread(target=self.chat_browser_open, args=(d, starting), daemon=True).start()
        return pane

    def chat_browser_open(self, d, starting):
        """chat_browser_up's background half: Chrome opened when Flow may run the card's code and its app runs."""
        import flowpreview
        import flowtrust
        try:
            if flowtrust.verdict(self.task_state(d))["allowed"] and \
                    self.apps().state(d, emit_changes=False).get("state") == "running":
                self.browser_start()
        except (ApiError, flowpreview.PreviewError, OSError, ValueError):
            pass
        finally:
            try:
                starting.unlink()
            except OSError:
                pass

    def repo_chat_dir(self, cid):
        import flowchats
        try:
            d = flowchats.repo_folder(self.work, cid)
            flowchats.repo_load(self.work, cid)
        except flowchats.ChatError as e:
            raise ApiError(e.code, str(e), e.reason)
        return d

    def repo_chat_now(self, cid):
        """The chat as it stands now (lib/flowchats.py repo_current: a start or a draft whose process is gone no longer
        holds it)."""
        import flowchats
        try:
            return flowchats.repo_current(self.work, cid)
        except flowchats.ChatError as e:
            raise ApiError(e.code, str(e), e.reason)

    def repo_chat_cwd(self):
        return self.work if self.work.is_dir() else Path.home()

    def repo_chats_route(self, method, rest, body):
        """/api/chats[/<id>[/turn|/stop|/attachments|/brief|/changes/<change>/dismiss|/proposal/dismiss|/build|/repos|
        /branch|/rename|/close|/reopen]]: chats about one to three repositories before there is a card. GET
        /api/chats/branches is chat_branches."""
        import flowchats
        cwd = self.repo_chat_cwd()
        if not rest and method == "GET":
            return 200, {"chats": flowchats.repo_list(self.work)}
        if not rest and method == "POST":
            # No repository is fine: a chat may start before the person knows which one it is about (flow#7).
            args = ["repo-chat", "--new", "--json"] + self.repo_chat_args((body or {}).get("repos", []), 0)
            title = (body or {}).get("title")
            if isinstance(title, str) and title.strip():
                args += ["--title=" + title]
            # A branch named is looked up first (a fetch per repository), so this may take a while.
            return 201, self.chat_ready(self.flow_out(args, cwd, timeout=300))
        cid = rest[0]
        d = self.repo_chat_dir(cid)
        if len(rest) == 1 and method == "GET":
            chat = self.repo_chat_now(cid)
            return 200, {"chat": flowchats.repo_public(self.work, chat),
                         "lines": flowchats.lines(d, chat.get("session_id"))}
        if len(rest) == 1 and method == "DELETE":
            # Deleting stops its reply first (bin/flow repo_chat).
            return 200, self.flow_out(["repo-chat", cid, "--delete", "--json"], cwd)
        what = "/".join(rest[1:])
        if what == "newer" and method == "GET":
            # Which of its branches and pull requests have commits Flow has not read yet: asks origin, so once in a
            # while, and again once a turn has read them.
            repos = flowchats.repo_load(self.work, cid).get("repos") or []
            told = json.dumps([[x.get("told"), x.get("branch"), (x.get("pr") or {}).get("number")] for x in repos])
            return 200, self.cached(("chat-newer", cid, told), None, lambda: self.flow_out(
                ["repo-chat", cid, "--newer", "--json"], cwd), CHAT_NEWER_MAX_AGE)
        if method != "POST":
            raise ApiError(404, "no such endpoint")
        if what == "stop":
            return 200, self.stop_turn(d, flowchats.REPO_TURN_LOCK, "repo-chat")
        if what == "attachments":
            return 201, self.attach_to(d, body)
        if what == "warm":
            return 200, self.warm(None, ["repo-chat", cid, "--turn"], cwd, d)
        if what == "brief":
            # What Build this at the top offers (bin/flow repo_chat_brief): {changes, all_started, cards, title, notes}
            # for an app that asks for the list ({changes: true}); an older app gets {title, notes} of the first.
            offer = self.flow_out(["repo-chat", cid, "--brief", "--json"], cwd, timeout=660, code=409)
            if (body or {}).get("changes") is True:
                return 200, offer
            if not offer.get("changes"):
                raise ApiError(409, "everything this chat settled has already started", "all_started")
            return 200, {"title": offer.get("title"), "notes": offer.get("notes")}
        if len(rest) == 4 and rest[1] == "changes" and rest[3] == "dismiss":
            # Not yet on one change: it is set aside, the others stay.
            try:
                self.repo_chat_now(cid)
                return 200, flowchats.repo_public(self.work, flowchats.repo_update(
                    self.work, cid, lambda c: flowchats.set_aside(c, rest[2])))
            except flowchats.ChatError as e:
                raise ApiError(e.code, str(e), e.reason)
        if what in ("proposal/dismiss", "close", "reopen", "rename"):
            title = (body or {}).get("title")
            if what == "rename" and (not isinstance(title, str) or not title.strip()):
                raise ApiError(400, "rename takes {title}")
            flag = {"proposal/dismiss": ["--dismiss"], "close": ["--close"], "reopen": ["--reopen"],
                    "rename": ["--rename=%s" % title]}[what]
            return 200, self.flow_out(["repo-chat", cid, "--json"] + flag, cwd)
        if what == "build":
            return 200, self.repo_chat_build(cid, d, body)
        if what == "repos":
            # Add a repository to a chat that has none yet, or another (up to three); the chat reads it from its next
            # turn on.
            return 200, self.chat_ready(self.flow_out(["repo-chat", cid, "--add", "--json"]
                                                      + self.repo_chat_args((body or {}).get("repos"), 1), cwd,
                                                      timeout=300))
        if what == "branch":
            # {repo | github, branch | pr}: the branch or pull request the chat reads of one of its repositories from its
            # next turn on; neither reads its checkout as it is again (`flow repo-chat --read`).
            item = {k: v for k, v in (body or {}).items() if k in ("repo", "github", "branch", "pr")} \
                if isinstance(body, dict) else None
            return 200, self.chat_ready(self.flow_out(["repo-chat", cid, "--read", "--json"]
                                                      + self.repo_chat_args([item], 1), cwd, timeout=300))
        if what != "turn":
            raise ApiError(404, "no such endpoint")
        # A message sent while the chat still answers waits for that reply, said once in its stream; one to a closed
        # chat reopens it and is sent (bin/flow repo_chat_turn).
        attached = self.turn_attachments(d, body)
        msg = self.message_file((body or {}).get("message"), allow_empty=bool(attached))
        rest = ["--message-file", msg] + (["--new"] if (body or {}).get("new") else []) + attached
        return 200, self.turn_stream(None, ["repo-chat", cid, "--turn"], rest, cwd, self.app_log(d, "chat-turn"), [msg],
                                     d=d)

    @staticmethod
    def repo_chat_args(repos, least):
        """--repo=/--github= for a chat's repositories as the app sends them: each {repo} (a checkout's absolute path)
        or {github} (owner/name or its URL), `least` to REPO_MAX of them, each with `branch` or `pr` (a number), the
        branch or pull request the chat reads of it (neither: its checkout as it is)."""
        import flowchats
        if not isinstance(repos, list) or not least <= len(repos) <= flowchats.REPO_MAX:
            raise ApiError(400, "repos lists %d to %d repositories, each {repo} or {github}" % (least, flowchats.REPO_MAX),
                           "bad_repo")
        args = []
        for item in repos:
            if isinstance(item, dict) and isinstance(item.get("repo"), str) and os.path.isabs(item["repo"]) \
                    and item.get("github") is None:
                args.append("--repo=" + item["repo"])
            elif isinstance(item, dict) and isinstance(item.get("github"), str) and item["github"].strip() \
                    and item.get("repo") is None:
                args.append("--github=" + item["github"].strip())
            else:
                raise ApiError(400, "each repository is {repo} (a checkout's absolute path) or {github} "
                                    "(owner/name or its URL)", "bad_repo")
            branch = item.get("branch")
            if branch is not None:
                if not isinstance(branch, str) or not BRANCH.match(branch):
                    raise ApiError(400, "%r is not a branch name flow accepts" % (branch,), "bad_branch")
                args.append("--branch=" + branch)
            pr = item.get("pr")
            if pr is not None:
                if isinstance(pr, bool) or not isinstance(pr, int) or pr < 1 or branch is not None:
                    raise ApiError(400, "pr is a pull request's number, in place of a branch", "bad_repo")
                args.append("--pr=%d" % pr)
        return args

    def chat_ready(self, chat):
        """Starts getting the code of a repository chat ready (its clones, the branches and pull requests it reads:
        `flow repo-chat <id> --ready`) while the person writes their message; answers the chat at once."""
        repos = chat.get("repos") or []
        if any(x.get("branch") or x.get("pr") or not x.get("repo") for x in repos):
            try:
                self.start_command("chat-ready", ["repo-chat", chat["id"], "--ready"], self.repo_chat_cwd(), "prepare",
                                   log=self.app_log(self.repo_chat_dir(chat["id"]), "chat-ready"))
            except OSError as e:  # only ever a head start: the turn gets the code itself
                print("flow home: the chat's code was not got ready: %s" % e, file=sys.stderr, flush=True)
        return chat

    def chat_pull(self, pr):
        """GET /api/chats/pull?pr=<link or owner/name#number>: the pull request a chat is about to read, as GitHub has it
        now: {repo, number, pr: as the chat shows it (flowchats.pull_public) or null, error: null or why not, as a
        reason ({code, fields}, failed.repo_unread) the app words}. Kept a minute, a failure a few seconds."""
        import flowbranches
        import flowchats
        import flowgithub
        found = flowbranches.pull(pr)
        if not found:
            raise ApiError(400, "give the pull request as ?pr=<its GitHub link, or owner/name#number>", "bad_repo")
        repo, number = found

        def look():
            try:
                return {"repo": repo, "number": number, "pr": flowchats.pull_public(flowgithub.chat_pr(repo, number)),
                        "error": None}
            except flowgithub.GitHubError as e:
                why = flowbranches.WHY.get(e.reason, "other")
                return {"repo": repo, "number": number, "pr": None,
                        "error": flowreasons.public("failed.repo_unread", flowbranches.unread(why, repo, number))}
        key = ("chat-pull", repo.lower(), number)
        got = self.cached(key, None, look, PR_DETAILS_MAX_AGE)
        # Try again after signing in, or once back online, asks again.
        return got if got["pr"] else self.cached(key, None, look, CHAT_PULL_RETRY_AGE)

    def chat_branches(self, repo, query=None, asked=None):
        """GET /api/chats/branches?repo=&q=: the branches a repository chat can read of a repository (a checkout's
        path, owner/name or a GitHub URL), lib/flowbranches.py listing: {repo, default_branch, branches: [{name,
        committed_at, default, local, remote}], via, at, refreshing, rev, error}. A checkout here lists its own and
        origin's; one not here, GitHub's, from the list kept (looking). An engine without it answers 404, and the app
        then offers no branch."""
        import flowbranches
        if not isinstance(repo, str) or not repo.strip():
            raise ApiError(400, "give the repository as ?repo=<owner/name, GitHub URL or checkout path>", "bad_repo")
        try:
            return flowbranches.listing(repo.strip(), query, work_dir=self.work, config=self.settings(),
                                        config_dir=self.config_dir, **self.looking(asked or {}))
        except flowbranches.BranchError as e:
            raise ApiError(REPO_STATUS.get(e.reason, 502), str(e), e.reason)

    def chat_pull_now(self, entry):
        """A chat's repository with its pull request as GitHub has it now (it may have merged since the chat read it), or
        as the chat last knew it."""
        pr = entry.get("pr")
        got = (self.chat_pull("%s#%d" % (entry["github"], pr["number"])).get("pr") if pr else None) or {}
        return dict(entry, pr=dict(pr, **{k: v for k, v in got.items() if k != "build"})) if pr else entry

    def repo_chat_build(self, cid, d, body):
        """POST /api/chats/<id>/build {changes: [{id, title, notes, repos?}], bases?: {repository: branch}}: each
        picked change of the chat becomes a build card exactly as New change makes one (create_card), covering only
        the repositories it needs, its planning started from the whole conversation and told its own part
        (app/docs/design.md section 38, "Several changes"). One request carries every pick, so the starts go on if the app
        closes.

        Before it answers, every pick is marked as starting under the chat's lock (lib/flowchats.py start_take: one
        that has started, or that another start holds, is refused), and each start writes its own copy of the
        conversation outside the chat's folder, so deleting the chat meanwhile loses nothing. The stream then says,
        per change: change_starting, card_created, change_card {task, title} once the card exists and the chat links
        it (before planning's first answer), the planning turn's lines, card_ready; or change_failed {error, reason}.
        Branches are made one after another; planning runs side by side. The last line is exit {code, failed}.

        A base belongs to a repository: `bases` names it by the repository's key (its GitHub name, else its path),
        for every change that covers it; without one, the branch the chat read there, or where a change from its
        pull request goes. A change keeps the bases its start named until it has started, and a request with no
        `bases` at all starts each change from the ones its last start named: Try again on a start that failed
        goes from the branches the person picked, after a reload too (`bases: {}` names none). The older request {title, notes, base?} starts the one change an older app is shown, with
        `base` for the chat's first repository; a change already started answers 409 then."""
        import flowchats
        import flowtickets
        body = body if isinstance(body, dict) else {}
        legacy = "changes" not in body
        chat = self.repo_chat_now(cid)
        entries = [x for x in chat.get("repos") or [] if isinstance(x, dict) and flowchats.repo_key(x)]
        keys = {flowchats.repo_key(x).lower(): flowchats.repo_key(x) for x in entries}

        def words(item):
            title, notes = item.get("title"), item.get("notes")
            if not isinstance(title, str) or not 0 < len(" ".join(title.split())) <= flowtickets.CARD_TITLE_MAX:
                raise ApiError(400, "title is text of 1 to %d characters" % flowtickets.CARD_TITLE_MAX, "bad_request")
            if not isinstance(notes, str) or not notes.strip():
                raise ApiError(400, "notes say what to build", "bad_request")
            return {"title": " ".join(title.split()), "notes": notes.strip()}

        def repo_keys(named, what):
            out = []
            for k in named:
                if not isinstance(k, str) or k.lower() not in keys:
                    raise ApiError(400, "%s is not one of this chat's repositories" % (k,), "bad_repo")
                out.append(keys[k.lower()])
            return out

        bases = {}
        # No `bases` at all: each change starts from the ones its last start named.
        again = not legacy and body.get("bases") is None
        if legacy:
            picks = [dict(words(body), id=None)]
            if body.get("base") is not None and entries:
                bases = {flowchats.repo_key(entries[0]): body["base"]}
        else:
            listed = body["changes"]
            if not isinstance(listed, list) or not 0 < len(listed) <= flowchats.CHANGE_MAX \
                    or not all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in listed):
                raise ApiError(400, "changes lists 1 to %d changes to start, each {id, title, notes}"
                               % flowchats.CHANGE_MAX, "bad_request")
            if len({x["id"] for x in listed}) != len(listed):
                raise ApiError(400, "a change is named once", "bad_request")
            picks = []
            for x in listed:
                if flowchats.change_get(chat, x["id"]) is None:
                    raise ApiError(404, "this chat has no change %s" % x["id"], "no_change")
                pick = dict(words(x), id=x["id"])
                if x.get("repos") is not None:
                    if not isinstance(x["repos"], list) or not x["repos"]:
                        raise ApiError(400, "repos lists the chat's repositories the change covers", "bad_repo")
                    pick["repos"] = repo_keys(x["repos"], "repos")
                picks.append(pick)
            given = body.get("bases")
            if given is not None:
                if not isinstance(given, dict):
                    raise ApiError(400, "bases gives a branch for a repository: {repository: branch}", "bad_request")
                bases = dict(zip(repo_keys(list(given), "bases"), given.values()))
        for base in bases.values():
            if not isinstance(base, str) or not BRANCH.match(base):
                raise ApiError(400, "%r is not a base name flow accepts" % (base,), "bad_branch")
        if not entries:
            raise ApiError(409, "pick the repository to build in first", "no_repo")
        taken, said = {}, []

        def take(c):
            if legacy:
                # An older app names no change. The same words a change is starting or has started with are that
                # change again (a second click, a second window): it is refused below, never made a second card,
                # and never taken for the next change on offer. Otherwise the one change an older app was shown
                # (what Build this offers first), else the words given.
                target = next((x for x in flowchats.changes(c)
                               if x.get("state") in (flowchats.STARTING, flowchats.STARTED)
                               and x.get("title") == picks[0]["title"]
                               and str(x.get("notes") or "").strip() == picks[0]["notes"]), None)
                if target is None:
                    target = (flowchats.offer(c) or [flowchats.draft_of(c)])[0]
                if target is None:
                    target = flowchats.change_new(c, title=picks[0]["title"], notes=picks[0]["notes"])
                    flowchats.changes(c).append(target)
                picks[0]["id"] = target["id"]
            taken.update(flowchats.start_take(c, picks, os.getpid(), None if again else bases))
            # The conversation as it is at this moment, read under the chat's lock: deleting the chat (which takes the
            # lock) right after loses nothing of it.
            said.append(flowchats.transcript_markdown(flowchats.repo_public(self.work, c)["title"], d,
                                                      c.get("session_id")))
        try:
            chat = flowchats.repo_update(self.work, cid, take)
        except flowchats.ChatError as e:
            raise ApiError(e.code, str(e), e.reason)
        if legacy and "token" not in taken[picks[0]["id"]]:
            raise ApiError(409, taken[picks[0]["id"]]["message"], taken[picks[0]["id"]]["reason"])
        # From here on the picks are marked as starting: everything else is chat_starts' work, which frees a change
        # however its start ends.
        return self.background(lambda put: self.chat_starts(cid, chat, picks, taken, said[0], put))

    def chat_starts(self, cid, chat, picks, taken, said, put):
        """The work of repo_chat_build, after it answered: a card for each pick, their branches made one after another,
        their planning side by side; then the stream's exit line. Each start first writes its own copy of the
        conversation (`said`, as it was when the picks were taken) and its part of it, outside the chat's folder and
        before its branch is made."""
        import flowchats
        failed, threads = [], []

        def copies(pick):
            folder = flowchats.repo_root(self.work) / flowchats.STARTS
            folder.mkdir(parents=True, exist_ok=True)
            stem = "%s-%s-%s" % (cid, pick["id"], taken[pick["id"]]["token"][:12])
            pick["copy"], pick["part"] = folder / ("%s.md" % stem), folder / ("%s.json" % stem)
            pick["copy"].write_text(said)
            pick["part"].write_text(json.dumps({
                "chat": cid, "change": pick["id"], "part": {"title": pick["title"], "notes": pick["notes"]},
                "others": [{"title": x.get("title"), "line": x.get("line") or ""} for x in flowchats.changes(chat)
                           if x["id"] != pick["id"] and not x.get("draft")]}) + "\n")

        def snapshot():
            try:
                return flowchats.repo_public(self.work, flowchats.repo_current(self.work, cid))
            except flowchats.ChatError:
                return None  # the chat was deleted meanwhile: the cards are made all the same

        def say(event, chid, **fields):
            put(dict({"type": "flow", "event": event, "chat": cid, "change": chid}, **fields))

        def fail(pick, message, reason, card=None, keep=True):
            if keep:
                try:
                    flowchats.repo_update(self.work, cid, lambda c: flowchats.start_failed(
                        c, pick["id"], taken[pick["id"]].get("token"), message, reason))
                except flowchats.ChatError:
                    pass
            failed.append((pick["id"], message, reason))
            say("change_failed", pick["id"], error=message, reason=reason, snapshot=snapshot(),
                **({"card": card} if card else {}))

        def follow(pick, lines, state, to_branch=False):
            """Passes one start's lines on, each named for its change, up to its branch (`to_branch`) or to the end;
            at the end, says how the start ended. True when the lines are read out."""
            for line in lines:
                event = line.get("event") if line.get("type") == "flow" else None
                if event == "exit":
                    if line.get("code") and not state.get("task"):
                        state.update(error=line.get("error"), reason=line.get("reason"))
                elif event == "chat_card":
                    state["task"] = line.get("task")
                    say("change_card", pick["id"], task=line.get("task"), title=line.get("title"),
                        **({"snapshot": snapshot()} if line.get("linked") else {}))
                elif event == "card_ready":
                    if state.get("task"):
                        say("card_ready", pick["id"], task=state["task"])
                else:
                    # The card's own lines, as POST /api/cards sends them, each named for its change.
                    put(dict(line, change=pick["id"]))
                    if event == "card_created" and to_branch:
                        return False
            if not state.get("task"):
                # No card was saved by this start. One may still be there: saved just before the command died (the chat
                # finds it by what the card keeps), or made by another start that won.
                found = []

                def look(c):
                    card = flowchats.start_check(c, pick["id"])
                    mine = flowchats.card_from(self.work, cid, pick["id"]) if not card else None
                    if mine:
                        flowchats.start_done(c, pick["id"], *mine)
                    found.append((card, mine))
                try:
                    flowchats.repo_update(self.work, cid, look)
                except flowchats.ChatError:
                    found.append((None, None))
                card, mine = found[0]
                if mine:
                    say("change_card", pick["id"], task=mine[0], title=mine[1], snapshot=snapshot())
                    say("card_ready", pick["id"], task=mine[0])
                elif card:
                    fail(pick, "this change has already started", "already_started",
                         {"task": card.get("task"), "title": card.get("title")}, keep=False)
                else:
                    fail(pick, state.get("error") or "the card was not made", state.get("reason"))
            for path in (pick.get("copy"), pick.get("part")):
                with contextlib.suppress(OSError, TypeError):
                    os.unlink(str(path))
            return True

        def rest(pick, lines, state):
            try:
                follow(pick, lines, state)
            except Exception as e:  # noqa: BLE001 - whatever went wrong, the change must not stay held
                fail(pick, "%s: %s" % (type(e).__name__, e), None)

        try:
            for pick in picks:
                if "token" in taken[pick["id"]]:
                    say("change_starting", pick["id"])
            going = []
            for pick in picks:
                got = taken[pick["id"]]
                if "token" not in got:
                    fail(pick, got["message"], got["reason"], got.get("card"), keep=False)
                    continue
                # Every start's copy of the conversation first, before any branch is made.
                try:
                    copies(pick)
                except OSError as e:
                    fail(pick, "Flow could not keep the conversation for this card: %s" % (e.strerror or e), None)
                    for path in (pick.get("copy"), pick.get("part")):
                        with contextlib.suppress(OSError, TypeError):
                            os.unlink(str(path))
                    continue
                going.append(pick)
            for pick in going:
                state = {}
                with self._chat_starting:
                    try:
                        lines = self.chat_start_card(chat, pick)
                    except ApiError as e:
                        fail(pick, str(e), e.reason)
                        for path in (pick.get("copy"), pick.get("part")):
                            with contextlib.suppress(OSError):
                                os.unlink(str(path))
                        continue
                    done = follow(pick, lines, state, to_branch=True)
                if not done:
                    threads.append(threading.Thread(target=rest, args=(pick, lines, state), daemon=True))
                    threads[-1].start()
            for thread in threads:
                thread.join()
        finally:
            # However this ended, no change stays held by a start that is over: one still marked by this request is
            # offered again (start_failed acts only on a mark this request still holds).
            for pick in picks:
                token = taken[pick["id"]].get("token")
                with contextlib.suppress(flowchats.ChatError):
                    held = flowchats.change_get(flowchats.repo_load(self.work, cid), pick["id"]) if token else None
                    if held and (held.get("mark") or {}).get("token") == token:
                        flowchats.repo_update(self.work, cid, lambda c: flowchats.start_failed(
                            c, pick["id"], token, "the card was not made", None))
        put(dict({"type": "flow", "event": "exit", "code": 1 if failed else 0, "chat": cid, "snapshot": snapshot()},
                 **({"failed": [f[0] for f in failed], "error": failed[0][1], "reason": failed[0][2]}
                    if failed else {})))

    def chat_start_card(self, chat, pick):
        """The card of one picked change (create_card), over the repositories the change covers only: each starts
        from the base picked for it, which the change keeps (flowchats.start_take), else from the branch the chat
        read there or where a change from its pull request goes (flowchats.build_base), else from its default
        branch."""
        import flowchats
        c = flowchats.change_get(chat, pick["id"])
        bases = c.get("bases") if isinstance(c.get("bases"), dict) else {}
        covered = [k.lower() for k in pick.get("repos") or flowchats.change_repos(chat, c)]
        repos = []
        for x in chat.get("repos") or []:
            key = flowchats.repo_key(x) if isinstance(x, dict) else None
            if not key or key.lower() not in covered:
                continue
            start = bases.get(key) or flowchats.build_base(self.chat_pull_now(x))
            if x.get("repo") and os.path.isdir(x["repo"]):
                where = {"repo": x["repo"]}
            elif x.get("github"):
                where = {"github": x["github"]}
            else:
                raise ApiError(409, "%s is no longer on this machine" % (x.get("name") or key), "bad_repo")
            repos.append(dict(where, **({"base": start} if start else {})))
        if not repos:
            raise ApiError(409, "pick the repository to build in first", "no_repo")
        return self.create_card({"repos": repos, "notes": pick["notes"], "title": pick["title"]},
                                chat_start={"copy": pick["copy"], "part": pick["part"]})


    def capacity(self):
        """`flow capacity --json`, kept CAPACITY_MAX_AGE seconds so a board polling several machines stays cheap."""
        return self.cached("capacity", None, lambda: self.flow_json(["capacity", "--json"], self.work if self.work.is_dir()
                                                                    else Path.home(), timeout=120), CAPACITY_MAX_AGE)

    def pr_lookup(self, name, force=False):
        """The task's PR as GitHub has it now (lib/flowgithub.py pr_details in its worktree), cached in the task folder's
        .pr.json for PR_MAX_AGE seconds, "no PR" and a failed lookup included: {at, target, pr (gh's url, number,
        title, state, isDraft, headRefOid), details (normalised), error ({reason, message}) or null}. A failed lookup
        keeps the PR last seen. The cache is looked up again sooner when `flow pr` opens or pushes to the PR (the
        target or the pr stage's time changes). `flow status --json` reads the cache and stays offline. Callers that
        ask at the same time share one lookup (single_flight): every poll of the card reads its status."""
        return self.single_flight(("pr-lookup", name, bool(force)), lambda: self.pr_lookup_now(name, force))

    def pr_lookup_now(self, name, force):
        import flowgithub
        d = self.task_dir(name)
        path = d / PR_CACHE
        try:
            cached = json.loads(path.read_text())
        except (OSError, ValueError):
            cached = None
        state = self.task_state(d)
        flow_pr = (state.get("stages") or {}).get("pr") or {}
        target = (flow_pr.get("url") if flow_pr.get("status") == "done" else None) or \
            ((state.get("review") or {}).get("pr") or {}).get("url") or state.get("branch")
        if cached and not force and time.time() - cached.get("at", 0) < PR_MAX_AGE \
                and cached.get("target") == target and cached.get("pr_at") == flow_pr.get("at"):
            return cached
        wt = state.get("worktree") or ""
        if not Path(wt).is_dir():
            # A card whose worktree its cleanup removed: its PR is still looked up by URL until the card is done.
            import flowdone
            done = flowdone.load(d) or {}
            if not (target or "").startswith("https://github.com/") or (done.get("finished") and not force):
                return cached
            wt = None
        value = {"at": time.time(), "target": target, "pr_at": flow_pr.get("at"), "pr": None, "details": None,
                 "error": None}
        try:
            found = flowgithub.pr_details(wt, target)
        except flowgithub.GitHubError as e:
            value["error"] = e.describe()
            if e.reason != "no_pr" and cached and cached.get("target") == target:
                value.update(pr=cached.get("pr"), details=cached.get("details"))
        except (OSError, ValueError) as e:
            value["error"] = {"reason": "gh_failed", "message": str(e)}
        else:
            value.update(details=found, pr={"url": found["url"], "number": found["number"], "title": found["title"],
                                            "state": (found["state"] or "").upper().replace("DRAFT", "OPEN"),
                                            "isDraft": found["draft"], "headRefOid": found["head_sha"]})
        # A review whose comments are up: the commits since and the author's replies, for the reviewer's next round
        # (`flow status --json` followup.since). Kept from the last lookup when GitHub cannot tell now.
        review = state.get("review") or {}
        rp = review.get("pr") or {}
        # Also once the PR's head moved past the code last gone through: the new commits' dates say when the author
        # last pushed (lib/flowautoreview.py pushed_at).
        seen = flowcommits.read_to(state)
        head = (value.get("pr") or {}).get("headRefOid")
        moved = bool(seen and head and head != seen)
        if (review.get("posted_comments") or moved) and rp.get("owner") and rp.get("number"):
            rounds = flowgithub.review_rounds(rp["owner"], rp["repo"], rp["number"])
            value["rounds"] = rounds if rounds is not None else (cached or {}).get("rounds")
        tmp = path.with_name(PR_CACHE + ".tmp")
        tmp.write_text(json.dumps(value) + "\n")
        os.replace(str(tmp), str(path))
        merge = (value.get("details") or {}).get("merge_commit")
        # Merged on GitHub, by anyone: the card is done, and flow cleans up after it (which keeps its record).
        due = self.done_later(name)
        if merge and merge != ((cached or {}).get("details") or {}).get("merge_commit") and not due:
            # The PR merged since the last lookup: the card's record is kept again, now with its merge commit.
            self.keep_record_later(name, wt)
        return value

    def base_fetch_later(self, name, d, s):
        """Fetches the base branch of each of a build card's repositories in the background, on the PR lookup's quiet
        cadence (lib/flowupdate.py FETCH_MAX_AGE), and once per repository however many cards share it. The card's
        status then says how far behind its base it is and whether merging it would conflict, from what was fetched.
        Never for a card that is planning, done, or merged or closed."""
        import flowrepos
        import flowupdate
        try:
            if ((s.get("task") or {}).get("kind") or "build") != "build" or s.get("phase") == "planning" \
                    or s.get("done") or s.get("worktree_gone") \
                    or str((s.get("pr") or {}).get("state") or "").upper() in ("MERGED", "CLOSED"):
                return
            repos = [r for r in (s.get("base") or {}).get("repos") or []
                     if r.get("name") and r.get("base_ref") and r.get("worktree") and Path(r["worktree"]).is_dir()]
            if not repos or not flowupdate.fetch_due(d, [r["name"] for r in repos]):
                return
            with self._lock:
                if name in self._fetching:
                    return
                self._fetching.add(name)
        except (OSError, ValueError, TypeError):
            return

        def run():
            try:
                for r in repos:
                    key = (flowrepos.main_checkout(r["worktree"]) or r["worktree"], r["base_ref"])
                    with self._lock:
                        last = self._fetched.get(key)
                        shared = last is not None and time.time() - last[0] < flowupdate.FETCH_MAX_AGE
                        if not shared:
                            self._fetched[key] = (time.time(), None)
                    err = last[1] if shared else flowupdate.fetch(r["worktree"], r["base_ref"])
                    if not shared:
                        with self._lock:
                            self._fetched[key] = (time.time(), err)
                    flowupdate.fetched(d, r["name"], err)
            except Exception as e:  # a fetch that fails is said on the card next time; it never stops the service
                print("flow home: the base of %s was not fetched: %s" % (name, e), file=sys.stderr, flush=True)
            finally:
                with self._lock:
                    self._fetching.discard(name)
                self.forget_status(name)
        threading.Thread(target=run, daemon=True).start()

    def done_later(self, name):
        """Starts `flow done` detached for a card whose PRs are all merged (lib/flowdone.py auto_due), once: it stops
        what still runs on the card, then cleans up. Never for one closed without merging, nor again after it was
        reopened for the same state; again for a done card whose worktree no other card uses any more. True when it
        started."""
        import flowdone
        d = self.task_dir(name)
        try:
            due = flowdone.auto_due(d, self.task_state(d))
            if not due:
                return False
        except (OSError, ValueError):
            return False
        # Its log outlives the card's folder, which it removes.
        proc = self.start_command("done", ["done", name, "--json"], self.work, "upkeep", name, log=self.work / ".app-logs" / (
            "done-%s-%s.log" % (name, time.strftime("%Y%m%d-%H%M%S"))))
        print("flow home: %s is done (%s); cleaning up after it (pid %d)" % (name, due, proc.pid), file=sys.stderr,
              flush=True)
        return True

    def done_status(self, d):
        """The status of a card whose cleanup removed its worktree: the one kept when it was cleaned up
        (lib/flowdone.py SNAPSHOT), with its cleanup and its PR's state as they are now. None for any other card."""
        import flowdone
        wt = self.task_state(d).get("worktree") or ""
        if wt and Path(wt).is_dir():
            return None
        snap = flowdone.read_json(d / flowdone.SNAPSHOT)
        if not isinstance(snap, dict) or not snap.get("task"):
            return None
        out = dict(snap, done=flowdone.view(d), running=[], working=None, worktree_gone=True)
        cached = flowdone.read_json(d / PR_CACHE, {}) or {}
        details = cached.get("details") if isinstance(cached.get("details"), dict) else {}
        if isinstance(out.get("pr"), dict) and details.get("url") and details.get("url") == out["pr"].get("url"):
            out["pr"] = dict(out["pr"], state=details.get("state") or out["pr"].get("state"))
        return out

    def restore_if_reopened(self, name):
        """A reopened card's worktrees come back when work starts on it (lib/flowdone.py restore)."""
        import flowdone
        d = self.task_dir(name)
        if not flowdone.needs_restore(d):
            return
        try:
            flowdone.restore(d)
        except flowdone.DoneError as e:
            raise ApiError(409, "could not bring the worktree back: %s" % e, e.reason or "restore_failed")
        self.forget_status(name)

    def merge_check(self, name, fresh=False):
        """GET /api/tasks/<t>/merge[?fresh=1]: whether the card's PRs can be merged now, by the person, as GitHub has
        them (lib/flowmerge.py readiness): {ready, why, can_merge, method, methods, prs}, kept 20 seconds."""
        import flowdone
        import flowmerge
        d = self.task_dir(name)
        prs = flowdone.card_prs(d, self.task_state(d))
        return self.cached(("merge", name), None, lambda: flowmerge.readiness(prs), 0 if fresh else 20)

    def merge(self, name, body):
        """POST /api/tasks/<t>/merge {method?}: the person confirmed; `flow merge --yes` merges the card's PRs with
        their gh, then stops what runs on the card and cleans up after it (`flow done`), as one stream:
        `merging`/`merged` per PR, `stopping`, the cleanup's `progress` lines, `done`, then `exit`."""
        method = (body or {}).get("method")
        if method is not None and method not in ("squash", "merge", "rebase"):
            raise ApiError(400, "method is squash, merge or rebase")
        self.task_dir(name)
        with self._lock:
            self._cache.pop(("merge", name), None)
        args = ["merge", name, "--yes", "--json"] + (["--method", method] if method else [])
        return self.stream(args, self.work, name, self.work / ".app-logs" / ("merge-%s-%s.log" % (
            name, time.strftime("%Y%m%d-%H%M%S"))))

    def done(self, name, body):
        """POST /api/tasks/<t>/done {force?}: the person marks the card done (or deletes a kept worktree anyway):
        `flow done` as a stream: a `stopping` line for what it stops first ({label}), `progress` lines, then `done` and
        `exit`. It goes on when the app goes away."""
        self.task_dir(name)
        args = ["done", name, "--json"] + (["--force"] if (body or {}).get("force") else [])
        return self.stream(args, self.work, name, self.work / ".app-logs" / ("done-%s-%s.log" % (
            name, time.strftime("%Y%m%d-%H%M%S"))))

    def reopen(self, name):
        """POST /api/tasks/<t>/reopen: out of Done; its worktrees come back when work starts on it."""
        d = self.task_dir(name)
        r = self.flow(["reopen", name, "--later", "--json"], self.work, name)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(409, (why[-1] if why else "flow reopen failed").replace("flow: ", "", 1)[-500:], "reopen")
        self.forget_status(name)
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow reopen printed no JSON: %s" % r.stdout[-300:])

    def done_browser(self, name, body):
        """POST /api/tasks/<t>/done/browser {stack, slot}: the app cleared the browser pane's profile for a slot
        this card gave back."""
        import flowdone
        body = body or {}
        if not isinstance(body.get("stack"), str) or body.get("slot") is None:
            raise ApiError(400, "name the slot's stack and number")
        return flowdone.browser_cleared(self.task_dir(name), body["stack"], body["slot"])

    def delete_check(self, name):
        """GET /api/tasks/<t>/delete: what deleting the card removes, for its confirm (lib/flowdone.py delete_check),
        and `running`: the flow commands working on it now (a run, a review, a chat turn), which deleting stops first."""
        import flowdone
        d = self.task_dir(name)
        try:
            out = flowdone.delete_check(d)
        except flowdone.DoneError as e:
            raise ApiError(409, str(e), e.reason)
        return dict(out, running=sorted({h["command"] for h in self.lock_holders(d)}))

    def delete(self, name, body):
        """POST /api/tasks/<t>/delete {force?}: the person confirmed. `flow delete --yes` stops what works on the card,
        then deletes it, as a stream: `stopping`, `progress` lines, `deleted`, and `exit`. Without `force`, a worktree
        with work not committed or not pushed refuses it (an `unpushed` line), and nothing is stopped. A review deleted
        leaves the inbox showing its PR as waiting again; nothing on GitHub changes."""
        import flowinbox
        d = self.task_dir(name)
        state = self.task_state(d)
        args = ["delete", name, "--yes", "--json"] + (["--force"] if (body or {}).get("force") else [])
        lines = self.stream(args, self.work, name, self.work / ".app-logs" / ("delete-%s-%s.log" % (
            name, time.strftime("%Y%m%d-%H%M%S"))))
        url = ((state.get("review") or {}).get("pr") or {}).get("url") or ""
        m = re.match(r"https://github\.com/([^/]+)/([^/]+)/pull/(\d+)", url)

        def then():
            for line in lines:
                if line.get("event") == "exit" and not line.get("code"):
                    self.forget_status(name)
                    with self._lock:
                        self._cache.pop(("merge", name), None)
                        if m:
                            self._inbox_starts.pop(flowinbox.key_of("%s/%s" % m.group(1, 2), int(m.group(3))), None)
                yield line
        return then()

    def keep_record_later(self, name, wt):
        """Starts `flow record --save` detached in the task's worktree, which keeps the card's record in the store."""
        self.task_dir(name)
        self.start_command("record", ["record", "--save"], wt, "upkeep", name)

    def ticket_lookup(self, name, force=False):
        """The task's ticket as its tracker has it now (the source's details()), cached in the task folder's
        .ticket.json for TICKET_MAX_AGE seconds, a failed reading included: {at, key, ticket, error}. A failed
        reading keeps the ticket last read. None for a task without a ticket from a source. Callers that ask at the
        same time share one reading."""
        return self.single_flight(("ticket-lookup", name, bool(force)), lambda: self.ticket_lookup_now(name, force))

    def ticket_lookup_now(self, name, force):
        import flowtickets
        d = self.task_dir(name)
        info = self.task_state(d).get("ticket_info") or {}
        if not info.get("key") or not info.get("source"):
            return None
        path = d / TICKET_CACHE
        try:
            cached = json.loads(path.read_text())
        except (OSError, ValueError):
            cached = None
        if cached and cached.get("key") == info["key"] and not force \
                and time.time() - cached.get("at", 0) < TICKET_MAX_AGE:
            return cached
        value = {"at": time.time(), "key": info["key"], "ticket": None, "error": None}
        try:
            source = flowtickets.source(info["source"])
            value["ticket"] = source.details(info["key"])
        except flowtickets.TicketError as e:
            value["error"] = {"reason": e.reason, "message": str(e)}
            if cached and cached.get("key") == info["key"]:
                value["ticket"] = cached.get("ticket")
        tmp = path.with_name(TICKET_CACHE + ".tmp")
        tmp.write_text(json.dumps(value) + "\n")
        os.replace(str(tmp), str(path))
        with self._lock:
            if value["ticket"]:
                self._cache[("ticket", info["source"], info["key"])] = (time.time(), value["ticket"])
        return value

    def pr(self, repo, pr):
        """GET /api/pr?repo=&pr=: a PR as GitHub has it now, for a review card before its task exists: {pr: the
        normalised PR (lib/flowgithub.py pr_details) or null, error: {reason, message...} or null}, kept a minute.
        `repo` is a checkout's path or owner/name (or nothing when `pr` is a PR URL)."""
        import flowgithub
        if not pr and not repo:
            raise ApiError(400, "give the PR as ?pr=<number, URL or branch>, with ?repo= unless it is a URL", "bad_repo")

        def look():
            try:
                return {"pr": flowgithub.pr_details(repo or None, pr or None), "error": None}
            except flowgithub.GitHubError as e:
                if e.reason == "bad_repo":
                    raise ApiError(400, str(e), e.reason)
                return {"pr": None, "error": e.describe()}
        return self.cached(("pr", repo, pr), None, look, PR_DETAILS_MAX_AGE)

    def walkthrough(self, name):
        """GET /api/tasks/<t>/walkthrough: {walkthrough: status's {json, generated, diff, fresh, code_fresh, parts, code,
        commits_since, repos_commits_since}, data: the walkthrough's data (title, sections, chapters, tests, items...)};
        404 before one is written. A walkthrough written before `items` gets them here, and one an older Flow wrote
        after a follow-up round has its code links (`linkBase`) opened on the commit it was written on, not the first
        review's."""
        import flowitems
        d = self.task_dir(name)
        try:
            data = json.loads((d / "walkthrough.json").read_text())
        except (OSError, ValueError):
            raise ApiError(404, "this task has no walkthrough yet", "no_walkthrough")
        if isinstance(data, dict) and "items" not in data:
            data["items"] = flowitems.listing(data)
        view = self.status(name).get("walkthrough")
        if isinstance(data, dict) and data.get("linkBase") and (view or {}).get("commit"):
            data["linkBase"] = re.sub(r"/blob/[^/]+/$", "/blob/%s/" % view["commit"], data["linkBase"])
        return {"walkthrough": view, "data": data}

    def refresh_ticket(self, name):
        self.ticket_lookup(name, force=True)
        return self.status(name, max_age=0).get("ticket")

    def refresh_pr(self, name):
        self.pr_lookup(name, force=True)
        return self.status(name, max_age=0).get("pr")

    def progress(self, name):
        """GET /api/tasks/<task>/progress: what the card's running command is doing, as status carries it (`working`,
        `drafting`), read from its progress files alone with no status built, for the app's poll every second while a
        run goes (app/docs/shapes-progress.md)."""
        d = self.task_dir(name)
        return {"working": flowprogress.current(d), "drafting": flowprogress.read(d, name=flowprogress.DRAFTING_FILE)}

    def lookups_later(self, name):
        """The card's PR and ticket looked up again in the background (pr_lookup, ticket_lookup), never on a read's
        way: a status answers from the cached .pr.json and .ticket.json at once, and the status after a lookup that
        wrote a new one is built again (the files are in its stamp). One lookup of each per card at a time, started at
        most every LOOKUP_CHECK_EVERY seconds; each answers from its cache when that is still fresh."""
        for kind, lookup in (("pr-lookup", self.pr_lookup), ("ticket-lookup", self.ticket_lookup)):
            key = (kind, name)
            with self._lock:
                if key in self._looking or time.time() - self._looked.get(key, 0) < LOOKUP_CHECK_EVERY:
                    continue
                self._looking.add(key)
                self._looked[key] = time.time()

            def run(key=key, lookup=lookup):
                try:
                    lookup(name)
                except Exception as e:  # a lookup that fails is said on the card by its cache; never stops the service
                    print("flow home: %s of %s failed: %s" % (key[0], name, e), file=sys.stderr, flush=True)
                finally:
                    with self._lock:
                        self._looking.discard(key)
            threading.Thread(target=run, daemon=True).start()

    def status(self, name, max_age=2, wait=True):
        """The card's status (lib/flowowner.py Owner.status). `wait` False: None for a card with none built yet,
        instead of waiting for its first build, which goes on in the background and is pushed once done. A read
        starts nothing: what Flow does by itself for a card is its owner's, on its own schedule (upkeep)."""
        d = self.task_dir(name)
        # A card its cleanup took the worktree from shows the status it had then (lib/flowdone.py).
        gone = self.done_status(d)
        if gone is not None:
            return gone
        wt = self.worktree(d)
        # The card's owner keeps the status it last built and answers with it at once (lib/flowowner.py): when what
        # it is built from changed (stamp), or after STATUS_TRUST for what the stamp cannot see, it is built again in
        # the background and pushed to the app (GET /api/feed), and the answer says `stale` meanwhile. Only a card's
        # first read waits for a build, and max_age=0, which always builds it; but a card the service has not built yet
        # since it started answers with the status it saved last time (kept_status), stale, while it is built again.
        s, stale, applied = self.owner.status(name, lambda: self.stamp(d), lambda: self.status_now(d, wt, name),
                                              force=not max_age, wait=wait, kept=lambda: self.kept_status(d))
        if s is None:
            return None
        if isinstance(s, dict) and "task" in s:
            # How far along a running command is, read now: it moves between cached builds.
            s = dict(s, working=flowprogress.current(d), drafting=flowprogress.read(d, name=flowprogress.DRAFTING_FILE))
            # The card's live state from its owner (lib/flowowner.py): what runs (`entries`), the person's requests
            # (`intents`) and `rev`. Show it working and Test again that wait are said the way older apps read them
            # too. `applied` is the requests this status shows, never one applied since it was built: the app takes
            # a click's own result off the card when its id is here, and must find the status showing it.
            live = self.owner.sections(name)
            s = dict(s, stale=stale, **dict(live, applied=applied))
            # Its title and the stage it reached as state.json says them now, as its `card` lines carry them: a read
            # of a status still being built again never takes back a rename the feed already showed.
            import flowowner
            s = flowowner.with_head(s, flowowner.head_of(d))
            retest, show = self.retest_queue(name), self.show_waiting(name)
            if show or retest["all"] or retest["scenarios"]:
                s = dict(s, test=dict(s.get("test") or {}, show_queue=show,
                                      **({"retest_queue": retest} if retest["all"] or retest["scenarios"] else {})))
            if any(i.get("state") == "saved" for i in live["intents"]):
                # What the person asked goes before anything Flow would start by itself.
                return s
            # What Flow checks by itself (upkeep): the author's new commits, and the walkthrough written again.
            again, auto = self._auto_views.get(name, (None, None))
            if again:
                s = dict(s, followup=dict(s.get("followup") or {}, auto=again))
            if auto and isinstance(s.get("walkthrough"), dict):
                s = dict(s, walkthrough=dict(s["walkthrough"], auto=auto))
        return s

    def upkeep(self, name, s):
        """What Flow does by itself for a card, on its owner's schedule (lib/flowowner.py check_due: after each status
        it builds, whether or not anyone reads the card, with no app window open), never as a side effect of a read:
        the PR and ticket looked up again (and the card cleaned up after once its PR merged or closed, pr_lookup), its
        base branch fetched, and, once nothing the person asked for waits on the card, Flow's own check of a PR's new
        commits (review_later) and the walkthrough written again once the code settled (doc_later), each with its own
        rate limits and windows. `s` is the status just built, current for what it was built from. And its app, stopped
        once nothing uses it (app_upkeep)."""
        self.lookups_later(name)
        self.app_upkeep(name, s)
        if not (isinstance(s, dict) and "task" in s):
            return
        d = self.task_dir(name)
        if flowres.ending(d):
            # Its work is being ended (a merge, Mark done, a delete): nothing starts on it.
            return
        self.base_fetch_later(name, d, s)
        live = self.owner.sections(name)
        if any(i.get("state") == "saved" for i in live["intents"]):
            # What the person asked goes before anything Flow would start by itself.
            return
        import flowautoreview
        # A test pass never starts here: tests run only when the person asks, or as `flow finish`'s final pass
        # (design.md section 18). A review card's PR its author pushed to is checked again by Flow itself once it has
        # been quiet (lib/flowautoreview.py), with no test pass; the walkthrough waits for it, as the review or
        # follow-up rewrites it.
        s = dict(s, working=flowprogress.current(d), drafting=flowprogress.read(d, name=flowprogress.DRAFTING_FILE),
                 **live)
        again = self.review_later(name, d, s)
        hold = bool(again and again["state"] in flowautoreview.PENDING)
        # The walkthrough written again by itself once the code has settled (lib/flowautodoc.py).
        auto = self.doc_later(name, d, s, hold=hold)
        self._auto_views[name] = (again, auto)

    def status_fns(self, name):
        """How the card's status is built, (stamp, build), for its owner to build it when nobody reads it (its due
        work, lib/flowowner.py check_due). None for a card its cleanup took the worktree from (done_status)."""
        d = self.task_dir(name)
        if self.done_status(d) is not None:
            return None
        wt = self.worktree(d)
        return (lambda: self.stamp(d), lambda: self.status_now(d, wt, name))

    def doc_later(self, name, d, s, hold=False):
        """Starts `flow doc` for a card whose walkthrough is stale once its code has been quiet for the settle window
        and nothing else runs for it (lib/flowautodoc.py decide), one card at a time on this machine and once per
        change. Returns what the card shows of it (decide's view), or None when Flow does not keep it up by itself.
        `hold`: Flow checks a review card's new commits now (review_later), and the walkthrough comes after it. The run
        is marked as Flow's own (flowautodoc.AUTO_ENV), so it gives way to the person: it stops when they start
        something on the card, and tries again after the next quiet window (DocBuilder.check_yield)."""
        import flowautodoc
        try:
            if not flowautodoc.eligible(s):
                return None
            state = self.task_state(d)
            trees = [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or []
                                               if isinstance(l, dict)]
            # Reading the worktrees takes a few git calls: kept a little while, as the board asks every few seconds.
            last = self.cached(("doc-last", name), json.dumps(s.get("stages") or [], sort_keys=True),
                               lambda: flowautodoc.last_change(s, trees), DOC_LAST_MAX_AGE)
            settle = flowautodoc.settle_seconds(self.settings())
            with self._doc_lock:
                view = flowautodoc.decide(s, self.holders_with(d, s), last, settle, time.time(),
                                          flowautodoc.load_tried(d))
                if view and view["state"] == "due" and hold:
                    return dict(view, state="held")
                if not view or view["state"] != "due":
                    return view
                if self._doc_pid and pid_alive(self._doc_pid):
                    return dict(view, state="held")
                started = self.start(name, "doc", env={flowautodoc.AUTO_ENV: "1"})
                self._doc_pid = started["pid"]
                flowautodoc.save_tried(d, last, started["pid"])
            self.forget_status(name)
            print("flow home: %s's walkthrough is out of date and its code has been quiet for %d s; writing it again "
                  "(pid %d)" % (name, settle, started["pid"]), file=sys.stderr, flush=True)
            return dict(view, state="writing")
        except (ApiError, OSError, ValueError, subprocess.SubprocessError) as e:
            print("flow home: the walkthrough of %s was not updated by itself: %s" % (name, e), file=sys.stderr,
                  flush=True)
            return None

    def doc_now(self, name, extra):
        """The Behaviour view's Update (`flow doc`, Update now with --force): the person's run. Flow's own run writing
        the walkthrough (doc_later) is stopped first, so the person's starts at once in its place."""
        d = self.task_dir(name)
        mine = [h for h in self.lock_holders(d) if h["lock"] == ".lock-doc" and self._doc_pid
                and h["pid"] == self._doc_pid]
        if mine:
            interrupt(mine, 5.0)
        return self.start(name, "doc", extra)

    def review_later(self, name, d, s):
        """Starts `flow followup` (your posted comments checked against the author's new commits) or `flow review` (a
        fresh review of the new code) for a review card whose PR's author pushed, once the PR has been quiet for the
        settle window and nothing else runs for the card (lib/flowautoreview.py decide). One card at a time on this
        machine, once per head of the PR. Both only read GitHub. Returns what the card shows of it (decide's view), or
        None when there is nothing for Flow to check by itself."""
        import flowautodoc
        import flowautoreview
        try:
            pinned = bool(((self.task_state(d).get("review") or {}).get("at")))
            if not flowautoreview.eligible(s, pinned):
                return None
            try:
                live = json.loads((d / PR_CACHE).read_text()).get("rounds")
            except (OSError, ValueError, AttributeError):
                live = None
            settle = flowautodoc.settle_seconds(self.settings())
            with self._doc_lock:
                now = time.time()
                record = flowautoreview.seen_at(d, flowautoreview.load(d), s["followup"]["head"], now)
                last = flowautoreview.pushed_at(s, record["seen"]["at"])
                view = flowautoreview.decide(s, self.holders_with(d, s), last, settle, now, record.get("tried"),
                                             alive=pid_alive, live=live if isinstance(live, dict) else None,
                                             pinned=pinned)
                if not view or view["state"] != "due":
                    return view
                if self._review_pid and pid_alive(self._review_pid):
                    return dict(view, state="held")
                # Read only, and never a test pass: the person's Test again runs that (design.md section 18).
                started = self.start(name, view["command"], ["--no-test"])
                self._review_pid = started["pid"]
                flowautoreview.save_tried(d, record, view["head"], view["command"], started["pid"])
            self.forget_status(name)
            print("flow home: the author of %s's PR pushed and it has been quiet for %d s; running flow %s (pid %d)"
                  % (name, settle, view["command"], started["pid"]), file=sys.stderr, flush=True)
            return dict(view, state="reviewing")
        except (ApiError, OSError, ValueError, subprocess.SubprocessError) as e:
            print("flow home: %s's new commits were not checked by themselves: %s" % (name, e), file=sys.stderr,
                  flush=True)
            return None

    def engine_read(self, name, read, command):
        """`read()` inside this process (self.engine), or `command()` (a `flow` command) when there is no engine, the
        read fails here, or the card's reads ran slow here READ_SLOW_TIMES times in a row: then the card's reads are
        commands for READ_OFF_S, and the log says so. A read that fails here is said in the log and answered by the
        command, so the app sees what the command would say."""
        if self.engine is None:
            return command()
        with self._lock:
            off = self._reads_off.get(name, 0) > time.time()
        if off:
            return command()
        began = time.time()
        try:
            value = read()
        except KeyboardInterrupt:
            raise
        except BaseException as e:  # noqa: BLE001 - the command says what is wrong, as it always did
            import traceback
            where = " < ".join("%s:%d %s" % (Path(f.filename).name, f.lineno, f.name)
                               for f in reversed(traceback.extract_tb(e.__traceback__)[-4:]))
            print("flow home: reading %s inside the service failed (%s: %s, at %s); reading it with flow instead"
                  % (name, type(e).__name__, str(e)[:300], where), file=sys.stderr, flush=True)
            return command()
        took = time.time() - began
        with self._lock:
            slow = self._slow_reads.get(name, 0) + 1 if took > READ_SLOW_S else 0
            self._slow_reads[name] = slow
            if slow >= READ_SLOW_TIMES:
                self._slow_reads[name] = 0
                self._reads_off[name] = time.time() + READ_OFF_S
        if slow >= READ_SLOW_TIMES:
            print("flow home: %s's reads took over %d s %d times in a row; reading it with flow for %d min"
                  % (name, READ_SLOW_S, READ_SLOW_TIMES, READ_OFF_S // 60), file=sys.stderr, flush=True)
        return value

    def status_now(self, d, wt, name):
        # Built from one look at its repositories (flowrepos.one_look): each git question is asked once per build, and
        # answered from an earlier build (or the one saved before a restart) while what it depends on is unchanged.
        import flowrepos
        folder = self.folder_stamp(d)
        with flowrepos.one_look() as look:
            self.restore_facts(d)
            s = self._status_now(d, wt, name)
        self.keep_status(d, folder, s, look)
        return s

    def keep_status(self, d, folder, s, look):
        """Saves the status just built in the card's folder (KEPT_STATUS), with what the folder was when it was built
        (folder_stamp) and the git answers it used (flowrepos.saved_facts), for the next service's first read
        (kept_status). Never fails a build."""
        if not (isinstance(s, dict) and isinstance(s.get("task"), dict)):
            return
        import flowops
        import flowrepos
        built = time.time()
        try:
            text = json.dumps({"api": flowops.API_LEVEL, "engine": self.version, "built": built, "folder": folder,
                               "status": s, "facts": flowrepos.saved_facts(look)})
            with self._keep_lock:
                # Builds of a card run one at a time, but a slow write never replaces a newer one.
                if self._kept_at.get(str(d), 0) > built:
                    return
                self._kept_at[str(d)] = built
                tmp = d / ("%s.%d-%d.tmp" % (KEPT_STATUS, os.getpid(), threading.get_ident()))
                tmp.write_text(text)
                os.replace(str(tmp), str(d / KEPT_STATUS))
        except (OSError, TypeError, ValueError) as e:
            print("flow home: %s's status was not saved: %s" % (d.name, e), file=sys.stderr, flush=True)

    def kept_status(self, d):
        """(status, when built) as an earlier service saved it (keep_status), for a card this service has not built
        yet: only while who runs what on the card and every file in its folder are as they were when it was built
        (folder_stamp), so it never shows a command running that ended, or a stop or step its files no longer say.
        What it does not cover (the worktrees' code, the app's slot, time passing) is why it is served stale and built
        again at once. None otherwise. Its git answers go back in place, so that build asks git only what moved."""
        import flowops
        try:
            data = json.loads((d / KEPT_STATUS).read_text())
        except (OSError, ValueError):
            return None
        if not isinstance(data, dict) or data.get("api") != flowops.API_LEVEL or not isinstance(data.get("status"), dict):
            return None
        if data.get("folder") != json.loads(json.dumps(self.folder_stamp(d))):
            return None
        self.restore_facts(d, data)
        return data["status"], data.get("built") or 0

    def restore_facts(self, d, data=None):
        """Puts the git answers a card's saved status used back in place (flowrepos.restore), once per card per
        service, when the same engine saved them (some are its own, such as the code's hash): the first build after a
        restart asks git only what changed meanwhile."""
        with self._keep_lock:
            if str(d) in self._facts_restored:
                return
            self._facts_restored.add(str(d))
        if data is None:
            try:
                data = json.loads((d / KEPT_STATUS).read_text())
            except (OSError, ValueError):
                return
        if isinstance(data, dict) and data.get("engine") == self.version:
            import flowrepos
            flowrepos.restore(data.get("facts"))

    def _status_now(self, d, wt, name):
        s = self.engine_read(name, lambda: self.engine.status(d), lambda: self.flow_json(["status", "--json"], wt, name))
        import flowdone
        s = dict(s, done=flowdone.view(d)) if isinstance(s, dict) else s
        # The card's repositories, its own first, each with its PR (design.md section 20).
        import flowmulti
        try:
            s = dict(s, repos=flowmulti.repos(d, self.task_state(d), pr=s.get("pr")))
        except (OSError, ValueError, subprocess.SubprocessError):
            return s
        # Where the repositories meet, from the cross-repository review: the Behaviour view's cross-repo contracts.
        # A disagreement the check against the code disproved is left out, one decided says so (checked_seams).
        found = flowmulti.checked_seams(flowmulti.seams(d), s.get("seam_findings")) if len(s["repos"]) > 1 else []
        return dict(s, seams=found) if found else s

    # The most scenarios one Test again names.
    SHOW_QUEUE_MAX = 100

    def may_run_code(self, name, d):
        """Whether Flow may run this card's code (its tests, its app) when the person asks: the one place the service
        decides it, by the engine's own rule (lib/flowtrust.py). A build card's code is the person's own. A review
        card's is someone else's pull request: run only when its author is trusted, or once the person chose Run their
        code. Every way a click runs a card's code (Test again, Run the tests, Show it working) asks this first, so
        one that may not ends saying so, with nothing started and the last results as they were."""
        return flowtrust.verdict(self.task_state(d))["allowed"]

    def require_run_code(self, name, d):
        if not self.may_run_code(name, d):
            raise ApiError(403, "Flow runs this pull request's code only once you choose Run their code",
                           refusal="failed.untrusted_code")

    def test_covers(self, name, d):
        """What the test run holding the card reruns: a set of scenario ids, "all" for a whole pass, or None when no
        test run holds it (or what it runs is not known yet)."""
        # A Test again this service is carrying out: what it reruns is known before its command is even up.
        c = self.owner.cards.get(name)
        for w in list(c.work.values()) if c is not None else []:
            if w.intent.get("kind") == "test.again":
                ids = (w.intent.get("args") or {}).get("scenarios")
                return set(ids) if ids else "all"
        if not any(h.get("command") == "test" or (h.get("what") or {}).get("code") == "running.test"
                   for h in flowres.holders(d, waiting=False)):
            return None
        st = ((self.task_state(d).get("stages") or {}).get("test")) or {}
        if st.get("status") != "running":
            return None
        return set(st["only"]) if st.get("only") else "all"

    def retest(self, name, body):
        """POST /api/tasks/<task>/retest {scenarios?}: Test again. With `scenarios` (T3, H1) just those run again on the
        code as it is (`flow test --only`); without, Test everything again: every scenario, the cases the person added
        too, as a fresh pass (`flow test --again`). It is the intent `test.again` (lib/flowintent.py): it starts now
        when the card's app is free; otherwise it is saved and starts by itself once it is, merged with any Test again
        already waiting (Test everything again takes in the single ones). Answers {started, pid, scenarios},
        {queued: {all, scenarios}}, or {running: scenarios} when the run going on already reruns them."""
        d = self.task_dir(name)
        body = body if isinstance(body, dict) else {}
        ids = body.get("scenarios")
        if ids is not None:
            if not isinstance(ids, list) or not ids or len(ids) > self.SHOW_QUEUE_MAX or not all(
                    isinstance(i, str) and SCENARIO_ID.match(i) for i in ids):
                raise ApiError(400, "scenarios is a list of scenario ids, such as [\"T3\", \"H1\"]; leave it out to "
                                    "test everything again")
            ids = list(dict.fromkeys(ids))
        self.require_run_code(name, d)
        got = self.owner.intent(name, {"id": body.get("intent_id"), "kind": "test.again",
                                       "args": {"scenarios": ids} if ids else {}})
        self.forget_status(name)
        if got["state"] == "not_needed":
            return {"running": ids}
        if got["state"] == "saved":
            return {"queued": self.retest_queue(name)}
        return dict(got.get("result") or {}, scenarios=ids, intent=got["id"])

    def retest_now(self, name, args):
        """Starts the Test again an intent asked for (`flow test --only …`, or `--again` for every scenario)."""
        ids = args.get("scenarios")
        self.require_run_code(name, self.task_dir(name))
        return self.start(name, "test", ["--only", ",".join(ids)] if ids else ["--again"])

    def retest_moot(self, name, args):
        """A Test again no longer needed: the run going on reruns what it asks for already."""
        covers = self.test_covers(name, self.task_dir(name))
        ids = args.get("scenarios")
        if covers == "all" or (ids and covers and set(ids) <= covers):
            return "not_needed.running", {"what": "running.test"}
        return None

    def retest_queue(self, name):
        """The card's waiting Test again, as its status says it (`test.retest_queue`): every scenario (`all`), or
        these (`scenarios`)."""
        waiting = [i for i in self.owner.card(name).items if i.get("state") == "saved" and i.get("kind") == "test.again"]
        every = any((i.get("args") or {}).get("scenarios") is None for i in waiting)
        ids = [x for i in waiting for x in (i.get("args") or {}).get("scenarios") or []]
        return {"all": every, "scenarios": [] if every else list(dict.fromkeys(ids))}

    def show_waiting(self, name):
        """The behaviours Show it working was asked for and waits to show, in the order asked."""
        waiting = [i for i in self.owner.card(name).items if i.get("state") == "saved" and i.get("kind") == "test.show"]
        return list(dict.fromkeys(x for i in waiting for x in (i.get("args") or {}).get("show") or []))

    def retest_cancel(self, name, body):
        """POST /api/tasks/<task>/retest/cancel {scenarios?}: takes a waiting Test again back: those scenarios, or
        without them every one waiting, Test everything again too. A run already going on goes on (Stop ends it);
        what waits to be shown working stays. Answers {queued: {all, scenarios}}."""
        self.task_dir(name)
        body = body if isinstance(body, dict) else {}
        ids = body.get("scenarios")
        if ids is not None and (not isinstance(ids, list) or not all(isinstance(i, str) for i in ids)):
            raise ApiError(400, "scenarios is a list of scenario ids; leave it out to cancel every retest waiting")
        c = self.owner.card(name)
        with c.lock:
            for i in [i for i in c.items if i.get("state") == "saved" and i.get("kind") == "test.again"]:
                left = None if ids is None else [x for x in (i.get("args") or {}).get("scenarios") or [] if x not in ids]
                if ids is None or (i.get("args") or {}).get("scenarios") is not None and not left:
                    self.owner.cancel(name, i["id"])
                elif left is not None and (i.get("args") or {}).get("scenarios") is not None:
                    i["args"] = dict(i["args"], scenarios=left)
            self.owner.touch(c)
        self.forget_status(name)
        return {"queued": self.retest_queue(name)}

    def show(self, name, ids, extra):
        """Show it working (`flow test --show`), the intent `test.show`: started now when the card's app is free;
        otherwise the behaviours are saved and start as one run once it is, so a second click is never refused."""
        d = self.task_dir(name)
        self.require_run_code(name, d)
        only = extra[extra.index("--only") + 1].split(",") if "--only" in extra else None
        got = self.owner.intent(name, {"kind": "test.show", "args": dict({"show": list(ids)},
                                                                      **({"only": only} if only else {}))})
        self.forget_status(name)
        if got["state"] == "saved":
            return {"queued": self.show_waiting(name)}
        return dict(got.get("result") or {}, intent=got["id"])

    def show_now(self, name, args):
        """Starts the Show it working an intent asked for."""
        self.require_run_code(name, self.task_dir(name))
        return self.start(name, "test", ["--show", ",".join(args.get("show") or [])] +
                          (["--only", ",".join(args["only"])] if args.get("only") else []))

    def forget_status(self, name):
        """A change the stamp cannot see (the card's app started or stopped): its status is built again (the next read
        answers with the one before, `stale`, and the new one is pushed once built)."""
        self.owner.forget_status(name)

    @staticmethod
    def board_item(item, s):
        """What a board card shows from the card's status `s`, added to its `item`."""
        import flowmulti
        import flowunblock
        # A test Flow is setting up by itself is Flow's work, not the person's, until the attempt ends.
        item.update({"phase": s.get("phase"), "running": s.get("running") or [],
                     "needs_you": [x.get("code") for x in flowunblock.board_stops(s)],
                     "setting_up": len(flowunblock.setting_up(s)),
                     "next": s.get("next"), "pr": board_pr(s.get("pr")), "done": s.get("done"),
                     "repos": flowmulti.board(s.get("repos"), board_pr),
                     "ticket": board_ticket(s.get("ticket")),
                     "title": (s.get("pr") or {}).get("title") if item["kind"] == "review"
                     and (s.get("pr") or {}).get("title") else s["task"]["title"],
                     "stages": [{"name": x["name"], "status": x["status"]} for x in s.get("stages") or []],
                     "progress": {"done": sum(1 for x in s.get("stages") or [] if x["status"] == "done"),
                                  "total": len(s.get("stages") or [])},
                     "working": s.get("working"),
                     "record_needs": record_needs(s.get("record")),
                     # The furthest stage it reached (reached_view): its board column, which never moves back, and
                     # a run on a change already in Discussion is a re-check, not "Building".
                     "reached": s.get("reached")})
        import flowearly
        # Its first tests, once they are in: what the app tells the person once, while the card still works.
        first = flowearly.board(s.get("early"))
        if first:
            item["first_tests"] = first

    def tasks(self):
        """Every card (cards) with what a board card needs, newest first."""
        import flowtickets
        if self.card_queue().waiting():
            self.watch_machines()
        out = []
        dirs = self.cards()

        def one(state_file):
            d = state_file.parent
            item = {"name": d.name, "modified": state_file.stat().st_mtime}
            try:
                state = self.task_state(d)
                item.update({"kind": state.get("kind") or "build", "branch": state.get("branch"),
                             "worktree": state.get("worktree"),
                             "title": flowtickets.card_title(state, d) or state.get("ticket") or state.get("branch")
                             or d.name,
                             "ticket": state.get("ticket_info")})
                if item["kind"] not in ("build", "review"):
                    out.append(item)
                    return item
                # The board never waits for a card's first build (a card just made, or the service just started):
                # the tile says so (`building`) and the card is pushed once built (a `board` line on GET /api/feed).
                s = self.status(d.name, max_age=30, wait=False)
                if s is None:
                    running = self.lock_holders(d)
                    item.update(building=True, running=running,
                                **({"phase": "reviewing"} if item["kind"] == "review" and running else {}))
                else:
                    self.board_item(item, s)
                    # Waiting for one of the machine's turns: its place in line, for the tile.
                    item["line"] = self.card_line(d) or ({"n": None, "of": None} if s.get("line") else None)
                try:
                    # The card's app, as GET /api/tasks/<id>/app has it, for the board and the pane's toggle: once its
                    # stack was listed (in the background: the board never waits for `flow stack ls`).
                    if self.apps().listed(d):
                        item["slot"] = self.apps().state(d)
                except Exception as e:  # a stack that cannot be read never hides the card
                    item["slot"] = {"state": "none", "error": str(e)}
                if s is None:
                    out.append(item)
                    return item
            except ApiError as e:
                item["error"] = str(e)
            except (OSError, subprocess.SubprocessError) as e:
                item["error"] = str(e)
            except Exception as e:  # a card whose status cannot be read still shows, saying why; home.log has the rest
                item["error"] = "its status could not be read (%s: %s)" % (type(e).__name__, e)
                import traceback
                print("flow home: the card %s could not be read:\n%s" % (d.name, traceback.format_exc()),
                      file=sys.stderr, flush=True)
            out.append(item)
            return item

        threads = [threading.Thread(target=one, args=(f,)) for f in dirs]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        return sorted(out, key=lambda x: -x["modified"])

    def search(self, query, limit=None):
        """GET /api/search?q=<words>[&limit=n]: the cards' rows, findings, tests, chapters and chat turns with the words
        in them (lib/flowsearch.py), for the app's ⌘K. Read from the cards' files and the statuses already built here:
        it never builds a status, runs an agent or a git command."""
        import flowrecord
        import flowsearch
        if not isinstance(query, str) or not query.strip():
            raise ApiError(400, "q is the words to find")
        if len(query) > flowsearch.QUERY_MAX:
            raise ApiError(400, "q is at most %d characters" % flowsearch.QUERY_MAX)
        try:
            limit = min(max(int(limit), 1), flowsearch.LIMIT_MAX) if limit is not None else flowsearch.LIMIT
        except (TypeError, ValueError):
            raise ApiError(400, "limit is a number")
        with self._lock:
            if self._search is None:
                self._search = flowsearch.Index()
            index = self._search
        cards = []
        dirs = self.cards()
        for state_file in dirs:
            d = state_file.parent
            # The status flow home last built for the card (the boards keep it warm), or the one kept when its worktree
            # was cleaned up; without either, the record from the folder's own files.
            status, seen = self.owner.built(d.name)
            if status is None:
                try:
                    status = self.done_status(d)
                except ApiError:
                    status = None
                seen = "done" if status else None
            cards.append(index.card(d, status, seen, built=lambda t: flowrecord.build(t, {"plan": {"valid": True}})))
        index.forget({p.parent.name for p in dirs})
        return flowsearch.search(cards, query, limit)

    def app_upkeep(self, name, s):
        """The card's app looked at as part of its upkeep (upkeep: after each status built and every flowowner.UPKEEP_S,
        with no window open and never as a side effect of a read): stopped when the card waits on someone else and
        nothing uses it, and its slot stopped once its worktree is gone (retire_app). `s` is the card's status, None
        for a card its cleanup took the worktree from.
        Only an app that may be running is looked at, so a machine's many resting cards cost nothing: one started
        through Flow (the person's start leaves the card's `.app-slot.json`, Flow's own work `.app-used.json`,
        lib/flowpreview.py), from that start until it is seen not running (`_app_seen`). The app's state is the last
        listing made since that start (one not there yet is listed in the background, for the next look), so this
        never waits on `flow stack ls`. An app started some other way (`flow stack up` in a terminal) is the person's own and is
        left alone."""
        import flowpreview
        d = self.work / name
        try:
            kind = self.task_state(d).get("kind") or "build"
        except Exception:  # noqa: BLE001 - a card that cannot be read has nothing stopped
            return
        if kind not in ("build", "review"):
            return
        item = {"name": name, "kind": kind, "phase": s.get("phase") if isinstance(s, dict) else None}
        try:
            started = max([p.stat().st_mtime for p in list(d.glob(".app-slot*.json")) + [d / flowpreview.USED]
                           if p.exists()] or [0])
            # A listing from before that start says nothing of it: the next look has a newer one (listed_since).
            if started and self._app_seen.get(name) != started and self.apps().preview.listed_since(d, started):
                item["slot"] = self.apps().state(d)
                if item["slot"].get("state") in ("stopped", "none", "no_setup", "busy"):
                    # Not running: nothing to look at until it is started again (a newer mark).
                    self._app_seen[name] = started
        except Exception:  # noqa: BLE001 - an app that cannot be read is not known to run: nothing is stopped
            pass
        self.retire_app(d, item)

    def retire_app(self, d, item):
        """Stops the app of a card that waits on someone else, whenever it runs there and nothing uses it (design.md
        section 16, "Starts on demand": an app runs while something uses it): a build card whose PR is open, a review
        whose comments are posted (WAITS_ON_OTHERS), every time and not once, so the app a later round or a retest
        started stops again when that work ends. app_idle says whether anything uses it; an app the person started
        themselves stays up. And any card's slot stops when the worktree it ran from is removed: while an app runs,
        each worktree's main checkout is remembered, to reach its slot once the worktree is gone. `item` is the card's
        kind, phase and slot (app_upkeep). The stop runs on its own thread; nothing here ever holds up the upkeep."""
        try:
            done = d / APP_DONE
            try:
                rec = json.loads(done.read_text())
            except (OSError, ValueError):
                rec = {}
            known = dict(rec.get("worktrees") or {})
            running = (item.get("slot") or {}).get("state") == "running"
            if running:
                state = self.task_state(d)
                for wt in [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or []
                                                     if isinstance(l, dict)]:
                    if isinstance(wt, str) and wt and wt not in known and Path(wt).is_dir():
                        known[wt] = str(self.main_checkout(wt))
            why = WAITS_ON_OTHERS.get((item.get("kind"), item.get("phase")))
            why = why if running and why and self.app_idle(d) else None
            gone = {wt: main for wt, main in known.items() if not Path(wt).is_dir()}
            with self._lock:
                go = bool(why or gone) and d.name not in self._retiring
                if go:
                    self._retiring.add(d.name)
            if not go:
                why, gone = None, {}
            for wt in gone:
                known.pop(wt)
            if known != (rec.get("worktrees") or {}) or "stopped" in rec:
                try:
                    done.write_text(json.dumps({"worktrees": known}) + "\n")
                except OSError:
                    pass
            if go:
                threading.Thread(target=self.stop_retired, args=(d, why, gone), daemon=True).start()
        except Exception as e:  # home.log says why its app was left running
            print("flow home: could not check whether %s is done with its app: %s" % (d.name, e), file=sys.stderr,
                  flush=True)

    def stop_retired(self, d, why, gone, to=None):
        """The stop itself, for a card held in `_retiring`: the card's group stop (every repository's slot) while
        its worktrees are there, and for a worktree that is gone, its slot through the stack of the main checkout it
        came from. Whether anything uses the app is looked at once more as the stop begins (app_idle), so work that
        started meanwhile keeps it. `to`: it gives way to the app of the change with that title (app_room), which
        its slot then says (flowpreview set_gave_way). Otherwise a queued card may take the room (queue_check).
        Returns whether the card's app was stopped."""
        stopped = False
        try:
            if why and self.app_idle(d, room=to is not None):
                end = {}
                for line in self.apps().act(d, "stop", {}):
                    end = line if line.get("event") == "exit" else end
                stopped = end.get("code") == 0 and end.get("result", "stopped") == "stopped"
                if stopped and to is not None:
                    self.apps().preview.set_gave_way(d, to)
                    self.forget_status(d.name)
                if stopped:
                    print("flow home: stopped the app of %s (%s)" % (d.name, why), file=sys.stderr, flush=True)
            preview = self.apps().preview
            for wt, main in gone.items():
                if not Path(main).is_dir():
                    continue
                code, out, _ = preview.run(["ls", "--json"], main)
                slots = json.loads(out).get("slots") or [] if code == 0 else []
                for s in slots:
                    if s.get("worktree") == wt and s.get("running"):
                        preview.run(["down", "--slot", str(s["number"])], main, timeout=300)
                        print("flow home: stopped slot %s of %s (its worktree %s was removed)" % (
                            s["number"], d.name, wt), file=sys.stderr, flush=True)
            preview.forget()
        except Exception as e:
            print("flow home: could not stop the app of %s: %s" % (d.name, e), file=sys.stderr, flush=True)
        finally:
            self._retiring.discard(d.name)
        # A freed slot is room for a queued card, as when the person stops an app; one freed for another card's app
        # is that card's.
        try:
            if to is None and self.card_queue().waiting():
                self.queue_check()
        except Exception as e:
            print("flow home: the queue check after stopping %s failed: %s" % (d.name, e), file=sys.stderr, flush=True)
        return stopped

    # ---------------------------------------------------------------------------------------- apps give way

    def app_idle(self, d, room=False):
        """Whether nothing uses the card's app now, so that Flow may stop it: the one check behind both stops
        (design.md section 16, "Starts on demand"). The card is at rest: no live entry on its registry holds its
        `app`, no command of the card runs or waits its turn (lib/flowres.py holding, running), and the service
        neither starts nor stops the app (flowpreview app_use). Nor is the card open in a Flow window (followed): an
        app is never stopped under the person looking at its card, so one a retest started stops once they leave the
        card, not as the retest ends. Beyond that, for a card that waits on someone else (retire_app): the app's
        last start was Flow's own work, so one the person started themselves since stays up. To make room for
        another app (`room`, app_room) whoever started it gives way.
        A card that runs from the same worktree has the same app (app_sharers), so all of this holds for it too.
        Whatever cannot be read counts as in use."""
        import flowpreview
        try:
            folders = [d]
            for folder in folders:
                if flowres.holding(folder, "app", others=False) or flowres.running(folder, others=False):
                    return False
                if folder == d:
                    # Only once the card itself is at rest: the look at the other cards reads each one's state.
                    folders += self.app_sharers(d)
            uses = [flowpreview.app_use(f) for f in folders]
            if any(u["acting"] for u in uses):
                return False
            if any(self.followed(f.name) for f in folders):
                return False
            return room or max(u["person"] for u in uses) <= max(u["flow_started"] for u in uses)
        except Exception:  # noqa: BLE001 - an app is never stopped on a guess
            return False

    def app_sharers(self, d):
        """The other cards that list one of this card's worktrees, a build card and the review of its own branch for
        one: the app in that worktree's slot is theirs too."""
        mine = set(card_worktrees(self.task_state(d)))
        found = []
        for f in self.cards():
            if f.parent == d:
                continue
            try:
                other = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            if mine.intersection(card_worktrees(other)):
                found.append(f.parent)
        return found

    def followed(self, name):
        """Whether a Flow window has the card open now: it follows it on GET /api/feed (lib/flowowner.py subscribe)."""
        c = self.owner.cards.get(name)
        return bool(c is not None and c.subscribers)

    def followed_now(self, names):
        """Notes that a window follows these cards now, or just stopped (feed): when each was last open."""
        at = time.time()
        with self._lock:
            for n in names:
                self._followed[n] = at

    def app_last_used(self, d):
        """When the card's app was last used, in seconds: the later of when anyone last started it, when Flow's work
        last used it, and when a window last followed its card. 0 when none of them is known: unused longest."""
        import flowpreview
        use = flowpreview.app_use(d)
        return max(use["person"], use["flow_started"], use["flow"], self._followed.get(d.name) or 0)

    def slot_memory(self, stack):
        """lib/flowcapacity.py slot_room for the app of `stack` about to start: {need, free, estimates}, or None when
        it cannot be told. A stand-in for `flow stack` (FLOW_STACK_BIN, the tests') runs no containers, so the
        machine's memory says nothing of its apps."""
        if self.command_env().get("FLOW_STACK_BIN"):
            return None
        import flowcapacity
        settings = self.settings() or {}
        return flowcapacity.slot_room(self.config_dir, self.stack_state(), Path(os.path.expanduser(
            settings.get("stack_cache_dir", "~/.cache/flow/stack"))), settings.get("stack_port_offset", 0), stack)

    def app_room(self, name, worktree=None):
        """Makes room for the app of card `name`, about to start in `worktree` (the card's own when not given): POST
        /api/apps/room {card} from a command of the card (bin/flow ensure_slot), and the service's own start for the
        person (flowpreview start_change_app). An app that nothing uses gives way (app_idle with `room`), the one
        unused longest first (app_last_used), in two cases, and only these:
        - every slot of the card's stack runs: one idle app of that stack is stopped;
        - the machine has less memory free than one app of that stack needs (slot_memory): idle apps of any stack
          are stopped, one at a time, until there is enough or none is left. Each one stopped counts as its stack's
          per-slot estimate given back: a container VM does not hand memory back at once.
        A stop is `flow stack down`: the slot and its data stay with its card, which says it gave way and to whom.
        Answers {stopped: [{card, title}], full}: `full`, every slot of the stack still runs, each in use (the caller
        waits for one; nothing waits on memory). Never raises for what it could not do, and never takes longer than
        ROOM_DEADLINE_S: the app then starts with the room there is."""
        import flowbefore
        result = {"stopped": [], "full": False}
        d = self.task_dir(name)
        deadline = time.time() + ROOM_DEADLINE_S
        if not self._room_lock.acquire(timeout=ROOM_DEADLINE_S):
            return result
        try:
            preview = self.apps().preview
            wt = str(worktree or preview.worktree(d)[0])
            listing = preview.list_now(wt, keep=False)
            slots = [s for s in listing.get("slots") or [] if isinstance(s, dict)]
            mine = flowbefore.card_slots(slots, wt, d)
            if not slots or (mine["own"] or {}).get("running"):
                return result
            titles = {c["task"]: c["title"] for c in preview.cards_listed()}
            title = titles.get(name, name)
            others = {w: c["task"] for w, c in preview.tasks_by_worktree().items() if c["task"] != name}
            # An old app of the card itself (its Before pass's) is not another card's: the start takes that slot back.
            result["full"] = all(s.get("running") for s in slots) and not mine["old"]
            room = self.slot_memory(listing.get("stack"))
            free = room["free"] if room else None

            late = []

            def stop_for_room(task):
                """Whether the card's app was stopped; once a stop is still going at the deadline, no other begins."""
                if late or time.time() >= deadline:
                    return False
                stopped = self.give_way(self.work / task, title, deadline)
                if stopped is None:
                    late.append(task)
                if stopped:
                    result["stopped"].append({"card": task, "title": titles.get(task, task)})
                return bool(stopped)

            def longest_unused(tasks):
                idle = [t for t in dict.fromkeys(tasks) if self.app_idle(self.work / t, room=True)]
                return sorted(idle, key=lambda t: (self.app_last_used(self.work / t), t))

            if result["full"]:
                here = [others[s.get("worktree")] for s in slots if s.get("worktree") in others]
                for task in longest_unused(here):
                    if stop_for_room(task):
                        result["full"] = False
                        if free is not None:
                            free += room["estimates"].get(listing.get("stack"), room["need"])
                    if not result["full"] or late:
                        break
            if free is not None and free < room["need"]:
                running = self.running_apps(others, listing, min(deadline, time.time() + ROOM_LIST_S))
                gone = {x["card"] for x in result["stopped"]}
                for task in longest_unused(t for t in running if t not in gone):
                    if free >= room["need"] or late:
                        break
                    if stop_for_room(task):
                        free += max(room["estimates"].get(st, room["need"]) for st in running[task])
        except Exception as e:  # noqa: BLE001 - the app starts all the same, with the room there is
            print("flow home: could not make room for the app of %s: %s" % (name, e), file=sys.stderr, flush=True)
        finally:
            self._room_lock.release()
        return result

    def running_apps(self, cards, listing, deadline):
        """{card: [stack, ...]} for the cards (`cards`: worktree -> card) with an app running now: the holders of
        `listing`'s running slots (the stack just listed), and for every other worktree its own listing, the last
        one kept or `flow stack ls` now, until `deadline`."""
        preview = self.apps().preview
        found, seen = {}, set()
        for s in listing.get("slots") or []:
            if isinstance(s, dict) and s.get("worktree") in cards:
                seen.add(s["worktree"])
                if s.get("running"):
                    found.setdefault(cards[s["worktree"]], []).append(listing.get("stack"))
        for wt, task in cards.items():
            if wt in seen or not Path(wt).is_dir():
                continue
            with preview._lock:
                kept = str(wt) in preview._lists
            if not kept and time.time() >= deadline:
                continue
            other = preview.listing(wt)
            if any(s.get("worktree") == wt and s.get("running") for s in other.get("slots") or []
                   if isinstance(s, dict)):
                found.setdefault(task, []).append(other.get("stack"))
        return found

    def give_way(self, d, to, deadline):
        """Stops the idle app of card `d` for the app of the change titled `to` (stop_retired, on its own thread),
        waiting for it until `deadline`, ROOM_STOP_S at most. Whether it stopped; None when the stop is still going
        by then (it ends by itself)."""
        with self._lock:
            if d.name in self._retiring:
                return False
            self._retiring.add(d.name)
        done = []
        thread = threading.Thread(target=lambda: done.append(self.stop_retired(d, "it gave way to %s" % to, {}, to=to)),
                                  daemon=True)
        thread.start()
        thread.join(max(0.0, min(ROOM_STOP_S, deadline - time.time())))
        return done[0] if done else None

    def app_room_route(self, body):
        """POST /api/apps/room {card}: app_room for a command of that card whose app is about to start."""
        name = (body if isinstance(body, dict) else {}).get("card")
        if not isinstance(name, str):
            raise ApiError(400, "card is the card's name")
        return self.app_room(self.card_name(name))

    def feed(self, query):
        """GET /api/feed?cards=<name>,<name>&board=1: what changes on those cards, pushed as it happens, as one
        long-lived NDJSON stream (design.md section 46; app/src/shared/feed.ts): `hello` with each card's rev and the
        API level, then `card` lines (what runs, the intents, progress, what needs the person), `stale` lines (read
        that again: the status, the walkthrough, the comments), `board` lines (a card's tile changed, or the cards
        did), and a `beat` every FEED_BEAT_S. It ends when the app goes."""
        import flowops
        names = [n for n in ",".join(query.get("cards") or []).split(",") if n]
        board = (query.get("board") or ["0"])[0] in ("1", "true")
        cards = []
        for n in dict.fromkeys(names):
            try:
                self.task_dir(n)
                cards.append(n)
            except ApiError:
                continue  # a card deleted meanwhile: nothing to push for it
        q = self.owner.subscribe(cards, board=board)
        self.followed_now(cards)

        def lines():
            try:
                yield {"type": "hello", "revs": {n: self.owner.card(n).rev for n in cards}, "api": flowops.API_LEVEL,
                       **({"board": self.owner.board_rev} if board else {})}
                beat = time.time() + FEED_BEAT_S
                while True:
                    try:
                        line = q.get(timeout=max(0.0, beat - time.time()))
                    except queue.Empty:
                        line = {"type": "beat"}
                    if line.get("type") == "beat":
                        beat = time.time() + FEED_BEAT_S
                    yield line
            finally:
                self.owner.unsubscribe(cards, q, board=board)
                self.followed_now(cards)
        return lines()

    def report(self, body):
        """POST /api/report {card, lines}: a `flow` command says something changed on its card now (lib/flowclient.py);
        the card's owner looks at once, so the app hears of it within one report instead of one watch tick."""
        body = body if isinstance(body, dict) else {}
        name = body.get("card")
        if not isinstance(name, str):
            raise ApiError(400, "card is the card's name")
        self.task_dir(name)
        self.owner.report(name, body.get("lines") if isinstance(body.get("lines"), list) else [])
        return {"ok": True}

    def prewarm(self):
        """Builds every card's status in the background as the service starts, one card at a time, so the first look
        at each (the board, a card opened) answers from what is built instead of waiting for a build. The cards'
        owner starts watching now too: what Flow starts by itself is checked from these builds, with no read."""
        self.owner.start()

        def run():
            dirs = sorted(self.cards(), key=lambda f: -f.stat().st_mtime)
            for f in dirs:
                try:
                    if (json.loads(f.read_text()).get("kind") or "build") in ("build", "review"):
                        # Built now (max_age=0), one card after another: a card the app opens meanwhile answers
                        # with its saved status (kept_status) and joins this build.
                        self.status(f.parent.name, max_age=0)
                except Exception as e:  # noqa: BLE001 - a card that cannot be read now is read when it is asked for
                    print("flow home: %s's status was not built ahead: %s" % (f.parent.name, e), file=sys.stderr,
                          flush=True)
        threading.Thread(target=run, daemon=True, name="flow-prewarm").start()

    def events(self, name, after=0, wait=0):
        """Events with a seq above `after`, waiting up to `wait` seconds for the first one."""
        d = self.task_dir(name)
        path = d / "events.jsonl"
        deadline = time.time() + min(max(wait, 0), EVENT_WAIT_MAX)
        while True:
            found = []
            if path.exists():
                with open(str(path)) as f:
                    for line in f:
                        try:
                            ev = json.loads(line)
                        except ValueError:
                            continue
                        if isinstance(ev, dict) and isinstance(ev.get("seq"), int) and ev["seq"] > after:
                            found.append(ev)
            if found or time.time() >= deadline:
                return {"events": found, "last": found[-1]["seq"] if found else after}
            time.sleep(0.3)

    # ---------------------------------------------------------------------------------------- actions

    def lock_holders(self, d):
        """The live holders of the old named locks in folder `d` ({lock, pid, command}), from the card's registry."""
        return flowres.lock_holders(d)

    def holders_with(self, d, s):
        """What ran on the card when its status `s` was built (its `running`, read before its files) and what runs
        now, together: what Flow decides by itself from a status (the walkthrough written again, a PR checked again)
        is judged by both, so a status built before a command ended never reads as that command having left its work
        undone (a walkthrough that "failed" for the one read after it was written)."""
        now = self.lock_holders(d)
        seen = {(h.get("lock"), h.get("pid")) for h in now}
        then = [dict(h, lock=flowres.lock_file_name(h["lock"])) for h in (s.get("running") or [])
                if isinstance(h, dict) and isinstance(h.get("lock"), str)]
        return now + [h for h in then if (h["lock"], h.get("pid")) not in seen]

    def start(self, name, action, extra=(), env=None):
        """Starts `flow <action>` detached in the card's worktree; its progress arrives as events. `name` is a card's
        (card_name): a follow-up round is never started on by its own folder's name, so its test run's lock, log and
        events are where the card's Stop and status look. `env` adds to the command's environment."""
        if action not in ACTIONS:
            raise ApiError(404, "unknown action %s" % action)
        d = self.task_dir(name)
        wt = self.worktree(d)
        if action == "run-code" and (self.task_state(d).get("kind") or "build") != "review":
            raise ApiError(400, "Run their code is for a review of someone else's PR")
        # Never refused because something else runs on the card: the command takes only the resources it uses, waiting
        # its turn for those (said once, on the card's registry), and Open the PR now beside finishing says that
        # finishing opens the pull request itself (bin/flow cmd_pr_now). The owner saves an intent instead while its
        # resources are taken (lib/flowowner.py).
        log = self.app_log(d, action)
        proc = self.start_command(action, ACTIONS[action] + list(extra), wt, "work", name, log=log, env=env)
        with self._lock:
            now = time.time()
            for pid, (p, at) in list(self._procs.items()):
                if p.poll() is not None and now - at > 600:
                    self._procs.pop(pid, None)
            self._procs[proc.pid] = (proc, now)
        return {"started": action, "pid": proc.pid, "log": str(log)}

    def action_args(self, action, body):
        """What the app may add to `flow <action>`: the flags in `args` the action takes (any other is dropped), the
        scenarios of a Prove it (`only`, for test), and the one merge to check (`merge`, for merge-check)."""
        extra = [a for a in body.get("args") or [] if a in ACTION_ONLY_ARGS.get(action, ACTION_ARGS)]
        only = body.get("only")
        if action == "test" and only is not None:
            # "Prove it": rerun just these scenarios (flow test --only).
            if not isinstance(only, list) or not only or not all(isinstance(i, str) and SCENARIO_ID.match(i) for i in only):
                raise ApiError(400, "only is a list of scenario ids, such as [\"T3\", \"X1\"]")
            extra += ["--only", ",".join(only)]
        show = body.get("show")
        if action == "test" and show is not None:
            # "Show it working": these behaviours in the running app, each with a test Flow writes when it has none.
            if not isinstance(show, list) or not show or len(show) > 100 or not all(
                    isinstance(i, str) and re.match(r"^[A-Za-z][A-Za-z0-9._:@-]{0,80}$", i) for i in show):
                raise ApiError(400, "show is a list of behavior ids, such as [\"R6\", \"J1\"]")
            extra += ["--show", ",".join(show)]
        merge = body.get("merge")
        if action == "merge-check" and merge is not None:
            if not isinstance(merge, str) or not MERGE_SHA.match(merge):
                raise ApiError(400, "merge is the hash of one merge commit, 7 to 40 hex digits")
            extra.append(merge)
        decision = body.get("decision")
        if action in ("change-new-card", "change-here") and decision is not None:
            # Only this change of direction (Start a new card once the new card exists), never every one held.
            if not isinstance(decision, str) or not DECISION_ID.match(decision):
                raise ApiError(400, "decision is one decision's id, such as \"rec:3\"")
            extra += ["--decision", decision]
        return extra

    def stop(self, name, wait=5.0):
        """Interrupts the flow command holding the task, as Ctrl+C would: it stops its agents and can be resumed. It
        answers once the command has gone, so `result` says what happened: "stopped", or "not running" when nothing
        held the task. A command that ignores SIGINT (one started under nohup does) gets SIGTERM, to its process group
        when it leads one; one that outlives both is an error, never "stopped"."""
        d = self.task_dir(name)
        # Stop is for everything Flow is doing on the card: what waits to be shown working or tested again does not
        # start after it.
        self.owner.cancel_saved(name)
        holders = self.stoppable(d)
        if not holders:
            return {"stopped": [], "result": "not running"}
        interrupt(holders, wait, chose=d)
        return {"stopped": [h["command"] for h in holders], "result": "stopped"}

    def stoppable(self, d):
        """What the card's Stop stops: every process holding something for the card (its registry, lib/flowres.py),
        one entry per process, but never a reservation of this service's, the cleanup itself, or a session in a terminal
        that needs its own confirm."""
        out = []
        for h in flowres.holders(d, waiting=False):
            if h.get("reserve") or h.get("ending") or (h.get("stop") or {}).get("confirm") or not h.get("pid") \
                    or h["pid"] in [x["pid"] for x in out]:
                continue
            name = flowres.name_of(h)
            out.append({"pid": int(h["pid"]), "command": h.get("command") or flowres.what_command(h),
                        "lock": flowres.lock_file_name(name) if name else None, "entry": h.get("id")})
        return out

    # ---------------------------------------------------------------------------------------- conversations

    def message_file(self, text, allow_empty=False):
        """The user's message in a file, so no length or quoting limit applies to the command line. A turn that sends
        attachments may leave the text empty."""
        if allow_empty and text in (None, ""):
            text = ""
        elif not isinstance(text, str) or not text.strip():
            raise ApiError(400, "the body needs a non-empty message")
        fd, path = tempfile.mkstemp(prefix="flow-message-", suffix=".txt")
        with os.fdopen(fd, "w") as f:
            f.write(text)
        return path

    def stream(self, args, cwd, task, log, cleanup=()):
        """Runs a flow command and yields its NDJSON lines as they come, then an `exit` line. If the app goes away
        mid-turn the command still finishes (its transcript keeps the conversation)."""
        log.parent.mkdir(parents=True, exist_ok=True)
        err = open(str(log), "w")
        proc = subprocess.Popen(self.flow_cmd + list(args), cwd=str(cwd), env=self.command_env(task),
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err,
                                universal_newlines=True, start_new_session=True)
        return self.stream_of(proc, log, cleanup, err)

    def stream_of(self, proc, log, cleanup=(), err=None, after=None):
        """The NDJSON lines of a flow command already running (`proc`, its stderr in `log`), then its `exit` line;
        `after()` once it ended (the next turn prepared)."""

        def finish():
            for _ in iter(proc.stdout.readline, ""):
                pass
            proc.wait()
            if err is not None:
                err.close()
            for path in cleanup:
                try:
                    os.unlink(path)
                except OSError:
                    pass
            if after:
                try:
                    after()
                except Exception as e:  # noqa: BLE001 - preparing the next turn is only ever a head start
                    print("flow home: the next turn was not prepared: %s" % e, file=sys.stderr, flush=True)

        def lines():
            done = False
            try:
                for raw in iter(proc.stdout.readline, ""):
                    try:
                        obj = json.loads(raw)
                    except ValueError:
                        if not raw.strip():
                            continue
                        obj = {"type": "flow", "event": "output", "text": raw.rstrip("\n")}
                    yield obj
                code = proc.wait()
                if err is not None:
                    err.flush()
                tail = ""
                if code:
                    try:
                        tail = "\n".join(l for l in log.read_text().splitlines() if l.strip())[-1500:]
                    except OSError:
                        pass
                done = True
                finish()
                with self._lock:
                    stopped = proc.pid in self._stopping
                    self._stopping.discard(proc.pid)
                # Why it stopped as a reason code when the command refused with one (`flow-reason:`), which the app
                # words itself; flow's own words stay in the log, which the app opens under Details.
                found = flow_reason(type("Out", (), {"stderr": tail})()) if code and not stopped else None
                yield {"type": "flow", "event": "exit", "code": code, "error": None if stopped else tail or None,
                       "reason": flowreasons.public(found["code"], found.get("fields")) if found else None,
                       "log": str(log), "stopped": stopped}
            finally:
                if not done:
                    threading.Thread(target=finish, daemon=True).start()
        return lines()

    def session_turn(self, name, kind, body):
        if kind not in SESSIONS:
            raise ApiError(404, "no %s conversation" % kind)
        d = self.task_dir(name)
        wt = self.worktree(d)
        # A message sent while Flow still answers the last one waits for that reply, said once in the stream
        # (bin/flow: one turn of a conversation at a time). Never refused.
        attached = self.turn_attachments(d, body)
        # The card's main chat drives the browser too (chat_browser_up); planning has none.
        pane = self.chat_browser_up(d, body, ((self.task_state(d).get("stages") or {}).get("discuss") or {})
                                    .get("session_id")) if kind == "discuss" else []
        msg = self.message_file((body or {}).get("message"), allow_empty=bool(attached))
        rest = ["--message-file", msg] + (["--new"] if (body or {}).get("new") else []) + attached + pane
        return self.turn_stream(name, [kind, "--turn"], rest, wt, self.app_log(d, "%s-turn" % kind), [msg])

    # ---------------------------------------------------------------------------------------- live sessions

    def live_settings(self):
        import flowsessions
        return flowsessions.settings(self.settings() or {})

    def sessions(self):
        """This service's live agent sessions (lib/flowsessions.py Manager), started on first use while
        `live_sessions` is on; None when it is off, or when its socket could not be made (turns then start their
        agent as before)."""
        if not self.live_settings()["enabled"]:
            return None
        with self._live_lock:
            if self._sessions is None and not self._sessions_failed:
                import flowsessions
                cache = os.environ.get("FLOW_CACHE_DIR") or (self.settings() or {}).get("cache_dir") or "~/.cache/flow"
                m = flowsessions.Manager(lambda: self.settings() or {},
                                         logs=Path(os.path.expanduser(cache)) / "live-sessions")
                try:
                    m.serve(flowsessions.socket_path())
                except OSError as e:
                    self._sessions_failed = True
                    print("flow home: live sessions are off: %s" % e, file=sys.stderr, flush=True)
                    return None
                self._prepared = flowsessions.Prepared(lambda: self.live_settings()["max_prepared"])
                self._sessions = m
                threading.Thread(target=self.live_loop, daemon=True, name="flow-live").start()
            return self._sessions

    def live_loop(self):
        """Once a second while live sessions run: idle agents and prepared turns past `idle_minutes` end, as do those of
        a card whose work was ended, and an idle agent whose conversation a terminal took is closed (the terminal's
        session then writes it alone)."""
        import flowdone
        m, p = self._sessions, self._prepared
        while m is not None and m.server is not None:
            time.sleep(1.0)
            try:
                # Nobody writes to a card whose work was ended: what waits for a message there goes with its worktree.
                over = lambda d: bool(flowres.ending(d) or flowdone.load(d))  # noqa: E731
                for session, lp in list(m.procs.items()):
                    if lp.card and not lp.busy and over(Path(lp.card)):
                        m.end(session, "done")
                for key in list(p.waiting):
                    if key[0] and over(self.work / key[0]):
                        p.drop(key)
                m.tick(holders=lambda card, conv: flowres.holding(Path(card), conv))
                p.tick(self.live_settings()["idle_minutes"] * 60)
            except Exception as e:  # noqa: BLE001 - one bad look never stops the loop
                print("flow home: live sessions: %s" % e, file=sys.stderr, flush=True)

    def live_close(self):
        """Ends every live agent (its session stays on disk, the next message resumes it) and prepared turn."""
        with self._live_lock:
            m, p = self._sessions, self._prepared
            self._sessions = self._prepared = None
        if p is not None:
            p.close()
        if m is not None:
            m.close()

    def turn_stream(self, name, base, rest, cwd, log, cleanup=(), d=None):
        """One turn of a conversation as a stream: a card's (`name`), or a repository chat's (`name` None, `d` its
        folder). `base` names the conversation ([kind, (its key), "--turn"]), `rest` is this message's arguments
        (--message-file, --new, attachments). With live sessions, the turn command prepared for the conversation takes
        the message, so Send pays no start and no reads (bin/flow prepared_turn), and the next one is prepared once
        this turn ends; without one, the command starts as before."""
        if self.sessions() is None:
            return self.stream(list(base) + list(rest), cwd, name, log, cleanup)
        import flowsessions
        key = (name, tuple(base))
        again = lambda: self.prepare(name, base, cwd, d)  # noqa: E731
        got = self._prepared.take(key)
        if got:
            proc, plog, penv = got
            diff = flowsessions.env_diff(penv, self.command_env(name))
            if set(diff) <= set(flowsessions.MESSAGE_ENV):
                try:
                    proc.stdin.write(json.dumps({"args": list(rest), "env": diff}) + "\n")
                    proc.stdin.close()
                    return self.stream_of(proc, plog, cleanup, after=again)
                except (OSError, ValueError):
                    pass
            flowsessions.end_waiting(proc)
        log.parent.mkdir(parents=True, exist_ok=True)
        err = open(str(log), "w")
        proc = subprocess.Popen(self.flow_cmd + list(base) + list(rest), cwd=str(cwd), env=self.command_env(name),
                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err,
                                universal_newlines=True, start_new_session=True)
        return self.stream_of(proc, log, cleanup, err, after=again)

    def prepare(self, name, base, cwd, d=None):
        """Starts the turn command for conversation `base` of card `name` (or of the repository chat in folder `d`)
        ahead of its next message (turn_stream), unless one waits already. Returns whether it started one."""
        if self.sessions() is None:
            return False
        d = d or self.task_dir(name)
        env = {k: v for k, v in self.command_env(name).items() if k not in ("FLOW_INTENT", "FLOW_BY", "FLOW_INTENT_AT")}
        return self._prepared.start((name, tuple(base)), self.flow_cmd + list(base), cwd, env,
                                    self.app_log(d, "%s-prepared" % base[0]))

    def warm(self, name, base, cwd=None, d=None):
        """POST .../warm (the person is about to write: the composer took focus, a thread opened): the conversation's
        turn command prepared and its agent started, with no message and so no tokens. {warmed: bool}. A repository
        chat's names no card: its folder `d` and the folder its commands run in, `cwd`."""
        if self.sessions() is None or not self.live_settings()["warm_on_focus"]:
            return {"warmed": False}
        if name is None:
            return {"warmed": self.prepare(None, base, cwd, d)}
        d = self.task_dir(name)
        return {"warmed": self.prepare(name, base, self.worktree(d))}

    def stop_turn(self, d, lock, command):
        """Interrupts the turn holding `lock` (as Ctrl+C would): Claude stops, the session stays resumable, and the
        turn's stream ends with exit {stopped: true}."""
        locks = (lock,) if isinstance(lock, str) else tuple(lock)
        holders = [h for h in self.lock_holders(d) if h["lock"] in locks and h["command"] == command]
        for h in holders:
            with self._lock:
                self._stopping.add(h["pid"])
            flowres.stop_pid(h["pid"])
        return {"stopped": bool(holders)}

    def session_stop(self, name, kind):
        if kind not in SESSIONS:
            raise ApiError(404, "no %s conversation" % kind)
        return self.stop_turn(self.task_dir(name), session_locks(kind), kind)

    def thread_stop(self, name, key):
        d = self.task_dir(name)
        return self.stop_turn(d, ".lock-thread-" + self.thread_path(d, key).stem, "thread")

    def turn_attachments(self, d, body):
        """--attach arguments for the attachment ids a turn's body names."""
        import flowattach
        ids = (body or {}).get("attachments") or []
        if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
            raise ApiError(400, "attachments is a list of attachment ids")
        args = []
        for i in ids:
            try:
                args += ["--attach", flowattach.find(d, i)["path"]]
            except flowattach.AttachError as e:
                raise ApiError(404, str(e), e.reason)
        return args

    def attach(self, name, body):
        """Keeps one uploaded file in the task's attachments folder: {id, name, kind, size, path}, `path` where it was
        kept on this machine (absolute). Without a task (New card), it waits in the service's uploads folder until
        POST /api/cards names it. `any_kind` (X-Flow-Any-Kind: 1, a file pasted into a card's terminal) keeps a file
        of any kind (lib/flowattach.py)."""
        return self.attach_to(self.task_dir(name) if name else self.work / UPLOADS, body)

    def attach_to(self, d, body):
        import flowattach
        raw, filename = (body or {}).get("raw"), (body or {}).get("filename")
        if not isinstance(raw, bytes) or not filename:
            raise ApiError(400, "send the file's bytes as the body, with its name in X-Filename")
        try:
            return flowattach.uploaded(flowattach.store(d, filename, raw, bool((body or {}).get("any_kind"))))
        except flowattach.AttachError as e:
            raise ApiError(413 if e.reason == "too_large" else 415 if e.reason == "unknown_type" else 400, str(e),
                           e.reason)

    def fix(self, name, body):
        """"Fix it" in one action, as the terminal does it in three: record a finding's fix (when the body names a
        `key`), let the discussion make every fix decided, run the check of its edits (`discuss --done`), then resume
        the run (`flow next --resume`: an unfinished build goes on; it never starts a test pass on a change already
        tested, nor finishes the change). One stream: each command's lines in turn, a `step` line as each starts, a `step_end`
        line as each but the last ends well, and one `exit` line (with its `step`) when the last ends or one fails
        or is stopped. The steps go on if the app goes away. The app starts it with no key once every finding that
        needs the person is decided and one is a fix (`fixes_due`), or on Make the fixes now; decisions made while it
        runs are saved and applied as each step ends, and fixes among them get one more turn and check before
        `flow next`."""
        body = body or {}
        d = self.task_dir(name)
        wt = self.worktree(d)
        if self.task_state(d).get("kind", "build") != "build":
            raise ApiError(400, "Fix it is for your own branch's task")
        # The decision is written now; making the fix waits for the code while something else writes it or a test
        # pass reads it, said once (`flow discuss --turn --edit`). Never refused.
        message = body.get("message") or FIX_MESSAGE
        if not isinstance(message, str):
            raise ApiError(400, "message is text")
        point = self.decide(name, {"key": body["key"], "decision": "fix", "note": body.get("note") or ""}) \
            if body.get("key") else None
        msg = self.message_file(message)
        steps = [("discuss", ["discuss", "--turn", "--edit", "--message-file", msg], [msg]),
                 ("check", ["discuss", "--done"], []), ("next", ["next", "--resume"], [])]
        if body.get("no_next"):
            # Reviewers said: the fixes are made and checked, and the person pushes them with their replies.
            steps = steps[:2]

        def work(put):
            if point:
                put({"type": "flow", "event": "decided", "point": point})
            # The same progress as every long command (lib/flowprogress.py): lines in this stream, and the task's
            # progress.json for the card. It covers making and checking the fixes; `flow next` keeps its own. While a
            # step waits its turn, its line says so and the progress shows no clock (fix_turn).
            # Beside a command that keeps the card's own (a pull request waiting for this very fix), the one beside it.
            keeps = next((d / n for n in (flowprogress.FILE, flowprogress.DRAFTING_FILE) if flowprogress.free(d, name=n)),
                         None)
            p = flowprogress.Progress("fix", flowprogress.STEPS["fix"], repo=self.task_state(d).get("repo"),
                                      emit=lambda ev: put(dict(ev, type="flow", event="progress")), path=keeps, held=True)
            again, i = False, 0
            while i < len(steps):
                step, args, cleanup = steps[i]
                if step == "next":
                    p.end("done")
                elif i:
                    p.step(i + 1)
                put({"type": "flow", "event": "step", "step": step})
                end = checked = None
                for line in self.stream(args, wt, name, self.app_log(d, "fix-%s" % step), cleanup):
                    if line.get("type") == "flow" and line.get("event") == "exit":
                        end = line
                    else:
                        if line.get("type") == "flow" and line.get("event") == "done":
                            checked = line
                        fix_turn(p, line)
                        put(line)
                end = dict(end or {"type": "flow", "event": "exit", "code": 1, "error": "no exit"}, step=step)
                if end["code"] or end.get("stopped") or i == len(steps) - 1:
                    p.end("stopped" if end.get("stopped") else "failed" if end["code"] else "done")
                    put(end)
                    return
                put({"type": "flow", "event": "step_end", "step": step, "code": 0})
                if step == "check" and not again and (checked or {}).get("fixes_due"):
                    # Decisions the person made while this ran were written at once: the fixes among them are made
                    # and checked in one more pass, once.
                    again = True
                    more = self.message_file(message)
                    steps[i + 1:i + 1] = [("discuss", ["discuss", "--turn", "--edit", "--message-file", more], [more]),
                                          ("check", ["discuss", "--done"], [])]
                i += 1

        return self.background(work, [msg])

    def background(self, work, cleanup=()):
        """Runs work(put) in a thread and yields each line it puts, so the work goes on if the app goes away. An
        exception ends the stream with an `exit` line the app can show; `cleanup` files are removed at the end. The
        commands it starts carry out the intent this was called for (intent_env, which is the calling thread's): without
        it they would wait behind that intent's own reservation, for ever."""
        out = queue.Queue()
        intent = getattr(self._local, "intent", None)

        def run():
            self._local.intent = intent
            try:
                work(out.put)
            except Exception as e:
                out.put({"type": "flow", "event": "exit", "code": 1, "error": "%s: %s" % (type(e).__name__, e),
                         "stopped": False})
            finally:
                for path in cleanup:
                    if os.path.exists(path):
                        os.unlink(path)
                out.put(None)

        threading.Thread(target=run, daemon=True).start()

        def lines():
            while True:
                item = out.get()
                if item is None:
                    return
                yield item
        return lines()

    def session_done(self, name, kind):
        if kind not in SESSIONS:
            raise ApiError(404, "no %s conversation" % kind)
        d = self.task_dir(name)
        wt = self.worktree(d)
        # Waits for a turn or a check still running, said once in the stream; never refused.
        lines = self.stream([kind, "--done"], wt, name, self.app_log(d, "%s-done" % kind))
        return self.then_resume(name, d, lines) if kind == "discuss" else lines

    def then_resume(self, name, d, lines):
        """Done discussing on the person's own change: once the check of the edits made in the chat ends well, the run
        picks up again as it does after the fixes Fix it makes (`flow next --resume`: the reviews the edits left stale
        and the retest scoped to them), so a change made in a chat is checked just as one made from a decision.
        Started detached, so Done answers when the check ends; the exit line says `resumed`."""
        for line in lines:
            if line.get("type") == "flow" and line.get("event") == "exit" and not line.get("code") \
                    and not line.get("stopped") and (self.task_state(d).get("kind") or "build") == "build":
                try:
                    self.start(name, "next", ["--resume"])
                    line = dict(line, resumed=True)
                except (ApiError, OSError) as e:
                    print("flow home: the run did not pick up again after the check: %s" % e, file=sys.stderr,
                          flush=True)
            yield line

    def app_log(self, d, what):
        return d / "logs" / ("app-%s-%s.log" % (what, time.strftime("%Y%m%d-%H%M%S")))

    def transcript(self, d, kind, session_id):
        path = d / "conversations" / ("%s-%s.jsonl" % (kind, session_id))
        lines = []
        if path.exists():
            with open(str(path)) as f:
                for raw in f:
                    try:
                        lines.append(json.loads(raw))
                    except ValueError:
                        continue
        return lines

    def session(self, name, kind):
        """A conversation so far: its session and every line kept in its transcript."""
        if kind not in SESSIONS:
            raise ApiError(404, "no %s conversation" % kind)
        d = self.task_dir(name)
        sid = ((self.task_state(d).get("stages") or {}).get(kind) or {}).get("session_id")
        return {"kind": kind, "session": sid, "lines": self.transcript(d, kind, sid) if sid else []}

    def thread_path(self, d, key):
        return d / "threads" / ("%s.json" % re.sub(r"[^A-Za-z0-9._-]", "_", key))

    def thread(self, name, key):
        d = self.task_dir(name)
        path = self.thread_path(d, key)
        info = json.loads(path.read_text()) if path.exists() else None
        return {"key": key, "thread": info,
                "lines": self.transcript(d, "thread", info["session_id"]) if info and info.get("session_id") else []}

    def thread_turn(self, name, key, body):
        d = self.task_dir(name)
        wt = self.worktree(d)
        # A message sent while Flow still answers in the thread waits for that reply, said once in the stream.
        attached = self.turn_attachments(d, body)
        msg = self.message_file((body or {}).get("message"), allow_empty=bool(attached))
        rest = ["--message-file", msg] + (["--new"] if (body or {}).get("new") else []) + attached
        return self.turn_stream(name, ["thread", key, "--turn"], rest, wt, self.app_log(d, "thread-turn"), [msg])

    def add_to_pr(self, name, body):
        """POST /api/tasks/<task>/pr-additions {where: comment|description, body}: keeps what the person added in the
        chat for the pull request (`flow pr --add`). Nothing is posted: `flow pr` posts it when it opens the PR or
        pushes to it. Answers the addition {id, where, body, at}."""
        where, text = (body or {}).get("where"), (body or {}).get("body")
        if where not in ("comment", "description") or not isinstance(text, str) or not text.strip():
            raise ApiError(400, "an addition is {where: comment|description, body: text}")
        d = self.task_dir(name)
        fd, path = tempfile.mkstemp(prefix="pr-addition-", suffix=".md")
        with os.fdopen(fd, "w") as f:
            f.write(text)
        try:
            r = self.flow(["pr", "--add-file", path, "--as", where, "--json"], self.worktree(d), name)
        finally:
            os.unlink(path)
        if r.returncode != 0:
            raise ApiError(409, flow_error(r) or "flow pr --add failed")
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow pr --add printed no JSON: %s" % r.stdout[-300:])

    def drop_pr_addition(self, name, item_id):
        """DELETE /api/tasks/<task>/pr-additions/<id>: drops an addition still waiting (`flow pr --drop`)."""
        if not re.match(r"^N\d{1,6}$", item_id or ""):
            raise ApiError(404, "no such addition")
        d = self.task_dir(name)
        r = self.flow(["pr", "--drop", item_id], self.worktree(d), name)
        if r.returncode != 0:
            raise ApiError(409, flow_error(r) or "flow pr --drop failed")
        return {"dropped": item_id}

    def rename(self, name, body):
        """POST /api/tasks/<task>/title {title}: the card's display title, as `flow title` sets it. The branch and the
        task's folder keep their names. Answers {task, title, was}."""
        import flowtickets
        d = self.task_dir(name)
        title = (body or {}).get("title")
        if not isinstance(title, str) or not 0 < len(" ".join(title.split())) <= flowtickets.CARD_TITLE_MAX:
            raise ApiError(400, "title is text of 1 to %d characters" % flowtickets.CARD_TITLE_MAX)
        r = self.flow(["title", "--json", "--", name, title], d, name)
        if r.returncode != 0:
            raise ApiError(409, flow_error(r) or "flow title failed")
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow title printed no JSON: %s" % r.stdout[-300:])

    def dismiss_stop(self, name, code):
        """POST /api/tasks/<task>/stops/<code>/dismiss: set a stop aside on this card, as `flow dismiss` does. It leaves
        needs_you and the card's status, and is kept in state.json. Only stops a person may set aside (no_stack);
        any other code is a 400. Answers {task, code, dismissed}."""
        d = self.task_dir(name)
        r = self.flow(["dismiss", "--json", "--", name, code], d, name)
        if r.returncode != 0:
            msg = flow_error(r) or "flow dismiss failed"
            if "not a stop you can set aside" in msg:
                raise ApiError(400, msg, "not_dismissible")
            raise ApiError(409, msg)
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow dismiss printed no JSON: %s" % r.stdout[-300:])

    # The person's read marks on a card (the app's "Mark read", like GitHub's Viewed): item key to a short hash of what
    # they read, so a mark stops holding once the item changes. Keys: b: a behaviour, d: a decision, e: evidence, h: a
    # row of How it's built (read for progress only). Kept in a folder of the task's own, which the status
    # stamp does not read (a mark never rebuilds the status) and Done keeps.
    READ_MAX = 2000
    # p:<row key>: a row of the Behaviour page the person opened, with a hash of its results (0.5.0).
    READ_KEY = re.compile(r"^[bdehp]:[^\x00-\x1f]{1,300}$")
    READ_HASH = re.compile(r"^[0-9a-f]{1,32}$")

    # With each mark, what the person saw on the item in words (the app's ReadSeen), so a row that changed since can
    # say what changed. Never read by the engine; kept apart, so read.json stays {key: hash}.
    READ_SEEN_MAX = 8000

    def read_marks_path(self, d):
        return d / "marks" / "read.json"

    def read_marks(self, name):
        """GET /api/tasks/<task>/read: {marks: {key: hash}, seen: {key: what was seen}}; none yet is empty maps. A mark
        made before its words were kept has none in `seen`."""
        d = self.task_dir(name)
        path = self.read_marks_path(d)
        try:
            marks = json.loads(path.read_text()).get("marks")
        except (OSError, ValueError, AttributeError):
            marks = None
        marks = {k: v for k, v in marks.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(marks, dict) else {}
        try:
            seen = json.loads((path.parent / "seen.json").read_text())
        except (OSError, ValueError):
            seen = None
        seen = {k: v for k, v in seen.items() if k in marks and isinstance(v, dict)} if isinstance(seen, dict) else {}
        out = {"marks": marks, "seen": seen}
        # Whether a row's words, rewritten since it was read, still mean the same (lib/flowmeaning.py), once known.
        meaning = flowmeaning.cache(path.parent)
        if meaning:
            out["meaning"] = meaning
        return out

    def read_meaning(self, name, body):
        """POST /api/tasks/<task>/read/meaning {pairs: [{key, kind, was, now}]}: the rows whose words changed since they
        were read, each as what it said then and says now (shared/readmarks.ts meaningAsks). Answers the verdicts
        kept for them and the keys still waiting: {meaning: {key: verdict}, pending: [key]}. For pairs not asked
        before, starts `flow record --meaning` detached (one cheap pass for all of them, lib/flowmeaning.py) unless
        one is going on the card already. Never asked by a status read: the app asks once per pair."""
        try:
            pairs = flowmeaning.pairs_of(body)
        except flowmeaning.MeaningError as e:
            raise ApiError(400, str(e))
        d = self.task_dir(name)
        folder = self.read_marks_path(d).parent
        with self._lock:
            known, pending = flowmeaning.ask(folder, pairs)
            if pending and not flowmeaning.running(folder):
                try:
                    wt = self.worktree(d)
                except ApiError:
                    wt = None
                if not wt:
                    # Nowhere to run the check (a card whose worktree is gone): the rows say what changed word by word.
                    gave_up = flowmeaning.failed([p for p in pairs if p["key"] in pending])
                    flowmeaning.keep(folder, gave_up)
                    known.update(gave_up)
                    pending = []
                else:
                    proc = self.start_command("meaning", ["record", "--meaning", "--json"], wt, "check", name)
                    flowmeaning.started(folder, proc.pid)
        return {"meaning": known, "pending": pending}

    def mark_read(self, name, body):
        """POST /api/tasks/<task>/read {key, hash, seen?}: marks the item read as it is now, with what the person saw on
        it in words (`seen`, an object of a few kilobytes at most); {key, hash: null} unmarks it. Answers every mark,
        as GET does."""
        key, digest, seen = (body or {}).get("key"), (body or {}).get("hash"), (body or {}).get("seen")
        if not isinstance(key, str) or not self.READ_KEY.match(key):
            raise ApiError(400, "a read mark is {key: b:<id>|d:<id>|e:<id>|h:<id>|p:<row>, hash}")
        if digest is not None and (not isinstance(digest, str) or not self.READ_HASH.match(digest)):
            raise ApiError(400, "a read mark's hash is up to 32 hex digits, or null to unmark")
        if seen is not None and (not isinstance(seen, dict) or len(json.dumps(seen)) > self.READ_SEEN_MAX):
            raise ApiError(400, "what a read mark saw is an object of %d bytes at most" % self.READ_SEEN_MAX)
        d = self.task_dir(name)
        path = self.read_marks_path(d)
        with self._lock:
            now = self.read_marks(name)
            marks, kept = now["marks"], now["seen"]
            marks.pop(key, None)
            kept.pop(key, None)
            if digest is not None:
                marks[key] = digest
                if seen:
                    kept[key] = seen
                # The oldest go first past the cap: a card never has that many items, so these are long gone ones.
                for old in list(marks)[:max(0, len(marks) - self.READ_MAX)]:
                    del marks[old]
                    kept.pop(old, None)
            path.parent.mkdir(exist_ok=True)
            for target, data in ((path.parent / "seen.json", kept), (path, {"marks": marks})):
                fd, tmp = tempfile.mkstemp(prefix=".read-", suffix=".json", dir=str(path.parent))
                with os.fdopen(fd, "w") as f:
                    json.dump(data, f)
                os.replace(tmp, str(target))
        return {"marks": marks, "seen": kept}

    def decide(self, name, body):
        d = self.task_dir(name)
        wt = self.worktree(d)
        body = body or {}
        if isinstance(body.get("batch"), list):
            items = body["batch"]
            if not items or not all(isinstance(i, dict) and isinstance(i.get("key"), str) and i.get("decision") in
                                    DECISIONS and isinstance(i.get("note", i.get("reason", "")) or "", str)
                                    and isinstance(i.get("said", ""), str) for i in items):
                raise ApiError(400, "batch is a list of {key, decision, note, said?}")
            # `said`: the person's own note on the decision; given without a note, only the note changes.
            # `decided_in`: "thread" for one made in the finding's own conversation (bin/flow finding_decided).
            path = self.message_file(json.dumps([dict(
                {"key": i["key"], "decision": i["decision"]},
                **({"note": i.get("note") or i.get("reason") or ""} if "note" in i or "reason" in i or "said" not in i
                   else {}), **({"said": i["said"]} if "said" in i else {}),
                **({"decided_in": "thread"} if i.get("decided_in") == "thread" else {})) for i in items]))
            args = ["decide", "--json", "--batch", path]
            said_path = None
        else:
            key, decision = body.get("key"), body.get("decision")
            reason = body.get("note") or body.get("reason") or ""
            said = body.get("said")
            if not isinstance(key, str) or not key or decision not in DECISIONS or not isinstance(reason, str) \
                    or not isinstance(said, (str, type(None))):
                raise ApiError(400, "the body needs a finding key, a decision (%s), an optional note and an optional "
                               "said" % ", ".join(DECISIONS))
            args = ["decide", "--json", key, decision]
            path = said_path = None
            if reason.strip():
                path = self.message_file(reason)
                args += ["--reason-file", path]
            if said is not None:
                said_path = self.message_file(said.strip(), allow_empty=True)
                args += ["--said-file", said_path]
        try:
            r = self.flow(args, wt, name)
        finally:
            for p in (path, said_path):
                if p:
                    os.unlink(p)
        if r.returncode != 0:
            # With its reason code when it refused with one (a finding no longer listed: failed.gone), which the app
            # words; flow's own words name keys and commands.
            raise command_failed(r, 409, "flow decide failed")
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow decide printed no JSON: %s" % r.stdout[-300:])

    PLAN_FINDING_ID = re.compile(r"^PLAN-\d{1,4}$")

    def plan_review_answer(self, name, body):
        """POST /api/tasks/<task>/plan-review/answers {id, answer: change|keep|undo, text?}: the person's answer to one
        finding of the plan review (`flow plan-answer`): Change the plan (`text`: how, optional), Keep the plan (`text`:
        why, needed) or undo. Once every serious finding has an answer (`due`), it starts `flow revise-plan`, which
        revises the plan for them in one pass and has it reviewed again: `revise` says {started: true}, or
        {started: false, error} when Flow is busy on the card (the Next panel then offers Revise the plan)."""
        d = self.task_dir(name)
        wt = self.worktree(d)
        body = body or {}
        fid, answer, text = body.get("id"), body.get("answer"), body.get("text") or ""
        if not isinstance(fid, str) or not self.PLAN_FINDING_ID.match(fid) or answer not in ("change", "keep", "undo") \
                or not isinstance(text, str):
            raise ApiError(400, "the body needs a plan review finding's id (PLAN-2), an answer (change, keep or undo) "
                                "and an optional text")
        path = self.message_file(text.strip(), allow_empty=True)
        try:
            r = self.flow(["plan-answer", "--json", fid, answer, "--text-file", path], wt, name)
        finally:
            os.unlink(path)
        if r.returncode != 0:
            raise ApiError(409, flow_error(r) or "flow plan-answer failed")
        try:
            out = json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow plan-answer printed no JSON: %s" % r.stdout[-300:])
        if out.get("due"):
            try:
                self.start(name, "revise-plan")
                out["revise"] = {"started": True}
            except ApiError as e:
                out["revise"] = {"started": False, "error": str(e)}
        return out

    def comment_draft(self, name, body):
        """POST /api/tasks/<id>/comment-drafts {about?, text?, screenshot?, path?}: a review comment draft on a
        walkthrough item or passage, or on a screen of the PR's running app (the browser pane's "Comment on this
        screen": `screenshot` is an attachment id from POST /api/tasks/<id>/attachments, `path` the page's path, and
        `text` is then needed), anchored to the line of the PR's diff it is about (`flow comment-draft`). The draft
        keeps the screenshot in review-comments.md. {own: true, text, file?, line?, screenshot?, path?, pictures?}: a
        finding of the reviewer's own, in their words; flow drafts its comment with the others. `pictures`: attachment
        ids of what they saw, kept with the finding for every agent that reads it and never posted."""
        d = self.task_dir(name)
        wt = self.worktree(d)
        body = body or {}
        screen = body.get("screenshot") is not None or body.get("path") is not None
        own = body.get("own") is True
        if own and not (isinstance(body.get("text"), str) and body["text"].strip()):
            raise ApiError(400, "a finding of your own needs its text")
        if own and (body.get("file") is not None and not isinstance(body["file"], str)
                    or body.get("line") is not None and (not isinstance(body["line"], int) or body["line"] < 1)):
            raise ApiError(400, "file is a path in the PR, and line a line number")
        if (not body.get("about") and not screen and not own) or (body.get("text") is not None and not isinstance(body.get("text"), str)):
            raise ApiError(400, "the body needs about (an item key such as raise:2 or rules:R1, {part, id}, or "
                                "{quote, part?}) or a screen (screenshot, an attachment id, and path, the page's), "
                                "and an optional text")
        if body.get("screenshot") is not None and not isinstance(body["screenshot"], str):
            raise ApiError(400, "screenshot is the id POST /api/tasks/<id>/attachments gave")
        if body.get("path") is not None and not isinstance(body["path"], str):
            raise ApiError(400, "path is the page's path, such as /settings/members")
        pictures = body.get("pictures")
        if pictures is not None and (not own or not isinstance(pictures, list)
                                     or not all(isinstance(i, str) for i in pictures)):
            raise ApiError(400, "pictures are the ids POST /api/tasks/<id>/attachments gave, on a finding of your own")
        if screen and not body.get("about") and not (body.get("text") or "").strip():
            raise ApiError(400, "a comment on a screen of the app needs its text")
        path = self.message_file(json.dumps({"about": None if own else body.get("about"), "text": body.get("text"),
                                             "screenshot": body.get("screenshot"), "page": body.get("path"),
                                             **({"own": True, "file": body.get("file"), "line": body.get("line"),
                                                 "pictures": pictures} if own else {})}))
        try:
            r = self.flow(["comment-draft", "--json", "--about-file", path], wt, name, timeout=900)
        finally:
            os.unlink(path)
        if r.returncode != 0:
            message = flow_error(r) or "flow comment-draft failed"
            code = 404 if "walkthrough" in message or "no point" in message or "no item" in message \
                or "not on the walkthrough" in message or "no screenshot" in message else \
                400 if "is not an image" in message or "page, when given" in message \
                or "cannot keep the pictures" in message else 409
            raise command_failed(r, code, "flow comment-draft failed")
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow comment-draft printed no JSON: %s" % r.stdout[-300:])

    def drop_finding_picture(self, name, point, picture):
        """DELETE /api/tasks/<id>/comment-drafts/<point>/pictures/<picture>: takes one picture off a finding of the
        reviewer's own while its comment is not posted, and deletes it (`flow comment-draft --drop-picture`)."""
        if not re.match(r"^D\d{1,6}$", point or "") or not picture or "/" in picture or picture.startswith("."):
            raise ApiError(404, "no such picture")
        d = self.task_dir(name)
        r = self.flow(["comment-draft", "--json", "--drop-picture", point, picture], self.worktree(d), name)
        if r.returncode != 0:
            message = flow_error(r) or "flow comment-draft --drop-picture failed"
            raise ApiError(404 if message.startswith("no ") else 409, message)
        return {"dropped": picture, "point": point}

    def file_at(self, name, query):
        """GET /api/tasks/<id>/file?repo=&path=&rev=: a file of the task's worktrees at a commit (default HEAD)."""
        import flowitems
        d = self.task_dir(name)
        one = lambda k: (query.get(k) or [None])[0]
        try:
            return flowitems.file_at(d, one("path"), one("repo") or "", one("rev") or "HEAD")
        except flowitems.ItemError as e:
            raise ApiError(e.code, str(e))

    def diff(self, name, path=None, since=None):
        """GET /api/tasks/<id>/diff[?path=&since=]: the change file by file (`flow diff --json`); with `since`, only
        what changed after that commit (the one a reviewer last reviewed)."""
        d = self.task_dir(name)
        wt = self.worktree(d)
        if since is not None and not MERGE_SHA.match(since):
            raise ApiError(400, "since is a commit's hash")
        args = ["diff", "--json"] + (["--path", path] if path else []) + (["--since", since] if since else [])
        r = self.flow(args, wt, name)
        try:
            return json.loads(r.stdout)
        except ValueError:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(400 if since else 500, (why[-1] if why else "flow diff failed").replace("flow: ", "", 1)[-500:])

    # ---------------------------------------------------------------------------------------- review rounds

    def followup_run(self, name, args, timeout=180):
        """`flow followup ARGS --json` in a review card's worktree, as JSON; a refusal is a 400."""
        d = self.task_dir(name)
        if self.task_state(d).get("kind") != "review":
            raise ApiError(400, "replies on your threads are for a review of someone else's PR")
        r = self.flow(["followup"] + list(args) + ["--json"], self.worktree(d), name, timeout=timeout)
        out = None
        try:
            out = json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            pass
        if r.returncode != 0 and not (isinstance(out, dict) and out.get("failed")):
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(400, (why[-1] if why else "flow followup failed").replace("flow: ", "", 1)[-500:])
        if not isinstance(out, dict):
            raise ApiError(500, "flow followup printed no JSON: %s" % r.stdout[-300:])
        self.forget_status(name)
        return out

    def followup_replies(self, name, body):
        """POST /api/tasks/<task>/followup/replies {replies: [{id, text, resolve}]}: posts the replies the person
        confirmed on their own review threads, after a follow-up round, resolving the ones they marked done. Writes to
        GitHub; the app calls it only from the person's click on Post. {posted: [{id, url, resolved}], failed}."""
        replies = (body or {}).get("replies")
        if not isinstance(replies, list) or not replies or not all(
                isinstance(r, dict) and isinstance(r.get("id"), str) and isinstance(r.get("text", ""), str)
                for r in replies):
            raise ApiError(400, "replies is a list of {id, text, resolve}, as shown to the person")
        path = self.message_file(json.dumps([{"id": r["id"], "text": r.get("text", ""), "resolve": bool(r.get("resolve"))}
                                             for r in replies]))
        try:
            return self.followup_run(name, ["--post-replies", path], timeout=300)
        finally:
            os.unlink(path)

    def followup_raise(self, name, body):
        """POST /api/tasks/<task>/followup/raise {id}: keeps a new finding of the latest round as a comment to post."""
        fid = (body or {}).get("id")
        if not isinstance(fid, str) or not fid.strip() or fid.startswith("-"):
            raise ApiError(400, "id is the finding's id")
        return self.followup_run(name, ["--raise", fid.strip()])

    # ---------------------------------------------------------------------------------------- reviews

    def edit_comment(self, name, n, body):
        d = self.task_dir(name)
        wt = self.worktree(d)
        text = (body or {}).get("body")
        if not isinstance(text, str) or not text.strip():
            raise ApiError(400, "the body needs the comment's new text")
        path = self.message_file(text)
        try:
            r = self.flow(["comments", "--set", str(n), "--body-file", path], wt, name)
        finally:
            os.unlink(path)
        if r.returncode != 0:
            raise ApiError(409, flow_error(r))
        return json.loads(r.stdout.strip().splitlines()[-1])

    def post_comments(self, name, body):
        """POST /api/tasks/<task>/comments/post {drafts: [[decision id, ...], ...]}: posts these drafts at once, as
        they are, each named by the decision IDs it covers (a draft's `ids` in the status), as one review
        (`flow comments --only-draft`). Writes to GitHub; the app calls it only from the person's Post on a comment,
        or Comment on all clear defects. Waits for the post: {posted: [{ids, url}]}; a refusal is a 409 saying why."""
        drafts = (body or {}).get("drafts")
        together = (body or {}).get("together")
        if together is not None and drafts is None:
            # Comment on all clear defects, once its comments are all drafted (lib/flowintent.py _together_held): the
            # drafts that cover those decisions and are not up yet, as one review; nothing when they are all up.
            if not isinstance(together, list) or not all(isinstance(i, str) for i in together):
                raise ApiError(400, "together is a list of decision IDs")
            built = self.owner.due_view(name) or self.status(name, max_age=0)
            drafts = [dr.get("ids") for dr in ((built or {}).get("comments") or {}).get("drafts") or []
                      if isinstance(dr, dict) and not dr.get("posted") and set(dr.get("ids") or []) & set(together)]
            if not drafts:
                return {"posted": []}
        if not isinstance(drafts, list) or not drafts or len(drafts) > 100 or not all(
                isinstance(ids, list) and ids and all(isinstance(i, str) and DECISION_ID.match(i) for i in ids)
                for ids in drafts):
            raise ApiError(400, "drafts is a list of drafts, each the list of decision IDs it covers")
        d = self.task_dir(name)
        if self.task_state(d).get("kind") != "review":
            raise ApiError(400, "comments are posted on a review of someone else's PR")
        args = ["comments", "--yes", "--json"]
        for ids in drafts:
            args += ["--only-draft", ",".join(ids)]
        r = self.flow(args, self.worktree(d), name, timeout=300)
        self.forget_status(name)
        if r.returncode != 0:
            raise ApiError(409, flow_error(r))
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow comments printed no JSON: %s" % r.stdout[-300:])

    def known_repos(self, extra=()):
        """The main checkouts of every task's repository, plus any the app names."""
        repos = []
        worktrees = []
        for f in self.work.glob("*/state.json") if self.work.is_dir() else []:
            try:
                worktrees.append(json.loads(f.read_text()).get("worktree"))
            except (OSError, ValueError):
                continue
        for path in list(extra) + worktrees:
            if not path or not os.path.isdir(path):
                continue
            common = self.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], path).stdout.strip()
            root = str(Path(common).parent) if common.endswith("/.git") else path
            if root not in repos:
                repos.append(root)
        return repos

    def waiting_reviews(self, extra=()):
        """PRs that ask for your review, per repository the app knows (`gh pr list`), cached briefly."""
        out = []
        for repo in self.known_repos(extra):
            def look(repo=repo):
                r = subprocess.run(["gh", "pr", "list", "--search", "review-requested:@me", "--json",
                                    "number,title,url,author,updatedAt,isDraft,headRefName"], cwd=repo,
                                   capture_output=True, text=True, timeout=30,
                                   env=dict(os.environ, GH_PROMPT_DISABLED="1"))
                if r.returncode != 0:
                    return {"repo": repo, "prs": [], "error": (r.stderr or r.stdout).strip()[-300:] or "gh failed"}
                try:
                    prs = json.loads(r.stdout or "[]")
                except ValueError:
                    prs = []
                return {"repo": repo, "error": None, "prs": [
                    {"number": p.get("number"), "title": p.get("title"), "url": p.get("url"),
                     "author": (p.get("author") or {}).get("login"), "updated": p.get("updatedAt"),
                     "draft": bool(p.get("isDraft")), "branch": p.get("headRefName")} for p in prs]}
            out.append(self.cached(("waiting", repo), None, look, WAITING_MAX_AGE))
        return {"repos": out}

    # ---------------------------------------------------------------------------------------- the inbox

    def inbox(self):
        """The Review board's inbox (lib/flowinbox.py): every PR on GitHub waiting on you, read through gh."""
        import flowinbox
        with self._lock:
            if getattr(self, "_inbox", None) is None:
                self._glances = flowinbox.Glances(self.work / ".inbox" / "glances", self.config_dir)
                self._inbox = flowinbox.Inbox(self.work / ".inbox.json", self.review_cards, glances=self._glances,
                                              skipped=self.address_skipped, alone=self.only_you,
                                              on_mine=self.address_prepare_start, repeats=self.address_repeats)
            return self._inbox

    def address_repeats(self):
        """{thread key: the key of the thread it asks the same as} on your own PRs: each address task's prepared
        proposals' `same_as` (bin/flow address_proposal), from its latest round of briefs. The board's chip counts one
        thing to address once, as Reviewers said folds them."""
        out = {}
        for folder in self.work.glob("address-*/address-briefs") if self.work.is_dir() else []:
            try:
                rounds = sorted((d for d in folder.iterdir() if d.is_dir()), key=lambda d: d.stat().st_mtime)
            except OSError:
                continue
            for f in rounds[-1].glob("*.md") if rounds else []:
                try:
                    block = re.findall(r"```json[^\n]*\n(.*?)\n```", f.read_text(), re.S)
                    same = json.loads(block[-1]).get("same_as") if block else None
                except (OSError, ValueError, AttributeError):
                    continue
                if isinstance(same, str) and same:
                    out[f.name[:-3].replace("__", "/")] = same
        return out

    @staticmethod
    def only_you(repo):
        """Whether owner/name is a repository only one person can push to (lib/flowgithub.py only_you), for the
        inbox's count of the comments waiting on you on your own PRs."""
        import flowgithub
        owner, _, name = repo.partition("/")
        return flowgithub.only_you(owner, name)

    def address_skipped(self):
        """The review threads on your own PRs you chose to skip in Reviewers said (or `flow address`), by key: each
        address task's decisions (address-notes.md's JSON block). A reviewer's new comment makes a new key. A skip
        Flow decided alone in an earlier version is not the person's: it still waits on them."""
        out = set()
        for f in self.work.glob("address-*/address-notes.md") if self.work.is_dir() else []:
            try:
                block = re.findall(r"```json\n(.*?)\n```", f.read_text(), re.S)
                decisions = json.loads(block[-1]).get("decisions") if block else []
            except (OSError, ValueError, AttributeError):
                continue
            out |= {d["key"] for d in decisions or [] if isinstance(d, dict) and d.get("decision") == "skip"
                    and d.get("by") != "flow" and isinstance(d.get("key"), str)}
        return out

    def build_cards_by_pr(self):
        """{PR url (lowercased): task} for every PR on a card building your own change: its own, once opened, and each
        linked repository's (the card's `linked`, as `flow link` and `flow pr` record them)."""
        out = {}
        for f in self.cards():
            try:
                state = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            if state.get("kind", "build") != "build":
                continue
            urls = [((state.get("stages") or {}).get("pr") or {}).get("url")]
            urls += [(link.get("pr") or {}).get("url") for link in state.get("linked") or [] if isinstance(link, dict)]
            for url in urls:
                if isinstance(url, str) and url:
                    out[url.lower()] = f.parent.name
        return out

    def address_prepare_start(self, mine):
        """Starts `flow address --prepare` on the card of each of your PRs that has comments it has not started on yet
        (the inbox's `mine`, after each refresh): each comment is read and checked against the code ahead, so Flow's
        suggestion is ready when the person opens it. It only suggests: nothing is decided, changed in the code or
        posted (bin/flow address_prepare). One read at a time per card; one still running is asked again at the next
        refresh, so a comment that came in during it is not missed."""
        cards = self.build_cards_by_pr()
        skipped = self.address_skipped()
        seen, procs = self._prepare_seen, self._prepare_procs
        with self._prepare_lock:
            for url, m in mine.items():
                name = cards.get(url)
                keys = {k for k in m.get("threads") or [] if k and k not in skipped}
                if not name or not keys - seen.get(url, set()):
                    continue
                # One read per card, whichever of its PRs it started for: it reads every PR on the card.
                if any(p.poll() is None for u, p in procs.items() if cards.get(u) == name):
                    continue
                try:
                    d = self.task_dir(name)
                    wt = self.worktree(d)
                except ApiError:
                    continue
                procs[url] = self.start_command("address-prepare", ["address", "--prepare"], wt, "prepare", name)
                seen[url] = keys

    def review_cards(self):
        """{PR url (lowercased): task} for every review card, from the task folders' state (no status built)."""
        out = {}
        for f in self.cards():
            try:
                state = json.loads(f.read_text())
            except (OSError, ValueError):
                continue
            url = ((state.get("review") or {}).get("pr") or {}).get("url") if state.get("kind") == "review" else None
            if url:
                out[url.lower()] = f.parent.name
        return out

    def inbox_get(self, query):
        """GET /api/reviews/inbox[?fresh=1][&after=<seq>&wait=<seconds>] (flowinbox.Inbox.get), each PR being
        started from here marked `starting` (or `start_error`) until its card exists."""
        def one(name, default=None):
            return (query.get(name) or [default])[0]
        try:
            after = int(one("after")) if one("after") not in (None, "") else None
            wait = float(one("wait", 0) or 0)
        except ValueError:
            raise ApiError(400, "after is a number (the answer's seq) and wait is seconds")
        answer = self.inbox().get(one("fresh", "0") in ("1", "true"), after, wait)
        with self._lock:
            starts = dict(self._inbox_starts)
        for e in answer["prs"]:
            s = starts.get(e["key"])
            # Started: `flow review` names its PR in the card's state a few seconds later, so the PR stays starting
            # until then (or a few minutes at most).
            if s and not e["card"] and (s.get("running") or s.get("error") or time.time() - s.get("at", 0) < 180):
                e.update(starting=not s.get("error"), start_error=s.get("error"),
                         working=None if s.get("error") or not s.get("progress") else
                         flowprogress.judge(s["progress"].event()), start_waits=s.get("waits"))
        return answer

    def inbox_pr(self, parts):
        """(owner, name, number) from /api/reviews/inbox/<owner>/<name>/<number>[/...]."""
        import flowinbox
        try:
            return flowinbox.parse_key("%s/%s#%s" % tuple(parts[2:5]))
        except flowinbox.InboxError as e:
            raise ApiError(e.code, str(e), e.reason)

    def inbox_preview(self, parts):
        """GET /api/reviews/inbox/<owner>/<name>/<number>: the light preview (flowinbox.preview), with the review
        card if one exists. Nothing is cloned or checked out."""
        import flowinbox
        owner, name, number = self.inbox_pr(parts)
        try:
            out = flowinbox.preview(owner, name, number)
        except flowinbox.InboxError as e:
            raise ApiError(e.code, str(e), e.reason)
        out["card"] = self.review_cards().get((out.get("url") or "").lower())
        return out

    def inbox_glance(self, parts, query):
        """GET /api/reviews/inbox/<owner>/<name>/<number>/glance[?head=<sha>][&start=1]: what the PR changes in
        behaviour and underneath, from its description and diff (flowinbox.Glances): ready, running (ask again),
        failed, or none. Only `start=1` (the person asking) reads it; nothing is read ahead. The diff is read through
        gh; nothing is cloned."""
        import flowinbox
        owner, name, number = self.inbox_pr(parts)
        self.inbox()
        head = (query.get("head") or [None])[0]
        if head is not None and not re.match(r"^[0-9a-f]{7,40}$", head):
            raise ApiError(400, "head is a commit SHA")
        try:
            return self._glances.get("%s/%s#%d" % (owner, name, number), head,
                                     start=(query.get("start") or [""])[0] == "1")
        except flowinbox.InboxError as e:
            raise ApiError(e.code, str(e), e.reason)

    def inbox_hide(self, parts):
        """POST /api/reviews/inbox/<owner>/<name>/<number>/hide: "Not for me", on this machine only."""
        owner, name, number = self.inbox_pr(parts)
        return self.inbox().hide("%s/%s#%d" % (owner, name, number))

    def inbox_start(self, parts, body):
        """POST /api/reviews/inbox/<owner>/<name>/<number>/start {machine?, related?}: the review card for a PR, from
        the inbox or New review: the repository's checkout here (cloned first when there is none, as New card does),
        then start_review. `machine` "auto" or a host runs it on another machine (its own start, over SSH, `related`
        going with it); with no other machine it runs here. `related`: as for POST /api/reviews. Answers at once
        (202); the PR is `starting` in the inbox until its card exists, or carries `start_error`. Asked again naming
        another machine (Runs on changed while it waits) before it is handed over, the start goes there instead: at
        once if that machine has room, else it waits there; once handed over it can't move (409)."""
        import flowmachines
        import flowmulti
        owner, name, number = self.inbox_pr(parts)
        key = "%s/%s#%d" % (owner, name, number)
        url = "https://github.com/%s/%s/pull/%d" % (owner, name, number)
        card = self.review_cards().get(url.lower())
        if card:
            return 200, {"card": card, "key": key}
        machine = (body or {}).get("machine") or flowmachines.LOCAL
        if machine != flowmachines.LOCAL and not (machine == "auto" or flowmachines.valid_host(machine)):
            raise ApiError(400, "machine is \"auto\", \"local\", or a machine's host")
        related = (body or {}).get("related")
        try:
            flowmulti.review_related(related, {"%s/%s" % (owner, name)})
        except flowmulti.MultiError as e:
            raise ApiError(e.code, str(e), e.reason)
        with self._lock:
            running = self._inbox_starts.get(key) or {}
            if running.get("running"):
                if (body or {}).get("machine") and machine != running["asked"]:
                    if running.get("going"):
                        raise ApiError(409, "it is already being made on %s" % (
                            flowmachines.HERE if running["going"] == flowmachines.LOCAL else running["going"]))
                    # Placed again by its own thread (work), there; until then it waits for nothing.
                    running["asked"] = machine
                    running.pop("waits", None)
                return 202, {"starting": key}
            # How far along the start is (lib/flowprogress.py), for the tile and the button until the card exists;
            # the machine asked for (`asked`, which Runs on can change until it is handed over); what it waits for,
            # when it waits (`waits`), and Cancel's mark while it does (inbox_start_cancel); where it was handed over
            # (`going`), after which it is neither moved nor taken back.
            progress = flowprogress.Progress("review-start", flowprogress.STEPS["review-start"])
            cancel = threading.Event()
            start = self._inbox_starts[key] = {"running": True, "error": None, "progress": progress, "cancel": cancel,
                                               "asked": machine}
        self.inbox()

        def waits(run, asked):
            # Said on the PR's tile with Cancel while the machine's Flow is updated (never a silent wait), unless it
            # was moved meanwhile.
            with self._lock:
                if start["asked"] == asked:
                    start["waits"] = {"machine": run.host, "to": run.to}

        def given_up(asked):
            # Taken back (Cancel), or moved to another machine (Runs on): this placing ends before anything is made.
            return cancel.is_set() or start["asked"] != asked

        def hand_over(asked, where):
            # Atomically with Cancel and a move: from here on it is made at `where`.
            with self._lock:
                if given_up(asked):
                    raise flowmachines.StartCancelled()
                start.pop("waits", None)
                start["going"] = where

        def work():
            try:
                while True:
                    with self._lock:
                        asked = start["asked"]
                    try:
                        where = self.inbox_machine(asked, "%s/%s" % (owner, name))
                        if where == flowmachines.LOCAL:
                            hand_over(asked, where)
                            self.inbox_start_here(owner, name, url, progress, related)
                            break
                        # Made on the Flow there now: after an update running there, and before any of Flow's own.
                        with self.machine_updates().card_start(where, lambda run: waits(run, asked),
                                                               lambda: given_up(asked)):
                            hand_over(asked, where)
                            for _ in self.follow_to(where, {"github": "%s/%s" % (owner, name)}):
                                pass
                            r = self.call_with_body(where, "/api/reviews/inbox/%s/%s/%d/start" % (owner, name, number),
                                                    {"related": related} if related else None)
                        if r.returncode != 0:
                            raise ApiError(502, "%s could not start it: %s" % (
                                where, (r.stderr or r.stdout).strip()[-300:]))
                        break
                    except flowmachines.StartCancelled:
                        if cancel.is_set():
                            raise
                        # Moved: placed again, on the machine asked for now.
                progress.step(2)
                done = {"running": False, "error": None, "machine": where, "at": time.time(), "progress": progress}
            except flowmachines.StartCancelled:
                # Taken back while it waited: nothing was made, and the PR waits for you again (inbox_start_cancel).
                return
            except Exception as e:  # noqa: BLE001 - shown on the PR's tile
                progress.end("failed")
                done = {"running": False, "error": str(e) or type(e).__name__, "at": time.time()}
            with self._lock:
                if self._inbox_starts.get(key) is start:
                    self._inbox_starts[key] = done
        threading.Thread(target=work, daemon=True).start()
        return 202, {"starting": key}

    def inbox_start_state(self, parts):
        """GET /api/reviews/inbox/<owner>/<name>/<number>/start: how a start from here is going, for a PR the inbox
        may not list (New review's pasted link): {running, error, machine, card, working, waits}. `machine` is where it
        was placed once it is handed over; `card` the review card here once it exists; `waits` what it waits for
        ({machine, to}: that machine's Flow being updated), which Cancel takes it back from."""
        owner, name, number = self.inbox_pr(parts)
        with self._lock:
            s = dict(self._inbox_starts.get("%s/%s#%d" % (owner, name, number)) or {})
        card = self.review_cards().get(("https://github.com/%s/%s/pull/%d" % (owner, name, number)).lower())
        return {"running": bool(s.get("running")), "error": s.get("error"), "machine": s.get("machine"), "card": card,
                "working": flowprogress.judge(s["progress"].event()) if s.get("running") and s.get("progress") else None,
                "waits": s.get("waits")}

    def inbox_start_cancel(self, parts):
        """DELETE /api/reviews/inbox/<owner>/<name>/<number>/start: Cancel on a start that waits for its machine's Flow
        update: taken back before anything is made there, and the PR waits for you again ({cancelled: true}). One not
        waiting is not taken back: nothing was starting ({cancelled: false}), or it was handed over and is being made
        there already (409)."""
        owner, name, number = self.inbox_pr(parts)
        key = "%s/%s#%d" % (owner, name, number)
        with self._lock:
            s = self._inbox_starts.get(key)
            if not s or not s.get("running"):
                return {"cancelled": False}
            if s.get("going"):
                raise ApiError(409, "it is being made there already, so it can't be taken back now")
            s["cancel"].set()
            del self._inbox_starts[key]
        return {"cancelled": True}

    def inbox_machine(self, machine, repo):
        """Where an inbox PR's review runs: here when no other machine is known, else the one asked for, or the one
        placement picks for "auto" (here when none has room)."""
        import flowmachines
        if machine == flowmachines.LOCAL:
            return machine
        machines = self.machines()["machines"]
        if not any(not m.get("this") for m in machines):
            return flowmachines.LOCAL
        if machine != "auto":
            if machine not in [m["id"] for m in machines]:
                raise ApiError(404, "no machine %s" % machine)
            return machine
        placed = flowmachines.place(machines, [repo])
        return placed["choice"] or flowmachines.LOCAL

    def call_with_body(self, where, path, body):
        """`flow machine call <where> POST <path>`, with `body` as its JSON when there is one."""
        cwd = self.work if self.work.is_dir() else Path.home()
        if body is None:
            return self.flow(["machine", "call", where, "POST", path], cwd, timeout=120)
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            json.dump(body, f)
            f.flush()
            return self.flow(["machine", "call", where, "POST", path, "--body-file", f.name], cwd, timeout=120)

    def inbox_start_here(self, owner, name, url, progress=None, related=None):
        """The checkout of owner/name on this machine (cloned into the clones folder when there is none), then
        start_review for the PR in it, with its `related` PRs."""
        import flowrepos
        local = flowrepos.local_path(owner, name, flowrepos.known(self.work, self.settings(), self.config_dir))
        if not local:
            try:
                local = self.clone_into("%s/%s" % (owner, name), lambda e: progress and cloned(progress, e))
            except flowrepos.RepoError as e:
                raise ApiError(502, "could not clone %s/%s: %s" % (owner, name, e))
        if progress:
            progress.step(2)
        return self.start_review({"repo": local, "pr": url, **({"related": related} if related else {})})

    def start_review(self, body):
        """A new review card: a worktree of `repo` for the PR, then `flow review <pr> --yes` in it, detached.
        `related` (PR links or owner/name#number from other repositories, design.md section 20) are checked out
        first, cloning a repository that is not here, and `flow review --with` links them before the first reading;
        the answer then comes before the review starts, and the log has their progress."""
        body = body or {}
        repo, pr = body.get("repo"), str(body.get("pr") or "").strip()
        if not isinstance(repo, str) or not os.path.isabs(repo) or not os.path.isdir(repo):
            raise ApiError(400, "repo must be the absolute path of a git checkout on this machine")
        m = re.match(r"^(?:https://github\.com/([^/]+)/([^/]+)/pull/)?#?(\d+)/?$", pr)
        if not m:
            raise ApiError(400, "pr must be a PR number or its GitHub URL")
        number = m.group(3)
        top = self.git(["rev-parse", "--show-toplevel"], repo)
        if top.returncode != 0:
            raise ApiError(400, "%s is not a git checkout" % repo)
        if m.group(1):
            wanted = "%s/%s" % (m.group(1), m.group(2))
            have = self.github_repos(repo)
            if have and wanted.lower() not in {h.lower() for h in have}:
                raise ApiError(400, "that PR is in %s, and %s is a checkout of %s; pick that repository's checkout"
                               % (wanted, repo, " and ".join(sorted(have))), "wrong_repo")
        import flowmulti
        try:
            related = flowmulti.review_related(body.get("related"), self.github_repos(repo)
                                               | ({"%s/%s" % (m.group(1), m.group(2))} if m.group(1) else set()))
        except flowmulti.MultiError as e:
            raise ApiError(e.code, str(e), e.reason)
        common = self.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], repo).stdout.strip()
        main = Path(common).parent if common.endswith("/.git") else Path(top.stdout.strip())
        target = main.parent / ("%s-worktrees" % main.name) / ("review-%s" % number)
        if not target.exists():
            r = self.git(["worktree", "add", "--quiet", "--detach", str(target), self.base_ref(main)], main)
            if r.returncode != 0:
                raise ApiError(500, "git worktree add failed: %s" % (r.stderr or r.stdout).strip()[-500:])
        logs = self.work / ".app-logs"
        logs.mkdir(parents=True, exist_ok=True)
        log = logs / ("review-%s-%s.log" % (number, time.strftime("%Y%m%d-%H%M%S")))
        args = ["review", pr, "--yes", "--no-triage"] + [a for a in body.get("args") or []
                                                         if a in ("--light", "--no-test", "--force")]

        def launch(extra):
            # No card yet: the review makes it, and writes its own start there (bin/flow EVENT_COMMANDS).
            return self.start_command("review", args + extra, target, "work", log=log)
        if related:
            def work():
                paths = flowmulti.prepare_related(self, related, log)
                launch([a for path in paths for a in ("--with", path)])
            threading.Thread(target=work, daemon=True).start()
            return {"started": "review", "pid": None, "log": str(log), "worktree": str(target),
                    "related": ["%s/%s#%d" % r for r in related]}
        proc = launch([])
        return {"started": "review", "pid": proc.pid, "log": str(log), "worktree": str(target)}

    # ---------------------------------------------------------------------------------------- new cards

    def github_repos(self, repo):
        """The GitHub owner/repo names the checkout's remotes point at (a fork's origin and its upstream both
        count)."""
        found = set()
        for line in self.git(["remote", "-v"], repo).stdout.splitlines():
            url = (line.split() + ["", ""])[1]
            hit = re.match(r"^(?:https://|ssh://git@|git@)github\.com[:/]([^/]+)/([^/]+?)(?:\.git)?/?$", url)
            if hit:
                found.add("%s/%s" % hit.groups())
        return found

    def git(self, args, cwd, timeout=None):
        try:
            return subprocess.run(["git"] + list(args), cwd=str(cwd), capture_output=True, text=True,
                                  env=dict(os.environ, GIT_TERMINAL_PROMPT="0"), timeout=timeout,
                                  stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            return subprocess.CompletedProcess(args, 1, "", "git took longer than %d seconds" % timeout)

    def base_ref(self, repo):
        """What a new card branches from when no base is picked (lib/flowbase.py default): the branch the repository's
        settings name, else the remote's default branch, else main or master, else the one checked out."""
        import flowbase
        import flowmulti
        own = flowmulti.repo_config(self.config_dir, repo)[1]
        ref = flowbase.default(repo, dict(self.settings() or {}, **dict(own, _own=set(own))))
        if ref:
            return ref
        return self.git(["symbolic-ref", "--quiet", "--short", "HEAD"], repo).stdout.strip() or "HEAD"

    # ---------------------------------------------------------------------------------------- repositories

    @staticmethod
    def looking(asked):
        """How long a picker's list waits for GitHub (lib/flowkept.py), from the request's query: `now=1` never, the
        list saying whether GitHub is being asked (`refreshing`) and which answer it is (`rev`); `after=<rev>` until
        there is something newer than that one, or nothing more to come; neither (an app that asks once): what is kept,
        waiting only where nothing is. An app that asks `now` takes every branch, to search them itself."""
        after = (asked.get("after") or [""])[0]
        now = (asked.get("now") or ["0"])[0] in ("1", "true")
        after = int(after) if after.isdigit() else None
        return dict({"mode": "now" if now or after is not None else "first", "after": after},
                    **({"limit": None} if now or after is not None else {}))

    def repos(self, query=None, extra=(), refresh=False, asked=None):
        """New card's repository picker (lib/flowrepos.py search()): {query, clones_dir, recent, local, remote,
        sso_required, error, resolved, resolve_error, at, refreshing, rev}, from what is kept (looking). `extra` are
        checkouts the app knows of that flow may not."""
        import flowrepos
        look = self.looking(asked or {})
        look.pop("limit", None)
        try:
            found = flowrepos.search(query, self.work, self.settings(), self.config_dir, refresh=refresh, **look)
        except flowrepos.RepoError as e:
            raise repo_error(e)
        have = {e["path"] for e in found["local"]}
        q = (query or "").strip().lower()
        for path in extra:
            main = flowrepos.main_checkout(path) if isinstance(path, str) and os.path.isabs(path) else None
            if main and main not in have:
                have.add(main)
                entry = dict(flowrepos.describe(main), last_used=None, sources=["app"])
                if not q or q in (entry["full_name"] or "").lower() or q in main.lower():
                    found["local"].append(entry)
        return found

    def branches(self, repo, query=None, asked=None):
        """{repo, default_branch, branches: [{name, committed_at, default}], total, via, at, refreshing, rev, error}
        for owner/name, a GitHub URL or a checkout's path, from what is kept (looking)."""
        import flowrepos
        if not isinstance(repo, str) or not repo.strip():
            raise ApiError(400, "give the repository as ?repo=<owner/name, GitHub URL or checkout path>", "bad_repo")
        try:
            return flowrepos.branches(repo.strip(), query, work_dir=self.work, config=self.settings(),
                                      config_dir=self.config_dir, **self.looking(asked or {}))
        except flowrepos.RepoError as e:
            raise repo_error(e)

    def clone_lock(self, full_name):
        with self._lock:
            return self._clones.setdefault(full_name.lower(), threading.Lock())

    def clone_into(self, full_name, put):
        """Clones owner/name into the clones folder (one clone of a repository at a time; a second waits and reuses
        it), putting a `clone` line per progress event. Returns the checkout's path; raises RepoError."""
        import flowrepos
        with self.clone_lock(full_name):
            path = None
            for event in flowrepos.clone(full_name, config=self.settings()):
                put(dict(event, type="flow", event="clone", phase=event.get("phase")))
                path = event.get("path") or path
        return path

    def clone(self, body):
        """POST /api/repos/clone {repo}: a `clone` line per progress event ({phase, percent, message}), then
        `exit {code, path, reused}`, or `exit {code: 1, error, reason}`. The clone goes on if the app goes away."""
        import flowrepos
        repo = (body or {}).get("repo")
        found = flowrepos.parse(repo) if isinstance(repo, str) else None
        if not found:
            raise ApiError(400, "repo must be a GitHub owner/name or URL", "bad_repo")
        full = "%s/%s" % found[:2]

        def work(put):
            events = []
            try:
                path = self.clone_into(full, lambda e: (events.append(e), put(e)))
            except flowrepos.RepoError as e:
                put({"type": "flow", "event": "exit", "code": 1, "error": str(e), "reason": e.reason})
                return
            put({"type": "flow", "event": "exit", "code": 0, "path": path,
                 "reused": bool(events and events[-1].get("reused"))})
        return self.background(work)

    # ---------------------------------------------------------------------------------------- tickets

    def connections(self):
        import flowtickets
        return {"connections": [s.describe() for s in flowtickets.sources()]}

    def connect(self, name, body):
        import flowtickets
        try:
            source = flowtickets.source(name)
        except flowtickets.TicketError:
            raise ApiError(404, "flow has no ticket source called %s" % name, "no_source")
        key = (body or {}).get("key")
        if not isinstance(key, str) or not key.strip():
            raise ApiError(400, "connecting %s needs its key" % source.title)
        try:
            source.connect(key)
        except flowtickets.TicketError as e:
            raise ticket_error(e, source.name)
        with self._lock:
            self._cache = {k: v for k, v in self._cache.items() if k[0] not in ("ticket", "mine")}
        return {"connection": source.describe()}

    def disconnect(self, name):
        import flowtickets
        try:
            source = flowtickets.source(name)
        except flowtickets.TicketError:
            raise ApiError(404, "flow has no ticket source called %s" % name, "no_source")
        source.disconnect()
        with self._lock:
            self._cache = {k: v for k, v in self._cache.items() if k[:2] != ("ticket", source.name) and k[0] != "mine"}
        return {"connection": source.describe()}

    def ticket(self, ref):
        """The ticket a ref names, from whichever connected source recognises it, kept a few minutes."""
        import flowtickets
        if not isinstance(ref, str) or not ref.strip():
            raise ApiError(400, "give the ticket as ?ref=<key or URL>")
        source, key = flowtickets.find(ref)
        if not source:
            raise ApiError(400, "%s is not a ticket any connected tracker recognises" % ref.strip(), "no_source")
        with self._lock:
            hit = self._cache.get(("ticket", source.name, key))
        if hit and time.time() - hit[0] < TICKET_MAX_AGE:
            return hit[1]
        try:
            found = source.details(key)
        except flowtickets.TicketError as e:
            raise ticket_error(e, source.name)
        with self._lock:
            self._cache[("ticket", source.name, key)] = (time.time(), found)
        return found

    def my_tickets(self, limit=None):
        """{tickets, connected, errors}: the open tickets assigned to you in every connected tracker, newest first,
        kept a minute."""
        import flowtickets
        try:
            limit = max(1, min(int(limit or 50), 200))
        except ValueError:
            raise ApiError(400, "limit must be a number")
        return self.cached(("mine", limit), None, lambda: flowtickets.mine(limit), MINE_MAX_AGE)

    def ticket_view(self, ref, repo=None):
        import flowtickets
        found = self.ticket(ref)
        branch = flowtickets.branch_name(found)
        if repo:
            main = self.main_checkout(repo)
            branch = self.free_branch(main, branch)
        return {"ticket": found, "branch": branch}

    # ---------------------------------------------------------------------------------------- new cards

    def main_checkout(self, repo):
        if not isinstance(repo, str) or not os.path.isabs(repo) or not os.path.isdir(repo):
            raise ApiError(400, "repo must be the absolute path of a git checkout on this machine")
        top = self.git(["rev-parse", "--show-toplevel"], repo)
        if top.returncode != 0:
            raise ApiError(400, "%s is not a git checkout" % repo)
        common = self.git(["rev-parse", "--path-format=absolute", "--git-common-dir"], repo).stdout.strip()
        return Path(common).parent if common.endswith("/.git") else Path(top.stdout.strip())

    def free_branch(self, main, name):
        """`name`, or name-2, name-3... when a branch or worktree of that name exists."""
        branch, n = name, 2
        while (self.git(["rev-parse", "--verify", "--quiet", "refs/heads/%s" % branch], main).returncode == 0
               or (main.parent / ("%s-worktrees" % main.name) / branch.replace("/", "-")).exists()):
            branch, n = "%s-%d" % (name, n), n + 1
        return branch

    def card_base(self, main, base):
        """The ref a card branches from: `base` (else the remote's default branch) as origin has it, fetched first
        when the checkout has an origin; else the local branch. None when there is no such branch: one deleted on
        GitHub is not there, whatever the checkout fetched of it before."""
        has_origin = self.git(["remote", "get-url", "origin"], main).returncode == 0
        if not base:
            ref = self.base_ref(main)
            if has_origin and ref.startswith("origin/"):
                self.git(["fetch", "--quiet", "origin", ref[len("origin/"):]], main, timeout=120)
            return ref
        if has_origin:
            import flowbranches
            got = flowbranches.remote_git(["fetch", "--quiet", "origin", base], main, timeout=120)
            gone = got.returncode != 0 and "find remote ref" in got.stderr
            if not gone and self.git(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/%s" % base],
                                     main).returncode == 0:
                return "origin/%s" % base
        if self.git(["rev-parse", "--verify", "--quiet", "refs/heads/%s^{commit}" % base], main).returncode == 0:
            return base
        return None

    def card_target(self, main, branch, slug):
        """(branch, worktree) for a new card in `main`: the branch asked for (refused when it exists), else a free
        name from `slug`."""
        if not branch:
            branch = self.free_branch(main, slug)
        elif self.git(["rev-parse", "--verify", "--quiet", "refs/heads/%s" % branch], main).returncode == 0:
            raise ApiError(409, "branch %s already exists" % branch, "branch_exists")
        target = main.parent / ("%s-worktrees" % main.name) / branch.replace("/", "-")
        if target.exists():
            raise ApiError(409, "%s already exists" % target, "worktree_exists")
        return branch, target

    def create_card(self, body, chat_start=None):
        """A new build card, as a stream: a branch and worktree, then the first planning turn.

        Body: `repo` (a checkout's absolute path) or `github` (owner/name or a GitHub URL: its checkout here, else a
        clone made first into the clones folder, with a `clone` line per progress event); `base` (default: the
        repository's default branch, or the branch a /tree/<branch> URL names); `branch` (default: the ticket's
        branch name, else one from the notes); `ticket` (a key or URL a connected tracker reads); `notes` (the user's
        words, required without a ticket; `description` is the older name); `attachments` (ids from POST
        /api/attachments). Lines: clone..., card_created, the turn's lines, card_ready {task}; a failure after the
        stream starts ends it with exit {code: 1, error, reason}.

        `repos` [{repo|github, base?}] in place of repo/github/base spans several repositories (design.md section
        20): the first is the card's own; each other gets a worktree on the same branch, linked to the card as `flow
        link` does, and card_created lists them all as `repos` [{name, repo, worktree, base, cloned, primary}].

        `title` names the card (as `flow title` does; its branch is named after it), and `from_chat` is the id of the
        repository chat it is built from (section 37): the card keeps the chat's transcript, and its first planning
        turn is told to start from it.

        `chat_start` (never from a request: repo_chat_build gives it) is a card made from one of a chat's changes: `copy`,
        the start's own copy of the conversation, and `part`, which chat and change the card is and what the chat's
        other changes cover (`flow plan --from-change`). The step that saves such a card also adds it to the chat
        and says `chat_card`; when that step never saved it (the change had a card already, or the command failed
        first), the branch and worktrees made for it are removed again, so a change never leaves a second branch."""
        import flowchats
        import flowmulti
        import flowrepos
        import flowtickets
        body = body or {}
        try:
            repos = flowmulti.entries(body, BRANCH.match)
        except flowmulti.MultiError as e:
            raise ApiError(e.code, str(e), e.reason)
        notes = body.get("notes") if body.get("notes") is not None else body.get("description")
        branch, base, ticket_ref = body.get("branch"), repos[0]["base"], body.get("ticket")
        if notes is not None and not isinstance(notes, str):
            raise ApiError(400, "notes must be text")
        notes = (notes or "").strip()
        title = body.get("title")
        if title is not None and (not isinstance(title, str)
                                  or not 0 < len(" ".join(title.split())) <= flowtickets.CARD_TITLE_MAX):
            raise ApiError(400, "title is text of 1 to %d characters" % flowtickets.CARD_TITLE_MAX)
        chat_file = Path(chat_start["copy"]) if chat_start else None
        if body.get("from_chat") is not None and not chat_start:
            # The chat's transcript as it is now, written out for the card to keep: this start's own copy, outside the
            # chat's folder, which goes away once the card has it (bin/flow plan_started_from).
            if not isinstance(body["from_chat"], str) or not flowchats.REPO_ID.match(body["from_chat"]):
                raise ApiError(404, "no chat %s to build from" % body["from_chat"], "no_chat")
            came = self.repo_chat_now(body["from_chat"])
            folder = flowchats.repo_root(self.work) / flowchats.STARTS
            folder.mkdir(parents=True, exist_ok=True)
            chat_file = folder / ("%s-%s.md" % (came["id"], secrets.token_hex(6)))
            chat_file.write_text(flowchats.transcript_markdown(
                flowchats.repo_public(self.work, came)["title"], flowchats.repo_folder(self.work, came["id"]),
                came.get("session_id")))
        for value, what in ((branch, "branch"), (base, "base")):
            if value is not None and (not isinstance(value, str) or not BRANCH.match(value)):
                raise ApiError(400, "%r is not a %s name flow accepts" % (value, what), "bad_branch")
        own_github = None
        if repos[0]["repo"] is not None:
            main, clone, named_base = self.main_checkout(repos[0]["repo"]), None, None
        else:
            found = flowrepos.parse(repos[0]["github"]) if isinstance(repos[0]["github"], str) else None
            if not found:
                raise ApiError(400, "the card needs repo (a checkout's absolute path) or github (owner/name or its URL)",
                               "bad_repo")
            clone, named_base = "%s/%s" % found[:2], found[2]
            own_github = clone
            here = flowrepos.local_path(found[0], found[1], flowrepos.known(self.work, self.settings(), self.config_dir))
            main = Path(here) if here else None
            clone = None if main else clone
        base = base or named_base
        ticket, unconnected, ref = None, None, None
        if ticket_ref is not None:
            if not isinstance(ticket_ref, str) or not ticket_ref.strip():
                raise ApiError(400, "ticket must be a ticket key or URL")
            ref = ticket_ref.strip()
            source, _ = flowtickets.find(ref)
            if source and not source.connected():
                unconnected = source.name
            if source and source.connected():
                try:
                    ticket = self.ticket(ref)
                    ref = ticket["key"]
                except ApiError as e:
                    if e.reason != "unreachable":  # a wrong ticket or key is worth stopping for; an outage is not
                        raise
        if not ref and not notes:
            raise ApiError(400, "the card needs a ticket or notes on what to build")
        slug = (flowtickets.branch_name(ticket) if ticket else
                re.sub(r"[^a-z0-9]+", "-", (ref or title or notes).lower()).strip("-")[:40].rstrip("-") or "change")
        try:
            group = flowmulti.Card(self, repos[1:], own_github or (flowmulti.github_of(str(main)) if main else None))
            branch = group.branch(main, branch, slug)
        except flowmulti.MultiError as e:
            raise ApiError(e.code, str(e), e.reason)
        uploads = self.turn_attachments(self.work / UPLOADS, body)
        target = None
        if main:
            branch, target = self.card_target(main, branch, slug)
        msg = self.message_file(notes, allow_empty=bool(ref))
        logs = self.work / ".app-logs"

        def work(put):
            here, where, name = main, target, branch
            if clone:
                try:
                    here = Path(self.clone_into(clone, put))
                except flowrepos.RepoError as e:
                    put({"type": "flow", "event": "exit", "code": 1, "error": str(e), "reason": e.reason})
                    return
                try:
                    name, where = self.card_target(here, branch, slug)
                except ApiError as e:
                    put({"type": "flow", "event": "exit", "code": 1, "error": str(e), "reason": e.reason})
                    return
            start = self.card_base(here, base)
            if not start:
                put({"type": "flow", "event": "exit", "code": 1, "reason": "no_base",
                     "error": flowmulti.no_base(here, base)})
                return
            made = group.make(name, put) if group else []
            if made is None:
                return
            r = self.git(["worktree", "add", "--quiet", "-b", name, str(where), start], here)
            if r.returncode != 0:
                group.undo(made)
                put({"type": "flow", "event": "exit", "code": 1,
                     "error": "git worktree add failed: %s" % (r.stderr or r.stdout).strip()[-500:]})
                return
            spans = flowmulti.Card.created(here, where, start, clone, made, own_github) if made else None
            put(dict({"type": "flow", "event": "card_created", "repo": str(here), "branch": name, "base": start,
                      "worktree": str(where), "cloned": bool(clone),
                      "ticket": flowtickets.summary(ticket) if ticket else None, "not_connected": unconnected},
                     **({"repos": spans} if spans else {})))
            args = (["plan", "--turn", "--message-file", msg, "--base-ref", start] + (["--ticket", ref] if ref else []) + uploads
                    + flowmulti.Card.args(made) + (["--title=" + " ".join(title.split())] if title else [])
                    + (["--from-chat", str(chat_file)] if chat_file else [])
                    + (["--from-change", str(chat_start["part"])] if chat_start else []))
            ended = {}
            for line in self.stream(args, where, None, logs / ("new-card-%s-%s.log" % (
                    time.strftime("%Y%m%d-%H%M%S"), secrets.token_hex(3)))):
                if line.get("type") == "flow" and line.get("event") == "exit":
                    ended = line
                put(line)
            task = self.task_for(where)
            if chat_start and not task:
                # The card was never saved, so nothing may be left of it: not its branch, not a worktree.
                self.git(["worktree", "remove", "--force", str(where)], here)
                self.git(["branch", "-D", name], here)
                if made:
                    group.undo(made)
                if not ended.get("code"):
                    put({"type": "flow", "event": "exit", "code": 1, "error": "the card was not made"})
                return
            put({"type": "flow", "event": "card_ready", "task": task})

        # The card's first turn copies each uploaded file into the task; the uploads folder keeps none of them.
        return self.background(work, [msg] + uploads[1::2] + ([str(chat_file)] if chat_file and not chat_start else []))

    def related_pr(self, name, body):
        """POST /api/tasks/<id>/related {pr}: another repository's PR checked out and linked to a review card, as a
        stream (lib/flowmulti.py related_pr)."""
        import flowmulti
        # The request's own mistakes answer at once, before the stream starts.
        try:
            flowmulti.related_check(self, name, body)
        except flowmulti.MultiError as e:
            raise ApiError(e.code, str(e), e.reason)
        return self.background(lambda put: flowmulti.related_pr(self, name, body, put))

    def app_route(self, method, rest, name, body):
        """/api/tasks/<id>/app[/log]: the card's running app, one per repository with a stack (lib/flowmulti.py
        Group over lib/flowpreview.py)."""
        import flowpreview
        try:
            answer = self.apps().route(method, rest, self.task_dir(name), body)
            if method == "POST":
                self.forget_status(name)
            if method == "POST" and (body or {}).get("action") == "stop" and self.card_queue().waiting():
                threading.Thread(target=self.queue_check, daemon=True).start()
            return answer
        except flowpreview.PreviewError as e:
            raise ApiError(e.code, str(e), getattr(e, "reason", None))

    def saved_logins(self, name, body=None):
        """GET|POST /api/tasks/<task>/logins [{logins: [{where, user, password, note}]}]: the test logins the person
        saved for the card's repository (`flow logins`), which the test pass and `flow ui` sign in with; POST replaces
        them. {repo, logins}."""
        d = self.task_dir(name)
        if body is None:
            return self.flow_out(["logins", "--json"], self.worktree(d), name)
        logins = (body or {}).get("logins")
        if not isinstance(logins, list):
            raise ApiError(400, "logins is a list")
        f = self.message_file(json.dumps(logins), allow_empty=False)
        try:
            return self.flow_out(["logins", "--json", "--set-file", f], self.worktree(d), name)
        finally:
            try:
                os.unlink(f)
            except OSError:
                pass

    def try_run(self, name, body):
        """POST /api/tasks/<task>/try {command}: one command in the change's worktree, as the person's login shell runs
        it, for Try it's terminal (a CLI, or what a service or agent is sent). The running slot's URL is in FLOW_URL.
        Output streams as it comes ({event: output, text}), then {event: exit, code}. One command at a time per card;
        it reads no input (an interactive prompt sees end of input), and POST .../try/stop ends it. It never changes
        the stack or the task. {log: true} instead follows the running slot's log (`flow stack logs --follow`), for a
        service, an agent or a job: it runs beside a command, and POST .../try/stop {log: true} ends it."""
        log = bool((body or {}).get("log"))
        command = (body or {}).get("command")
        if log:
            command = "flow stack logs --follow"
        elif not isinstance(command, str) or not command.strip() or "\n" in command.strip() or len(command) > 2000:
            raise ApiError(400, "command is one line of text")
        command = command.strip()
        key = (name, "log" if log else "command")
        d = self.task_dir(name)
        wt = self.worktree(d)
        env = self.command_env(name)
        try:
            state = self.apps().state(d, emit_changes=False)
            url = next((a.get("url") for a in state.get("apps") or [] if a.get("state") == "running" and a.get("url")),
                       None)
        except Exception:  # the terminal works without a running app; FLOW_URL is then unset
            url = None
        if url:
            env["FLOW_URL"] = url
        if flowres.ending(d):
            raise ApiError(409, "Flow is cleaning up after this card", "busy")
        with self._lock:
            old = self._tries.get(key)
            if old is not None and old.poll() is None:
                raise ApiError(409, "the log is already followed here" if log else "a command is still running here; stop it first")
            shell = os.environ.get("SHELL") or "/bin/sh"
            # `flow stack` as flowpreview runs it (FLOW_STACK_BIN replaces it in tests).
            stack = [env["FLOW_STACK_BIN"]] if env.get("FLOW_STACK_BIN") else self.flow_cmd + ["stack"]
            argv = stack + ["logs", "--follow"] if log else [shell, "-lc", command]
            proc = subprocess.Popen(argv, cwd=str(wt), env=env, stdin=subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)
            self._tries[key] = proc
        beside = flowres.beside(d, proc.pid)
        threading.Thread(target=lambda: (proc.wait(), beside.release()), daemon=True).start()

        def lines():
            yield {"type": "flow", "event": "started", "command": command, "cwd": str(wt), "url": url}
            try:
                for raw in iter(proc.stdout.readline, b""):
                    yield {"type": "flow", "event": "output", "text": raw.decode("utf-8", "replace").rstrip("\n")}
                code = proc.wait()
            finally:
                if proc.poll() is None:
                    # The app went away mid-command: it is ended, not left running unseen.
                    try:
                        os.killpg(proc.pid, signal.SIGTERM)
                    except OSError:
                        pass
                    proc.wait()
            with self._lock:
                stopped = getattr(proc, "flow_stopped", False)
                if self._tries.get(key) is proc:
                    del self._tries[key]
            yield {"type": "flow", "event": "exit", "code": code, "stopped": stopped}
        return lines()

    def try_stop(self, name, body=None):
        """POST /api/tasks/<task>/try/stop [{log: true}]: ends the command Try it's terminal runs, or the log it
        follows (its whole process group)."""
        with self._lock:
            proc = self._tries.get((name, "log" if (body or {}).get("log") else "command"))
        if proc is None or proc.poll() is not None:
            return {"result": "not running"}
        proc.flow_stopped = True
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGKILL):
            try:
                os.killpg(proc.pid, sig)
            except OSError:
                break
            try:
                proc.wait(timeout=3)
                break
            except subprocess.TimeoutExpired:
                continue
        return {"result": "stopped"}

    def app_mocks(self, name):
        """GET /api/tasks/<id>/app/mocks: what the mocks of each repository's running slot received (`flow stack mocks
        <slot> --json` in its worktree, lib/flowmocks.py), as {mocks: [{repo, slot, stack, name, recipe, url, running,
        stands_for, received, count, inbox?, issuer?, ...}], errors: [{repo, error}]}."""
        import flowpreview
        group = self.apps()
        state = group.state(self.task_dir(name), emit_changes=False)
        found, errors = [], []
        for a in state.get("apps") or []:
            if a.get("state") != "running" or a.get("slot") is None or not a.get("worktree"):
                continue
            code, out, err = group.preview.run(["mocks", str(a["slot"]), "--json"], a["worktree"], timeout=60)
            try:
                data = json.loads(out.strip().splitlines()[-1]) if code == 0 else None
            except (ValueError, IndexError):
                data = None
            if not isinstance(data, dict):
                errors.append({"repo": a.get("repo"), "error": flowpreview.reason(err + out, code)})
                continue
            for m in data.get("mocks") or []:
                if isinstance(m, dict):
                    found.append(dict(m, repo=a.get("repo"), slot=data.get("slot", a["slot"]),
                                      stack=data.get("stack")))
        return {"mocks": found, "errors": errors}

    def apps(self):
        """The cards' running apps (one flowmulti.Group over flowpreview), made on first use."""
        import flowmulti
        import flowpreview
        with self._lock:
            if self._apps is None:
                self._apps = flowmulti.Group(flowpreview.Preview(self.flow_cmd, self.work, env=self.command_env),
                                             self.config_dir)
                # An app the service starts for the person gets room made first, as Flow's own start does.
                self._apps.preview.room = lambda task_dir, wt: [
                    x["title"] for x in self.app_room(Path(task_dir).name, wt)["stopped"]]
        return self._apps

    # ---------------------------------------------------------------------------------------- machines

    def machines(self, fresh=False):
        """GET /api/machines: `flow machines --json` (lib/flowmachines.py), kept MACHINES_MAX_AGE seconds while Flow's
        links here stay the same (install_stamp: This Mac's doctor answer goes with them). Each other machine comes
        with `update`, where its Flow stands against this one's, and every read updates the ones that are behind it
        (flowmachines.Updates). While one is still to be updated (cards run there, it isn't reached, a try failed),
        the service reads them again on its own (watch_machines), so it is updated once it can be, with no one
        looking."""
        import flowmachines
        if fresh:
            with self._lock:
                self._cache.pop("machines", None)
        data = self.cached("machines", install_stamp(), lambda: self.flow_json(
            ["machines", "--json"], self.work if self.work.is_dir() else Path.home(),
            timeout=flowmachines.PROBE_TIMEOUT + flowmachines.REACH_TIMEOUT + 30), MACHINES_MAX_AGE)
        updates = self.machine_updates()
        shown = updates.shown(data)
        if updates.pending():
            self.watch_machines()
        return shown

    def check_machines(self):
        """As the service starts (and so after the app updated): the machines read once, so one behind this Flow is
        updated without anyone opening Machines."""
        def run():
            try:
                self.machines(fresh=True)
            except Exception as e:  # noqa: BLE001 - the next read of the machines tries again
                print("flow home: the machines were not checked: %s" % e, file=sys.stderr, flush=True)
        threading.Thread(target=run, daemon=True, name="flow-machines-check").start()

    def machine_updates(self):
        """The other machines' Flow kept on this one's (lib/flowmachines.py Updates): one update per machine at a time,
        each `flow machine update` run by this service, its log in .app-logs."""
        import flowmachines
        with self._lock:
            if self._updates is None:
                self._updates = flowmachines.Updates(self.update_lines, self.machine_updated)
            return self._updates

    def update_lines(self, host, flags):
        """`flow machine update <host> --json <flags>`, as its lines come."""
        log = "machine-update-%s-%s.log" % (re.sub(r"[^A-Za-z0-9_.-]", "_", host), time.strftime("%Y%m%d-%H%M%S"))
        return self.stream(["machine", "update", host, "--json"] + list(flags),
                           self.work if self.work.is_dir() else Path.home(), None, self.work / ".app-logs" / log)

    def machine_updated(self, host, end):
        """After an update of a machine's Flow ended: the machines are read afresh (its new Flow), a failure goes to
        this service's log (the person sees plain words: `update`), and the cards waiting for it start."""
        import flowmachines
        with self._lock:
            self._cache.pop("machines", None)
        if not end.get("ok") and not end.get("running"):
            print("flow home: %s's Flow was not updated: %s" % (host, flowmachines.last_line(end.get("error"))),
                  file=sys.stderr, flush=True)
        if self.card_queue().waiting():
            threading.Thread(target=self.queue_check, daemon=True).start()

    def add_machine(self, body):
        """POST /api/machines {host, with_ngrok?, sync?, data?}: `flow machine add <host> --json` as a stream."""
        import flowmachines
        body = body or {}
        host = body.get("host")
        if not flowmachines.valid_host(host):
            raise ApiError(400, "the body needs host: a name ssh takes (as in ~/.ssh/config, or user@address)")
        args = ["machine", "add", host, "--json"] + (["--with-ngrok"] if body.get("with_ngrok") else []) + \
            (["--no-sync"] if body.get("sync") is False else []) + (["--no-data"] if body.get("data") is False else [])
        lines = self.stream(args, self.work if self.work.is_dir() else Path.home(), None,
                            self.work / ".app-logs" / ("machine-add-%s.log" % time.strftime("%Y%m%d-%H%M%S")))

        def then():
            for line in lines:
                yield line
            with self._lock:
                self._cache.pop("machines", None)
        return then()

    def update_machine(self, host, body):
        """POST /api/machines/<host>/update {force?, auto?}: Update now (Update anyway with force; Try now with auto,
        the update Flow makes by itself), `flow machine update <host> --json` as a stream that ends with
        machine_updated {ok, commit?, error?, running?, ...} (running: the cards that stopped it, without force). One
        update per machine at a time: asked while one runs there, it follows that one."""
        import flowmachines
        if host == flowmachines.LOCAL or not flowmachines.valid_host(host):
            raise ApiError(400, "name another machine's host")
        body = body or {}
        return self.machine_updates().run(host, force=bool(body.get("force")), auto=bool(body.get("auto"))).follow()

    def forget_machine(self, host):
        """DELETE /api/machines/<host>: `flow machines forget <host> --json`."""
        import flowmachines
        if host == flowmachines.LOCAL or not flowmachines.valid_host(host):
            raise ApiError(400, "name another machine's host")
        r = self.flow(["machines", "forget", host, "--json"], self.work if self.work.is_dir() else Path.home(),
                      timeout=30)
        try:
            out = json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, (r.stderr or r.stdout).strip()[-500:] or "flow machines forget failed")
        if r.returncode != 0:
            raise ApiError(out.get("code") or 409, out.get("error") or "flow machines forget failed")
        with self._lock:
            self._cache.pop("machines", None)
        return out

    def machine_home(self, host):
        """POST /api/machines/<host>/home: `flow machine home <host> --json`, what the app forwards."""
        import flowmachines
        if host == flowmachines.LOCAL or not flowmachines.valid_host(host):
            raise ApiError(400, "name another machine's host")
        r = self.flow(["machine", "home", host, "--json"], self.work if self.work.is_dir() else Path.home(),
                      timeout=120)
        if r.returncode != 0:
            raise ApiError(502, flow_error(r), "unreachable")
        return json.loads(r.stdout.strip().splitlines()[-1])

    def placement(self, query):
        """GET /api/placement?repos=a,b[&fresh=1]: where a card with these repositories would run, and why."""
        import flowmachines
        repos = [r for v in query.get("repos") or [] for r in v.split(",") if r.strip()]
        if not repos:
            raise ApiError(400, "repos= names the card's repositories (owner/name, comma separated)")
        return flowmachines.place(self.machines(query.get("fresh", ["0"])[0] in ("1", "true"))["machines"], repos)

    def new_card(self, body):
        """POST /api/cards: `machine` picks where the card runs: this machine when it is left out or "local", a
        machine's host, or "auto", where flow chooses (lib/flowmachines.py place). A card placed elsewhere is made by
        that machine's service, reached over SSH, and its lines stream back here. "auto" with no room anywhere
        answers 202 {queued, placement}: the card starts when a slot frees up. A machine named while its Flow is being
        updated answers 202 {queued, placement: null}: the card starts there once the update ends."""
        import flowmachines
        import flowmulti
        body = dict(body or {})
        machine = body.pop("machine", None)
        if machine in (None, "", flowmachines.LOCAL):
            return 200, self.create_card(body)
        if not isinstance(machine, str) or not (machine == "auto" or flowmachines.valid_host(machine)):
            raise ApiError(400, "machine is \"auto\", \"local\", or a machine's host")
        placed = None
        if machine == "auto":
            try:
                flowmulti.entries(body)
            except flowmulti.MultiError as e:
                raise ApiError(e.code, str(e), e.reason)
            if not body.get("ticket") and not (body.get("notes") or body.get("description") or "").strip():
                raise ApiError(400, "the card needs a ticket or notes on what to build")
            repos, local_only, here = flowmachines.card_repos(body, flowmulti.github_of)
            placed = flowmachines.place(self.machines()["machines"], repos, local_only, here)
            if placed["choice"] is None:
                if not placed["queued"]:
                    raise ApiError(409, placed["reason"], "no_machine")
                entry = self.card_queue().add(body, placed["repos"], placed["reason"])
                self.watch_machines()
                return 202, {"queued": dict(flowmachines.public(entry), position=entry["position"]),
                             "placement": placed}
            machine = placed["choice"]
        elif machine not in [m["id"] for m in self.machines()["machines"]]:
            raise ApiError(404, "no machine %s; add it first (POST /api/machines)" % machine)
        else:
            run = self.machine_updates().busy(machine)
            if run is not None:
                # Its Flow is being updated: the card waits for that in the queue, with Cancel, and starts there after.
                repos, _, _ = flowmachines.card_repos(body, flowmulti.github_of)
                entry = self.card_queue().add(body, [flowmachines.repo_name(r) for r in repos], "%s is updating its "
                                              "Flow%s" % (machine, " to %s" % run.to if run.to else ""), on=machine)
                self.watch_machines()
                return 202, {"queued": dict(flowmachines.public(entry), position=entry["position"]), "placement": None}
        first = {"type": "flow", "event": "placed", "machine": machine, "auto": placed is not None,
                 "reason": placed["reason"] if placed else None}
        lines = self.create_card(body) if machine == flowmachines.LOCAL else self.remote_card(machine, body)

        def all_lines():
            yield first
            for line in lines:
                yield line
        return 200, all_lines()

    def follow_to(self, host, body):
        """What a card placed on `host` takes from here, sent first (`flow machine prepare`, design.md section 13): the
        private folder, and the data of each of its stacks that placement says is missing there. Its `following`
        lines are the card's progress; nothing in it stops the card (a stream that fails ends in a `done` line with
        ok false)."""
        import flowmachines
        import flowmulti
        repos, _, here = flowmachines.card_repos(body, flowmulti.github_of)
        placed = flowmachines.place(self.machines()["machines"], repos, None, here)
        there = next((m for m in placed["machines"] if m["id"] == host), None) or {}
        data = (there.get("follow") or {}).get("data") or []
        args = ["machine", "prepare", host, "--json"] + (["--data", ",".join(data)] if data else [])
        for line in self.stream(args, self.work if self.work.is_dir() else Path.home(), None,
                                self.work / ".app-logs" / ("prepare-%s.log" % time.strftime("%Y%m%d-%H%M%S"))):
            if line.get("event") != "exit":
                yield line
            elif line.get("code"):
                yield {"type": "flow", "event": "following", "machine": host, "step": "done", "ok": False,
                       "notes": [(line.get("error") or "exit %s" % line.get("code"))[-300:]]}

    def remote_card(self, host, body):
        """A New card made by another machine's service (`flow machine call <host> POST /api/cards`), its lines
        streamed back with `machine` on card_created and card_ready. What it takes from here is sent first
        (follow_to); a repository that machine has no checkout of is cloned there as it makes the card."""
        import flowmachines
        import flowmulti
        try:
            there = flowmachines.for_remote(body, flowmulti.github_of)
        except flowmachines.PlaceError as e:
            raise ApiError(e.code, str(e), e.reason)
        path = self.message_file(json.dumps(there))

        def tagged():
            # Made on the Flow there now: after an update running there, and before any of Flow's own starts.
            with self.machine_updates().card_start(host):
                for line in self.follow_to(host, body):
                    yield line
                lines = self.stream(["machine", "call", host, "POST", "/api/cards", "--body-file", path],
                                    self.work if self.work.is_dir() else Path.home(), None,
                                    self.work / ".app-logs" / ("remote-card-%s.log" % time.strftime("%Y%m%d-%H%M%S")),
                                    cleanup=[path])
                held = None
                for line in lines:
                    if held is not None:
                        yield held
                    if line.get("event") in ("card_created", "card_ready"):
                        line = dict(line, machine=host)
                    held = line
            # The last line is the ssh call's own end: a success says nothing the card's lines did not, a failure
            # (ssh, or flow there) is kept with the machine named.
            if held is not None and not (held.get("event") == "exit" and held.get("code") == 0):
                yield dict(held, machine=host, reason=held.get("reason") or "remote") if held.get("event") == "exit" \
                    else held
        return tagged()

    # ---------------------------------------------------------------------------------------- the queue

    def card_queue(self):
        import flowmachines
        return flowmachines.Queue(self.work / ".card-queue.json")

    def queue(self):
        """GET /api/queue: the cards waiting for room, and the ones that left the queue (started, failed)."""
        import flowmachines
        cards = [c for c in self.card_queue().cards() if c.get("state") != "cancelled"][-50:]
        return {"cards": [flowmachines.public(c) for c in cards]}

    def queue_cancel(self, qid):
        import flowmachines
        try:
            return flowmachines.public(self.card_queue().cancel(qid))
        except flowmachines.PlaceError as e:
            raise ApiError(e.code, str(e), e.reason)

    def watch_machines(self):
        """The service's own read of the machines, every MACHINES_CHECK seconds while something waits on them, so
        nothing waits for the app to look: a queued card (queue_check starts the oldest that has room now; a stopped
        app looks at once), and another machine whose Flow is still to be updated (Updates.pending), which the read
        updates as soon as update_plan says it can be: nothing running there, never onto an older Flow. It ends once
        nothing waits, and whatever waits next starts it again (a card queued, a read that leaves a machine pending)."""
        def waits():
            return bool(self.card_queue().waiting() or (self._updates is not None and self._updates.pending()))

        def loop():
            while True:
                with self._lock:
                    if not waits():
                        self._machines_watch = None
                        return
                time.sleep(MACHINES_CHECK)
                try:
                    if self.card_queue().waiting():
                        self.queue_check()
                    else:
                        self.machines(fresh=True)
                except Exception as e:  # noqa: BLE001 - the next read tries again
                    print("flow home: the machines were not read: %s" % e, file=sys.stderr, flush=True)
        with self._lock:
            if self._machines_watch is None:
                self._machines_watch = threading.Thread(target=loop, daemon=True, name="flow-machines-watch")
                self._machines_watch.start()

    def queue_check(self):
        """POST /api/queue/check: starts the oldest queued card that now has room somewhere, at most one per check
        (a card takes no slot until its app starts, so each check places one). {started: [{id, machine}], waiting}."""
        import flowmachines
        import flowmulti
        q = self.card_queue()
        if not q.waiting() or not self._queue_lock.acquire(False):
            return {"started": [], "waiting": len(q.waiting())}
        started = []
        try:
            machines = self.machines(fresh=True)["machines"]
            for entry in q.waiting():
                if entry.get("on"):
                    # The machine the person chose, once its Flow is no longer being updated.
                    if self.machine_updates().busy(entry["on"]):
                        continue
                    choice, reason = entry["on"], entry.get("reason")
                else:
                    repos, local_only, here = flowmachines.card_repos(entry["body"], flowmulti.github_of)
                    placed = flowmachines.place(machines, repos, local_only, here)
                    if placed["choice"] is None:
                        q.update(entry["id"], reason=placed["reason"])
                        continue
                    choice, reason = placed["choice"], placed["reason"]
                if not q.claim(entry["id"]):
                    continue
                q.update(entry["id"], machine=choice, reason=reason)
                self.start_queued(entry, choice)
                started.append({"id": entry["id"], "machine": choice})
                break
        finally:
            self._queue_lock.release()
        return {"started": started, "waiting": len(q.waiting())}

    def start_queued(self, entry, machine):
        """Makes a queued card on the machine with room, following its lines in a thread: card_ready marks it
        started with its task, a failure marks it failed."""
        import flowmachines
        q = self.card_queue()
        try:
            lines = self.create_card(entry["body"]) if machine == flowmachines.LOCAL else \
                self.remote_card(machine, entry["body"])
        except ApiError as e:
            q.update(entry["id"], state="failed", error=str(e))
            return

        def follow():
            task, error = None, None
            log = self.work / ".app-logs" / ("queued-%s.log" % entry["id"])
            log.parent.mkdir(parents=True, exist_ok=True)
            with open(str(log), "a") as out:
                for line in lines:
                    out.write(json.dumps(line) + "\n")
                    if line.get("event") == "card_ready":
                        task = line.get("task")
                    elif line.get("event") == "exit" and line.get("code") and not task:
                        error = line.get("error") or "exit %s" % line.get("code")
            if task:
                q.update(entry["id"], state="started", task=task)
            else:
                q.update(entry["id"], state="failed", error=(error or "the card was not made")[-500:])
        threading.Thread(target=follow, daemon=True).start()

    def task_for(self, worktree):
        for state_file in self.cards():
            try:
                if json.loads(state_file.read_text()).get("worktree") == str(worktree):
                    return state_file.parent.name
            except (OSError, ValueError):
                continue
        return None

    # ---------------------------------------------------------------------------------------- agent browser
    # A headless Chrome the service owns, with its own profile and a debugging port. While it runs, every command
    # the service starts uses it (FLOW_BROWSER=cdp-local), and the app shows its pages in the live pane through the
    # same endpoint. Without it, commands use the browser machine.json names, as in a terminal.

    def browser_executable(self):
        override = os.environ.get("FLOW_AGENT_CHROME")
        if override:
            return override
        home = os.path.expanduser("~")
        for app in ("/Applications", os.path.join(home, "Applications")):
            exe = os.path.join(app, "Google Chrome.app", "Contents", "MacOS", "Google Chrome")
            if os.access(exe, os.X_OK):
                return exe
        if sys.platform != "darwin":
            # Linux: Google Chrome or Chromium from the system's packages.
            for name in LINUX_CHROMES:
                exe = shutil.which(name)
                if exe:
                    return exe
        found = []
        for pattern in ("chromium-*/chrome-mac*/Chromium.app/Contents/MacOS/Chromium",
                        "chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
                        "chromium-*/chrome-linux*/chrome"):
            found += [str(p) for p in Path(home, "Library", "Caches", "ms-playwright").glob(pattern)]
            found += [str(p) for p in Path(home, ".cache", "ms-playwright").glob(pattern)]
        found = [p for p in found if os.access(p, os.X_OK)]
        return max(found, key=lambda p: int(re.search(r"chromium-(\d+)", p).group(1))) if found else None

    def browser_state_file(self):
        return self.browser_dir / "state.json" if self.browser_dir else None

    def browser_answers(self, endpoint, timeout=1.0):
        import urllib.request
        try:
            with urllib.request.urlopen(endpoint + "/json/version", timeout=timeout) as r:
                return json.loads(r.read().decode() or "{}")
        except (OSError, ValueError):
            return None

    def owns(self, pid, profile):
        """Whether process `pid` is the agent browser this service started: its command line names our profile, so
        a reused pid or a Chrome someone else started is never taken for it."""
        try:
            r = subprocess.run(["ps", "-p", str(int(pid)), "-o", "command="], capture_output=True, text=True, timeout=5)
        except (OSError, ValueError, subprocess.SubprocessError):
            return False
        return r.returncode == 0 and ("--user-data-dir=%s" % profile) in r.stdout

    def browser_status(self):
        path = self.browser_state_file()
        if not path or not path.exists():
            return {"running": False, "endpoint": None}
        try:
            state = json.loads(path.read_text())
            if not flowpid.alive(state["pid"]):
                return {"running": False, "endpoint": None}
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return {"running": False, "endpoint": None}
        if not self.owns(state["pid"], state.get("profile") or ""):
            return {"running": False, "endpoint": None}
        version = self.browser_answers(state["endpoint"])
        if version is None:
            return {"running": False, "endpoint": None}
        return dict(state, running=True, browser=version.get("Browser"),
                    websocket=version.get("webSocketDebuggerUrl"))

    def browser_start(self):
        if not self.browser_dir:
            raise ApiError(501, "this service has no agent browser")
        with self._browser_lock:
            live = self.browser_status()
            if live["running"]:
                return live
            exe = self.browser_executable()
            if not exe:
                raise ApiError(409, "no Chrome to run the agent browser: install Google Chrome, or run "
                                    "`npx playwright install chromium`")
            import socket
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            profile = self.browser_dir / "profile"
            profile.mkdir(parents=True, exist_ok=True)
            log = open(str(self.browser_dir / "browser.log"), "w")
            proc = subprocess.Popen([exe, "--headless=new", "--remote-debugging-address=127.0.0.1",
                                     "--remote-debugging-port=%d" % port, "--user-data-dir=%s" % profile,
                                     "--no-first-run", "--no-default-browser-check", "--window-size=1280,800",
                                     # A throwaway profile: never the macOS keychain (no "Keychain Not Found" or
                                     # "wants to use your confidential information" prompts) and no OS password store.
                                     "--use-mock-keychain", "--password-store=basic",
                                     "about:blank"], stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                    start_new_session=True)
            threading.Thread(target=proc.wait, daemon=True).start()
            endpoint = "http://127.0.0.1:%d" % port
            deadline = time.time() + 20
            while time.time() < deadline:
                if proc.poll() is not None:
                    raise ApiError(500, "the agent browser exited at once (code %s); see %s"
                                   % (proc.returncode, self.browser_dir / "browser.log"))
                if self.browser_answers(endpoint, 0.5) is not None:
                    break
                time.sleep(0.2)
            else:
                os.killpg(proc.pid, signal.SIGTERM)
                raise ApiError(500, "the agent browser did not open its debugging port")
            self.browser_state_file().write_text(json.dumps({"pid": proc.pid, "port": port, "endpoint": endpoint,
                                                             "executable": exe, "profile": str(profile),
                                                             "started": time.time()}) + "\n")
            return self.browser_status()

    def browser_stop(self):
        live = self.browser_status()
        if live["running"]:
            try:
                os.killpg(int(live["pid"]), signal.SIGTERM)
            except OSError:
                try:
                    os.kill(int(live["pid"]), signal.SIGTERM)
                except OSError:
                    pass
        path = self.browser_state_file()
        if path and path.exists():
            path.unlink()
        return {"running": False, "endpoint": None, "stopped": bool(live["running"])}

    # ---------------------------------------------------------------------------------------- replay
    # A browser test played again in Flow's browser, from its recording (design.md section 41, bin/flow cmd_replay,
    # lib/flowplay.py). One user of the browser at a time: no replay while a test pass or a chat turn uses it.

    def replay_view(self, name, terminal=False):
        """GET /api/tasks/<task>/replay?terminal=1: whether replays are offered here, each test with its last replay, and
        the card's replay now (lib/flowplay.py view). `terminal`: the app asking can open one for a test that runs
        commands; one that doesn't say so is from before those, and is told such a test can't be replayed."""
        import flowplay
        import flowreplay
        d = self.task_dir(name)
        return flowplay.view(d, flowreplay, self.browser_dir, name, offered=bool(self.browser_dir),
                             why_not="cant_replay.no_browser", terminal=terminal)

    def replay_terminal(self, name, body):
        """POST /api/tasks/<task>/replay/terminal {scenario}: how the app starts the replay of a test that runs commands,
        in the terminal it opened for it on this machine: {argv, cwd}, `flow replay <task> <ID> --stay` with the settings
        this service runs with (never a token). Nothing starts here, but Flow's browser when the test has page steps too.
        Refused as replay_start is, with the reason's code."""
        import flowplay
        import flowproof
        import flowreplay
        d = self.task_dir(name)
        sid = (body or {}).get("scenario") if isinstance(body, dict) else None
        if not isinstance(sid, str) or not SCENARIO_ID.match(sid):
            raise ApiError(400, "scenario is one test's id, such as \"T2\"")
        wt = self.worktree(d)
        rec = flowplay.recording(d, sid, flowreplay, flowproof.read(d), wt, page=bool(self.browser_dir))
        if isinstance(rec, str):
            raise ApiError(409, flowreasons.terminal(rec), refusal=rec)
        if self.browser_dir and any(p["kind"] == "page" for p in flowplay.parts(rec)):
            self.browser_start()
        env = self.command_env(name)
        own = ["%s=%s" % (k, env[k]) for k in sorted(env) if k.startswith("FLOW_") and k not in TERMINAL_LEAVES
               and not re.search(r"token|secret|password|key", k, re.I)]
        return {"argv": ["/usr/bin/env"] + own + self.flow_cmd + ["replay", name, sid, "--stay"], "cwd": str(wt)}

    def replay_start(self, name, body):
        """POST /api/tasks/<task>/replay {scenario}: plays that test again in Flow's browser (`flow replay <task>
        <ID>`), started detached: its steps arrive as `replay` events. A replay playing in the browser, on this card or
        another, is stopped first. Beside a test pass or a chat turn using the browser it waits for that, said once
        (bin/flow replay_play). Refused with why as a reason code (cant_replay.*, the one the view gives the test): 404
        when it has no recording (no steps were recorded, or its commands need a terminal: replay_terminal), 409 when its recording
        can't be replayed or this Flow has no browser of its own. One whose last run left no steps plays an earlier run's,
        when the card still has them (lib/flowearlier.py)."""
        import flowearlier
        import flowplay
        import flowreplay
        import flowscenarios
        d = self.task_dir(name)
        sid = (body or {}).get("scenario") if isinstance(body, dict) else None
        if not isinstance(sid, str) or not SCENARIO_ID.match(sid):
            raise ApiError(400, "scenario is one test's id, such as \"T2\"")
        rec = flowreplay.load(d / flowreplay.FOLDER / ("%s.json" % sid))
        if rec is None or not rec["replayable"]:
            # Its last run left no steps to play: an earlier run's, when the card still has them.
            rec = flowearlier.steps(d, sid, flowscenarios.registry(d)) or rec
        if rec is None:
            code = flowplay.no_recording(d, sid)
            # Its commands play in a terminal the app opens (replay_terminal), which an app that asks here hasn't.
            code = flowplay.NOT_BROWSER if code == flowplay.NO_COMMANDS else code
            raise ApiError(404, flowreasons.terminal(code), "no_recording", refusal=code)
        if not rec["replayable"]:
            raise ApiError(409, flowreasons.terminal(rec["reason"]), "not_replayable", refusal=rec["reason"])
        if not self.browser_dir:
            raise ApiError(409, flowreasons.terminal("cant_replay.no_browser"), "no_browser",
                           refusal="cant_replay.no_browser")
        self.browser_start()
        wt = self.worktree(d)
        proc = self.start_command("replay", ["replay", name, sid], wt, "work", name,
                                  log=self.app_log(d, "replay-%s" % sid))
        return {"started": "replay", "scenario": sid, "pid": proc.pid}

    def replay_stop(self, name, body):
        """POST /api/tasks/<task>/replay/stop {take_over?}: ends the card's replay at once where it is, the page left
        as it is (`flow replay --stop`). With take_over, Pause and take over: the browser is the person's from there,
        and Flow's own test runs wait until they close the replay (this again, which then ends their turn); with
        `scenario` too, a replay of that test that already ended is taken over where it left its page. Answers
        {result: taken_over | stopped | closed | not running}."""
        d = self.task_dir(name)
        take = isinstance(body, dict) and body.get("take_over") is True
        sid = body.get("scenario") if isinstance(body, dict) else None
        if sid is not None and not (isinstance(sid, str) and SCENARIO_ID.match(sid)):
            raise ApiError(400, "scenario is one test's id, such as \"T2\"")
        r = self.flow(["replay", name] + ([sid] if sid else []) + ["--stop", "--json"]
                      + (["--take-over"] if take else []), d, task=name, timeout=60)
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "the replay did not stop: %s" % (r.stderr or r.stdout).strip()[-300:])

    # ---------------------------------------------------------------------------------------- routing

    # ---------------------------------------------------------------------------------------- the record

    def record(self, repo=None, query=None):
        """GET /api/record?repo=&q=: the living record across cards (design.md section 19): the store's cards
        (finished ones included, kept in the private folder) and every card in progress, by its status. {query, repo,
        cards: [{card, kind, title, repo, ticket, branch, pr, merge_commit, saved, live, summary}], hits: [{kind:
        behaviour|decision|evidence, id, uid, card, title, repo, pr, merge_commit, score, at, entity; a behaviour's
        also lineage and later: [{uid, relation, why, at}]}]}."""
        import flowrecord
        stores, live = self.record_sources(repo)
        cards = {c["card"]: c for c in flowrecord.load_cards(stores)}
        cards.update({c["card"]: c for c in live})
        # Cards in progress first, then the store's, newest first.
        found = sorted(cards.values(), key=lambda c: c.get("saved") or "", reverse=True)
        found.sort(key=lambda c: not c.get("live"))
        # A card across repositories names them all (design.md section 20).
        return {"query": query or "", "repo": repo, "cards": [dict(flowrecord.card_summary(c), **(
                    {"repos": c["repos"]} if c.get("repos") else {})) for c in found],
                "hits": flowrecord.search(found, query or "")}

    def record_sources(self, repo=None):
        """The record stores of `repo` (every repository's without one) and its cards in progress, by their status,
        each with what the store already keeps of it (merge commit, when it was saved)."""
        import flowrecord
        stores = flowrecord.repo_stores(self.config_dir, repo) if self.config_dir else []
        dirs = self.cards()
        live = {}

        def one(state_file):
            name = state_file.parent.name
            try:
                s = self.status(name, max_age=30)
            except (ApiError, OSError, ValueError, subprocess.SubprocessError):
                return
            rec = s.get("record") or {}
            spans = [{"name": r.get("name"), "repo": r.get("repo")} for r in s.get("repos") or []] \
                if len(s.get("repos") or []) > 1 else []
            # A card across repositories is in each one's record (design.md section 20).
            if rec.get("summary") and any(flowrecord.repo_matches(r, repo)
                                          for r in [rec.get("repo")] + [x["repo"] for x in spans]):
                live[name] = dict(flowrecord.live_card(name, s), **({"repos": spans} if spans else {}))
        threads = [threading.Thread(target=one, args=(f,)) for f in dirs]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        out = []
        for name, card in sorted(live.items()):
            stored = next((c for c in (flowrecord.stored_card(s, name) for s in stores) if c), None) or {}
            out.append(dict(card, **{k: stored.get(k) for k in ("merge_commit", "saved", "first_saved")}))
        return stores, out

    def record_recent(self, repo=None, since=None, limit=None):
        """GET /api/record/recent?repo=&since=&limit=: what changed in the team's thinking, newest first, conflicts
        first, across the store's cards and every card in progress (a card across repositories in each of them):
        {repo, cards, items: [{kind: conflict|decision|change|stale, uid, card, at, question, entity, other?,
        settles, stale_at?}], more} (lib/flowrecord.py recent)."""
        import flowrecord
        if since is not None and not re.fullmatch(r"\d{4}-\d{2}-\d{2}([T ][\d:.]+)?Z?", since):
            raise ApiError(400, "since is a date or time, such as 2026-12-01 or 2026-12-01T09:00:00")
        try:
            limit = int(limit) if limit not in (None, "") else flowrecord.RECENT_LIMIT
        except ValueError:
            raise ApiError(400, "limit is a number")
        if not 1 <= limit <= flowrecord.RECENT_MAX:
            raise ApiError(400, "limit is between 1 and %d" % flowrecord.RECENT_MAX)
        stores, live = self.record_sources(repo)
        cards = {c["card"]: c for c in flowrecord.load_cards(stores)}
        cards.update({c["card"]: c for c in live})
        items, more = flowrecord.recent(list(cards.values()), flowrecord.load_index(stores, live), since, limit)
        named = {i["card"] for i in items} | {(i.get("other") or {}).get("card") for i in items}
        return {"repo": repo, "cards": [dict(flowrecord.card_summary(c), **({"repos": c["repos"]} if c.get("repos")
                                                                            else {}))
                                        for name, c in sorted(cards.items()) if name in named],
                "items": items, "more": more}

    def record_behaviour(self, repo, uid):
        """GET /api/record/behaviour?repo=&uid=: a behaviour's history across cards, from the stores' index and the
        cards in progress: {behaviour, timeline} (lib/flowrecord.py behaviour_history)."""
        import flowrecord
        if not isinstance(uid, str) or not re.fullmatch(r"[A-Za-z0-9._@-]+/[^/]+", uid):
            raise ApiError(400, "uid is a behaviour's <card>/<id>")
        stores, live = self.record_sources(repo)
        found = flowrecord.behaviour_history(flowrecord.load_index(stores, live), uid)
        if found is None:
            raise ApiError(404, "no behavior %s in the record" % uid)
        return found

    def record_media(self, repo, card, path):
        """GET /api/record/media?repo=&card=&path=: the store's copy of a card's screenshot or video, by the
        task-folder path its evidence names, so a finished card's media show after its task folder is gone. Only
        files in the store's media folder; flow home serves the bytes."""
        import flowrecord
        return flowrecord.media_file(flowrecord.repo_stores(self.config_dir, repo) if self.config_dir else [],
                                     card, path)

    def record_add(self, body, flag):
        """Runs `flow record --add-decision|--add-evidence` in the task's worktree and gives back what it recorded."""
        body = body or {}
        name = body.get("task")
        if not isinstance(name, str) or not name:
            raise ApiError(400, "the body names its task")
        d = self.task_dir(name)
        wt = self.worktree(d)
        fields = {k: v for k, v in body.items() if k != "task"}
        shot = fields.get("screenshot")
        if shot is not None:
            import flowattach
            if not isinstance(shot, str) or os.path.isabs(shot) or ".." in shot.split("/"):
                raise ApiError(400, "screenshot is an attachment id, or a path in the task folder")
            if "/" not in shot:
                try:
                    fields["screenshot"] = flowattach.find(d, shot)["path"]
                except flowattach.AttachError as e:
                    raise ApiError(404, str(e), e.reason)
        path = self.message_file(json.dumps(fields))
        try:
            return self.flow_record([flag, path], wt, name)
        finally:
            os.unlink(path)

    def record_keep(self, body):
        """POST /api/decisions/keep {task, id, key?}: Keep it, or Fine as is, on a choice made without the person
        (`flow record --keep`, app/docs/shapes-decisions.md): it leaves Worth a second look while it stays as it is.
        `key` is the decision as the person saw it; a decision that changed since is refused. Gives {id, key, at}."""
        body = body or {}
        name, did, key = body.get("task"), body.get("id"), body.get("key")
        if not isinstance(name, str) or not name:
            raise ApiError(400, "the body names its task")
        if not isinstance(did, str) or not did:
            raise ApiError(400, "the body names the decision to keep")
        if key is not None and not isinstance(key, str):
            raise ApiError(400, "key is the decision's key as it was shown")
        d = self.task_dir(name)
        return self.flow_record(["--keep", did] + (["--key", key] if key else []), self.worktree(d), name)

    def record_link(self, body):
        """POST /api/record/link {task, again?}: keeps the card's record now and links its behaviours to the earlier
        cards' (`flow record --link`): {saved, lineage: {behaviour id: [{uid, relation, why, at}]}}."""
        body = body or {}
        name = body.get("task")
        if not isinstance(name, str) or not name:
            raise ApiError(400, "the body names its task")
        d = self.task_dir(name)
        return self.flow_record(["--link"] + (["--again"] if body.get("again") else []), self.worktree(d), name)

    def record_draft(self, name, body):
        """POST /api/tasks/<task>/record/draft {session, hint?, proposal?, said?, item?}: what one of the card's
        conversations settled, proposed for the record (`flow record --draft`, skills/draft-record): {proposals,
        from_turn, conversation}. Each proposal is recorded through POST /api/decisions or /api/evidence."""
        d = self.task_dir(name)
        body = body or {}
        if not isinstance(body.get("session"), str) or not body["session"]:
            raise ApiError(400, "session names the conversation: plan, discuss, thread:<key> or chat:<id>")
        # What waits, or the person's answer to one, is a read or a write of a moment (bin/flow record_draft); anything
        # else may be a pass, which runs in the background of the card like every other (start_command).
        quick = bool(body.get("pending") or body.get("answered"))

        def check():
            path = self.message_file(json.dumps(body))
            args = ["record", "--draft", name, "--draft-body", path, "--json"]
            try:
                r = self.flow(args, d, name) if quick else self.start_command("draft", args, d, "check", name, capture=True)
            finally:
                os.unlink(path)
            if r.returncode != 0:
                raise ApiError(400, flow_error(r) or "flow record failed")
            try:
                return json.loads(r.stdout.strip().splitlines()[-1])
            except (ValueError, IndexError):
                raise ApiError(500, "flow record printed no JSON: %s" % r.stdout[-300:])
        if set(body) <= {"session"}:
            # The check after a reply, which nobody asked for: one at a time on the card, and asked again while one
            # runs it runs once more when that one ends, never once per reply or per comment saved.
            return self.latest_flight(("draft", name), body["session"], check)
        return check()

    def scenario_cases(self, name, body=None, case=None, op=None):
        """The cases a person adds to a card's tests (lib/flowscenarios.py), listed in status (test.added):
        POST /api/tasks/<task>/scenarios/draft {words, check_of?, correct?} has Claude draft one (`flow test --add`,
        skills/draft-scenario) and answers {draft}; POST .../scenarios/<id>/keep keeps it, so every later test pass
        runs it ({kept}); POST .../scenarios/<id>/remove takes it off the card ({removed}). Running one is the test
        action with `only`."""
        d = self.task_dir(name)
        if op:
            if not re.match(r"^(H\d+|[THX]\d+\+\d+)$", case or ""):
                raise ApiError(400, "%r is not a case a person added (H1, or T2+1 for a check)" % case)
            args = ["test", "--%s" % op, case, "--json"]
            path = None
        else:
            body = body if isinstance(body, dict) else {}
            if not isinstance(body.get("words"), str) or not body["words"].strip():
                raise ApiError(400, "say in a few words what to try")
            path = self.message_file(json.dumps({k: body[k] for k in ("words", "check_of", "correct")
                                                 if isinstance(body.get(k), str) and body[k].strip()}))
            args = ["test", "--add-file", path, "--json"]
        try:
            # A draft is a cheap agent pass: seconds, at most a few minutes.
            r = self.flow(args, self.worktree(d), name, timeout=300)
        finally:
            if path:
                os.unlink(path)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(400, (why[-1] if why else "flow test failed").replace("flow: ", "", 1)[-500:])
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow test printed no JSON: %s" % r.stdout[-300:])

    def scenario_mark(self, name, case, body):
        """POST /api/tasks/<task>/scenarios/<id>/mark {result: pass|fail|skip, saw?}: the person did the step a scenario
        was waiting on (`needs-you`) and says how it went, or says it can't be proven right now (`flow test --mark`); answers {marked}, the scenario as
        the card's test record now has it."""
        d = self.task_dir(name)
        body = body if isinstance(body, dict) else {}
        if not re.match(r"^[A-Z]+\d+$", case or ""):
            raise ApiError(400, "%r is not a scenario id" % case)
        if body.get("result") not in ("pass", "fail", "skip"):
            raise ApiError(400, "result is pass (it worked), fail (it didn't) or skip (it can't be proven right now)")
        args = ["test", "--mark", case, body["result"], "--json"]
        if isinstance(body.get("saw"), str) and body["saw"].strip():
            args.append("--saw=" + body["saw"].strip())
        r = self.flow(args, self.worktree(d), name, timeout=60)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(400, (why[-1] if why else "flow test --mark failed").replace("flow: ", "", 1)[-500:])
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow test printed no JSON: %s" % r.stdout[-300:])

    def scenario_unblock(self, name, case, body):
        """POST /api/tasks/<task>/scenarios/<id>/unblock {kind: stand-in|login|sign-in|details, value?, details?}: the person removed what a
        scenario waiting on them (flowscenarios.your_step: `needs-you`, or an older pass's `untestable`) was blocked on, so Flow can do the step itself: a stand-in allowed for
        what it needed (an inbox, a third-party service), or a key or login given (`value`, kept owner-only in the
        card's folder; the agent never sees it: `flow stack env set <NAME> --given <id>` puts it in the slot's
        environment), or signed in on this computer with the service's own command. `details` ({id: value}): what the
        test asked them to name (a project, a bucket; flowscenarios.asks), never a secret: a secret is `value`. Flow
        then reruns just that scenario (`flow test --only`), told
        what the person did. `scenarios` (optional): the other scenarios the same blocker holds up (Your step's one ask
        per blocker, lib/flowcarry.py step_groups), unblocked alike and rerun in the same pass. Answers {unblocked,
        started}."""
        import flowrecord
        import flowscenarios
        d = self.task_dir(name)
        body = body if isinstance(body, dict) else {}
        also = body.get("scenarios") if isinstance(body.get("scenarios"), list) else []
        cases = list(dict.fromkeys([case] + [str(x) for x in also]))
        report = flowrecord.test_scenarios(d)
        waiting = {}
        for c in cases:
            if not re.match(r"^[A-Z]+\d+$", c or ""):
                raise ApiError(400, "%r is not a scenario id" % c)
            sc = next((x for x in report if isinstance(x, dict) and str(x.get("id")) == c), None)
            if not flowscenarios.your_step(sc):
                raise ApiError(400, "%s is not waiting on a step from you" % c)
            waiting[c] = sc
        # What the person gave is kept at once; the rerun waits its turn beside anything else running (flow test).
        try:
            entry = None
            for c in cases:
                got = flowscenarios.unblock(d, c, body.get("kind"), body.get("value"),
                                            details=flowscenarios.given_details(waiting[c], body.get("details")),
                                            service=(flowscenarios.asks(waiting[c]) or {}).get("service"))
                entry = entry or got
        except flowscenarios.ScenarioError as e:
            raise ApiError(400, str(e))
        started = self.start(name, "test", ["--only", ",".join(cases)])
        self.forget_status(name)
        return {"unblocked": {k: v for k, v in entry.items() if k != "file"}, "started": started}

    def step_moot(self, name, case):
        """Why a saved Go ahead or Give it to Flow for scenario `case` is no longer needed, as (code, fields), or None
        while the scenario still waits on a step from the person: a test pass since ran it (not_needed.test_ran), or it
        waits on them no more otherwise (they marked it, or said to skip it)."""
        import flowrecord
        import flowscenarios
        report = flowrecord.test_scenarios(self.task_dir(name))
        sc = next((x for x in report if isinstance(x, dict) and str(x.get("id")) == str(case)), None)
        if flowscenarios.your_step(sc):
            return None
        if isinstance(sc, dict) and sc.get("result") in ("pass", "fail") and sc.get("by") != "you":
            return "not_needed.test_ran", {"scenario": str(case)}
        return "not_needed.not_waiting", {}

    def pr_is_open(self, name):
        """Whether the card's pull request is open already (a saved Open the PR now is then not needed)."""
        stages = self.task_state(self.task_dir(name)).get("stages") or {}
        return (stages.get("pr") or {}).get("status") == "done"

    def post_waits(self, name, args):
        """What a saved Post of replies waits for now (bin/flow post_wait: {code, line, what, behind, n?}), or None:
        read inside the service, else with `flow replies --waits`. Read fresh each time: it follows what runs."""
        keys = [r.get("key") for r in args.get("replies") or [] if isinstance(r, dict) and r.get("key")]
        folder = self.address_folder(name, self.task_dir(name))
        if not keys or folder is None:
            return None
        command = lambda: self.address_run(name, ["replies", "--waits"]).get("wait")  # noqa: E731
        return self.engine_read(name, lambda: self.engine.post_wait(folder, keys), command)

    def replies_moot(self, name, args):
        """Why a saved Post of replies is no longer needed, as (code, fields), or None: every reply it would post is on
        its thread already (the address task's `posted`)."""
        keys = {r.get("key") for r in args.get("replies") or [] if isinstance(r, dict)}
        folder = self.address_folder(name, self.task_dir(name))
        if not keys or folder is None:
            return None
        try:
            posted = set(json.loads((folder / "state.json").read_text())["address"].get("posted") or [])
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return None
        return ("not_needed.posted_already", {}) if keys <= posted else None

    def scenario_remember(self, name, case):
        """POST /api/tasks/<task>/scenarios/<id>/remember: keeps for the repository what Flow set up by itself so a
        blocked test could run (Let Flow set it up, lib/flowunblock.py): its proposed change to the stack profile, as
        the person confirmed in the test's chat (`flow test --remember`). Answers {remembered: {files, backup,
        stack}}."""
        d = self.task_dir(name)
        if not re.match(r"^[A-Z]+\d+$", case or ""):
            raise ApiError(400, "%r is not a scenario id" % case)
        r = self.flow(["test", "--remember", case, "--json"], self.worktree(d), name, timeout=60)
        if r.returncode != 0:
            why = (r.stderr or r.stdout).strip().splitlines()
            raise ApiError(400, (why[-1] if why else "flow test --remember failed").replace("flow: ", "", 1)[-500:])
        self.forget_status(name)
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow test printed no JSON: %s" % r.stdout[-300:])

    # ---------------------------------------------------------------------------------------- reviewers said

    def address_run(self, name, args, timeout=180):
        """`flow address|replies ARGS --json` in a build card's worktree (its address task holds the threads), as
        JSON; a refusal is a 400, or a 409 when flow will not post yet."""
        d = self.task_dir(name)
        if self.task_state(d).get("kind", "build") != "build":
            raise ApiError(400, "Reviewers said is for your own PR's card")
        r = self.flow(list(args) + ["--json"], self.worktree(d), name, timeout=timeout)
        out = None
        try:
            out = json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            pass
        if r.returncode != 0 and not (isinstance(out, dict) and out.get("failed")):
            # With its reason code when it refused with one (GitHub would not give the PR's threads), which the app
            # words; the code's own line is never the words.
            found = flow_reason(r)
            why = [l for l in (r.stderr or r.stdout).strip().splitlines() if not l.startswith(REASON_LINE)]
            why = (why[-1] if why else "flow %s failed" % args[0]).replace("flow: ", "", 1)[-500:]
            raise ApiError(409 if why.startswith("Not posting") or "changed since you read it" in why else 400, why,
                           found["code"] if found else None, fields=found.get("fields") if found else None)
        if not isinstance(out, dict):
            raise ApiError(500, "flow %s printed no JSON: %s" % (args[0], r.stdout[-300:]))
        return out

    def address(self, name, fresh=False, cached=False):
        """GET /api/tasks/<task>/address: the unresolved review threads on the card's PR that wait on the user, each with
        Claude's proposal (fix, reply or skip) once prepared, its decision and reply draft; the replies posted, the
        drafts waiting, and what keeps them from being posted. Threads with no proposal yet are prepared in the
        background (`flow address --prepare`): `preparing` says so.

        Served from what the last read of GitHub saved (`flow address --threads --saved`, threads.json), built again
        only when something in the address task or the worktree changed (address_stamp), so it answers at once on every
        open of the tab, after a restart too, and a round's polls cost no GitHub call. GitHub itself is read in the
        background once the saved threads are ADDRESS_NET_EVERY old (one read per card at a time); `refreshing` says
        one runs, `refresh_error` that the last one failed, `fetched_at` when the threads were read. The first read of
        a card, and `fresh` (?fresh=1, after posting), read GitHub now. `cached` (?cached=1) is what is saved and
        nothing more: never GitHub, no background read, nothing prepared; no threads and `fetched_at` null while nothing
        is saved (app/docs/shapes-address.md)."""
        d = self.task_dir(name)
        folder = self.address_folder(name, d)
        if fresh or (folder is None and not cached):
            out = self.address_net(name)
        else:
            out = self.address_saved(name, d, folder)
            if not cached and time.time() - (out.get("fetched_at") or 0) >= ADDRESS_NET_EVERY:
                self.address_net_later(name)
        out = self.address_said(name, out)
        if cached:
            return out
        todo = [th for th in out["threads"] if not th.get("decision") and not th.get("proposal")]
        if todo and not out.get("preparing"):
            self.start_command("address-prepare", ["address", "--prepare", "--saved"], self.worktree(d), "prepare", name)
            out["preparing"] = True
        return out

    def address_folder(self, name, d):
        """The card's address task folder when it holds saved threads (threads.json), else None: the one the last read
        of GitHub named, or after a restart the one `flow address` makes for the card's branch (address-<card>, or
        address-<branch>) when it is for the same worktree."""
        with self._lock:
            folder = self._address_folders.get(name)
        if folder is None:
            state = self.task_state(d)
            for guess in (self.work / ("address-" + d.name),
                          self.work / ("address-" + re.sub(r"[^A-Za-z0-9._-]+", "-", state.get("branch") or ""))):
                try:
                    if json.loads((guess / "state.json").read_text()).get("worktree") == state.get("worktree"):
                        folder = guess
                        break
                except (OSError, ValueError, AttributeError):
                    continue
        return folder if folder is not None and (folder / ADDRESS_THREADS).is_file() else None

    def address_saved(self, name, d, folder):
        """`flow address --threads --saved`: the view built from the saved threads, with no GitHub call, built again
        only when something it is built from changed (address_stamp) or after ADDRESS_LOCAL_MAX_AGE."""
        stamp = self.address_stamp(folder, self.worktree(d)) if folder is not None else None
        command = lambda: self.address_run(name, ["address", "--threads", "--saved"])  # noqa: E731
        # Read inside the service when it can be (bin/flow EngineReads.address): the same view, with no command.
        read = (lambda: self.engine_read(name, lambda: self.engine.address(folder), command)) \
            if folder is not None else command
        return self.cached(("address", name), stamp, read, ADDRESS_LOCAL_MAX_AGE if folder is not None else 0)

    def address_said(self, name, out):
        """The view with what the service knows of its background read of GitHub: whether one runs (`refreshing`) and
        why the last one failed (`refresh_error`, plain words), for every answer about the threads."""
        with self._lock:
            return dict(out, refreshing=name in self._address_refreshing, refresh_error=self._address_errors.get(name))

    def address_net(self, name):
        """`flow address --threads`: the threads read from GitHub now and saved (threads.json), once for every caller
        asking at the same time; the card's address folder is learnt from it, and its saved read is built again. The
        inbox's count of the PR's comments drops at once for what the read no longer finds waiting (address_settle)."""
        def read():
            began = time.time()
            out = self.address_run(name, ["address", "--threads"])
            with self._lock:
                if isinstance(out.get("folder"), str) and out["folder"]:
                    self._address_folders[name] = self.work / out["folder"]
                self._address_errors.pop(name, None)
                self._cache.pop(("address", name), None)
            if isinstance(out.get("threads"), list):
                # Each PR on the card the read reached: what it found still waiting there.
                for pr in address_prs_read(out):
                    self.address_settle(pr.get("url"), [th.get("key") for th in out["threads"] if not th.get("posted")
                                                        and (th.get("repo") or None) == pr.get("repo")], began)
            return out
        return self.single_flight(("address-net", name), read)

    def address_settle(self, url, live, at, gone=()):
        """Tells the inbox (when it runs) what a read of a PR's threads begun at `at` found still waiting on the
        person (`live`; None: whatever the inbox has), less `gone`, so the banner's count drops with the comments tab's
        (Inbox.settle: it only ever drops). Never fails what called it."""
        inbox = getattr(self, "_inbox", None)
        if inbox is None or not url:
            return
        try:
            inbox.settle(url, live, at=at, gone=gone)
        except Exception:  # noqa: BLE001 - the inbox catches up at its own refresh
            pass

    def address_net_later(self, name):
        """address_net in the background, once per card at a time; a failure is kept, in plain words, for the view."""
        with self._lock:
            if name in self._address_refreshing:
                return
            self._address_refreshing.add(name)

        def run():
            try:
                self.address_net(name)
            except Exception as e:  # the saved threads stay; the view says GitHub could not be read just now
                print("flow home: the review threads of %s were not read from GitHub: %s" % (name, e),
                      file=sys.stderr, flush=True)
                with self._lock:
                    self._address_errors[name] = ADDRESS_REFRESH_FAILED
                    self._cache.pop(("address", name), None)
            finally:
                with self._lock:
                    self._address_refreshing.discard(name)
        threading.Thread(target=run, daemon=True).start()

    @staticmethod
    def address_stamp(folder, worktree):
        """What a saved read of the threads is built from, as it is now: the address task's notes, replies, saved
        threads and state (mtime and size), each round of prepared briefs (the folder's mtime, which a brief
        written or replaced moves), each lock with whether its holder runs, and the worktree (tree_stamp: the fixes,
        what is left to push)."""
        parts = []
        for f in ("address-notes.md", "replies.md", ADDRESS_THREADS, "state.json"):
            try:
                st = (folder / f).stat()
                parts.append((f, st.st_mtime_ns, st.st_size))
            except OSError:
                parts.append((f, None))
        briefs = folder / "address-briefs"
        try:
            rounds = sorted(briefs.iterdir()) if briefs.is_dir() else []
        except OSError:
            rounds = []
        for r in rounds:
            try:
                parts.append((r.name, r.stat().st_mtime_ns))
            except OSError:
                pass
        # What runs on it now (a read ahead, a session), from its registry.
        for h in flowres.lock_holders(folder):
            parts.append((h["lock"], h["pid"], h["command"]))
        return tuple(parts) + (tree_stamp(worktree),)

    def address_decide(self, name, key, body):
        """POST /api/tasks/<task>/address/threads/<key> {action: fix|reply|skip, reply?, note?, applied?,
        push_back?}: the person's decision on a thread, kept as `flow address` keeps it; a fix is made by the card's
        discussion (POST /api/tasks/<task>/fix), and then recorded again with `applied`. `push_back`: a reply that
        disagrees with the reviewer (its status is `pushed_back`)."""
        body = body or {}
        if body.get("action") not in ("fix", "reply", "skip"):
            raise ApiError(400, "action is fix, reply or skip")
        reply = body.get("reply") or ""
        if not isinstance(reply, str) or not isinstance(body.get("note") or "", str):
            raise ApiError(400, "reply and note are text")
        path = self.message_file(reply, allow_empty=True)
        try:
            args = ["address", "--decide", key, "--action", body["action"], "--reply-file", path]
            args += ["--note", body["note"]] if body.get("note") else []
            args += ["--applied"] if body.get("applied") else []
            args += ["--push-back"] if body.get("push_back") else []
            return self.address_act(name, args)
        finally:
            os.unlink(path)

    def address_act(self, name, args, timeout=180):
        """An action on one thread (decide, redraft, push back, undo), on the saved threads when there are any (`--saved`: no
        GitHub call, so Accept or Skip answers at once), answering the view as a read says it."""
        saved = ["--saved"] if self.address_folder(name, self.task_dir(name)) is not None else []
        return self.address_said(name, self.address_run(name, list(args) + saved, timeout=timeout))

    def address_redraft(self, name, key, body):
        """POST /api/tasks/<task>/address/threads/<key>/redraft {hint}: Claude's proposal for the thread again, changed
        by the person's one-line correction."""
        hint = (body or {}).get("hint")
        if not isinstance(hint, str) or not hint.strip():
            raise ApiError(400, "hint is the correction, in a line")
        return self.address_act(name, ["address", "--redraft", key, "--hint", hint.strip()], timeout=300)

    def address_push_back(self, name, key, body):
        """POST /api/tasks/<task>/address/threads/<key>/push-back {reason}: the person disagrees with the reviewer and
        says why in a line; Claude drafts the reply in their words and checks the reason against the code. The
        thread's proposal becomes that reply, with `push_back` {reason, holds, objection}. Nothing is recorded or
        posted: the person still chooses."""
        reason = (body or {}).get("reason")
        if not isinstance(reason, str) or not reason.strip():
            raise ApiError(400, "reason is why you disagree with the reviewer, in a line")
        path = self.message_file(reason.strip())
        try:
            return self.address_act(name, ["address", "--push-back", key, "--reason-file", path], timeout=300)
        finally:
            os.unlink(path)

    def address_undo(self, name, key):
        """POST /api/tasks/<task>/address/threads/<key>/undo: takes out of the code a fix Flow made alone in an
        earlier version (the thread's `made`), by the card's discussion, which takes minutes; the thread then waits
        on the person."""
        return self.address_act(name, ["address", "--undo", key], timeout=1800)

    def address_post(self, name, body):
        """POST /api/tasks/<task>/address/post {replies: [{key, text}], push?}: posts exactly these replies on their
        threads, as the person read them (`flow replies`); with `push`, first commits the fixes as the person and pushes
        them to each PR's own branch, PR by PR in its repository's worktree. The only route here that writes to GitHub;
        the app calls it only from the person's click on Post. {posted: [{key, url}], failed, stale, prs: [per PR]}."""
        replies = (body or {}).get("replies")
        if not isinstance(replies, list) or not replies or not all(
                isinstance(r, dict) and isinstance(r.get("key"), str) and isinstance(r.get("text"), str) for r in replies):
            raise ApiError(400, "replies is a list of {key, text}, as shown to the person")
        path = self.message_file(json.dumps([{"key": r["key"], "text": r["text"]} for r in replies]))
        began = time.time()
        try:
            out = self.address_run(name, ["replies", "--only-file", path] + (["--push"] if (body or {}).get("push")
                                                                             else []), timeout=300)
        finally:
            os.unlink(path)
        # What went up waits on the person no more: the inbox's count drops now, not at its next refresh.
        posted = [p.get("key") for p in out.get("posted") or [] if isinstance(p, dict) and p.get("key")]
        if posted:
            for url in self.address_pr_urls(name):
                self.address_settle(url, None, began, gone=posted)
        return out

    def address_pr_urls(self, name):
        """The PRs on the card as its address task last read them (threads.json `prs`, else state.json
        `address.pr`): their URLs."""
        try:
            folder = self.address_folder(name, self.task_dir(name))
            if folder is None:
                return []
            saved = json.loads((folder / ADDRESS_THREADS).read_text())
            urls = [p.get("url") for p in saved.get("prs") or [] if isinstance(p, dict) and p.get("url")]
            return urls or [json.loads((folder / "state.json").read_text())["address"]["pr"]["url"]]
        except (OSError, ValueError, KeyError, TypeError, AttributeError, ApiError):
            return []

    def flow_record(self, args, wt, name):
        """Runs `flow record ARGS --json` in the task's worktree and gives back the JSON it printed."""
        r = self.flow(["record"] + args + ["--json"], wt, name, timeout=900)
        if r.returncode != 0:
            raise ApiError(400, flow_error(r) or "flow record failed")
        try:
            return json.loads(r.stdout.strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise ApiError(500, "flow record printed no JSON: %s" % r.stdout[-300:])

    def route(self, method, path, query, body, intents=False):
        """(status, JSON-able object) for one request; raises ApiError. With `intents` (the app sent X-Flow-Intents:
        1), a route that starts or saves work answers as the intent it is (legacy_intent): never 409 for busy."""
        parts = [p for p in path.split("/") if p][1:]  # drop "api"
        if len(parts) >= 2 and parts[0] == "tasks":
            # A request names a card: a helper folder's name means the card it belongs to (card_name).
            parts[1] = self.card_name(parts[1])
        if intents:
            found = legacy_intent(method, parts, body)
            if found:
                name, kind, args = found
                return 200, self.owner.intent(name, {"id": (body or {}).get("intent_id"), "kind": kind, "args": args})
        if method == "POST" and parts == ["intents"]:
            return 200, self.owner.intent(None, body)
        if method == "GET" and parts == ["feed"]:
            return 200, self.feed(query)
        if method == "POST" and parts == ["report"]:
            return 200, self.report(body)
        if method == "POST" and parts == ["apps", "room"]:
            return 200, self.app_room_route(body)
        if method == "GET" and parts == ["machine"]:
            return 200, self.machine()
        if parts[:2] == ["machine", "repair"]:
            return self.repair_route(method, parts[2:], body)
        if method == "GET" and parts == ["chats", "pull"]:
            return 200, self.chat_pull(query.get("pr", [None])[0])
        if method == "GET" and parts == ["chats", "branches"]:
            return 200, self.chat_branches(query.get("repo", [None])[0], query.get("q", [None])[0], query)
        if parts[:1] == ["chats"]:
            return self.repo_chats_route(method, [unquote(p) for p in parts[1:]], body)
        if parts == ["machine", "lanes"] and method in ("GET", "POST"):
            return 200, self.lanes(body if method == "POST" else None, query.get("repo") or [])
        if parts == ["machine", "models"] and method in ("GET", "POST"):
            return 200, self.models(body if method == "POST" else None)
        if parts == ["machine", "models", "check"] and method == "POST":
            return 200, self.model_check(body)
        if parts == ["machine", "testing"] and method in ("GET", "POST"):
            return 200, self.testing(body if method == "POST" else None)
        if parts == ["machine", "storage"] and method in ("GET", "POST"):
            return 200, self.storage(body if method == "POST" else None)
        if parts == ["machine", "line"] and method in ("GET", "POST"):
            return 200, self.line(body if method == "POST" else None)
        if method == "GET" and parts == ["tasks"]:
            return 200, {"tasks": self.tasks()}
        if method == "GET" and parts == ["search"]:
            return 200, self.search(query.get("q", [""])[0], query.get("limit", [None])[0])
        if parts == ["browser"] and method == "GET":
            return 200, self.browser_status()
        if parts == ["browser"] and method == "POST":
            want = (body or {}).get("running", True)
            return 200, self.browser_start() if want else self.browser_stop()
        if method == "POST" and parts == ["reviews"]:
            return 202, self.start_review(body)
        if method == "GET" and parts == ["reviews", "waiting"]:
            return 200, self.waiting_reviews(query.get("repo") or [])
        if method == "GET" and parts == ["reviews", "inbox"]:
            return 200, self.inbox_get(query)
        if method == "GET" and len(parts) == 5 and parts[:2] == ["reviews", "inbox"]:
            return 200, self.inbox_preview(parts)
        if method == "GET" and len(parts) == 6 and parts[:2] == ["reviews", "inbox"] and parts[5] == "glance":
            return 200, self.inbox_glance(parts, query)
        if method == "POST" and len(parts) == 6 and parts[:2] == ["reviews", "inbox"] and parts[5] == "hide":
            return 200, self.inbox_hide(parts)
        if method == "DELETE" and len(parts) == 6 and parts[:2] == ["reviews", "inbox"] and parts[5] == "start":
            return 200, self.inbox_start_cancel(parts)
        if method == "POST" and len(parts) == 6 and parts[:2] == ["reviews", "inbox"] and parts[5] == "start":
            return self.inbox_start(parts, body)
        if method == "GET" and len(parts) == 6 and parts[:2] == ["reviews", "inbox"] and parts[5] == "start":
            return 200, self.inbox_start_state(parts)
        if method == "POST" and parts == ["cards"]:
            return self.new_card(body)
        if method == "GET" and parts == ["machines"]:
            return 200, self.machines(query.get("fresh", ["0"])[0] in ("1", "true"))
        if method == "POST" and parts == ["machines"]:
            return 200, self.add_machine(body)
        # A machine's name may hold an @ (you@build-box), which arrives encoded in the path.
        if method == "DELETE" and len(parts) == 2 and parts[0] == "machines":
            return 200, self.forget_machine(unquote(parts[1]))
        if method == "POST" and len(parts) == 3 and parts[0] == "machines" and parts[2] == "update":
            return 200, self.update_machine(unquote(parts[1]), body)
        if method == "POST" and len(parts) == 3 and parts[0] == "machines" and parts[2] == "home":
            return 200, self.machine_home(unquote(parts[1]))
        if method == "GET" and parts == ["placement"]:
            return 200, self.placement(query)
        if method == "GET" and parts == ["queue"]:
            return 200, self.queue()
        if method == "POST" and parts == ["queue", "check"]:
            return 200, self.queue_check()
        if method == "DELETE" and len(parts) == 2 and parts[0] == "queue":
            return 200, self.queue_cancel(parts[1])
        if method == "POST" and parts == ["attachments"]:
            return 201, self.attach(None, body)
        if method == "GET" and parts == ["repos"]:
            return 200, self.repos(query.get("q", [""])[0], query.get("repo") or [],
                                   query.get("refresh", ["0"])[0] in ("1", "true"), query)
        if method == "GET" and parts == ["repos", "branches"]:
            return 200, self.branches(query.get("repo", [None])[0], query.get("q", [None])[0], query)
        if method == "POST" and parts == ["repos", "clone"]:
            return 200, self.clone(body)
        if method == "GET" and parts == ["pr"]:
            return 200, self.pr(query.get("repo", [None])[0], query.get("pr", [None])[0])
        if method == "GET" and parts == ["tickets", "mine"]:
            return 200, self.my_tickets(query.get("limit", [None])[0])
        if method == "GET" and parts == ["page-key"]:
            return 200, self.page_key()
        if method == "GET" and parts == ["record"]:
            return 200, self.record(query.get("repo", [None])[0], query.get("q", [""])[0])
        if method == "POST" and parts == ["decisions"]:
            return 200, self.record_add(body, "--add-decision")
        if method == "POST" and parts == ["decisions", "keep"]:
            return 200, self.record_keep(body)
        if method == "GET" and parts == ["record", "recent"]:
            return 200, self.record_recent(*(query.get(k, [None])[0] for k in ("repo", "since", "limit")))
        if method == "GET" and parts == ["record", "behaviour"]:
            return 200, self.record_behaviour(query.get("repo", [None])[0], query.get("uid", [None])[0])
        if method == "POST" and parts == ["record", "link"]:
            return 200, self.record_link(body)
        if method == "POST" and parts == ["evidence"]:
            return 200, self.record_add(body, "--add-evidence")
        if method == "GET" and parts == ["capacity"]:
            return 200, self.capacity()
        if method == "GET" and parts == ["connections"]:
            return 200, self.connections()
        if len(parts) == 2 and parts[0] == "connections" and method == "POST":
            return 200, self.connect(parts[1], body)
        if len(parts) == 2 and parts[0] == "connections" and method == "DELETE":
            return 200, self.disconnect(parts[1])
        if method == "GET" and parts == ["tickets"]:
            return 200, self.ticket_view(query.get("ref", [None])[0], query.get("repo", [None])[0])
        if len(parts) >= 2 and parts[0] == "tasks":
            name = parts[1]
            rest = parts[2:]
            if method == "POST" and rest[:1] not in (["merge"], ["done"], ["reopen"], ["delete"], ["title"], ["pr"], ["ticket"],
                                                     ["stops"], ["read"]):
                # Work starts on a reopened card: its worktrees come back first.
                self.restore_if_reopened(name)
            if method == "GET" and not rest:
                return 200, self.status(name)
            if method == "GET" and rest == ["progress"]:
                return 200, self.progress(name)
            if rest == ["intents"] and method == "POST":
                # Where it was asked: the app, or a terminal command (lib/flowclient.py call).
                source = "terminal" if isinstance(body, dict) and body.get("from") == "terminal" else "app"
                return 200, self.owner.intent(name, body, source=source)
            if rest == ["intents"] and method == "GET":
                return 200, self.owner.sections(name)
            if len(rest) == 2 and rest[0] == "intents" and method == "DELETE":
                return 200, self.owner.cancel(name, unquote(rest[1]))
            if rest == ["work"] and method == "GET":
                return 200, {"entries": self.owner.sections(name)["entries"]}
            if len(rest) == 3 and rest[0] == "work" and rest[2] == "stop" and method == "POST":
                return 202, self.owner.stop_entry(name, unquote(rest[1]), bool((body or {}).get("confirm")))
            if method == "GET" and rest == ["events"]:
                try:
                    after = int(query.get("after", ["0"])[0])
                    wait = float(query.get("wait", ["0"])[0])
                except ValueError:
                    raise ApiError(400, "after and wait must be numbers")
                return 200, self.events(name, after, wait)
            if method == "POST" and len(rest) == 2 and rest[0] == "actions":
                if rest[1] == "stop":
                    return 200, self.stop(name)
                extra = self.action_args(rest[1], body or {})
                if (body or {}).get("live_browser") and rest[1] in ACTIONS:
                    self.browser_start()
                if rest[1] == "test" and (body or {}).get("show") is not None:
                    return 202, self.show(name, body["show"], extra)
                return 202, self.start(name, rest[1], extra)
            if rest == ["retest"] and method == "POST":
                return 202, self.retest(name, body)
            if rest == ["retest", "cancel"] and method == "POST":
                return 200, self.retest_cancel(name, body)
            if rest[:2] == ["sessions", "repair"]:
                return self.card_repair_route(name, method, rest[2:], body)
            if rest[:1] == ["sessions"] and len(rest) == 2 and method == "GET":
                return 200, self.session(name, rest[1])
            if rest[:1] == ["sessions"] and len(rest) == 3 and method == "POST" and rest[2] == "turn":
                return 200, self.session_turn(name, rest[1], body)
            if rest[:1] == ["sessions"] and len(rest) == 3 and method == "POST" and rest[2] == "warm" \
                    and rest[1] in ("plan", "discuss"):
                return 200, self.warm(name, [rest[1], "--turn"])
            if rest[:1] == ["threads"] and len(rest) == 3 and rest[2] == "warm" and method == "POST":
                return 200, self.warm(name, ["thread", unquote(rest[1]), "--turn"])
            if rest[:1] == ["sessions"] and len(rest) == 3 and method == "POST" and rest[2] == "done":
                return 200, self.session_done(name, rest[1])
            if rest[:1] == ["sessions"] and len(rest) == 3 and method == "POST" and rest[2] == "stop":
                return 200, self.session_stop(name, rest[1])
            if rest[:1] == ["chats"]:
                return self.card_chats_route(method, name, [unquote(p) for p in rest[1:]], body)
            if rest[:1] == ["threads"] and len(rest) == 3 and rest[2] == "stop" and method == "POST":
                return 200, self.thread_stop(name, unquote(rest[1]))
            if rest == ["attachments"] and method == "POST":
                return 201, self.attach(name, body)
            if rest[:1] == ["threads"] and len(rest) == 2 and method == "GET":
                return 200, self.thread(name, unquote(rest[1]))
            if rest[:1] == ["threads"] and len(rest) == 3 and rest[2] == "turn" and method == "POST":
                return 200, self.thread_turn(name, unquote(rest[1]), body)
            if rest == ["fix"] and method == "POST":
                return 200, self.fix(name, body)
            if rest == ["decisions"] and method == "POST":
                return 200, self.decide(name, body)
            if rest == ["plan-review", "answers"] and method == "POST":
                return 200, self.plan_review_answer(name, body)
            if rest == ["line", "first"] and method == "POST":
                return 200, self.line_first(name)
            if rest == ["title"] and method == "POST":
                return 200, self.rename(name, body)
            if rest == ["record", "draft"] and method == "POST":
                return 200, self.record_draft(name, body)
            if rest == ["scenarios", "draft"] and method == "POST":
                return 201, self.scenario_cases(name, body=body)
            if len(rest) == 3 and rest[0] == "scenarios" and rest[2] in ("keep", "remove") and method == "POST":
                return 200, self.scenario_cases(name, case=unquote(rest[1]), op=rest[2])
            if len(rest) == 3 and rest[0] == "scenarios" and rest[2] == "mark" and method == "POST":
                return 200, self.scenario_mark(name, unquote(rest[1]), body)
            if len(rest) == 3 and rest[0] == "scenarios" and rest[2] == "unblock" and method == "POST":
                return 200, self.scenario_unblock(name, unquote(rest[1]), body)
            if len(rest) == 3 and rest[0] == "scenarios" and rest[2] == "remember" and method == "POST":
                return 200, self.scenario_remember(name, unquote(rest[1]))
            if rest == ["address"] and method == "GET":
                return 200, self.address(name, fresh=(query.get("fresh") or [""])[0] == "1",
                                         cached=(query.get("cached") or [""])[0] == "1")
            if rest == ["address", "post"] and method == "POST":
                return 200, self.address_post(name, body)
            if len(rest) == 3 and rest[:2] == ["address", "threads"] and method == "POST":
                return 200, self.address_decide(name, unquote(rest[2]), body)
            if len(rest) == 4 and rest[:2] == ["address", "threads"] and rest[3] == "redraft" and method == "POST":
                return 200, self.address_redraft(name, unquote(rest[2]), body)
            if len(rest) == 4 and rest[:2] == ["address", "threads"] and rest[3] == "undo" and method == "POST":
                return 200, self.address_undo(name, unquote(rest[2]))
            if len(rest) == 4 and rest[:2] == ["address", "threads"] and rest[3] == "push-back" and method == "POST":
                return 200, self.address_push_back(name, unquote(rest[2]), body)
            if len(rest) == 3 and rest[0] == "stops" and rest[2] == "dismiss" and method == "POST":
                return 200, self.dismiss_stop(name, unquote(rest[1]))
            if rest == ["read"] and method == "GET":
                return 200, self.read_marks(name)
            if rest == ["read"] and method == "POST":
                return 200, self.mark_read(name, body)
            if rest == ["read", "meaning"] and method == "POST":
                return 200, self.read_meaning(name, body)
            if rest == ["comments", "post"] and method == "POST":
                return 200, self.post_comments(name, body)
            if len(rest) == 2 and rest[0] == "comments" and method == "PUT":
                if not rest[1].isdigit():
                    raise ApiError(404, "no such comment")
                return 200, self.edit_comment(name, int(rest[1]), body)
            if rest == ["merge"] and method == "GET":
                return 200, self.merge_check(name, query.get("fresh", [None])[0] == "1")
            if rest == ["merge"] and method == "POST":
                return 200, self.merge(name, body)
            if rest == ["done"] and method == "POST":
                return 200, self.done(name, body)
            if rest == ["done", "browser"] and method == "POST":
                return 200, self.done_browser(name, body)
            if rest == ["reopen"] and method == "POST":
                return 200, self.reopen(name)
            if rest == ["delete"] and method == "GET":
                return 200, self.delete_check(name)
            if rest == ["delete"] and method == "POST":
                return 200, self.delete(name, body)
            if rest == ["pr-additions"] and method == "POST":
                return 200, self.add_to_pr(name, body)
            if len(rest) == 2 and rest[0] == "pr-additions" and method == "DELETE":
                return 200, self.drop_pr_addition(name, unquote(rest[1]))
            if rest == ["pr", "refresh"] and method == "POST":
                return 200, {"pr": self.refresh_pr(name)}
            if rest == ["ticket", "refresh"] and method == "POST":
                return 200, {"ticket": self.refresh_ticket(name)}
            if rest == ["walkthrough"] and method == "GET":
                return 200, self.walkthrough(name)
            if rest == ["related"] and method == "POST":
                return 200, self.related_pr(name, body)
            if rest == ["app", "mocks"] and method == "GET":
                return 200, self.app_mocks(name)
            if rest[:1] == ["app"]:
                return self.app_route(method, rest[1:], name, body)
            if rest == ["replay"] and method == "GET":
                return 200, self.replay_view(name, terminal=bool((query or {}).get("terminal")))
            if rest == ["replay", "terminal"] and method == "POST":
                return 200, self.replay_terminal(name, body)
            if rest == ["replay"] and method == "POST":
                return 202, self.replay_start(name, body)
            if rest == ["replay", "stop"] and method == "POST":
                return 200, self.replay_stop(name, body)
            if rest == ["try"] and method == "POST":
                return 200, self.try_run(name, body)
            if rest == ["try", "stop"] and method == "POST":
                return 200, self.try_stop(name, body)
            if rest == ["logins"] and method in ("GET", "POST"):
                return 200, self.saved_logins(name, body if method == "POST" else None)
            if rest == ["doc"] and method == "POST":
                return 202, self.doc_now(name, [a for a in (body or {}).get("args") or [] if a == "--force"])
            if rest == ["comment-drafts"] and method == "POST":
                return 201, self.comment_draft(name, body)
            if len(rest) == 4 and rest[0] == "comment-drafts" and rest[2] == "pictures" and method == "DELETE":
                return 200, self.drop_finding_picture(name, unquote(rest[1]), unquote(rest[3]))
            if rest == ["file"] and method == "GET":
                return 200, self.file_at(name, query)
            if rest == ["diff"] and method == "GET":
                return 200, self.diff(name, query.get("path", [None])[0], query.get("since", [None])[0])
            if rest == ["followup", "replies"] and method == "POST":
                return 200, self.followup_replies(name, body)
            if rest == ["followup", "raise"] and method == "POST":
                return 200, self.followup_raise(name, body)
        raise ApiError(404, "no such endpoint")
