"""Logs for support: `flow support-bundle` (REFERENCE.md; the app's Settings, Troubleshooting).

A zip a person can send to Flow's developer when something goes wrong, holding only Flow's own records and nothing of
theirs. It is built from an allowlist: each file is made from fields known to be Flow's (versions, check ids and
levels, stage names and statuses, times, exit codes, Flow's own error lines and Python tracebacks), never by copying
a file and trying to redact it. Code, diffs, plans, findings, decisions, notes, chats, agent output, pull requests,
test reports, screenshots, card titles, branch and repository names, paths, hosts, accounts, environment variables,
tokens and saved test logins are never read into it. Every text written then goes through `Scrubber` as well:
the home folder becomes ~, other paths <path> (Flow's own files keep their short name, bin/flow:1234), anything
shaped like a token, key, email, URL or host is replaced, and each card, repository and machine Flow knows of is
named card-1, repo-1, machine-1 the same way everywhere, so events still line up.

Standard library only.
"""
import calendar
import getpass
import io
import json
import os
import platform
import re
import socket
import subprocess
import sys
import time
import zipfile
from pathlib import Path

DEFAULT_DAYS = 7
# How much of each log is kept: the newest lines, after the allowlist has picked them.
MAX_LINES = 3000
MAX_RUNS = 5000
LINE_MAX = 500
ENTRY_MAX = 4000

README = """Flow logs for support

Made {made} by Flow {commit}, covering the last {days} days.

This file holds only Flow's own records: which versions run here, Flow's checks of
this machine, and when Flow's steps ran and how they ended, with Flow's own error
messages. It never holds your code or anything you or an AI agent wrote.

What is in it
  summary.json   Versions of the app, Flow, the system and the tools Flow uses.
                 Flow's checks of this machine (flow doctor): each check, its
                 result and Flow's message. Which settings are set (their names;
                 values only for on/off settings). How many cards there are.
  cards.json     Each card as card-1, card-2...: its kind, and its steps with
                 their status, times and counts.
  runs.jsonl     Each Flow command and step that ran: when, how long, how it
                 ended (exit code), and Flow's own error lines and Python
                 tracebacks. For each chat turn, how long each of Flow's
                 steps took before the agent started and how long the
                 agent took to answer (times only, never what was said).
  service.log    Errors and tracebacks from Flow's service (flow home).
  app.log        Errors and warnings the Flow app logged.
  machines.json  The other machines Flow knows, as machine-1..., and the results
                 of setup steps.

What is never in it
  Your code, diffs, plans, findings, decisions and notes; chats and what Claude,
  Codex or another agent wrote; pull requests, issues and their comments; test
  reports, screenshots and videos; card titles, branch names, repository names
  and URLs, file paths in your repositories; machine names, user names, email
  addresses and accounts; environment variables, tokens, keys and passwords;
  your saved test logins.

Names are replaced the same way everywhere: cards are card-1, card-2...,
repositories repo-1..., machines machine-1...; your home folder is ~ and other
paths are <path>; anything that looks like a token, key or password is <token>
or <redacted>, an email <email>, a web address <url>.

You can open every file in it to check before you send it.
"""

# ------------------------------------------------------------------------------------------------ scrubbing

# Hosts whose name says nothing about the person: the tools Flow uses. Their paths are still dropped.
TOOL_HOSTS = {"github.com", "api.github.com", "raw.githubusercontent.com", "objects.githubusercontent.com",
              "anthropic.com", "api.anthropic.com", "claude.ai", "console.anthropic.com", "openai.com",
              "api.openai.com", "chatgpt.com", "auth.openai.com", "registry.npmjs.org", "npmjs.com", "nodejs.org",
              "python.org", "pypi.org", "brew.sh", "docker.com", "hub.docker.com", "linear.app", "api.linear.app",
              "localhost", "127.0.0.1", "0.0.0.0", "generativelanguage.googleapis.com"}
# Programs whose path may keep its last part when it is in a bin folder: which tool ran, not whose.
TOOL_NAMES = {"python", "python3", "git", "node", "npm", "npx", "gh", "claude", "codex", "agy", "gemini", "docker", "ssh",
              "rsync", "sh", "bash", "zsh", "brew", "ffmpeg", "flow", "Flow", "flow-desktop", "xcode-select", "security",
              "osascript", "launchctl", "curl", "orb", "orbctl", "colima", "chrome", "Chrome"}
# Values too common to stand for a card or a repository: replacing them would only garble Flow's own words.
COMMON = {"flow", "main", "master", "develop", "dev", "app", "api", "web", "server", "client", "home", "test",
          "tests", "work", "src", "repo", "build", "review", "address", "fixes", "docs", "site", "core", "lib",
          "none", "null", "true", "false", "done", "plan", "run", "local", "this", "stack", "card",
          # Flow's own words in its checks' ids and messages (install.skills.claude, "30 skills not linked"): a
          # repository or branch named one of them must not turn Flow's own lines into placeholders.
          "skills", "install", "settings", "machine", "machines", "stacks", "browser", "security", "tools", "docker",
          "signin", "agents", "update", "repos", "config", "tickets", "testing", "apps"}

