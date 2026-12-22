"""Terminal recordings of a command-line test (`flow rec`, skills/implement-plan Mode: test): the command run in a
pseudo-terminal of its own, its output passed through as it comes, and kept in the card folder as an asciicast v2 file
(test-casts/<name>.cast), so the evidence page plays what really ran instead of showing what the tester typed.

    record(argv, cwd, out, ...)        runs the command and writes its recording; {exit, duration, cut, bytes}
    traced(argv)                       whether it is a shell whose trace the run turns on, which record() refuses
    read(path)                         a recording read back, tolerantly: {header, events}
    plain(cast)                        what it printed, as plain text (no colours, no cursor moves)
    reader(task_dir, holds=None)       rel path -> the exchange a recording (or a saved request, lib/flowhttp.py) says
    base_checkout(task_dir, repo, commit, name)   the base commit's checkout `flow rec --base` and the Before pass run in
    drop_base_checkouts(task_dir)      removes them, as a card's cleanup removes its other worktrees (lib/flowdone.py)

The file: line 1 the header {version: 2, width, height, duration, command, idle_time_limit, env: {TERM}, flow: {exit,
duration, cut, base, run}}, then one [seconds, "o", text] per output event. `flow.exit` is the command's exit code,
`flow.cut` why the recording stops early ("size", "time", "stopped", else null), `flow.base` the commit a recording on
the base branch ran on (else null), and `flow.run` what running it again takes (kept_run), so the test can be replayed
(lib/flowcommands.py). The header has no time of day: running the same command twice gives the same header.

Credentials never reach the file: the output goes through hide_secrets (lib/flowscenarios.py) a line at a time (Hider),
so a token split across two reads of the terminal is whole when it is read. What passes through live to the person or
the agent running it is the command's own output, as it would be without Flow.

Stdlib only; macOS and Linux (pty).
"""
import codecs
import errno
import fcntl
import hashlib
import json
import os
import re
import select
import shlex
import signal
import stat
import struct
import sys
import termios
import time
import tty
from pathlib import Path

import flowscenarios

CASTS = "test-casts"
BASE_DIR = "base-checkout"
SUFFIX = ".cast"
BASE_SUFFIX = ".base.cast"
COLS, ROWS = 100, 30
# What a recording keeps of a command's output, and how long it may run, before Flow cuts it (and says so in it).
MAX_BYTES = 256 * 1024
MAX_SECONDS = 600
# A player shortens a pause longer than this (asciicast's idle_time_limit).
IDLE_LIMIT = 2.0
# The longest stretch of output with no line end that is held back to be read whole for credentials, and the longest a
# credential's word and value are held together once one of SECRET_WORDS came (a token in a long line of JSON).
HOLD_MAX = 4096
HOLD_SECRET_MAX = 64 * 1024
# The most of a recording file Flow reads back.
READ_MAX = 4 * 1024 * 1024
NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
CSI = re.compile(r"\x1b\[[0-9;?<>=!]*[ -/]*[@-~]")
OSC = re.compile(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)")
OTHER_ESC = re.compile(r"\x1b[()][0-9A-Za-z]|\x1b[=>78DEHMNOZc]")
CUTS = ("size", "time", "stopped")


class CastError(Exception):
    pass


# ------------------------------------------------------------------------------------------------ hiding credentials

# The words every credential hide_secrets finds comes after (lib/flowscenarios.py SECRET_HEADER, SECRET_PARAM, BEARER).
SECRET_WORDS = ("authorization", "cookie", "api-key", "x-auth-token", "bearer", "password", "passwd", "secret", "token",
                "api_key", "apikey", "access_key")


def may_hold_secret(text):
    """Whether a stretch of output with no line end may be, or begin, a credential: it has one of SECRET_WORDS, or ends
    with the start of one."""
    low = text.lower()
    return any(w in low for w in SECRET_WORDS) or any(low.endswith(w[:i]) for w in SECRET_WORDS for i in range(1, len(w)))


