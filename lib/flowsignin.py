"""How long Claude's, Codex's, Antigravity's and Gemini's sign-ins on this machine still hold, and whether one has already ended.

Two sources, neither secret:
- what the CLIs say about themselves: `claude auth status` has `loginExpiresAt` (Claude Code 2.1 and later); Codex
  says only whether it is logged in, and its credentials file's modification time tells a new sign-in from the old
  one (the file is never read); Gemini has no status command, so its sign-in is the method it would use (its settings',
  else its environment's) with that method's credential there (gemini_method), and the time of the file that holds it
  tells a new sign-in from the old one; Antigravity says whether it is signed in (`agy login --status`), unless Flow
  holds a Gemini API key for it (antigravity_key);
- what they print while an agent runs: Claude's own warning ("Warning: this sign-in ends between 2026-12-14 and
  2026-12-17 ...") and the errors either one ends on when a sign-in no longer works.

flow keeps the latest of what runs said in signins.json in its state folder, per machine (each machine keeps its own).
`flow doctor` reads both and puts the result on its signin.claude, signin.codex, signin.antigravity and signin.gemini items, which the app
turns into the boards' banner and the machine's rows. A command that ended because a sign-in no longer works is a
card stop of its own (bin/flow stopped_view: why "signin_expired").

Gemini CLI has no sign-in command either, so this file is one, for the app to run here and over SSH:

    python3 lib/flowsignin.py gemini status   whether it is signed in, and how
    python3 lib/flowsignin.py gemini key      keeps the API key given on stdin, once Google accepts it
    python3 lib/flowsignin.py gemini google [project]
                                              signs in with a company Google account, in this terminal, with the
                                              company's Google Cloud project when it has one for this

and the same for Antigravity, whose own sign-in is only a command away but knows nothing of the key Flow keeps:

    python3 lib/flowsignin.py antigravity status | key | google
"""
import contextlib
import json
import os
import re
import select
import shutil
import signal
import subprocess
import sys
import tempfile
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
        r"When using Gemini API, you must specify the GEMINI_API_KEY",
        r"When using Vertex AI(?: with a Google Cloud project)?, you must (?:also )?specify",
        r"Manual authorization is required but the current session is non-interactive",
        r"This client is no longer supported for Gemini Code Assist for individuals",
        r"This account requires setting the GOOGLE_CLOUD_PROJECT",
        r"(?:Failed to login|Login with Google failed)",
        r"invalid_grant",
        r"Token has been expired or revoked",
        r"API [Kk]ey (?:not valid|not found|expired)\. Please (?:pass|renew)",
    )],
    "antigravity": [re.compile(p) for p in (
        r"authentication required\. Run 'agy' to log in",
        r"authentication failed or timed out",
        r"not signed in; run 'agy login'",
        r"the GEMINI_API_KEY environment variable is not set",
        r"API [Kk]ey (?:not valid|not found|expired)\. Please (?:pass|renew)",
    )],
}

TOOLS = ("claude", "codex", "antigravity", "gemini")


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
        # A name of this process's own: two commands ending together never write into each other's file.
        tmp = path.with_name("%s.%d.tmp" % (FILE, os.getpid()))
        tmp.write_text(json.dumps(data, indent=2) + "\n")
        os.replace(str(tmp), str(path))
    except OSError:
        # What was not kept is only ever missing word: a failure doctor does not say, or a tool not known to have
        # worked, on which nothing ends (a card's stop needs `worked`, bin/flow signin_stop_over).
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


def mark_of(tool, claude_mark=None):
    return claude_mark if tool == "claude" else codex_mark() if tool == "codex" else \
        antigravity_mark() if tool == "antigravity" else gemini_mark()


def observe(state_dir, runs, claude_mark=None, now=None):
    """Keeps what these runs said: a warning or a failed sign-in is remembered (with the sign-in it was about: Claude's
    loginExpiresAt, Codex's credentials file's time; a refusal that cannot say which keeps the one known). A run that
    finished fine clears the failure and is kept as when the tool last worked (`worked`: when that run ended, its
    `ended` in seconds, else now), unless it ended before the failure was kept: a command that ends late says nothing
    about a sign-in that ended after its agent did. Returns the tools whose sign-in failed."""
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
            mark = mark_of(tool, claude_mark)
            entry["failed"] = {"at": stamp(now), "line": bad,
                               "mark": (entry.get("failed") or {}).get("mark") if mark is None else mark}
            failed.append(tool)
        elif any(r["ok"] for r in mine):
            note_worked(entry, max(r.get("ended") or now.timestamp() for r in mine if r["ok"]))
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