_SEG = r"[\w.@%+=-]+"
# An absolute path, or one under ~: segments may hold single spaces ("Application Support") when another follows.
ABS_PATH = re.compile(r"(?<![\w.:/~<>@-])(?:~(?=/)|(?=/))(?:/%s(?: %s)*(?=/))*/%s" % (_SEG, _SEG, _SEG))
# A relative path with an extension, or with at least two slashes: a file inside someone's repository.
REL_PATH = re.compile(r"(?<![\w./<>@:-])(?:[\w.@+-]+/)+[\w@+-][\w.@+-]*\.[A-Za-z0-9]{1,8}(?![\w/])"
                      r"|(?<![\w./<>@:-])(?:[\w.@+-]+/){2,}[\w.@+-]+(?![\w/])")
URL = re.compile(r"\b([a-zA-Z][a-zA-Z0-9+.-]{1,20})://([^\s/'\"<>)\]]*)[^\s'\"<>)\]]*")
GIT_REMOTE = re.compile(r"\b[\w.-]+@[\w.-]+:[\w./~-]+")
EMAIL = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
HOME_PATH = re.compile(r"/(?:Users|home)/[^/\s'\"]+")
IP = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
LOCAL_HOST = re.compile(r"\b[\w-]+(?:\.[\w-]+)*\.(?:local|lan|internal|home|corp|intranet|localdomain)\b")
UUID = re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")
LONG_HEX = re.compile(r"\b[0-9a-fA-F]{32,}\b")
# Long runs of base64 with upper, lower case and digits: what a secret looks like, never a word.
BASE64ISH = re.compile(r"(?<![\w/+=-])[A-Za-z0-9+/_-]{32,}={0,2}(?![\w/+=-])")
TOKENS = [
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)"),
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{16,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{16,}"),
    re.compile(r"\bsk-ant-[A-Za-z0-9_-]{8,}"),
    re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}"),
    re.compile(r"\bxox[abposre]-[A-Za-z0-9-]{8,}"),
    re.compile(r"\b(?:AKIA|ASIA|AGPA|AIDA|AROA)[0-9A-Z]{16}\b"),
    re.compile(r"\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}"),
    re.compile(r"\blin_(?:api|oauth)_[A-Za-z0-9]{16,}"),
    re.compile(r"\bAIza[0-9A-Za-z_-]{30,}"),
    re.compile(r"\bglpat-[A-Za-z0-9_-]{16,}"),
    re.compile(r"\bnpm_[A-Za-z0-9]{30,}"),
]
BEARER = re.compile(r"(?i)\b(bearer|token|basic)(\s+)[A-Za-z0-9._~+/=-]{12,}")
KEY_VALUE = re.compile(r"(?i)\b([\w-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key"
                       r"|auth|credential|cookie|session)[\w-]*[\"']?\s*[:=]\s*[\"']?)"
                       r"(?!(?:true|false|null|none|\d+|<redacted>|<token>|<secret>)(?![^\s\"',;&)}\]]))([^\s\"',;&)}\]]+)")
ACCOUNT = re.compile(r"(?i)\b(signed in as|connected as|logged in as|commits as|logged in to [\w.-]+ account)"
                     r"(\s+)([^\s,;()<>]+(?: [^\s,;()<>]+)?(?: <+[^>]*>+)?)")
# Flow's own files keep their short name in a path: bin/flow:1234, lib/flowapi.py:88, the app's out/main/index.js.
FLOW_FILE = re.compile(r"(?:^|/)((?:bin/flow|lib/flow[\w-]*\.(?:py|js)|hooks/[\w-]+\.py|skills/[\w-]+/[\w./-]+"
                       r"|scripts/[\w-]+\.(?:sh|py|mjs)|install\.sh))$")
APP_FILE = re.compile(r"(?:app\.asar(?:\.unpacked)?|/app)/(out/(?:main|preload|renderer)/[\w./@-]+\.js)$")
# Flow's own files written as a relative path: the same, and the app's built code (out/main/index.js).
FLOW_REL = re.compile(r"^(?:bin/flow|lib/flow[\w-]*\.(?:py|js)|hooks/[\w-]+\.py|skills/[\w-]+/[\w./-]+"
                      r"|scripts/[\w-]+\.(?:sh|py|mjs)|out/(?:main|preload|renderer)/[\w./-]+\.js)$")
STDLIB = re.compile(r"/(?:lib/python3[\w.]*|Python\.framework|CommandLineTools/Library/Frameworks)/")


