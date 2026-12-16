"""How long Claude's, Codex's and Gemini's sign-ins on this machine still hold, and whether one has already ended.

Two sources, neither secret:
- what the CLIs say about themselves: `claude auth status` has `loginExpiresAt` (Claude Code 2.1 and later); Codex
  says only whether it is logged in, and its credentials file's modification time tells a new sign-in from the old
  one (the file is never read); Gemini has no status command, so its sign-in is its credentials file being there (Google
  sign-in) or an API key in its environment, and that file's time likewise tells a new sign-in from the old one;
- what they print while an agent runs: Claude's own warning ("Warning: this sign-in ends between 2026-12-14 and
  2026-12-17 ...") and the errors either one ends on when a sign-in no longer works.

flow keeps the latest of what runs said in signins.json in its state folder, per machine (each machine keeps its own).
`flow doctor` reads both and puts the result on its signin.claude, signin.codex and signin.gemini items, which the app
turns into the boards' banner and the machine's rows. A command that ended because a sign-in no longer works is a
card stop of its own (bin/flow stopped_view: why "signin_expired").
"""
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

FILE = "signins.json"
# Claude Code starts warning this many days before a sign-in ends, and its end can come up to MARGIN days early.
WARN_DAYS = 10
MARGIN_DAYS = 3
# How much of an agent's log is read: the end of what it printed, where a CLI's last words are.
TAIL_BYTES = 64 * 1024
TAIL_LINES = 40

DATE = r"(\d{4}-\d{2}-\d{2})"
# Claude Code's three warnings (2.1.330 and later), each as (pattern, state).
CLAUDE_WARNINGS = [
    (re.compile(r"this sign-in ends between %s and %s" % (DATE, DATE)), "ends_soon"),
    (re.compile(r"this sign-in can end at any time from now until %s" % DATE), "ends_soon"),
    (re.compile(r"this sign-in may have ended between %s and %s" % (DATE, DATE)), "expired"),
]

# The last words of a run that ended because its sign-in no longer works, from the CLIs' own messages. Only these:
# an agent's own output can mention "401" or "API key" for any reason, so nothing looser counts.
AUTH_FAILURES = {
    "claude": [re.compile(p) for p in (
        r"Not logged in\W{1,4}(?:Please run /login|Run claude auth login|run /login)",
        r"(?:OAuth token revoked|Login expired|Login reached its time limit|Authentication required)\s*\W\s*"
        r"(?:Please run /login|Sign in again)",
        r"Failed to authenticate: (?:this login reached its time limit|your claude\.ai login expired|OAuth token revoked)",
        r"OAuth token has expired",
        r"API Error: 401\b.*authentication_error",
    )],
    "codex": [re.compile(p) for p in (
        r"Your access token could not be refreshed",
        r"Your authentication session could not be refreshed automatically",
        r"Not logged in\. Run `?codex login",
        r"refresh_token_(?:expired|reused|invalidated)",
    )],
    "gemini": [re.compile(p) for p in (
        r"Please set an Auth method",
        r"GEMINI_API_KEY environment variable not found",
        r"(?:Failed to login|Login with Google failed)",
        r"invalid_grant",
        r"Token has been expired or revoked",
        r"API key not valid\. Please pass a valid API key",
    )],
}

TOOLS = ("claude", "codex", "gemini")


def utc_now():
    return datetime.now(timezone.utc)


def stamp(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_time(text):
    """A timestamp the CLIs or this file write ("2026-12-17T19:46:05.815Z"), as an aware datetime, or None."""
    if not isinstance(text, str) or not text:
        return None
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone(timezone.utc)
    except ValueError:
        return None


def end_of(day):
    """The last moment of a UTC date ("2026-12-17"), which is when a sign-in said to end "by" it has ended."""
    return datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=timezone.utc) + timedelta(days=1)


# --------------------------------------------------------------------------------------------- reading output

def tail_text(path):
    """The end of what an agent printed (after flow's `--- output ---` line, when the log has one)."""
    try:
        with open(str(path), "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - TAIL_BYTES))
            text = f.read().decode("utf-8", "replace")
    except OSError:
        return ""
    head, sep, rest = text.rpartition("\n--- output ---\n")
    return rest if sep else text


def claude_warning(text):
    """Claude's own warning about its sign-in in `text`, as {state, from, ends}, or None. `ends` is the last day it
    can hold; `from` the first day it can end."""
    for pattern, state in CLAUDE_WARNINGS:
        m = pattern.search(text or "")
        if m:
            days = m.groups()
            ends = days[-1]
            start = days[0] if len(days) == 2 else (end_of(ends) - timedelta(days=MARGIN_DAYS + 1)).strftime("%Y-%m-%d")
            return {"state": state, "from": start, "ends": ends}
    return None


def auth_failure(tool, text):
    """The line a run of `tool` ended on when its sign-in no longer works, or None. Only the last lines count."""
    lines = [l for l in (text or "").splitlines() if l.strip()][-TAIL_LINES:]
    for line in reversed(lines):
        for pattern in AUTH_FAILURES.get(tool, []):
            if pattern.search(line):
                return " ".join(line.split())[:300]
    return None


def read_run(tool, log, code):
    """What one agent's run says about its sign-in: {tool, warning, failure, ok}. `failure` only when it exited non-zero."""
    text = tail_text(log)
    return {"tool": tool, "warning": claude_warning(text) if tool == "claude" else None,
            "failure": auth_failure(tool, text) if code not in (0, None) else None, "ok": code == 0}


# --------------------------------------------------------------------------------------------- the state file

def load(state_dir):
    try:
        data = json.loads((Path(state_dir) / FILE).read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def save(state_dir, data):
    path = Path(state_dir) / FILE
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2) + "\n")
        os.replace(str(tmp), str(path))
    except OSError:
        pass