def note_worked(entry, at):
    """Takes into a tool's `entry` that it worked at `at` (seconds): the failure kept before then is over, and `worked`
    is that time, the latest there was. Word of a run that ended no later than the failure was kept (to the second)
    changes nothing: the sign-in ended after it. Returns whether the entry changed."""
    failed = entry.get("failed")
    refused = parse_time(failed.get("at")) if isinstance(failed, dict) else None
    if failed and refused and int(at) <= refused.timestamp():
        return False
    entry.pop("failed", None)
    entry["worked"] = max(stamp(datetime.fromtimestamp(at, timezone.utc)), str(entry.get("worked") or ""))
    return True


def worked(state_dir, tool, at=None, only=None):
    """Keeps that `tool` worked here at `at` (seconds; now without one), by something other than a command's own runs
    (observe): a conversation's turn on it finished (bin/flow run_turn), or doctor saw a sign-in newer than the one
    refused (view; then `only` while that very failure is still the one kept, in case a later one came meanwhile)."""
    data = load(state_dir)
    entry = data.get(tool) if isinstance(data.get(tool), dict) else {}
    if only is not None and entry.get("failed") != only:
        return
    if note_worked(entry, utc_now().timestamp() if at is None else at):
        data[tool] = entry
        save(state_dir, data)


def worked_at(state_dir, tool):
    """When `tool` was last known to work here (an aware datetime): an agent run or a turn of it finished then, or
    doctor saw a new sign-in. None without that word (nothing kept, a file from before it was kept, one that cannot be
    read). A card stopped on the tool's sign-in is over only once this is later than its stop (bin/flow
    signin_stop_over): never because something is missing."""
    entry = load(state_dir).get(tool)
    return parse_time(entry.get("worked")) if isinstance(entry, dict) else None


# --------------------------------------------------------------------------------------------- Gemini's sign-in

def gemini_home():
    return Path(os.environ.get("GEMINI_CLI_HOME") or os.path.expanduser("~")) / ".gemini"


def gemini_settings_file():
    return gemini_home() / "settings.json"


def without_comments(text):
    """settings.json's text with its comments blanked out, every other character where it was (Gemini CLI allows
    comments there, JSON does not)."""
    return re.sub(r'"(?:[^"\\\n]|\\.)*"|//[^\n]*|/\*.*?\*/',
                  lambda m: m.group(0) if m.group(0)[0] == '"' else re.sub(r"[^\n]", " ", m.group(0)), text, flags=re.S)


def gemini_settings():
    """The person's Gemini settings, {} when there are none. Raises ValueError when the file can't be read as Gemini
    reads it."""
    try:
        text = gemini_settings_file().read_text(encoding="utf-8", errors="replace")
    except FileNotFoundError:
        return {}
    except OSError as e:
        raise ValueError(str(e))
    data = json.loads(without_comments(text)) if text.strip() else {}
    if not isinstance(data, dict):
        raise ValueError("not a settings file")
    return data


def with_setting(text, path, value):
    """settings.json's text with the setting at `path` changed and everything else kept as written, comments too.
    Raises ValueError when the text can't be changed safely."""
    text = text if text.strip() else "{}\n"
    plain = without_comments(text)
    want = json.loads(plain)
    decode = json.JSONDecoder().raw_decode
    space = re.compile(r"[\s,:]*")
    at = space.match(plain).end()
    for depth, key in enumerate(path):
        if plain[at] != "{":
            raise ValueError("%s is not a group of settings" % ".".join(path[:depth]))
        members, i = {}, space.match(plain, at + 1).end()
        while plain[i] != "}":
            name, i = decode(plain, i)
            start = space.match(plain, i).end()
            _, i = decode(plain, start)
            members[name] = (start, i)
            i = space.match(plain, i).end()
        if key not in members:
            new = value
            for k in reversed(path[depth + 1:]):
                new = {k: new}
            out = "%s\n%s%s: %s%s%s" % (text[:at + 1], "  " * (depth + 1), json.dumps(key), json.dumps(new),
                                       "\n" + "  " * depth if not members else "," if text[at + 1] in " \t\r\n"
                                       else ", ", text[at + 1:])
            break
        at, end = members[key]
    else:
        out = text[:at] + json.dumps(value) + text[end:]
    group = want
    for key in path[:-1]:
        group = group.setdefault(key, {})
    group[path[-1]] = value
    if json.loads(without_comments(out)) != want:
        raise ValueError("the setting could not be changed on its own")
    return out