class Scrubber:
    """Makes any text safe to send: the person's names, paths, tokens and addresses out, Flow's words left.

    `names` maps each value Flow knows is the person's (a card's folder, branch and title, a repository, a machine,
    the user's names) to what stands for it ("card-1", "repo-2", "machine-1", "<user>"). `secrets` are values that
    must never appear (saved test logins' users and passwords). `keep` are long hex values allowed through (Flow's
    own commit). `home` is the person's home folder."""

    def __init__(self, home=None, names=None, secrets=(), keep=()):
        self.home = str(home or Path.home()).rstrip("/")
        self.keep = {k for k in keep if k}
        self.names = {}
        for value, label in (names or {}).items():
            self.add(value, label)
        self.secrets = sorted({s for s in secrets if isinstance(s, str) and len(s) >= 3}, key=len, reverse=True)
        self._names_re = None

    def add(self, value, label):
        value = (value or "").strip() if isinstance(value, str) else ""
        if len(value) < 4 or value.lower() in COMMON or value in self.names:
            return
        self.names[value] = label
        self._names_re = None

    def _names_pattern(self):
        if self._names_re is None and self.names:
            ordered = sorted(self.names, key=len, reverse=True)
            self._names_re = re.compile(r"(?<![\w-])(?:%s)(?![\w-])" % "|".join(re.escape(v) for v in ordered))
        return self._names_re

    def path(self, m):
        p = m.group(0)
        flow = FLOW_FILE.search(p)
        if flow:
            return flow.group(1)
        app = APP_FILE.search(p)
        if app:
            return app.group(1)
        base = p.rstrip("/").rsplit("/", 1)[-1]
        if STDLIB.search(p) and base.endswith(".py"):
            return "<python>/" + base
        # A program in a bin folder (/usr/bin/python3, /opt/homebrew/bin/gh): which tool ran, not whose.
        if base in TOOL_NAMES and re.search(r"/(?:s?bin|MacOS)/[^/]+$", p):
            return base
        return "<path>"

    def rel_path(self, m):
        p = m.group(0)
        return p if FLOW_REL.match(p) else "<path>"

    @staticmethod
    def url(m):
        scheme, host = m.group(1).lower(), m.group(2).rsplit("@", 1)[-1]
        name = host.split(":")[0].lower()
        if scheme in ("http", "https", "ws", "wss") and name in TOOL_HOSTS:
            return "%s://%s" % (scheme, host)
        return "<url>"

    def __call__(self, text):
        if not isinstance(text, str) or not text:
            return text
        for s in self.secrets:
            text = text.replace(s, "<secret>")
        for pattern in TOKENS:
            text = pattern.sub("<token>", text)
        text = BEARER.sub(r"\1\2<token>", text)
        text = KEY_VALUE.sub(r"\1<redacted>", text)
        text = URL.sub(self.url, text)
        text = GIT_REMOTE.sub("<git remote>", text)
        text = EMAIL.sub("<email>", text)
        text = ACCOUNT.sub(r"\1\2<account>", text)
        if self.home and self.home != "/":
            text = text.replace(self.home, "~")
        text = HOME_PATH.sub("~", text)
        text = ABS_PATH.sub(self.path, text)
        text = REL_PATH.sub(self.rel_path, text)
        names = self._names_pattern()
        if names:
            text = names.sub(lambda m: self.names[m.group(0)], text)
        text = UUID.sub("<id>", text)
        text = LONG_HEX.sub(lambda m: m.group(0) if m.group(0) in self.keep else "<hex>", text)
        text = BASE64ISH.sub(lambda m: "<secret>" if (re.search(r"[A-Z]", m.group(0)) and re.search(r"[a-z]", m.group(0))
                                                      and re.search(r"\d", m.group(0))) else m.group(0), text)
        text = IP.sub(lambda m: m.group(0) if m.group(0) in ("127.0.0.1", "0.0.0.0") else "<ip>", text)
        text = LOCAL_HOST.sub("<host>", text)
        return text

    def data(self, obj):
        """`obj` with every string in it, keys too, scrubbed."""
        if isinstance(obj, str):
            return self(obj)
        if isinstance(obj, dict):
            return {self(k) if isinstance(k, str) else k: self.data(v) for k, v in obj.items()}
        if isinstance(obj, (list, tuple)):
            return [self.data(v) for v in obj]
        return obj


# ------------------------------------------------------------------------------------------------ names

class Names:
    """card-1, repo-1, machine-1: one label per value of each kind, numbered in the order first seen."""

    def __init__(self):
        self.labels = {}
        self.counts = {}

    def label(self, kind, key):
        if (kind, key) not in self.labels:
            self.counts[kind] = self.counts.get(kind, 0) + 1
            self.labels[(kind, key)] = "%s-%d" % (kind, self.counts[kind])
        return self.labels[(kind, key)]


def read_json(path):
    try:
        return json.loads(Path(path).read_text())
    except (OSError, ValueError):
        return None


def repo_key(path):
    """A repository's name from its git dir or worktree path: /x/proj/.git and /x/proj both give proj."""
    p = Path(str(path or "").rstrip("/"))
    if p.name == ".git":
        p = p.parent
    return re.sub(r"\.git$", "", p.name)


def task_dirs(work_dir):
    """Every card folder in the work folder, oldest first (by its state.json's `created`)."""
    out = []
    try:
        entries = list(Path(work_dir).iterdir())
    except OSError:
        return out
    for d in entries:
        state = read_json(d / "state.json") if d.is_dir() else None
        if isinstance(state, dict):
            out.append((str(state.get("created") or ""), d.name, d, state))
    out.sort(key=lambda x: (x[0], x[1]))
    return [(d, state) for _, _, d, state in out]