def codex_home():
    return Path(os.environ.get("CODEX_HOME") or os.path.expanduser("~/.codex"))


def codex_mark():
    """When Codex's credentials file last changed (a new sign-in rewrites it), or None when it keeps them elsewhere.
    Only the file's time is read, never what is in it."""
    try:
        return int((codex_home() / "auth.json").stat().st_mtime)
    except OSError:
        return None


def gemini_home():
    return Path(os.environ.get("GEMINI_CLI_HOME") or os.path.expanduser("~")) / ".gemini"


GEMINI_KEYS = ("GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI")


def gemini_signed_in():
    """Whether Gemini CLI has a way in: its Google sign-in's credentials file, an API key in the environment, or its
    own .env file. Only whether they exist is looked at, never what they hold."""
    if any(os.environ.get(k) for k in GEMINI_KEYS):
        return True
    return (gemini_home() / "oauth_creds.json").exists() or (gemini_home() / ".env").exists()


def gemini_mark():
    try:
        return int((gemini_home() / "oauth_creds.json").stat().st_mtime)
    except OSError:
        return None


def mark_of(tool, claude_mark=None):
    return claude_mark if tool == "claude" else codex_mark() if tool == "codex" else gemini_mark()


def observe(state_dir, runs, claude_mark=None, now=None):
    """Keeps what these runs said: a warning or a failed sign-in is remembered (with the sign-in it was about: Claude's
    loginExpiresAt, Codex's credentials file's time); a run that finished fine with nothing to say clears it. Returns
    the tools whose sign-in failed."""
    now = now or utc_now()
    data = load(state_dir)
    failed = []
    for tool in TOOLS:
        mine = [r for r in runs if r["tool"] == tool]
        if not mine:
            continue
        entry = data.get(tool) or {}
        bad = next((r["failure"] for r in mine if r["failure"]), None)
        warning = next((r["warning"] for r in mine if r["warning"]), None)
        if bad:
            entry["failed"] = {"at": stamp(now), "line": bad, "mark": mark_of(tool, claude_mark)}
            failed.append(tool)
        elif any(r["ok"] for r in mine):
            entry.pop("failed", None)
        if warning:
            entry["warning"] = dict(warning, seen=stamp(now))
        elif tool == "claude" and any(r["ok"] for r in mine):
            # Claude warns on every run inside the window, so a run that finished without one means a new sign-in.
            entry.pop("warning", None)
        if entry:
            data[tool] = entry
        else:
            data.pop(tool, None)
    save(state_dir, data)
    return failed


# --------------------------------------------------------------------------------------------- what doctor says

def from_expiry(expires, now):
    """A sign-in's state from when it ends: expired, ends_soon (inside Claude's own warning window) or None (fine)."""
    if expires <= now:
        return "expired"
    if expires - now <= timedelta(days=WARN_DAYS):
        return "ends_soon"
    return None


def view(tool, status, state_dir, now=None):
    """The sign-in's state for doctor: {state: ends_soon|expired, from, ends, source, line?}, or None while it is fine
    (or flow knows nothing). `status` is what `<tool> auth status` printed, as parsed JSON (Claude) or None."""
    now = now or utc_now()
    entry = load(state_dir).get(tool) or {}
    expires = parse_time((status or {}).get("loginExpiresAt")) if tool == "claude" else None
    failed = entry.get("failed")
    if failed:
        mark = failed.get("mark")
        current = (status or {}).get("loginExpiresAt") if tool == "claude" else mark_of(tool)
        # A failure about the sign-in still in place holds; once the person signs in again, the mark moves on. A run
        # refused while there was no sign-in at all (no mark) is about none: a sign-in there now is a new one. Only when
        # the CLI keeps its sign-in where flow can't see it (no mark now either) does the failure keep holding.
        if current is None or mark == current:
            return {"state": "expired", "from": None, "ends": None, "source": "run", "line": failed.get("line")}
    if expires:
        state = from_expiry(expires, now)
        if not state:
            return None
        ends = expires.strftime("%Y-%m-%d")
        start = (expires - timedelta(days=MARGIN_DAYS)).strftime("%Y-%m-%d")
        return {"state": state, "from": start, "ends": ends, "source": "status"}
    warning = entry.get("warning")
    if tool == "claude" and warning and warning.get("ends"):
        state = "expired" if end_of(warning["ends"]) <= now else warning.get("state") or "ends_soon"
        return {"state": state, "from": warning.get("from"), "ends": warning["ends"], "source": "run"}
    return None


def claude_status(result):
    """`claude auth status`'s JSON, or {} when it printed none. It holds no secret (whether you are logged in, the
    account, when the sign-in ends)."""
    try:
        data = json.loads(result.stdout or "")
    except (ValueError, AttributeError):
        return {}
    return data if isinstance(data, dict) else {}


def words(tool, v):
    """doctor's message for a sign-in that ends soon or has ended."""
    if v["state"] == "expired":
        return "%s's sign-in has ended%s" % (tool, "" if v.get("source") == "status" else " (its last run was refused)")
    if v.get("from") and v["from"] != v.get("ends"):
        return "%s is signed in, but the sign-in ends between %s and %s" % (tool, v["from"], v["ends"])
    return "%s is signed in, but the sign-in ends by %s" % (tool, v["ends"])