def write_private(path, text):
    """Replaces a file only this person may read, in one step (a link keeps pointing at it)."""
    path = Path(os.path.realpath(str(path)))
    if not path.parent.is_dir():
        path.parent.mkdir(parents=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=".flow-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, str(path))
    except BaseException:
        os.unlink(tmp)
        raise


# What Gemini CLI takes from the environment to sign in.
GEMINI_NAMES = ("GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT_ID",
                "GOOGLE_CLOUD_LOCATION", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_GENAI_USE_GCA", "GOOGLE_CLOUD_ACCESS_TOKEN",
                "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_GEMINI_BASE_URL", "GEMINI_CLI_USE_COMPUTE_ADC", "CLOUD_SHELL",
                "GEMINI_FORCE_ENCRYPTED_FILE_STORAGE")
ENV_LINE = re.compile(r"^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*?)\s*$")


def gemini_env_file():
    """The .env file Gemini CLI reads for this person wherever it runs, or None. It reads one, never both."""
    for path in (gemini_home() / ".env", gemini_home().parent / ".env"):
        if path.is_file():
            return path
    return None


def gemini_env():
    """What that .env file sets of GEMINI_NAMES and the environment does not. Gemini CLI reads only the first .env file
    it meets, a repository's own before the person's, so a run gets these in its environment. Never printed or kept."""
    out, path = {}, gemini_env_file()
    try:
        lines = path.read_text(encoding="utf-8").splitlines() if path else []
    except (OSError, ValueError):
        lines = []
    for line in lines:
        m = ENV_LINE.match(line)
        if not m or m.group(1) not in GEMINI_NAMES:
            continue
        value = m.group(2)
        quoted = re.match(r"""(['"`])(.*?)\1""", value)
        out[m.group(1)] = quoted.group(2) if quoted else value.split("#", 1)[0].strip()
    return {k: v for k, v in out.items() if v and not os.environ.get(k)}


def keychain_has(service, account):
    """Whether the Mac's keychain holds this item. Only its existence is asked, never what it holds."""
    if sys.platform != "darwin" or not shutil.which("security"):
        return False
    try:
        return subprocess.run(["security", "find-generic-password", "-s", service, "-a", account], timeout=10,
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    except (OSError, subprocess.SubprocessError):
        return False


GEMINI_METHODS = {"oauth-personal": "google", "compute-default-credentials": "google", "cloud-shell": "google",
                  "gemini-api-key": "api-key", "gateway": "api-key", "vertex-ai": "vertex"}


def gemini_method():
    """How Gemini CLI signs in here, by its own rule: the method its settings name, else the one its environment names,
    then whether that method's credential is there. Returns (method, where): method "google", "api-key", "vertex" or
    None when none is chosen; where its credential is: a Path, "environment", "keychain", or None when it is missing."""
    try:
        settings = gemini_settings()
    except ValueError:
        settings = {}
    security = settings.get("security") if isinstance(settings.get("security"), dict) else {}
    auth = security.get("auth") if isinstance(security.get("auth"), dict) else {}
    kept = gemini_env()
    env = dict(kept, **{k: os.environ[k] for k in GEMINI_NAMES if os.environ.get(k)})
    on = lambda name: env.get(name) == "true"  # noqa: E731
    where = lambda name: gemini_env_file() if name in kept else "environment" if env.get(name) else None  # noqa: E731
    chosen = auth.get("selectedType") or (
        "oauth-personal" if on("GOOGLE_GENAI_USE_GCA") else
        "vertex-ai" if on("GOOGLE_GENAI_USE_VERTEXAI") else
        "gateway" if env.get("GOOGLE_GEMINI_BASE_URL") else
        "gemini-api-key" if env.get("GEMINI_API_KEY") else
        "compute-default-credentials" if on("CLOUD_SHELL") or on("GEMINI_CLI_USE_COMPUTE_ADC") else None)
    method = GEMINI_METHODS.get(chosen) if isinstance(chosen, str) else None
    # Where Gemini keeps what it can't put in the keychain, encrypted.
    stored = gemini_home() / "gemini-credentials.json"
    found = None
    if chosen == "oauth-personal":
        file = gemini_home() / "oauth_creds.json"
        found = file if file.is_file() else where("GOOGLE_APPLICATION_CREDENTIALS") or (
            where("GOOGLE_CLOUD_ACCESS_TOKEN") if on("GOOGLE_GENAI_USE_GCA") else None)
        if not found and on("GEMINI_FORCE_ENCRYPTED_FILE_STORAGE"):
            found = "keychain" if keychain_has("gemini-cli-oauth", "main-account") else stored if stored.is_file() else None
    elif chosen == "gemini-api-key":
        found = where("GEMINI_API_KEY") or ("keychain" if keychain_has("gemini-cli-api-key", "default-api-key") else
                                            stored if stored.is_file() else None)
    elif chosen == "vertex-ai":
        project = where("GOOGLE_CLOUD_PROJECT") or where("GOOGLE_CLOUD_PROJECT_ID")
        found = where("GOOGLE_API_KEY") or (project if where("GOOGLE_CLOUD_LOCATION") else None)
    elif chosen == "gateway":
        # Gemini CLI refuses a gateway unless its settings say the sign-in is handled elsewhere.
        found = where("GOOGLE_GEMINI_BASE_URL") if auth.get("useExternal") else None
    elif method:
        found = "environment"
    return method, found


def gemini_signed_in():
    """Whether Gemini CLI has a way in here. Only names and whether things exist are looked at, never a value."""
    return gemini_method()[1] is not None


def gemini_mark():
    """When the file holding the sign-in in use last changed, or the settings that choose it when the sign-in itself is
    where Flow can't see its time (the keychain, the environment). None when there is neither."""
    where = gemini_method()[1]
    try:
        return int((where if isinstance(where, Path) else gemini_settings_file()).stat().st_mtime) if where else None
    except OSError:
        return None


@contextlib.contextmanager
def gemini_own_home(settings, only=None):
    """A home for one Gemini run (GEMINI_CLI_HOME), with settings of its own: Gemini CLI takes a run's MCP servers and
    tool limits from its settings file alone. Everything else in it is a link to the person's own .gemini, so their
    sign-in and sessions are the ones in use; `only`: just these names. HOME stays as it is (the keychain needs it).
    Gemini replaces some files instead of writing into them (a refreshed sign-in): a link that became a file goes back
    to where it pointed, unless that one changed meanwhile."""
    real = gemini_home()
    for name in ("tmp", "history"):
        if only is None or name in only:
            # Where it keeps its sessions: made first, so a conversation started here can be continued.
            (real / name).mkdir(mode=0o700, parents=True, exist_ok=True)
    home = Path(tempfile.mkdtemp(prefix="flow-gemini-"))
    own, was = home / ".gemini", {}
    try:
        own.mkdir(mode=0o700)
        for name in sorted(os.listdir(str(real))) if real.is_dir() else []:
            if name != "settings.json" and (only is None or name in only):
                os.symlink(str(real / name), str(own / name))
                was[name] = changed_at(real / name)
        for name in (".env", ".agents"):
            if (real.parent / name).exists() and (only is None or name in only):
                os.symlink(str(real.parent / name), str(home / name))
        write_private(own / "settings.json", json.dumps(settings, indent=2) + "\n")
        yield home
    finally:
        for name, before in was.items():
            mine = own / name
            if mine.is_file() and not mine.is_symlink() and before is not None and changed_at(real / name) == before:
                with contextlib.suppress(OSError, ValueError):
                    write_private(real / name, mine.read_text(encoding="utf-8"))
        shutil.rmtree(str(home), ignore_errors=True)


def changed_at(path):
    try:
        return os.stat(str(path)).st_mtime_ns if os.path.isfile(str(path)) else None
    except OSError:
        return None


# --------------------------------------------------------------------------------------------- Antigravity's sign-in

def antigravity_bin():
    return os.environ.get("FLOW_ANTIGRAVITY_BIN") or "agy"


def antigravity_key_file():
    """Where Flow keeps a Gemini API key for Antigravity, for this person alone. Antigravity takes a key only from its
    environment with a setting that turns its own sign-in off, for every run: kept here and given to Flow's runs, it
    leaves the person's own Antigravity as it is."""
    return Path(os.path.expanduser(os.environ.get("FLOW_CONFIG_DIR", "~/.config/flow"))) / "antigravity-key"


def antigravity_key():
    """The API key Flow's runs of Antigravity use, or None: they use its own sign-in. Never printed."""
    try:
        return antigravity_key_file().read_text(encoding="utf-8").strip() or None
    except (OSError, ValueError):
        return None


def antigravity_method(timeout=20):
    """How Flow's runs of Antigravity sign in here: "api-key", "google" (its own sign-in, whichever account), or None."""
    if antigravity_key():
        return "api-key"
    try:
        r = subprocess.run([antigravity_bin(), "login", "--status"], stdin=subprocess.DEVNULL, capture_output=True,
                           timeout=timeout)
    except (OSError, subprocess.SubprocessError):
        return None
    return "google" if r.returncode == 0 else None


def antigravity_mark():
    """When the key Flow keeps last changed, or when Flow last signed Antigravity in. None when it did neither: its own
    sign-in is in the keychain, where Flow can't see its time."""
    for path in (antigravity_key_file(), antigravity_key_file().with_name("antigravity-signed-in")):
        try:
            return int(path.stat().st_mtime)
        except OSError:
            pass
    return None


def keep_antigravity_key(key):
    """Keeps an API key for Flow's runs of Antigravity, once Google accepted it. Returns None, or why not."""
    if not key:
        return "Paste your Gemini API key first."
    if not re.match(r"^[\w.~-]{8,512}$", key, re.A):
        return "That doesn't look like a Gemini API key. Check that you copied only the key."
    why = refused_key(key)
    if why:
        return why
    try:
        write_private(antigravity_key_file(), key + "\n")
    except OSError as e:
        return "The key wasn't saved: Flow can't write in %s (%s)." % (
            shown(antigravity_key_file().parent), e.strerror or "an error")
    return None


def antigravity_sign_in():
    """Signs Antigravity in with a Google account, by its own `agy login`: it prints Google's address and takes the code
    on stdin, no terminal needed. A key kept earlier goes once the account is in. Returns (exit code, last line)."""
    if not shutil.which(antigravity_bin()):
        return 1, "Antigravity isn't installed on this machine."
    proc, said = subprocess.Popen([antigravity_bin(), "login", "--no-browser"], stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, cwd=tempfile.gettempdir()), b""
    try:
        # As it comes, a question without its newline too.
        while True:
            # Never waiting long at a time, so a Cancel that lands just before is heard.
            if not select.select([proc.stdout], [], [], 0.5)[0]:
                continue
            got = os.read(proc.stdout.fileno(), 4096)
            if not got:
                break
            said += got
            sys.stdout.write(got.decode("utf-8", "replace"))
            sys.stdout.flush()
        proc.wait()
    finally:
        end(proc)
    if proc.returncode != 0:
        text = said.decode("utf-8", "replace")
        if "invalid_grant" in text or "login cancelled" in text:
            return 1, "Google didn't accept that code. Start the sign-in again, and paste the whole code it shows."
        why = [line.strip()[7:207] for line in text.splitlines() if line.strip().startswith("Error: ")]
        return 1, "Antigravity couldn't sign in%s" % (": %s" % why[-1].rstrip(".") + "." if why else ". Try again.")
    with contextlib.suppress(OSError):
        antigravity_key_file().unlink()
    with contextlib.suppress(OSError):
        write_private(antigravity_key_file().with_name("antigravity-signed-in"), stamp(utc_now()) + "\n")
    return 0, "Antigravity is signed in."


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
        if tool == "claude":
            # The person signed in again since: Claude worked as of now, for everything that goes by it (the cards it
            # stopped). Only Claude's mark is its sign-in's own (when it ends); the others' are the times of files that
            # also change without a new sign-in, so only a run of theirs that finishes says they work again.
            worked(state_dir, tool, now.timestamp(), only=failed)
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


# --------------------------------------------------------------------------------------------- signing Gemini in

GEMINI_API = "https://generativelanguage.googleapis.com"
SETTINGS_UNREADABLE = "Your Gemini settings file, %s, has a mistake in it, so Flow left it as it is. Fix it, then try again."
# The settings of the person's that a run on someone else's code, or a sign-in, still needs. Left out: everything that
# starts something of its own (MCP servers, hooks, tool commands) or lets tools run without asking.
GEMINI_PLAIN_SETTINGS = ("security", "model", "modelConfigs", "general", "privacy", "telemetry", "advanced", "billing")
# What Google says when it takes the sign-in but not the account, and what that means for the person.
GEMINI_ACCOUNT_REFUSED = (
    (re.compile(r"no longer supported for Gemini Code Assist for individuals"),
     "Google no longer lets personal accounts use Gemini CLI. Use a Gemini API key, or a company account with Gemini "
     "Code Assist."),
    (re.compile(r"GOOGLE_CLOUD_PROJECT"),
     "This account needs your company's Google Cloud project. Enter the project's ID, then sign in again."),
)


def shown(path):
    """A path as a person writes it, from their home."""
    home = os.path.expanduser("~")
    return "~" + str(path)[len(home):] if str(path).startswith(home + os.sep) else str(path)


def gemini_bin():
    return os.environ.get("FLOW_GEMINI_BIN") or "gemini"


def gemini_settings_with(method):
    """(settings.json's text now, that text with `method` as the way to sign in). Raises ValueError with a sentence for
    the person when the file can't be changed safely."""
    path = gemini_settings_file()
    try:
        text = path.read_text(encoding="utf-8") if path.exists() else ""
        return text, with_setting(text, ["security", "auth", "selectedType"], method)
    except (OSError, ValueError):
        raise ValueError(SETTINGS_UNREADABLE % shown(path))


def refused_key(key):
    """Asks Google whether this API key works, with the key in a header (never the address, which gets logged). Returns
    None when it does, else a sentence for the person."""
    import ssl
    import urllib.error
    import urllib.request

    class Stay(urllib.request.HTTPRedirectHandler):
        """Never sends the key on to another address."""
        def redirect_request(self, *args, **kwargs):
            return None

    url = (os.environ.get("FLOW_GEMINI_API_URL") or GEMINI_API).rstrip("/") + "/v1beta/models?pageSize=1"
    trust = ssl.create_default_context()
    if not trust.get_ca_certs() and os.path.exists("/etc/ssl/cert.pem"):
        # A Python that came without certificates of its own: the system's.
        trust.load_verify_locations("/etc/ssl/cert.pem")
    ask = urllib.request.build_opener(Stay, urllib.request.HTTPSHandler(context=trust))
    try:
        with ask.open(urllib.request.Request(url, headers={"x-goog-api-key": key}), timeout=20) as r:
            json.loads(r.read().decode("utf-8"))
        return None
    except urllib.error.HTTPError as e:
        if e.code in (400, 401, 403):
            return "Google didn't accept this key. Check that you copied all of it, and that it can use the Gemini API."
        return "Google couldn't check the key just now (it answered %d). Try again in a minute." % e.code
    except (OSError, ValueError):
        # No answer, or something in between answered (a network's sign-in page).
        return "Flow couldn't reach Google to check the key. Check the connection, then try again."


def with_env_line(text, name, value):
    """A .env file's text with `name` set once, every other line kept."""
    out, done = [], False
    for line in text.splitlines():
        m = ENV_LINE.match(line)
        if m and m.group(1) == name:
            if not done:
                out.append("%s=%s" % (name, value))
            done = True
        else:
            out.append(line)
    return "\n".join(out + ([] if done else ["%s=%s" % (name, value)])) + "\n"


def keep_gemini_key(key):
    """Keeps an API key where Gemini CLI reads it, once Google accepted it. Returns None, or why not, in a sentence."""
    if not key:
        return "Paste your Gemini API key first."
    if not re.match(r"^[\w.~-]{8,512}$", key, re.A):
        return "That doesn't look like a Gemini API key. Check that you copied only the key."
    path = gemini_home() / ".env"
    try:
        _, settings = gemini_settings_with("gemini-api-key")
        why = refused_key(key)
        if why:
            return why
        text = path.read_text(encoding="utf-8") if path.exists() else ""
        gemini_home().mkdir(parents=True, exist_ok=True)
        os.chmod(str(gemini_home()), 0o700)
        write_private(path, with_env_line(text, "GEMINI_API_KEY", key))
        write_private(gemini_settings_file(), settings)
    except OSError as e:
        return "The key wasn't saved: Flow can't write in %s (%s)." % (shown(gemini_home()), e.strerror or "an error")
    except UnicodeDecodeError:
        return "The key wasn't saved: %s isn't a text file Flow can read." % shown(path)
    except ValueError as e:
        return str(e)
    if os.environ.get("GEMINI_API_KEY") not in (None, "", key):
        return "The key is saved, but this machine also sets another one (GEMINI_API_KEY), which Gemini CLI uses first. " \
               "Remove that one."
    return None


def end(proc):
    """Stops a process Flow started and waits until it is gone."""
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


class OwnTerminal:
    """The terminal as it was before a full-screen program that Flow stops midway."""

    def __enter__(self):
        self.was = None
        try:
            import termios
            self.was = termios.tcgetattr(0)
        except Exception:  # noqa: BLE001 - not a terminal
            pass
        return self

    def __exit__(self, *exc):
        with contextlib.suppress(Exception):  # the terminal may be gone: that is one way this is stopped
            if self.was is not None:
                import termios
                termios.tcsetattr(0, termios.TCSANOW, self.was)
            if sys.stdout.isatty():
                # Out of its own screen, the cursor back, its mouse, paste and key modes off.
                sys.stdout.write("\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[<u\r\n")
                sys.stdout.flush()


def google_sign_in(project=None):
    """Signs Gemini CLI in with a company Google account, in this terminal: Gemini shows Google's address and takes the
    code. `project`: the company's Google Cloud project, kept in the .env file Gemini CLI reads it from. All of it happens in a home of its own, so nothing of the person's changes until the account has answered one
    real request. Returns (exit code, the last line to print)."""
    if not shutil.which(gemini_bin()):
        return 1, "Gemini CLI isn't installed on this machine."
    if project and not re.match(r"^[a-z0-9][a-z0-9.:-]{2,99}$", project):
        return 1, "That doesn't look like a Google Cloud project's ID, like acme-tools-123."
    try:
        gemini_settings_with("oauth-personal")
        plain = {k: v for k, v in gemini_settings().items() if k in GEMINI_PLAIN_SETTINGS}
    except ValueError as e:
        return 1, str(e)
    settings = json.loads(with_setting(json.dumps(plain), ["security", "auth", "selectedType"], "oauth-personal"))
    # Other ways in, and what makes a terminal look like a script's, are left out: this is about the account alone.
    other = ("GOOGLE_GENAI_USE_GCA", "GOOGLE_CLOUD_ACCESS_TOKEN", "GOOGLE_APPLICATION_CREDENTIALS",
             "GEMINI_FORCE_ENCRYPTED_FILE_STORAGE", "CI", "GITHUB_ACTIONS")
    env = {k: v for k, v in dict(os.environ, **gemini_env()).items() if k not in other}
    if project:
        env["GOOGLE_CLOUD_PROJECT"] = project
    with gemini_own_home(settings, only=()) as home:
        empty = home / "empty"
        empty.mkdir()
        # One process, so stopping it stops all of it.
        env.update(GEMINI_CLI_HOME=str(home), GEMINI_CLI_NO_RELAUNCH="true", **GEMINI_ALONE)
        creds = home / ".gemini" / "oauth_creds.json"
        with OwnTerminal():
            proc = subprocess.Popen([gemini_bin()], cwd=str(empty), env=env)
            try:
                while proc.poll() is None and not signed(creds):
                    time.sleep(0.1)
            finally:
                end(proc)
        if not signed(creds):
            return 1, "The Google sign-in didn't finish. Start it again, and paste the whole code Google shows."
        print("Signed in with Google. Checking that the account can use Gemini...", flush=True)
        proc = subprocess.Popen([gemini_bin(), "--output-format", "stream-json", "--approval-mode", "default",
                                 "-p", "Reply with the word ok."], cwd=str(empty), env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            said = proc.communicate(timeout=180)[0].decode("utf-8", "replace")
        except subprocess.TimeoutExpired:
            return 1, "Google took the sign-in, but Gemini didn't answer. Try again in a few minutes."
        finally:
            end(proc)
        if proc.returncode != 0:
            for pattern, words in GEMINI_ACCOUNT_REFUSED:
                if pattern.search(said):
                    return 1, words
            why = [m for m in re.findall(r'"message":\s*"([^"\\]{1,200})', said)
                   + [line.strip()[:200] for line in said.splitlines() if re.match(r"\s*(?:\w*Error|Failed)\b", line)]]
            return 1, "Google took the sign-in, but this account can't use Gemini CLI%s" % (
                ": %s" % why[-1] if why else ". Ask your company whether it has Gemini Code Assist.")
        try:
            kept = {name: (home / ".gemini" / name).read_text(encoding="utf-8")
                    for name in ("google_accounts.json", "oauth_creds.json") if (home / ".gemini" / name).is_file()}
            _, text = gemini_settings_with("oauth-personal")
            gemini_home().mkdir(mode=0o700, parents=True, exist_ok=True)
            if project:
                dotenv = gemini_home() / ".env"
                old = dotenv.read_text(encoding="utf-8") if dotenv.exists() else ""
                write_private(dotenv, with_env_line(old, "GOOGLE_CLOUD_PROJECT", project))
            for name, value in kept.items():
                write_private(gemini_home() / name, value)
            write_private(gemini_settings_file(), text)
        except (OSError, ValueError) as e:
            return 1, "The sign-in worked, but Flow couldn't keep it: %s" % (getattr(e, "strerror", None) or e)
    return 0, "Gemini CLI is signed in."


def signed(creds):
    """Whether Gemini has written a whole sign-in."""
    try:
        return bool(json.loads(creds.read_text(encoding="utf-8")).get("access_token"))
    except (OSError, ValueError, AttributeError):
        return False


# For every run Flow starts. A sign-in Gemini would ask for is an error at once, never a question nobody answers
# (NO_BROWSER); and the folder it starts in is trusted, without which it refuses to run unattended: Flow starts it in
# the person's own code, or in an empty folder of Flow's (lib/flowrunners.py Gemini).
GEMINI_ALONE = {"NO_BROWSER": "true", "GEMINI_CLI_TRUST_WORKSPACE": "true"}


def main(args):
    tool, what = (args + [None, None])[:2]
    if tool not in ("gemini", "antigravity") or len(args) not in ((2, 3) if args == ["gemini", "google"] + args[2:] else (2,)):
        what = None
    if what == "status":
        method, there = gemini_method() if tool == "gemini" else (antigravity_method(),) * 2
        print(json.dumps({"signed_in": there is not None, "method": method}))
        return 0
    if what == "key":
        why = (keep_gemini_key if tool == "gemini" else keep_antigravity_key)(sys.stdin.readline().strip())
        print(json.dumps({"ok": why is None, "error": why}))
        return 0 if why is None else 1
    if what == "google":
        def stop(sig, frame):
            for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                signal.signal(s, signal.SIG_IGN)
            raise SystemExit(128 + sig)

        for s in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(s, stop)
        code, words = antigravity_sign_in() if tool == "antigravity" else google_sign_in(args[2] if len(args) == 3 else None)
        print(words, flush=True)
        return code
    sys.stderr.write("usage: flowsignin.py gemini status|key|google [project]\n"
                     "       flowsignin.py antigravity status|key|google\n")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