def collect_names(ctx, tasks):
    """The scrubber's names: everything Flow knows of that is the person's, each with what stands for it. Returns
    ({value: label}, secrets, {card folder: label}, {host: label}, the Names that numbered them)."""
    names = Names()
    pairs = {}
    secrets = []

    def add(value, label):
        value = value.strip() if isinstance(value, str) else ""
        if value and value not in pairs:
            pairs[value] = label

    def add_repo(value):
        """A repository by its git dir or folder (/x/proj/.git), owner/name, or name: each spelling, one label."""
        value = str(value or "").strip()
        if not value:
            return
        if value.startswith(("/", "~")):
            value = repo_key(value)
        owner, _, name = value.rpartition("/")
        label = names.label("repo", name.lower())
        add(value, label)
        add(name, label)
        if owner:
            add(owner, "<account>")

    card_of = {}
    for d, state in tasks:
        label = names.label("card", d.name)
        card_of[d.name] = label
        add(d.name, label)
        add(d.name.split("@")[0], label)
        # A worktree's folder is often named after its repository: it takes the repository's label.
        add_repo(state.get("repo"))
        add(Path(str(state.get("worktree") or "")).name, label)
        for k in ("branch", "title"):
            add(state.get(k), label)
        if isinstance(state.get("ticket"), str) and len(state["ticket"]) <= 200:
            add(state["ticket"], label)
        info = state.get("ticket_info") if isinstance(state.get("ticket_info"), dict) else {}
        for k in ("title", "key"):
            add(info.get(k), label)
        cached = read_json(d / ".pr.json")
        pr = cached.get("pr") if isinstance(cached, dict) else None
        if isinstance(pr, dict):
            add(pr.get("title"), label)
            add(pr.get("headRefName"), label)
            head = pr.get("headRepository")
            if isinstance(head, dict):
                add_repo(head.get("nameWithOwner"))
    try:
        repo_dirs = sorted(p for p in (Path(ctx["config_dir"]) / "repos").iterdir() if p.is_dir())
    except OSError:
        repo_dirs = []
    for p in repo_dirs:
        add_repo(p.name)
        logins = read_json(p / "logins.json")
        for row in logins if isinstance(logins, list) else []:
            if isinstance(row, dict):
                secrets += [str(row.get(k) or "") for k in ("user", "password", "note", "where")]
        repo = read_json(p / "repo.json")
        if isinstance(repo, dict) and isinstance(repo.get("github"), str):
            add_repo(repo["github"])
    cached = read_json(Path(ctx["cache_dir"]) / "github-repos.json")
    for r in (cached.get("repos") or []) if isinstance(cached, dict) else []:
        if isinstance(r, dict) and isinstance(r.get("full_name"), str):
            add_repo(r["full_name"])
    machine_of = {}
    for host, _source in ctx.get("hosts") or []:
        label = names.label("machine", host)
        machine_of[host] = label
        bare = host.split("@")[-1]
        for value in (host, bare, bare.split(".")[0]):
            add(value, label)
    for who in ctx.get("user_names") or []:
        add(who, "<user>")
    for host in ctx.get("host_names") or []:
        add(host, "<host>")
    return pairs, secrets, card_of, machine_of, names


def user_names(home):
    """The person's own names on this machine: their login, home folder's name, and git's name and email."""
    out = []
    try:
        out.append(getpass.getuser())
    except (KeyError, OSError):
        pass
    out.append(Path(home).name)
    for key in ("user.name", "user.email"):
        try:
            r = subprocess.run(["git", "config", "--global", key], capture_output=True, text=True, timeout=5)
            out.append(r.stdout.strip())
        except (OSError, subprocess.SubprocessError):
            pass
    return [n for n in out if n]


def host_names():
    try:
        name = socket.gethostname()
    except OSError:
        return []
    return [name, name.split(".")[0]]


# ------------------------------------------------------------------------------------------------ picking lines

TRACEBACK = "Traceback (most recent call last):"
FRAME = re.compile(r'^\s+File "([^"]+)", line (\d+), in (.+)$')
# Flow's own words: its errors (`flow: ...`, `flow home: ...`), its notices (`>> ...`), the HTTP server's.
FLOW_LINE = re.compile(r"^(?:flow(?: [a-z][a-z-]*)?: |>> |Exception occurred during processing of request|"
                       r"-{20,}$|Interrupted\. )")
EXC_LINE = re.compile(r"^([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning|Iteration))(?::(.*))?$")


def _flow_frame(path):
    return bool(FLOW_FILE.search(path))


def _stdlib_frame(path):
    return bool(STDLIB.search(path)) or path.startswith("<frozen ")


