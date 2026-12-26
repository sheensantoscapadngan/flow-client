"""Remote access: the machines flow reaches through the relay, never by dialling them. Standard library only.

Remote access is optional. While the Flow app is open a program beside it, flow-link, keeps one file:

  ~/.local/state/flow/link/hosts.json
  {"v": 1, "hosts": {"<ssh host>": {"id": "<64 hex>", "kind": "machine" | "relay", "pipe": "<absolute path>"}}}

(from HOME: it does not follow the `stack_state_dir` setting). A host is linked when it is a key of `hosts`. Every ssh
and rsync call to a linked host gets `-o ProxyCommand=<pipe> -o HostKeyAlias=flow-<id>` (`options`), and nothing else
about the call changes. For any other host, and for everyone when the file is not there, `options` is empty and
nothing is read or made.

A linked host is never dialled directly, so the reader fails closed (LinkError):
  no file                                          remote access is off: [] for every host
  a file that cannot be read, is not JSON, is too  every host is refused: which ones are linked is not known
  large, or is not {"v": 1, "hosts": {...}}
  a host's entry is not an object, its `pipe` is   that host is refused, the others are as they are
  not a path that is safe to hand to ssh, or its
  `id` is not 64 lower-case hex digits
ssh runs ProxyCommand's value through the person's shell after expanding its own % tokens, so a pipe path is absolute
and has no space, quote, %, bracket or other shell character (PIPE). The id becomes part of an ssh option, so it is
64 lower-case hex digits and nothing else (ID).

When a call through the pipe fails, the pipe prints one line on stderr, `flow-link: <code>: <words>`, and ssh adds its
own lines after it, so the last line of stderr is not the reason. `problem` and `line` find that line; `sentence` says
a code in plain words for a person (CODES: the pipe's eight, and `list-unreadable`, this reader's own).

ssh hides that line on a shared connection that persists: with ControlPath and ControlPersist set, as every call of
bin/flow's ssh_shared has them, it sends the pipe's stderr to /dev/null, and only its own "Connection closed by
UNKNOWN port 65535" is left. So for a failed call that printed no such line, `why` asks the pipe again, by itself.
"""
import json
import os
import re
import signal
import stat
import subprocess
import threading
from pathlib import Path

FILE = "hosts.json"
# More than any list of machines takes: a larger file is refused before it is read.
MAX_BYTES = 4 * 1024 * 1024
# A pipe's path, in full: absolute, and only characters ssh's % expansion and the person's shell leave as they are.
PIPE = re.compile(r"/[A-Za-z0-9_./@:+,=-]{1,1023}")
# A machine's device id, in full.
ID = re.compile(r"[0-9a-f]{64}")
PREFIX = "flow-link: "
CODE = re.compile(r"[a-z-]{1,40}")
WORDS_MAX = 300
UNREADABLE = "list-unreadable"
# How long the pipe is given to say why (`why`), in seconds. flow-link answers a pipe within 20: a machine that is not
# connected takes its 15-second dial, and that is the reason asked for most often, so a shorter wait would lose it.
# The callers have the room: the registry gives each machine PROBE_TIMEOUT + REACH_TIMEOUT (flowmachines.py), and the
# commands that set a machine up or update it take minutes.
WHY_TIMEOUT = 25

# Each code in plain words (skills/writing-rules.md). %(name)s: the machine; %(here)s: this Mac, or this computer.
SENTENCES = {
    "not-running": "Remote access runs only while the Flow app is open, so Flow can't reach %(name)s. Open Flow, then "
                   "try again.",
    "unknown-host": "Remote access doesn't know %(name)s any more. Forget it and add it again.",
    "relay-unreachable": "Flow can't reach the relay. Check that its server is on.",
    "relay-refused": "The relay isn't letting %(here)s in. Remove remote access and set it up again.",
    "relay-untrusted": "The server at the relay's address isn't the relay Flow set up. If you rebuilt it, set up "
                       "remote access again.",
    "machine-unreachable": "Can't reach %(name)s through the relay. Is it on and connected to the internet?",
    "machine-refused": "%(name)s isn't letting %(here)s in. Forget it and add it again.",
    "failed": "Remote access couldn't connect to %(name)s. Try again in a moment.",
    UNREADABLE: "Flow can't read its remote access list, so it won't connect to %(name)s. Restart Flow to write the "
                "list again.",
}
CODES = tuple(SENTENCES)

_lock = threading.Lock()
# {path: ((st_mtime_ns, st_size, st_ino), hosts)}: the last good read of each file, until the file changes.
_read = {}


def link_dir():
    """The folder flow-link keeps its files in. Read from HOME at each call."""
    return Path(os.path.expanduser("~")) / ".local" / "state" / "flow" / "link"


class LinkError(Exception):
    """The remote access list can't be trusted, so `host` is not connected to. str(): the sentence for the person;
    `code`: "list-unreadable"; `words`: what is wrong with the file, never what is in it; `line`: both, as the pipe
    would have printed them."""

    code = UNREADABLE

    def __init__(self, host, words):
        Exception.__init__(self, sentence(self.code, host))
        self.host, self.words = host, words
        self.line = "%s%s: %s" % (PREFIX, self.code, words)