class Hider:
    """Credentials hidden in a stream of output, whichever way the terminal splits it: text is let out up to its last
    line end, and the rest waits for the next chunk when it may be (or begin) a credential, so a secret is read whole.
    Anything else is let out at once, so a progress line plays as it was written. A stretch with no line end longer
    than HOLD_MAX is let out only up to where a credential word that may still be open begins (forced_cut: the word
    and the value after it are held together, up to HOLD_SECRET_MAX, so a token in a long line of JSON is never let
    out half hidden), else up to its last space (a credential has none)."""

    def __init__(self, known=()):
        """`known`: values that are credentials whatever comes before them (the stack's login password)."""
        self.decode = codecs.getincrementaldecoder("utf-8")(errors="replace").decode
        self.held = ""
        self.known = [k for k in known if k and len(k) >= 4]

    def hide(self, text):
        for k in self.known:
            text = text.replace(k, "<hidden>")
        return flowscenarios.hide_secrets(text) if text else ""

    def may_hold(self, text):
        return may_hold_secret(text) or any(text.endswith(k[:i]) for k in self.known for i in range(1, len(k)))

    def feed(self, data):
        text = self.held + self.decode(data)
        cut = max(text.rfind("\n"), text.rfind("\r"))
        if cut < 0 and len(text) > HOLD_MAX:
            cut = forced_cut(text)
        out, held = text[:cut + 1], text[cut + 1:]
        if held and not self.may_hold(held):
            out, held = text, ""
        self.held = held
        return self.hide(out)

    def end(self):
        text, self.held = self.held + self.decode(b"", final=True), ""
        return self.hide(text)


def forced_cut(text):
    """Where a long stretch with no line end is let out (the index of its last character let out, -1 for none): just
    before the first credential word of its last HOLD_SECRET_MAX characters, so each word and the value after it
    (which may hold a credential word of its own, a token's SECRET...) are read whole; else at its last space; else
    all of it."""
    low = text.lower()
    start = max(0, len(text) - HOLD_SECRET_MAX)
    found = [i for i in (low.find(w, start) for w in SECRET_WORDS) if i >= 0]
    if found:
        return min(found) - 1
    space = max(text.rfind(" "), text.rfind("\t"))
    return space if space >= 0 else len(text) - 1


# ------------------------------------------------------------------------------------------------ recording

def exit_code(status):
    """(code, signal) as a shell says it: a signal's end is 128 + its number."""
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status), os.WTERMSIG(status)
    return (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1), None


def shown_command(argv):
    """The command as it is kept and shown: credentials hidden, {{login_password}} (no credential) as it was written."""
    text, names = shlex.join(argv), []

    def out(m):
        names.append(m.group(0))
        return "<login %d>" % len(names)
    text = flowscenarios.hide_secrets(LOGIN.sub(out, text))
    for n, name in enumerate(names, 1):
        text = text.replace("<login %d>" % n, name)
    return text