def flow_lines(text, scrub, service=False):
    """Flow's own error lines and Python tracebacks from a log, scrubbed; everything else in it is left out.

    A traceback is kept only when each of its frames is Flow's code or Python's own, and (outside the service's
    log, which is Flow's process alone) at least one is Flow's: a traceback a program of the person's printed into
    an agent's output is never Flow's. Code lines are kept for those frames, and only the first line of the error."""
    out = []
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.strip() == TRACEBACK:
            j = i + 1
            frames = []
            while j < len(lines) and (lines[j].startswith(" ") or not lines[j].strip()):
                m = FRAME.match(lines[j])
                if m:
                    frames.append([m.group(1), m.group(2), m.group(3), []])
                elif frames and lines[j].strip():
                    frames[-1][3].append(lines[j])
                j += 1
            exc = lines[j] if j < len(lines) else ""
            ours = frames and all(_flow_frame(f[0]) or _stdlib_frame(f[0]) for f in frames) \
                and (service or any(_flow_frame(f[0]) for f in frames))
            if ours:
                out.append(TRACEBACK)
                for path, num, func, code in frames:
                    out.append('  File "%s", line %s, in %s' % (scrub(path), num, scrub(func[:80])))
                    out += [scrub(c[:200]) for c in code[:3]]
                m = EXC_LINE.match(exc.strip())
                if m:
                    out.append(scrub(exc.strip()[:LINE_MAX]))
            i = j + 1 if j < len(lines) and EXC_LINE.match(exc.strip()) else j
            continue
        if FLOW_LINE.match(line):
            out.append(scrub(line[:LINE_MAX]))
        i += 1
    return out


# ------------------------------------------------------------------------------------------------ the files

SAFE_WORD = re.compile(r"^[a-z][a-z0-9_.-]{0,40}$")
VERSION = re.compile(r"^\d+(?:\.\d+){1,3}(?:[-+][\w.]{1,20})?$")
TIME = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?$")
STAGE_TIMES = ("started", "finished", "updated", "at")
STAGE_WORDS = ("status", "verdict", "mode", "skipped_code")


def stage_name(name):
    if not isinstance(name, str):
        return None
    if name.startswith("review-lane-"):
        return "review-lane"
    return name if SAFE_WORD.match(name) else None


def word(value):
    return value if isinstance(value, str) and SAFE_WORD.match(value) else None


def version_word(value):
    return value if isinstance(value, str) and VERSION.match(value) else None


def stamp(value):
    return value if isinstance(value, str) and TIME.match(value) else None


def epoch(at):
    try:
        return time.mktime(time.strptime(at[:19], "%Y-%m-%dT%H:%M:%S"))
    except (TypeError, ValueError):
        return None


def card_entry(label, d, state, scrub):
    stages = {}
    for name, s in sorted((state.get("stages") or {}).items()):
        n = stage_name(name)
        if not n or not isinstance(s, dict):
            continue
        row = {}
        for k in STAGE_WORDS:
            if word(s.get(k)):
                row[k] = s[k]
        for k in STAGE_TIMES:
            if stamp(s.get(k)):
                row[k] = s[k]
        for k in ("findings", "attempt", "round"):
            if isinstance(s.get(k), int) and not isinstance(s.get(k), bool):
                row[k] = s[k]
        for k in ("accepted", "suite_only"):
            if isinstance(s.get(k), bool):
                row[k] = s[k]
        if s.get("skipped"):
            row["skipped"] = True
        if isinstance(s.get("error"), str) and s["error"]:
            row["error"] = scrub(s["error"].splitlines()[0][:300])
        stages[n] = row
    return {"card": label, "kind": word(state.get("kind")) or "build", "created": stamp(state.get("created")),
            "stages": stages}