def _load(path):
    """(hosts, None) for hosts.json at `path`, (None, None) when there is no file, or (None, what is wrong with it).
    A good read is kept until the file changes; one that failed is never kept."""
    with _lock:
        try:
            seen = os.stat(path)
            kept = _read.get(path)
            if kept is not None and kept[0] == (seen.st_mtime_ns, seen.st_size, seen.st_ino):
                return kept[1], None
            # Never waits on something that is not a file (a pipe someone put there).
            with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as f:
                # The file is replaced by a rename: what is read is kept under the file it was read from.
                seen = os.fstat(f.fileno())
                if not stat.S_ISREG(seen.st_mode):
                    return None, "%s is not a file" % FILE
                if seen.st_size > MAX_BYTES:
                    return None, "%s is too large" % FILE
                raw = f.read(MAX_BYTES + 1)
        except (FileNotFoundError, NotADirectoryError):
            return None, None
        except OSError as e:
            return None, "%s cannot be read (%s)" % (FILE, e.strerror or type(e).__name__)
        if len(raw) > MAX_BYTES:
            return None, "%s is too large" % FILE
        try:
            data = json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError):
            return None, "%s is not JSON" % FILE
        if not isinstance(data, dict):
            return None, "%s is not an object" % FILE
        if type(data.get("v")) is not int or data["v"] != 1:
            return None, "%s is not version 1" % FILE
        if not isinstance(data.get("hosts"), dict):
            return None, "%s has no hosts object" % FILE
        _read[path] = ((seen.st_mtime_ns, seen.st_size, seen.st_ino), data["hosts"])
        return data["hosts"], None


def _hosts(host):
    """hosts.json's `hosts` ({} when there is no file). LinkError, for `host`, when the file can't be trusted."""
    hosts, wrong = _load(str(link_dir() / FILE))
    if wrong:
        raise LinkError(host, wrong)
    return hosts or {}


def linked(host):
    """Whether `host` is reached through remote access. LinkError when the list can't be read: it may be."""
    return isinstance(host, str) and host in _hosts(host)


def options(host):
    """What every ssh and rsync call to `host` adds: [] or ["-o", "ProxyCommand=<pipe>", "-o",
    "HostKeyAlias=flow-<id>"]. ssh remembers the machine's host key under the alias, so for the device and not for the
    name: a new machine that takes a forgotten one's name is not refused. LinkError when the list can't be read, or
    when this host's entry in it can't be used."""
    hosts = _hosts(host)
    if not isinstance(host, str) or host not in hosts:
        return []
    entry = hosts[host]
    if not isinstance(entry, dict):
        raise LinkError(host, "%s's entry for this machine is not an object" % FILE)
    pipe = entry.get("pipe")
    if not isinstance(pipe, str) or not PIPE.fullmatch(pipe):
        raise LinkError(host, "%s's entry for this machine has no pipe path that is safe to use" % FILE)
    device = entry.get("id")
    if not isinstance(device, str) or not ID.fullmatch(device):
        raise LinkError(host, "%s's entry for this machine has no device id that is safe to use" % FILE)
    return ["-o", "ProxyCommand=" + pipe, "-o", "HostKeyAlias=flow-" + device]


def problem(text):
    """(code, words) of the first line of `text` that is the pipe's `flow-link: <code>: <words>`, or None. ssh's own
    lines come after it, and a line may end with a carriage return."""
    if not isinstance(text, str):
        return None
    for row in text.split("\n"):
        if not row.startswith(PREFIX):
            continue
        code, colon, words = row[len(PREFIX):].partition(":")
        if colon and CODE.fullmatch(code):
            return code, words.strip()[:WORDS_MAX]
    return None


def line(text):
    """That line, whole: "flow-link: <code>: <words>", or None."""
    said = problem(text)
    return ("%s%s: %s" % (PREFIX, said[0], said[1])).rstrip() if said else None


def why(host, timeout=None):
    """Why remote access can't reach `host`, asked of remote access itself: its line, "flow-link: <code>: <words>", or
    None when the machine is not on remote access, when the connection through it works, and when it did not say.
    For an ssh call that failed and printed no such line (the module's docstring says how ssh hides it). The machine's
    pipe is run by itself, with nothing to carry: its input is at its end, and it gets `timeout` seconds (WHY_TIMEOUT).
    It fails as it did under ssh and prints its line; when the connection works it connects, sees the end of its
    input and exits 0. A list that can't be read gives the line of that (LinkError.line). The pipe is the path
    `options` checked, run as it is, never through a shell. Nothing is run for a machine that is not on the list."""
    try:
        added = options(host)
    except LinkError as e:
        return e.line
    if not added:
        return None
    pipe = added[1][len("ProxyCommand="):]
    try:
        # In a session of its own, so that giving up on it also ends anything it started.
        # What comes through the pipe from the machine (its stdout) is not read: a machine decides how much it
        # sends. Only the pipe's own words are (its stderr, a line or two).
        proc = subprocess.Popen([pipe], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                start_new_session=True)
    except OSError:
        return None
    try:
        _, said = proc.communicate(timeout=WHY_TIMEOUT if timeout is None else timeout)
    except subprocess.TimeoutExpired:
        return None
    finally:
        if proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                pass
            proc.wait()
        proc.stderr.close()
    # A pipe that ended well carried a connection: there is nothing wrong with remote access to say.
    return line(said.decode("utf-8", "replace")) if proc.returncode != 0 else None


def sentence(code, name):
    """A code in plain words, for the machine called `name`. A code this Flow doesn't know reads as `failed`."""
    import flowmachines  # here, not at the top: flowmachines imports this module
    return SENTENCES.get(code, SENTENCES["failed"]) % {"name": name, "here": flowmachines.HERE}