def marker(cut, max_bytes=MAX_BYTES, max_seconds=MAX_SECONDS):
    """The line a cut recording ends with, dim, on a line of its own."""
    words = {"size": "Flow cut the recording here: the output went past %s." % (
                 "%d KB" % (max_bytes // 1024) if max_bytes >= 1024 else "%d bytes" % max_bytes),
             "time": "Flow stopped the command here: it ran past %s." % say(max_seconds),
             "stopped": "Flow stopped the command here: the recording was stopped."}[cut]
    return "\r\n\x1b[2m-- %s --\x1b[0m\r\n" % words


class Recorder:
    def __init__(self, max_bytes):
        self.events = []
        self.size = 0
        self.max = max_bytes
        self.cut = None

    def add(self, at, text):
        if not text or self.cut:
            return
        data = text.encode("utf-8")
        if self.size + len(data) > self.max:
            text = data[:self.max - self.size].decode("utf-8", "ignore")
            self.cut = "size"
        if text:
            self.size += len(text.encode("utf-8"))
            if self.events and self.events[-1][0] == at:
                self.events[-1][1] += text
            else:
                self.events.append([at, text])


# A shell whose trace the run turns on prints "+ command" before each command it runs, which a person watching the
# recording reads as the program's own output; and several commands in one recording show as one, with one exit code.
SHELLS = ("sh", "bash", "zsh", "dash", "ksh", "ash")
SET_TRACE = re.compile(r"(?:^|[\s;&|({])set\s+(?:-[A-Za-z]*x|-o\s+xtrace\b)")
TRACED = ("this runs a shell with its trace on (-x, set -x), which prints + lines a person would read as the "
          "command's own output. Record each command on its own, as a person would type it: flow rec --as T3-1 -- "
          "<the first command>, then flow rec --as T3-2 -- <the next>. The page plays a test's recordings in order "
          "as one terminal session")


def traced(argv):
    """Whether `argv` runs a shell with its trace turned on by the run itself: an option (`bash -x`, `sh -xc`, `-o
    xtrace`) or a `set -x` in the script given with -c. A script file that traces itself is the program's own output,
    and is recorded as it is."""
    if not argv or os.path.basename(argv[0]) not in SHELLS:
        return False
    args, i, given = argv[1:], 0, False
    while i < len(args):
        a = args[i]
        if a in ("-o", "+o") and i + 1 < len(args):
            if a == "-o" and args[i + 1] == "xtrace":
                return True
            i += 2
            continue
        if a.startswith("-") and not a.startswith("--") and len(a) > 1:
            if "x" in a[1:]:
                return True
            given = given or "c" in a[1:]
        elif not a.startswith(("--", "+")):
            break
        i += 1
    return given and i < len(args) and bool(SET_TRACE.search(args[i]))


# ------------------------------------------------------------------------------------------ running it again

# The most of a command's standard input a recording keeps, when it is a file.
INPUT_MAX = 64 * 1024
# What the terminal, the agent and Flow itself put in the environment: never something the test changed.
NOT_THE_TESTS = re.compile(r"^(?:_|PWD|OLDPWD|SHLVL|SHELL|TERM.*|COLORTERM|COLUMNS|LINES|TMPDIR|GIT_EDITOR|AI_AGENT|"
                           r"(?:FLOW|CLAUDE|ANTHROPIC|CODEX|OPENAI|GEMINI|MCP|SSH|XPC|LC)_.*|CLAUDECODE|LANG|.*zsh.*)$", re.I)
# What macOS's own python3 and git set as they start (their developer tools' folders), whatever the test did.
XCODES = re.compile(r"/CommandLineTools/|/Xcode[^/]*\.app/")
XCODE_SETS = {"CPATH", "LIBRARY_PATH", "MANPATH", "SDKROOT"}
SECRET_NAMED = re.compile(r"token|secret|passw|pwd$|api_?key|access_?key|private_?key|credential|cookie|auth|jwt|session|dsn",
                          re.I)
USER_IN_URL = re.compile(r"://[^/@\s]*:[^/@\s]*@")
LOGIN = re.compile(r"\{\{login_(?:email|password)\}\}")


def env_marks(env):
    """What an environment holds, as one short line that tells no value: each variable's name with a checksum of its
    value. A test pass is started with it (FLOW_ENV_MARKS, bin/flow Task.env), so its recordings can say what the test
    itself had changed, and keep nothing else of the machine's environment."""
    return ";".join("%s=%s" % (k, hashlib.sha256(("%s\0%s" % (k, v)).encode("utf-8", "replace")).hexdigest()[:6])
                    for k, v in sorted(env.items()) if not NOT_THE_TESTS.match(k) and ";" not in k)


def changed_env(env, marks):
    """What the test had set when it ran a command: ({name: value}, [the PATH's entries, first to last], [the names of
    what may be a credential, never kept]). Without `marks` (a recording outside a test pass) only an active virtualenv
    and its PATH are known to be the test's."""
    was = dict(x.split("=", 1) for x in marks.split(";") if "=" in x) if marks else None
    now = dict(x.split("=", 1) for x in env_marks(env).split(";") if "=" in x)
    names = [k for k in now if was.get(k) != now[k]] if was is not None else [k for k in ("VIRTUAL_ENV",) if k in now]
    path = [p for p in env.get("PATH", "").split(os.pathsep) if p and "/.claude/" not in p]
    if was is None:
        path = [p for p in path if env.get("VIRTUAL_ENV") and p.startswith(env["VIRTUAL_ENV"] + "/")]
    elif "PATH" not in names:
        path = []
    kept, withheld = {}, []
    for k in names:
        if k == "PATH" or (k in XCODE_SETS and XCODES.search(env[k])):
            continue
        if SECRET_NAMED.search(k) or USER_IN_URL.search(env[k]) or hides(env[k]):
            withheld.append(k)
        else:
            kept[k] = env[k]
    return kept, path, withheld


def hides(text):
    """Whether `text` holds a credential Flow hides. {{login_password}}, the name Flow fills one in by, is none."""
    text = LOGIN.sub("<login>", text)
    return flowscenarios.hide_secrets(text) != text


def given_input(fd):
    """What a command's standard input holds, to give it again: its text when it is a small file with no credential in
    it, read without moving where the command reads from; "" when it has already ended (/dev/null, an empty file, a
    closed pipe), so a command that reads to the end ends again; None when nothing is known to be in it (a terminal, an
    open pipe nobody wrote to); False when there is some Flow doesn't keep (a pipe with something in it, a big or binary
    file)."""
    try:
        st = os.fstat(fd)
        if stat.S_ISREG(st.st_mode):
            data = os.pread(fd, INPUT_MAX + 1, os.lseek(fd, 0, os.SEEK_CUR))
            text = data.decode("utf-8")
            return False if len(data) > INPUT_MAX or hides(text) else text
        if stat.S_ISFIFO(st.st_mode) or stat.S_ISSOCK(st.st_mode):
            if struct.unpack("i", fcntl.ioctl(fd, termios.FIONREAD, b"\0" * 4))[0]:
                return False
            look = select.poll()
            look.register(fd, select.POLLIN)
            return "" if any(got & select.POLLHUP for _, got in look.poll(0)) else None
        if stat.S_ISCHR(st.st_mode) and st.st_rdev == os.stat(os.devnull).st_rdev:
            return ""
    except UnicodeDecodeError:
        return False
    except OSError:
        pass
    return None


def kept_run(argv, place, stdin=0, env=None, origins=None):
    """What running a recorded command again takes, kept with its recording (`flow.run`): {argv (null when it holds a
    credential), in: `place`, the folder it ran in ({of: worktree | copy | card | elsewhere, path}), env, path, withheld
    (changed_env), input (given_input), app, api (`origins`, where the app ran)}; what there is none of is left out.
    A credential is never kept: a command names the stack's login {{login_password}}, which a replay fills in."""
    env = dict(os.environ if env is None else env)
    kept, path, withheld = changed_env(env, env.get("FLOW_ENV_MARKS"))
    given = given_input(stdin) if stdin is not None else None
    return {"argv": None if hides(shlex.join(argv)) or any(hides(a) for a in argv) else list(argv), "in": place,
            **({"env": kept} if kept else {}), **({"path": path} if path else {}),
            **({"withheld": sorted(withheld)} if withheld else {}), **({"input": given} if given is not None else {}),
            **{k: v for k, v in (origins or {}).items() if v}}


def record(argv, cwd, out, cols=COLS, rows=ROWS, max_bytes=MAX_BYTES, max_seconds=MAX_SECONDS, live=1, stdin=0,
           base=None, clock=time.monotonic, run=None, shown=None, secrets=()):
    """Runs `argv` in `cwd` in a pseudo-terminal of `cols` x `rows`, passes its output through to the fd `live` (None:
    nowhere) as it comes, and writes its recording to `out` (credentials hidden; cut at `max_bytes` of output or after
    `max_seconds`, with a marker saying so). Standard input: a terminal's keys are passed on to the command; anything
    else (a pipe, a file) is the command's own standard input, read by it directly. `base` is the commit the run is on,
    for a recording on the base branch, `run` what kept_run gave for it. `shown` is the command as it is kept, where
    `argv` has a login filled in, and `secrets` the values filled in, hidden in the output wherever they show. Returns
    {exit, duration, cut, bytes}."""
    if not argv:
        raise CastError("no command to record")
    if traced(argv):
        raise CastError(TRACED)
    if not os.path.isdir(cwd):
        raise CastError("the folder %s isn't there" % cwd)
    env = dict(os.environ, TERM="xterm-256color", PWD=str(cwd))
    env.pop("COLUMNS", None)
    env.pop("LINES", None)
    keys = stdin is not None and _isatty(stdin)
    given = None
    if stdin is not None and not keys:
        try:
            given = os.dup(stdin)
        except OSError:
            given = None
    pid, master = os.forkpty()
    if pid == 0:  # the child: its terminal sized, Python's ignored signals back to normal, then the command
        try:
            fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            for sig in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN,
                        signal.SIGTTOU):
                signal.signal(sig, signal.SIG_DFL)
            if given is not None:
                os.dup2(given, 0)
                os.close(given)
            elif not keys:
                null = os.open(os.devnull, os.O_RDONLY)
                os.dup2(null, 0)
                os.close(null)
            os.chdir(str(cwd))
            os.execvpe(argv[0], argv, env)
        except BaseException as e:  # noqa: BLE001 - nothing may run on in the child
            try:
                os.write(2, ("flow rec: could not start %s: %s\r\n" % (argv[0], e)).encode("utf-8", "replace"))
            finally:
                os._exit(127)
    if given is not None:
        os.close(given)
    hider, rec = Hider(secrets), Recorder(max_bytes)
    start = clock()
    status, stop = None, None
    stopping = []
    old = {}

    def on_signal(*_):
        stopping.append(True)
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        try:
            old[sig] = signal.signal(sig, on_signal)
        except ValueError:  # not the main thread: the caller handles its own signals
            pass
    saved = None
    if keys:
        try:
            saved = termios.tcgetattr(stdin)
            tty.setraw(stdin)
        except termios.error:
            saved = None

    def at():
        return round(clock() - start, 3)

    def take(data):
        if live is not None and data:
            try:
                os.write(live, data)
            except OSError:
                pass
        rec.add(at(), hider.feed(data))

    def read_master(wait):
        """Reads what the terminal has within `wait` seconds; False once it is closed."""
        r, _, _ = select.select([master] + ([stdin] if keys else []), [], [], wait)
        if keys and stdin in r:
            try:
                data = os.read(stdin, 4096)
                if data:
                    os.write(master, data)
            except OSError:
                pass
        if master not in r:
            return True
        try:
            data = os.read(master, 65536)
        except OSError as e:
            if e.errno in (errno.EIO, errno.EBADF):
                return False
            raise
        if not data:
            return False
        take(data)
        return True
    try:
        open_ = True
        while True:
            if stopping:
                stop = "stopped"
            elif clock() - start > max_seconds:
                stop = "time"
            if stop:
                status = end_group(pid)
                break
            wait = min(0.1, max(0.0, max_seconds - (clock() - start)))
            if open_:
                open_ = read_master(wait)
            else:
                time.sleep(wait)
            done, st = os.waitpid(pid, os.WNOHANG)
            if done == pid:
                status = st
                # Its last words: what it printed before it ended, then nothing more (a program it left running in
                # the background keeps the terminal open, and is not waited for).
                while open_ and select.select([master], [], [], 0.05)[0]:
                    open_ = read_master(0)
                break
        if status is None:
            _, status = os.waitpid(pid, 0)
    finally:
        if saved is not None:
            termios.tcsetattr(stdin, termios.TCSAFLUSH, saved)
        for sig, handler in old.items():
            signal.signal(sig, handler)
        try:
            os.close(master)
        except OSError:
            pass
    duration = at()
    rec.add(duration, hider.end())
    cut = stop or rec.cut
    if cut:
        rec.cut = None
        rec.max += 1024
        rec.add(duration, marker(cut, max_bytes, max_seconds))
    code, _ = exit_code(status)
    header = {"version": 2, "width": cols, "height": rows, "duration": duration, "command": shown_command(shown or argv),
              "idle_time_limit": IDLE_LIMIT, "env": {"TERM": "xterm-256color"},
              "flow": {"exit": code, "duration": duration, "cut": cut, "base": base, **({"run": run} if run else {})}}
    write(out, header, rec.events)
    return {"exit": code, "duration": duration, "cut": cut, "bytes": rec.size}


def end_group(pid):
    """Ends the command and what it started in its terminal: SIGHUP and SIGTERM, then SIGKILL after a moment. Returns
    its wait status once it ended (None: still to be waited for)."""
    for sig in (signal.SIGHUP, signal.SIGTERM):
        try:
            os.killpg(pid, sig)
        except OSError:
            pass
    deadline = time.monotonic() + 2
    status = None
    while status is None and time.monotonic() < deadline:
        done, st = os.waitpid(pid, os.WNOHANG)
        if done == pid:
            status = st
        else:
            time.sleep(0.05)
    try:
        os.killpg(pid, signal.SIGKILL)
    except OSError:
        pass
    return status


def _isatty(fd):
    try:
        return os.isatty(fd)
    except OSError:
        return False


def write(out, header, events):
    """Writes a recording at once (a reader never sees half of one)."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(".%s.tmp" % out.name)
    with open(str(tmp), "w", encoding="utf-8") as f:
        f.write(json.dumps(header, ensure_ascii=False) + "\n")
        for t, text in events:
            f.write(json.dumps([t, "o", text], ensure_ascii=False) + "\n")
    os.replace(str(tmp), str(out))


# ------------------------------------------------------------------------------------------------ reading back

def read(path):
    """A recording read back: {header, events: [[seconds, text]]}, or None for a file that is not one. Only output
    events are kept; a line that is not one is skipped."""
    try:
        with open(str(path), "rb") as f:
            raw = f.read(READ_MAX + 1)
    except OSError:
        return None
    if len(raw) > READ_MAX:
        return None
    lines = raw.decode("utf-8", "replace").splitlines()
    try:
        header = json.loads(lines[0]) if lines else None
    except ValueError:
        return None
    if not isinstance(header, dict) or header.get("version") != 2:
        return None
    events = []
    for line in lines[1:]:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if isinstance(e, list) and len(e) >= 3 and e[1] == "o" and isinstance(e[2], str) \
                and isinstance(e[0], (int, float)) and not isinstance(e[0], bool):
            events.append([float(e[0]), e[2]])
    return {"header": header, "events": events}


# What a recording's output is made of, read in one pass: every character belongs to exactly one of these, so the pass
# always moves forward. A sequence that moves the cursor or erases inside a line is applied (LINE_MOVES); any other
# escape sequence or control character is left out.
TOKEN = re.compile(r"(?P<osc>%s)|\x1b\[(?P<args>[0-9;?<>=!]*)(?P<mid>[ -/]*)(?P<final>[@-~])|(?P<esc>%s)"
                   r"|(?P<text>[^\x00-\x1f\x7f]+)|(?P<ctl>[\x00-\x1f\x7f])" % (OSC.pattern, OTHER_ESC.pattern))
LINE_MOVES = "CDGKPX@"


class Line:
    """One line of a terminal as it ends up: text written at the cursor over what was there, the cursor moved by a
    backspace, a carriage return and the sequences in LINE_MOVES, never left of the first column."""

    def __init__(self):
        self.cells, self.col = [], 0

    def put(self, text):
        self.cells += " " * (self.col - len(self.cells))
        self.cells[self.col:self.col + len(text)] = text
        self.col += len(text)

    def move(self, final, n):
        """One of LINE_MOVES, with its count (None when the sequence gave none)."""
        count = max(1, n or 1)
        if final == "C":
            self.col += count
        elif final == "D":
            self.col = max(0, self.col - count)
        elif final == "G":
            self.col = count - 1
        elif final == "K":
            if not n:
                del self.cells[self.col:]
            else:
                upto = len(self.cells) if n == 2 else min(self.col + 1, len(self.cells))
                self.cells[:upto] = " " * upto
        elif final == "P":
            del self.cells[self.col:self.col + count]
        elif final == "X":
            upto = min(self.col + count, len(self.cells))
            self.cells[self.col:upto] = " " * (upto - self.col)
        elif final == "@":
            if self.col < len(self.cells):
                self.cells[self.col:self.col] = " " * count

    def text(self):
        """The line as it shows: blanks at its end (what an erase left, or a cursor moved past) are not text."""
        return "".join(self.cells).rstrip(" ")


def plain(cast):
    """What a recording printed, as plain text: colours left out, and each line as the terminal left it (a backspace
    and a carriage return move the cursor, what is typed next overwrites, an erase removes)."""
    lines, line = [], Line()
    for m in TOKEN.finditer("".join(t for _, t in (cast or {}).get("events") or [])):
        kind = m.lastgroup
        if kind == "text":
            line.put(m.group())
        elif kind == "ctl":
            c = m.group()
            if c == "\n":
                lines.append(line.text())
                line = Line()
            elif c == "\r":
                line.col = 0
            elif c == "\b":
                line.col = max(0, line.col - 1)
            elif c == "\t":
                line.put(c)
        elif kind == "final" and m.group("final") in LINE_MOVES and not m.group("mid") \
                and (m.group("args").isdigit() or not m.group("args")):
            line.move(m.group("final"), int(m.group("args")) if m.group("args") else None)
    return "\n".join(lines + [line.text()]).strip("\n")


def facts(cast, src):
    """What the page says of a recording without opening it: {src, exit, duration, cut}, and for one on the base
    branch `commit`, the commit it ran on (a base the change has moved on from makes it out of date)."""
    h = cast["header"]
    flow = h.get("flow") if isinstance(h.get("flow"), dict) else {}
    exit_ = flow.get("exit")
    duration = flow.get("duration", h.get("duration"))
    return {"src": src, "exit": exit_ if isinstance(exit_, int) and not isinstance(exit_, bool) else None,
            "duration": round(float(duration), 2) if isinstance(duration, (int, float))
            and not isinstance(duration, bool) else None,
            "cut": flow.get("cut") if flow.get("cut") in CUTS else None,
            **({"commit": flow["base"]} if isinstance(flow.get("base"), str) and flow["base"] else {})}


def inside(task_dir, rel):
    """The file a recording's task-relative path names, or None when it is not one Flow reads: absolute, climbing out
    of the card folder (a link out of it included), not a .cast file, or not there."""
    if not isinstance(rel, str) or not rel.strip() or rel.startswith(("/", "~")) or "\\" in rel \
            or ".." in Path(rel).parts or not rel.endswith(SUFFIX):
        return None
    try:
        root = Path(task_dir).resolve()
        target = (root / rel).resolve()
    except (OSError, RuntimeError):
        return None
    if root not in target.parents or not target.is_file():
        return None
    return target


def base_of(rel):
    """The base branch's recording beside a change's (test-casts/T3-export.cast -> test-casts/T3-export.base.cast)."""
    return rel[:-len(SUFFIX)] + BASE_SUFFIX if rel.endswith(SUFFIX) and not rel.endswith(BASE_SUFFIX) else None


# What each recording says, by the file as it is now: {path: (size, time written, {header, text} or None)}. A
# recording is written once and whole (write), so it is read and turned into text once for as long as it stays the
# same, however often a card's status or page is built (flow home builds them in one process); the newest TOLD_KEPT.
_TOLD = {}
TOLD_KEPT = 400


def told(path):
    """What a recording file says, for reader(): {header, text: what it printed as plain text, credentials hidden},
    or None for a file that is not a recording. Read once per file as it is (_TOLD)."""
    try:
        st = os.stat(str(path))
    except OSError:
        return None
    key, stamp = str(path), (st.st_size, st.st_mtime_ns)
    hit = _TOLD.get(key)
    if hit and hit[0] == stamp:
        return hit[1]
    cast = read(path)
    value = {"header": cast["header"], "text": flowscenarios.hide_secrets(plain(cast))} if cast else None
    _TOLD.pop(key, None)
    while len(_TOLD) >= TOLD_KEPT:
        _TOLD.pop(next(iter(_TOLD)))
    _TOLD[key] = (stamp, value)
    return value


def reader(task_dir, holds=None):
    """rel path -> the exchange a recording says (or a request `flow http` saved, test-http/<name>.http: lib/flowhttp.py
    exchange), for lib/flowscenarios.py exchanges(): {kind: "cli", request (the
    command), response (what it printed), status (its exit code), cast: {src, exit, duration, cut, base: {...} | null}},
    or None when Flow does not read it (inside()) or `holds(rel)` says it is not this scenario's. The recording beside it
    from the base branch (base_of) is its `base`, when there is one."""
    def one(rel):
        path = inside(task_dir, rel)
        return told(path) if path and (holds is None or holds(rel)) else None

    def exchange(rel):
        if isinstance(rel, str) and rel.endswith(".http"):
            # A request `flow http` made and saved (lib/flowhttp.py): read from its file the same way.
            import flowhttp
            return flowhttp.exchange(task_dir, rel) if holds is None or holds(rel) else None
        cast = one(rel)
        if not cast:
            return None
        command = cast["header"].get("command")
        info = facts(cast, rel)
        b = base_of(rel)
        before = one(b) if b else None
        info["base"] = facts(before, b) if before else None
        out = {"kind": "cli", "request": flowscenarios.hide_secrets(command) if isinstance(command, str) else "",
               "response": cast["text"], "cast": info}
        if info["exit"] is not None:
            out["status"] = info["exit"]
        return out
    return exchange


# ------------------------------------------------------------------------------------------------ the base checkout

def _git(args, cwd, timeout=60):
    import flowrepos
    return flowrepos.git(args, cwd, timeout=timeout)


def repo_key(repo):
    """A short key of the repository a checkout belongs to (its shared git folder), so two repositories with the same
    folder name (a change's own `app` and a linked `app`) never share, or remove, each other's base checkout."""
    common = _git(["rev-parse", "--path-format=absolute", "--git-common-dir"], repo).stdout.strip()
    return hashlib.sha1(os.path.realpath(common or str(repo)).encode()).hexdigest()[:8]


def base_checkout(task_dir, repo, commit, name):
    """The checkout of `commit` (the base the change starts from) that `flow rec --base` and the Before pass run in: a
    detached worktree of the repository `repo` (any checkout of it) in the card folder,
    base-checkout/<commit>/<repository key>/<name>. Its folder has the repository's own name, so what knows the
    repository by its folder (its settings, its stack profile) knows the checkout too; the key (repo_key) keeps two
    repositories of the same name apart. Made once and reused while the base is that commit; a checkout of an earlier
    base of the same repository goes. Returns (path, made)."""
    import flowbranches
    root = Path(task_dir) / BASE_DIR
    root.mkdir(parents=True, exist_ok=True)
    safe = re.sub(r"[^A-Za-z0-9._-]+", "-", name or "repo").strip("-") or "repo"
    key = repo_key(repo)
    path = root / commit[:12] / key / safe
    with open(str(root / ".lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        made = not (path / ".git").exists() or _git(["rev-parse", "HEAD"], path).stdout.strip() != commit
        if made:
            path.parent.mkdir(parents=True, exist_ok=True)
            try:
                flowbranches.worktree(repo, commit, path)
            except flowbranches.BranchError as e:
                raise CastError(str(e))
        for old in root.glob("*/%s/%s" % (key, safe)):
            if old != path and old.is_dir() and re.fullmatch(r"[0-9a-f]{12}", old.parent.parent.name):
                flowbranches.drop(repo, old)
                for d in (old.parent, old.parent.parent):
                    if d.is_dir() and not any(d.iterdir()):
                        d.rmdir()
    return path, made


def drop_base_checkouts(task_dir):
    """Removes every base checkout of the card (each from its repository's worktree list too) and their folder.
    Returns how many it removed."""
    import flowbranches
    root = Path(task_dir) / BASE_DIR
    if not root.is_dir():
        return 0
    n = 0
    # base-checkout/<commit>/<key>/<name>, and a checkout made before the key was in its path (<commit>/<name>).
    found = [p for p in root.glob("*/*/*") if (p / ".git").exists()] + [p for p in root.glob("*/*")
                                                                         if (p / ".git").exists()]
    for path in sorted(found):
        if not path.is_dir():
            continue
        common = _git(["rev-parse", "--path-format=absolute", "--git-common-dir"], path).stdout.strip() \
            if (path / ".git").exists() else ""
        flowbranches.drop(str(Path(common).parent) if common.endswith("/.git") else None, path)
        n += 1
    import shutil
    shutil.rmtree(str(root), ignore_errors=True)
    return n


def next_name(*roots):
    """rec-1, rec-2, ...: the first name no recording under any of `roots` has (the card folder, and the folder a
    running pass keeps its own in until they join the card)."""
    folders = [Path(r) / CASTS for r in roots]
    n = 1
    while any((f / ("rec-%d%s" % (n, x))).exists() for f in folders for x in (SUFFIX, BASE_SUFFIX)):
        n += 1
    return "rec-%d" % n


def say(seconds):
    """A length of time as a person says it: 1.2 s, 45 s, 10 minutes, 2 min 5 s."""
    if seconds < 10:
        return "%.1f s" % seconds
    if seconds < 60:
        return "%d s" % seconds
    m, s = divmod(int(seconds), 60)
    return ("%d minute%s" % (m, "" if m == 1 else "s")) if not s else "%d min %d s" % (m, s)


if __name__ == "__main__":  # python3 flowcast.py OUT -- COMMAND ...: a recording outside a card (scripts, tests)
    a = sys.argv[1:]
    if len(a) < 3 or a[1] != "--":
        raise SystemExit("usage: flowcast.py OUT -- COMMAND [ARG ...]")
    r = record(a[2:], os.getcwd(), a[0])
    sys.exit(r["exit"])