def run_lines(label, d, cutoff, scrub):
    """The card's runs from its events.jsonl, newest last: each command with its start, end, length and exit code,
    each stage's change of status, and the slot and setup states; then Flow's error lines and tracebacks from the
    output of each command the app started (logs/app-<command>-<time>.log)."""
    out = []
    open_runs = {}
    try:
        lines = (d / "events.jsonl").read_text(errors="replace").splitlines()
    except OSError:
        lines = []
    for raw in lines:
        try:
            e = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(e, dict):
            continue
        at = stamp(e.get("at"))
        if not at or (epoch(at) or 0) < cutoff:
            continue
        kind = e.get("type")
        if kind == "command" and word(e.get("command")):
            cmd = e["command"]
            if e.get("status") == "start":
                row = {"type": "run", "card": label, "command": cmd, "start": at, "end": None, "seconds": None,
                       "code": None}
                open_runs[cmd] = row
                out.append(row)
            elif e.get("status") == "exit":
                row = open_runs.pop(cmd, None)
                if row is None:
                    row = {"type": "run", "card": label, "command": cmd, "start": None, "end": None, "seconds": None,
                           "code": None}
                    out.append(row)
                row["end"] = at
                if row["start"]:
                    row["seconds"] = int((epoch(at) or 0) - (epoch(row["start"]) or 0))
                row["code"] = e.get("code") if isinstance(e.get("code"), int) else None
                if isinstance(e.get("error"), str) and e["error"]:
                    row["error"] = scrub(e["error"].strip().splitlines()[0][:LINE_MAX])
                if e.get("signin_expired") in ("claude", "codex", "antigravity", "gemini"):
                    row["signin_expired"] = e["signin_expired"]
        elif kind == "background" and word(e.get("what")):
            # A command flow home started in the background (lib/flowapi.py start_command), by its process.
            key = ("background", e.get("pid"))
            if e.get("status") == "start":
                row = {"type": "background", "card": label, "command": e["what"], "group": word(e.get("group")),
                       "start": at, "end": None, "seconds": None, "code": None}
                open_runs[key] = row
                out.append(row)
            elif e.get("status") == "exit" and key in open_runs:
                row = open_runs.pop(key)
                row["end"] = at
                row["seconds"] = e.get("seconds") if isinstance(e.get("seconds"), int) else None
                row["code"] = e.get("code") if isinstance(e.get("code"), int) else None
                if isinstance(e.get("error"), str) and e["error"]:
                    row["error"] = scrub(e["error"].strip().splitlines()[0][:LINE_MAX])
        elif kind == "stage" and stage_name(e.get("stage")):
            row = {"type": "stage", "card": label, "at": at, "stage": stage_name(e["stage"]),
                   "status": word(e.get("status")), "was": word(e.get("was"))}
            out.append(row)
        elif kind in ("slot", "stack_setup"):
            row = {"type": kind, "card": label, "at": at, "state": word(e.get("state"))}
            if isinstance(e.get("error"), str) and e["error"]:
                row["error"] = scrub(e["error"].strip().splitlines()[0][:300])
            out.append(row)
        elif kind == "turn_timing":
            # A chat turn's phases (bin/flow turn_timing): Flow's own step names and milliseconds only.
            row = {"type": "turn_timing", "card": label, "at": at, "conversation": word(e.get("conversation")),
                   "runner": word(e.get("runner")), "browser": e.get("browser") is True}
            for k in ("before_spawn", "first_event", "first_text", "total", "code"):
                if isinstance(e.get(k), int) and not isinstance(e.get(k), bool):
                    row[k] = e[k]
            if re.match(r"^[a-z_]{1,40}$", str(e.get("brief") or "")):
                row["brief"] = e["brief"]  # whether it opened with a linked brief, or the short name of why not
            for k in ("steps", "meanwhile"):
                steps = e.get(k) if isinstance(e.get(k), dict) else {}
                row[k] = {s: v for s, v in steps.items() if re.match(r"^[a-z_]{1,40}$", str(s))
                          and isinstance(v, int) and not isinstance(v, bool)}
            out.append(row)
        elif kind in ("notice", "needs_you", "ready", "done", "waiting"):
            row = {"type": kind, "card": label, "at": at, "code": word(e.get("code"))}
            for k, v in e.items():
                if isinstance(v, int) and not isinstance(v, bool) and k not in ("seq", "pid"):
                    row[k] = v
            out.append(row)
    try:
        logs = sorted((d / "logs").glob("app-*.log"))
    except OSError:
        logs = []
    for log in logs:
        m = re.match(r"^app-([a-z][a-z-]*)-(\d{8})-(\d{6})\.log$", log.name)
        try:
            if not m or log.stat().st_mtime < cutoff:
                continue
            text = log.read_text(errors="replace")
        except OSError:
            continue
        picked = flow_lines(text, scrub)
        if picked:
            at = time.strftime("%Y-%m-%dT%H:%M:%S", time.strptime(m.group(2) + m.group(3), "%Y%m%d%H%M%S"))
            out.append({"type": "output", "card": label, "command": m.group(1), "at": at, "lines": picked[-200:]})
    return out


def phase_lines(state_dir, cutoff, names, scrub):
    """How long each step took (durations.jsonl in flow's state folder), with each repository by its label."""
    out = []
    try:
        lines = (Path(state_dir) / "durations.jsonl").read_text(errors="replace").splitlines()
    except OSError:
        return out
    for raw in lines[-MAX_RUNS:]:
        try:
            e = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(e, dict) or not stamp(e.get("at")) or (epoch(e["at"]) or 0) < cutoff:
            continue
        out.append({"type": "phase", "at": e["at"], "command": word(e.get("command")), "phase": word(e.get("phase")),
                    "seconds": e.get("s") if isinstance(e.get("s"), (int, float)) else None,
                    "repo": names.label("repo", repo_key(e.get("repo")).lower()) if e.get("repo") else None})
    return out


APP_ENTRY = re.compile(r"^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) \[([\w-]{1,40})\] ?(.*)$")
SETUP_LINE = re.compile(r"^(?:machine (\S+) )?([a-z]{2,20}) (done|failed)(?:: (.*))?$")
SETUP_STEPS = {"clt", "flow", "agents", "tools", "link", "containers", "github", "codex", "claude", "antigravity", "gemini",
               "identity", "rest"}


def app_entries(log_dir, cutoff):
    """The app's log (main.log and the one before it) as [(at, kind, [lines])], oldest first, from `cutoff` on.
    Its times are UTC (toISOString)."""
    entries = []
    for name in ("main.log.1", "main.log"):
        try:
            text = (Path(log_dir) / name).read_text(errors="replace")
        except OSError:
            continue
        for line in text.splitlines():
            m = APP_ENTRY.match(line)
            if m:
                entries.append([m.group(1), m.group(2), [m.group(3)]])
            elif entries:
                entries[-1][2].append(line)
    return [e for e in entries if calendar.timegm(time.strptime(e[0][:19], "%Y-%m-%dT%H:%M:%S")) >= cutoff]


STACK_FRAME = re.compile(r"^\s+at \S")


def app_log(entries, scrub):
    """Each entry's first line and its stack frames: a message's further lines (a command's output a failed call
    carried) are left out."""
    out = []
    for at, kind, lines in entries:
        frames = [l[:LINE_MAX] for l in lines[1:] if STACK_FRAME.match(l)][:30]
        text = "\n".join([lines[0][:LINE_MAX]] + frames)[:ENTRY_MAX]
        out.append("%s [%s] %s" % (at, kind, scrub(text)))
    return out[-MAX_LINES:]


def setup_results(entries, machine_of, scrub):
    out = []
    for at, kind, lines in entries:
        if kind != "setup":
            continue
        m = SETUP_LINE.match(lines[0])
        if not m or m.group(2) not in SETUP_STEPS:
            continue
        host = m.group(1)
        out.append({"at": at, "machine": "this" if not host else machine_of.get(host, "machine-?"),
                    "step": m.group(2), "result": m.group(3),
                    **({"error": scrub(m.group(4)[:300])} if m.group(4) else {})})
    return out


def tool_versions(run=None):
    """The version of each tool Flow uses, as the number alone."""
    run = run or (lambda argv: subprocess.run(argv, capture_output=True, text=True, timeout=10))
    out = {}
    for name in ("git", "node", "npm", "gh", "claude", "codex", "agy", "gemini", "docker", "ffmpeg"):
        try:
            r = run([name, "-version" if name == "ffmpeg" else "--version"])
        except (OSError, subprocess.SubprocessError):
            out[name] = None
            continue
        # The start of its first line: a tool prints what it likes, and a version is never far in.
        m = re.search(r"\d+\.\d+(?:\.\d+)*", (r.stdout or r.stderr or "").strip().split("\n")[0][:200])
        out[name] = m.group(0) if r.returncode == 0 and m else None
    return out


def doctor_items(items, scrub):
    out = []
    for i in items or []:
        if not isinstance(i, dict):
            continue
        out.append({"id": scrub(str(i.get("id") or "")), "area": scrub(str(i.get("area") or "")),
                    "level": word(i.get("level")), "required": bool(i.get("required")),
                    "message": scrub(str(i.get("message") or "")[:LINE_MAX]),
                    **({"fix": scrub(str(i["fix"])[:LINE_MAX])} if i.get("fix") else {})})
    return out


def settings_shape(layers, known_keys):
    """Which of Flow's settings each file sets: on/off ones with their value, every other one only as "set"."""
    out = {}
    for name, data in layers.items():
        if not isinstance(data, dict):
            continue
        out[name] = {k: (v if isinstance(v, bool) else "set") for k, v in sorted(data.items())
                     if k in known_keys and isinstance(k, str)}
    return out


def gather(ctx):
    """Every file of the bundle, as {name: text}. `ctx`: root, config_dir, work_dir, cache_dir, state_dir, home,
    days, app_logs (folder or None), app_version, flow_version (`flowops.version`), doctor (items, or a callable
    giving them), tools ({name: version} or None to ask), settings ({file name: dict}), known_keys, hosts
    ([(host, source)]), user_names, host_names, now."""
    now = ctx.get("now") or time.time()
    days = ctx.get("days") or DEFAULT_DAYS
    cutoff = now - days * 86400
    tasks = task_dirs(ctx["work_dir"])
    pairs, secrets, card_of, machine_of, names = collect_names(ctx, tasks)
    version = dict(ctx.get("flow_version") or {})
    scrub = Scrubber(home=ctx.get("home"), names=pairs, secrets=secrets, keep=[version.get("commit")])

    doctor = ctx.get("doctor")
    try:
        items = doctor() if callable(doctor) else doctor
        doctor_error = None
    except Exception as e:  # a doctor that fails is still worth a bundle, saying so
        items, doctor_error = [], "%s: %s" % (type(e).__name__, e)
    checks = doctor_items(items, scrub)
    counts = {k: sum(1 for i in checks if i["level"] == k) for k in ("ok", "warn", "fail")}
    kinds = {}
    for _, state in tasks:
        k = word(state.get("kind")) or "build"
        kinds[k] = kinds.get(k, 0) + 1
    mac = platform.mac_ver()[0] if sys.platform == "darwin" else ""
    summary = {
        "made": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now)),
        "days": days,
        "app": {"version": version_word(ctx.get("app_version"))},
        "flow": {"commit": version.get("commit") or None, "bundled": bool(version.get("bundled")),
                 "dirty": bool(version.get("dirty")), "api": version.get("api"),
                 "app_version": version_word(version.get("app_version"))},
        "system": {"os": platform.system(), "release": platform.release(), "macos": mac or None,
                   "arch": platform.machine(), "python": platform.python_version()},
        "tools": ctx["tools"] if ctx.get("tools") is not None else tool_versions(),
        "doctor": {"counts": counts, "items": checks,
                   **({"error": scrub(doctor_error[:LINE_MAX])} if doctor_error else {})},
        "settings": settings_shape(ctx.get("settings") or {}, set(ctx.get("known_keys") or ())),
        "cards": {"total": len(tasks), "by_kind": kinds},
        "machines": len(machine_of),
    }
    cards = [card_entry(card_of[d.name], d, state, scrub) for d, state in tasks]
    runs = []
    for d, _state in tasks:
        runs += run_lines(card_of[d.name], d, cutoff, scrub)
    runs += phase_lines(ctx["state_dir"], cutoff, names, scrub)
    runs.sort(key=lambda r: r.get("at") or r.get("start") or r.get("end") or "")
    runs = runs[-MAX_RUNS:]

    try:
        home_log = (Path(ctx["cache_dir"]) / "home.log").read_text(errors="replace")
    except OSError:
        home_log = ""
    service = flow_lines("\n".join(home_log.splitlines()[-20 * MAX_LINES:]), scrub, service=True)[-MAX_LINES:]
    entries = app_entries(ctx["app_logs"], cutoff) if ctx.get("app_logs") else []
    machines = {"machines": [{"id": machine_of[h], "source": word(src)} for h, src in ctx.get("hosts") or []
                             if h in machine_of],
                "setup": setup_results(entries, machine_of, scrub)}
    commit = (version.get("commit") or "unknown")[:12]
    files = {
        "README.txt": README.format(made=summary["made"], commit=commit, days=days),
        "summary.json": json.dumps(summary, indent=2) + "\n",
        "cards.json": json.dumps(cards, indent=1) + "\n",
        "runs.jsonl": "".join(json.dumps(r) + "\n" for r in runs),
        "service.log": "".join(l + "\n" for l in service),
        "app.log": "".join(l + "\n" for l in app_log(entries, scrub)) if ctx.get("app_logs") else
        "(The Flow app's log was not asked for: this bundle was made in Terminal.)\n",
        "machines.json": json.dumps(machines, indent=1) + "\n",
    }
    # Defence in depth: every file goes through the scrubber once more as a whole. A JSON file that would no
    # longer parse after it keeps its field-by-field scrubbed form.
    for name, text in list(files.items()):
        if name == "README.txt":
            continue
        again = scrub(text)
        if name.endswith(".json"):
            try:
                json.loads(again)
            except ValueError:
                continue
        elif name.endswith(".jsonl"):
            try:
                [json.loads(l) for l in again.splitlines() if l]
            except ValueError:
                continue
        files[name] = again
    return files, summary


def diagnostics(summary):
    """The short text Copy diagnostics puts on the clipboard: versions and Flow's checks, from the same summary."""
    flow = summary["flow"]
    system = summary["system"]
    where = "came with the app %s" % flow["app_version"] if flow["bundled"] else \
        ("a checkout with local edits" if flow["dirty"] else "a checkout")
    lines = ["Flow diagnostics, %s" % summary["made"].replace("T", " "),
             "App: %s" % (summary["app"]["version"] or "not asked (made in Terminal)"),
             "Flow: %s (%s)" % ((flow["commit"] or "unknown")[:12], where),
             "System: %s %s, %s, Python %s" % ("macOS" if system["macos"] else system["os"],
                                              system["macos"] or system["release"], system["arch"], system["python"]),
             "Tools: " + (", ".join("%s %s" % (k, v) for k, v in summary["tools"].items() if v) or "none found")]
    counts = summary["doctor"]["counts"]
    lines.append("Checks: %d ok, %d warning%s, %d failure%s" % (counts["ok"], counts["warn"], "" if counts["warn"] == 1
                                                               else "s", counts["fail"], "" if counts["fail"] == 1 else "s"))
    for i in summary["doctor"]["items"]:
        if i["level"] != "ok":
            lines.append("  %s %s: %s" % ("FAIL" if i["level"] == "fail" else "WARN", i["id"], i["message"]))
    if summary["doctor"].get("error"):
        lines.append("  The checks did not finish: %s" % summary["doctor"]["error"])
    kinds = summary["cards"]["by_kind"]
    lines.append("Cards: %d%s" % (summary["cards"]["total"], " (%s)" % ", ".join(
        "%d %s" % (n, k) for k, n in sorted(kinds.items())) if kinds else ""))
    lines.append("Other machines: %d" % summary["machines"])
    return "\n".join(lines) + "\n"


def write_zip(files, out):
    """Writes the bundle to `out` (through a file beside it, so a half-written zip is never left there)."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(".%s.%d.part" % (out.name, os.getpid()))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for name in ("README.txt", "summary.json", "cards.json", "runs.jsonl", "service.log", "app.log",
                     "machines.json"):
            info = zipfile.ZipInfo("flow-logs/" + name, time.localtime()[:6])
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, files[name])
    tmp.write_bytes(buf.getvalue())
    os.replace(str(tmp), str(out))
    return [{"name": name, "bytes": len(files[name].encode())} for name in files]
