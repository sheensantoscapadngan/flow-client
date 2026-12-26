#!/usr/bin/python3
"""Tests remote access in the engine (lib/flowlink.py): python3 tests/link_test.py [suite...]

A machine on remote access is reached through the relay, never dialled: every ssh and rsync call to it carries two
more options (its pipe, and the name its host key is remembered under: its device id, not its name), and nothing
changes for any other machine or for someone without remote access.

- list_test      the list of linked machines (hosts.json): no file, a linked machine, one beside it, a rewrite seen at
                 the next call, a new machine under a forgotten one's name, and every way the list can be wrong, each
                 refused (never a direct connection).
- words_test     the line a failed connection prints, found before ssh's own lines, and each reason in plain words.
- probe_test     a machine that could not be reached through the relay says why in the registry.
- sites_test     every place flow runs ssh or rsync, driven for real (`flow machines`, `flow machine home | call | add |
                 update`, `flow sync` both ways and with --data --code, `flow pages`, the `flow connect` proxy, the
                 private folder's manifest): the options are there for a linked machine, and for any other machine
                 the arguments are what they are with no list at all.
- refused_test   with a list that can't be read, a command that would connect stops with one plain sentence and runs
                 no ssh or rsync for that machine.
- said_test      what a person and the app are told when the relay can't be reached.
- hidden_test    the same when ssh hides the pipe's line, as the real ssh does on a shared connection that persists:
                 flow asks the pipe itself, once, and only for a machine on remote access whose call failed.
- rsync_test     the real /usr/bin/rsync splits what flow gives its -e the way flow means it: an argument with a space,
                 a single quote and a double quote in it arrives as one.
- guard_test     reads bin/flow and lib/*.py as syntax trees: an `ssh`, `rsync`, `scp` or `sftp` command that is not
                 built from the one builder (ssh_shared / ssh_cmd / rsync_ssh, or flowlink.options itself) fails here.

HOME is a throwaway folder. `ssh` and `rsync` on PATH are stand-ins that write down their arguments and answer as each
test says. No real host is ever reached, and nothing is opened.
"""
import ast
import importlib.machinery
import importlib.util
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-link-tests-")))
HOME = TMP / "home"
BIN = TMP / "bin"
LOG = TMP / "log.jsonl"
STUBS = TMP / "stubs.json"
for d in (HOME, BIN, TMP / "work"):
    d.mkdir(parents=True)
(HOME / ".gitconfig").write_text("[user]\n\temail = t@t\n\tname = t\n[init]\n\tdefaultBranch = main\n")
os.environ.update(HOME=str(HOME), XDG_CONFIG_HOME=str(HOME / ".config"), XDG_CACHE_HOME=str(HOME / ".cache"),
                  GIT_CONFIG_NOSYSTEM="1", FLOW_NO_UPDATE_NOTICE="1", FLOW_WORK_DIR=str(TMP / "work"),
                  LINK_TEST_DIR=str(TMP))
for k in ("FLOW_CONFIG_DIR", "FLOW_CACHE_DIR", "FLOW_STACK_BIN", "SSH_CONNECTION", "SSH_TTY", "LINK_TEST_RSYNC_EXIT"):
    os.environ.pop(k, None)
sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowlink as fl  # noqa: E402
import flowmachines as fm  # noqa: E402
import flowops  # noqa: E402

FLOW = [sys.executable, str(ROOT / "bin" / "flow")]
CONFIG = HOME / ".config" / "flow"
LINK = HOME / ".local" / "state" / "flow" / "link"
# The machines of these tests, and where a linked one's pipe is said to be. All invented; none is ever run or reached.
BOX, RELAY, BAD, PLAIN = "build-box", "relay-box", "bad-box", "plain-box"
PIPE = "/opt/acme/flow-link/pipe"
# Each machine's device id: 64 lower-case hex digits, one per machine.
IDS = {BOX: "ab" * 32, RELAY: "cd" * 32, BAD: "ef" * 32, PLAIN: "12" * 32}


def added(host=BOX, pipe=PIPE):
    """What a call to a linked machine adds: its pipe, then the name its host key is remembered under."""
    return ["-o", "ProxyCommand=" + pipe, "-o", "HostKeyAlias=flow-" + IDS[host]]


ADDED = added()
# What ssh prints when the pipe could not connect: the pipe's one line, then ssh's own.
PIPE_FAILED = ("flow-link: relay-unreachable: no answer\nkex_exchange_identification: Connection closed by remote host\n"
               "Connection closed by UNKNOWN port 65535\n")
PIPE_LINE = "flow-link: relay-unreachable: no answer"
SSH_FAILED = "ssh: connect to host build-box port 22: Connection refused\n"
# What the real ssh prints for the same failure on a shared connection that persists (ControlPath with ControlPersist,
# as ssh_shared sets them): it sends the pipe's stderr to /dev/null, so only its own last line is left.
HIDDEN = "Connection closed by UNKNOWN port 65535\r\n"
HIDDEN_LINE = "Connection closed by UNKNOWN port 65535"
BANNED = ("connector", "iroh", "ticket", "token", "proxycommand")
failures = []

SSH = r'''#!/usr/bin/python3
"""A stand-in ssh: writes down its arguments, then answers as stubs.json says (exit 0 and nothing, when it says
nothing). It connects to nothing."""
import json, os, re, sys
WITH_ARG = set("bcDEeFIiJLlmOoPpQRSWw")
args, i = sys.argv[1:], 0
while i < len(args) and args[i].startswith("-"):
    i += 2 if len(args[i]) == 2 and args[i][1] in WITH_ARG else 1
host, cmd = (args[i] if i < len(args) else ""), " ".join(args[i + 1:])
root = os.environ["LINK_TEST_DIR"]
with open(os.path.join(root, "log.jsonl"), "a") as f:
    f.write(json.dumps({"tool": "ssh", "host": host, "argv": args, "cmd": cmd}) + "\n")
try:
    stubs = json.load(open(os.path.join(root, "stubs.json")))
except (OSError, ValueError):
    stubs = []
for st in stubs:
    if st.get("host", host) == host and ("opt" not in st or st["opt"] in args[:i]) \
            and re.search(st.get("match", ""), cmd):
        sys.stdout.write(st.get("out", ""))
        sys.stderr.write(st.get("err", ""))
        sys.exit(st.get("code", 0))
sys.exit(0)
'''
RSYNC = r'''#!/usr/bin/python3
"""A stand-in rsync: writes down its arguments and copies nothing. $LINK_TEST_RSYNC_EXIT is how it ends."""
import json, os, re, sys
args = sys.argv[1:]
hosts = [m.group(1) for m in (re.match(r"^([^/:-][^/:]*):", a) for a in args) if m]
with open(os.path.join(os.environ["LINK_TEST_DIR"], "log.jsonl"), "a") as f:
    f.write(json.dumps({"tool": "rsync", "host": hosts[0] if hosts else "", "argv": args}) + "\n")
sys.exit(int(os.environ.get("LINK_TEST_RSYNC_EXIT") or 0))
'''
# For the real rsync: an ssh that writes down its arguments, then runs the command on this machine as sshd would.
SSH_HERE = r'''#!/usr/bin/python3
import json, os, sys
WITH_ARG = set("bcDEeFIiJLlmOoPpQRSWw")
args, i = sys.argv[1:], 0
while i < len(args) and args[i].startswith("-"):
    i += 2 if len(args[i]) == 2 and args[i][1] in WITH_ARG else 1
with open(os.path.join(os.environ["LINK_TEST_DIR"], "log.jsonl"), "a") as f:
    f.write(json.dumps({"tool": "ssh", "host": args[i], "argv": args, "cmd": " ".join(args[i + 1:])}) + "\n")
os.execve("/bin/sh", ["/bin/sh", "-c", " ".join(args[i + 1:])], {"PATH": "/usr/bin:/bin", "HOME": os.environ["HOME"]})
'''


def write(path, text, mode=None):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    if mode:
        os.chmod(str(path), mode)
    return path


write(BIN / "ssh", SSH, 0o755)
write(BIN / "rsync", RSYNC, 0o755)
write(BIN / "docker", "#!/bin/sh\nexit 1\n", 0o755)
write(BIN / "stack-export", "#!/bin/sh\n# flow stack --stack app baseline export <dump>\necho dump > \"$5\"\n", 0o755)
os.environ["PATH"] = "%s:%s" % (BIN, os.environ["PATH"])
if shutil.which("ssh") != str(BIN / "ssh") or shutil.which("rsync") != str(BIN / "rsync"):
    sys.exit("link_test: the stand-in ssh and rsync are not first on PATH; nothing was run")


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def entry(pipe=PIPE, kind="machine", host=BOX):
    return {"id": IDS[host], "kind": kind, "pipe": pipe}


def bad(pipe=PIPE, **more):
    """The entry of the machine whose entry is wrong: `more` replaces or adds fields."""
    return dict(entry(pipe, host=BAD), **more)


def listed(*hosts):
    return {"v": 1, "hosts": {h: entry(kind="relay" if h == RELAY else "machine", host=h) for h in hosts}}


def write_list(data=None, raw=None):
    """hosts.json as flow-link writes it: whole, by a rename. `raw`: its bytes, for a list that is wrong."""
    LINK.mkdir(parents=True, exist_ok=True)
    tmp = LINK / "hosts.json.tmp"
    tmp.write_bytes(json.dumps(data).encode() if raw is None else raw)
    os.replace(str(tmp), str(LINK / "hosts.json"))


def no_list():
    shutil.rmtree(str(HOME / ".local"), ignore_errors=True)


def refused(call):
    """The LinkError `call()` raises, or None."""
    try:
        call()
    except fl.LinkError as e:
        return e
    return None


def stubs(*rows):
    STUBS.write_text(json.dumps(list(rows)))


def taken(host=None):
    """What the stand-ins wrote down since the last look, for one machine or for all."""
    try:
        rows = [json.loads(l) for l in LOG.read_text().splitlines()]
    except OSError:
        rows = []
    if LOG.exists():
        LOG.unlink()
    return [r for r in rows if host is None or r["host"] == host]


def flow(*args, env=None, stdin=None):
    return subprocess.run(FLOW + list(args), capture_output=True, text=True, env=dict(os.environ, **(env or {})),
                          cwd=str(HOME), timeout=300, **({"input": stdin} if stdin is not None
                                                         else {"stdin": subprocess.DEVNULL}))


_ENGINE = []


def engine():
    """bin/flow as a module, loaded once: for the call sites no whole command reaches without opening a window."""
    if not _ENGINE:
        loader = importlib.machinery.SourceFileLoader("flow_link_under_test", str(ROOT / "bin" / "flow"))
        mod = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        loader.exec_module(mod)
        _ENGINE.append(mod)
    return _ENGINE[0]


# --------------------------------------------------------------------------------------- the list

# hosts.json that can't be trusted as a whole: no machine is connected to.
WRONG_LISTS = [
    ("empty", b""),
    ("not JSON", b'{"v": 1, "hosts": {"build-box": do-not-show-this'),
    ("not text", b"\xff\xfe\x00{"),
    ("a list, not an object", b"[]"),
    ("a number, not an object", b"1"),
    ("null", b"null"),
    ("brackets never closed", b"[" * 100000),
    ("no v", json.dumps({"hosts": {BOX: entry()}}).encode()),
    ("v 2", json.dumps({"v": 2, "hosts": {BOX: entry()}}).encode()),
    ('v "1"', json.dumps({"v": "1", "hosts": {BOX: entry()}}).encode()),
    ("v 1.0", b'{"v": 1.0, "hosts": {}}'),
    ("v true", b'{"v": true, "hosts": {}}'),
    ("no hosts", b'{"v": 1}'),
    ("hosts a list", b'{"v": 1, "hosts": []}'),
    ("hosts null", b'{"v": 1, "hosts": null}'),
    ("hosts a string", b'{"v": 1, "hosts": "build-box"}'),
]
# One machine's entry that can't be used: that machine is not connected to, the others are as they are.
WRONG_ENTRIES = [
    ("a string, not an object", PIPE),
    ("a list, not an object", [PIPE]),
    ("null", None),
    ("no pipe", {"id": IDS[BAD], "kind": "machine"}),
    ("a pipe that is a number", bad(7)),
    ("a pipe that is null", bad(None)),
    ("an empty pipe", bad("")),
    ("a pipe that is only /", bad("/")),
    ("a relative pipe", bad("opt/acme/flow-link/pipe")),
    ("a pipe with a space", bad("/opt/acme/flow link/pipe")),
    ("a pipe with a single quote", bad("/opt/acme/flow'link/pipe")),
    ("a pipe with a double quote", bad('/opt/acme/flow"link/pipe')),
    ("a pipe with %", bad("/opt/acme/%h/pipe")),
    ("a pipe with $(...)", bad("/opt/acme/$(id)/pipe")),
    ("a pipe with a backtick", bad("/opt/acme/`id`/pipe")),
    ("a pipe with ;", bad("/opt/acme/pipe;id")),
    ("a pipe with &", bad("/opt/acme/pipe&id")),
    ("a pipe with |", bad("/opt/acme/pipe|id")),
    ("a pipe with a bracket", bad("/opt/acme/[pipe]")),
    ("a pipe with a brace", bad("/opt/acme/{pipe}")),
    ("a pipe with a backslash", bad("/opt/acme/pi\\pe")),
    ("a pipe with ~", bad("/opt/acme/~pipe")),
    ("a pipe with *", bad("/opt/acme/*")),
    ("a pipe with a tab", bad("/opt/acme/pi\tpe")),
    ("a pipe that ends with a line end", bad(PIPE + "\n")),
    ("a pipe with a line end inside", bad("/opt/acme\n/pipe")),
    ("a pipe with a letter outside ASCII", bad("/opt/acm\u00e9/pipe")),
    ("a pipe that is too long", bad("/" + "a" * 1024)),
    ("no id", {"kind": "machine", "pipe": PIPE}),
    ("an id that is a number", bad(id=7)),
    ("an id that is null", bad(id=None)),
    ("an id that is a list", bad(id=[IDS[BAD]])),
    ("an empty id", bad(id="")),
    ("an id one digit short", bad(id="e" * 63)),
    ("an id one digit long", bad(id="e" * 65)),
    ("an id in upper-case hex", bad(id="EF" * 32)),
    ("an id with a letter that is not hex", bad(id="g" * 64)),
    ("an id that is an option", bad(id="x -oProxyCommand=id")),
    ("an id of 64 characters that holds an option", bad(id=("-oProxyCommand=id " + "e" * 64)[:64])),
    ("an id with a space", bad(id="e" * 32 + " " + "e" * 31)),
    ("an id that ends with a line end", bad(id=IDS[BAD] + "\n")),
    ("an id with a line end inside", bad(id="e" * 32 + "\n" + "e" * 31)),
    ("an id of digits outside ASCII", bad(id="\u0663" * 64)),
]


def list_test():
    print("== the list of linked machines: off without a file, its pipe and its alias for a linked machine, refused when wrong")
    no_list()
    check(fl.link_dir() == LINK, "the list is looked for in ~/.local/state/flow/link, from HOME as it is now")
    check(fl.options(BOX) == [] and fl.linked(BOX) is False and fl.options(PLAIN) == [],
          "no file: remote access is off, and no machine gets an option")
    check(not (HOME / ".local").exists(), "and nothing was made: no folder, no file")

    write_list(listed(BOX, RELAY))
    check(fl.options(BOX) == ["-o", "ProxyCommand=" + PIPE, "-o", "HostKeyAlias=flow-" + "ab" * 32]
          and fl.linked(BOX) is True, "a linked machine gets exactly -o ProxyCommand=<its pipe> -o HostKeyAlias=flow-<its "
          "device id>")
    check(fl.options(RELAY) == added(RELAY) and fl.options(RELAY) != fl.options(BOX) and fl.linked(RELAY),
          "and so does the relay itself, with its own id")
    check(fl.options(PLAIN) == [] and fl.linked(PLAIN) is False, "a machine beside them that is not on the list gets nothing")
    check(fl.options("BUILD-BOX") == [] and fl.options("tester@build-box") == [] and fl.options("") == [],
          "a machine is linked under the exact name it was added by, and no other")
    write_list({"v": 1, "later": [1, 2], "hosts": {BOX: dict(entry(), kind="other", port=22, more={"a": 1})}})
    check(fl.options(BOX) == ADDED, "fields this Flow does not know are ignored; kind is not its to check")
    longest = "/" + "a" * 1023
    write_list({"v": 1, "hosts": {BOX: entry(longest), PLAIN: entry("/opt/acme/A_b.c@d:e+f,g=h-9/pipe", host=PLAIN)}})
    check(fl.options(BOX) == added(pipe=longest)
          and fl.options(PLAIN) == added(PLAIN, "/opt/acme/A_b.c@d:e+f,g=h-9/pipe"),
          "a pipe path may be 1024 characters and use every character the rule allows")
    write_list({"v": 1, "hosts": {BOX: dict(entry(), id="0123456789abcdef" * 4)}})
    check(fl.options(BOX)[2:] == ["-o", "HostKeyAlias=flow-" + "0123456789abcdef" * 4],
          "an id may use every lower-case hex digit")

    print("== a new machine under a forgotten one's name: its host key is remembered under another name")
    write_list(listed(BOX))
    first = fl.options(BOX)
    write_list({"v": 1, "hosts": {}})
    check(fl.options(BOX) == [], "the machine forgotten: nothing is added")
    rebuilt = "98" * 32
    write_list({"v": 1, "hosts": {BOX: dict(entry(), id=rebuilt)}})
    second = fl.options(BOX)
    check(first[:2] == second[:2] and first[2:] == ["-o", "HostKeyAlias=flow-" + IDS[BOX]]
          and second[2:] == ["-o", "HostKeyAlias=flow-" + rebuilt],
          "another machine with that name: the same pipe, and an alias of its own")
    write_list(listed(BOX))
    check(fl.options(BOX) == first, "the first machine again: its own alias again")

    print("== a rewrite is seen at the next call; an unchanged file is not read again")
    real, parsed = fl.json, []

    class Counting:
        @staticmethod
        def loads(text):
            parsed.append(1)
            return real.loads(text)
    fl.json = Counting
    try:
        write_list(listed(BOX))
        first = [fl.options(BOX), fl.options(PLAIN), fl.linked(BOX), fl.options(BOX)]
        check(first == [ADDED, [], True, ADDED] and len(parsed) == 1, "four questions about one file read it once (%d)"
              % len(parsed))
        write_list({"v": 1, "hosts": {PLAIN: entry("/opt/acme/flow-link/pipe-2", host=PLAIN)}})
        check(fl.options(BOX) == [] and fl.options(PLAIN) == added(PLAIN, "/opt/acme/flow-link/pipe-2")
              and len(parsed) == 2, "a rewrite is seen at the next call: who is linked, and each pipe")
        write_list(raw=b"{")
        again = [refused(lambda: fl.options(BOX)), refused(lambda: fl.options(BOX))]
        check(all(again) and len(parsed) == 4, "a list that became wrong is refused each time: the last good read is "
              "not used in its place")
        write_list(listed(BOX))
        check(fl.options(BOX) == ADDED, "and a good one after it is read again")
        no_list()
        check(fl.options(BOX) == [] and not LINK.exists(), "the file gone: remote access is off again")
        write_list(listed(BOX))
        check(fl.options(BOX) == ADDED, "and back: on again")
    finally:
        fl.json = real

    print("== a list that can't be trusted connects to nothing: every machine is refused")
    for name, raw in WRONG_LISTS:
        write_list(raw=raw)
        errors = [refused(lambda: fl.options(BOX)), refused(lambda: fl.options(PLAIN)), refused(lambda: fl.linked(BOX))]
        check(all(errors), "hosts.json %s: refused for a machine that was linked, for any other, and by linked() too"
              % name)
    write_list(raw=b" " * (fl.MAX_BYTES + 1))
    e = refused(lambda: fl.options(BOX))
    check(e is not None and "too large" in e.words, "larger than 4 MiB: refused without reading it")
    good = json.dumps(listed(BOX)).encode()
    write_list(raw=good + b" " * (fl.MAX_BYTES - len(good)))
    check(fl.options(BOX) == ADDED, "(one of exactly 4 MiB is read)")
    no_list()
    (LINK / "hosts.json").mkdir(parents=True)
    check(refused(lambda: fl.options(BOX)) is not None and refused(lambda: fl.options(PLAIN)) is not None,
          "hosts.json a folder: refused")
    no_list()
    LINK.mkdir(parents=True)
    os.mkfifo(str(LINK / "hosts.json"))
    # In a process of its own: a reader that waited on the pipe would wait for good.
    asks = ("import sys\nsys.path.insert(0, sys.argv[1])\nimport flowlink\ntry:\n    print(flowlink.options(sys.argv[2]))\n"
            "except flowlink.LinkError as e:\n    print('refused: ' + e.words)\n")
    try:
        said = subprocess.run([sys.executable, "-c", asks, str(ROOT / "lib"), BOX], capture_output=True, text=True,
                              timeout=30).stdout.strip()
    except subprocess.TimeoutExpired:
        said = "it waited"
    check(said == "refused: hosts.json is not a file", "hosts.json a pipe nobody writes to: refused at once, not waited "
          "on (%s)" % said)
    no_list()
    if os.geteuid() == 0:
        print("SKIP a file that may not be read: this runs as root, which may read any file")
    else:
        write_list(listed(BOX))
        os.chmod(str(LINK / "hosts.json"), 0)
        errors = [refused(lambda: fl.options(BOX)), refused(lambda: fl.options(PLAIN))]
        os.chmod(str(LINK / "hosts.json"), 0o600)
        check(all(errors) and "cannot be read" in errors[0].words, "a file that may not be read (mode 000): refused, "
              "for every machine")
    LINK.parent.mkdir(parents=True, exist_ok=True)
    shutil.rmtree(str(LINK), ignore_errors=True)
    LINK.write_text("not a folder")
    check(fl.options(BOX) == [], "no hosts.json can be there (its folder is a file): off, as with no file")
    no_list()

    print("== one machine's entry that can't be used refuses that machine only")
    for name, value in WRONG_ENTRIES:
        write_list({"v": 1, "hosts": {BAD: value, BOX: entry()}})
        e = refused(lambda: fl.options(BAD))
        check(e is not None and fl.linked(BAD) is True and fl.options(BOX) == ADDED and fl.options(PLAIN) == [],
              "%s: that machine is refused (it is still linked: never dialled); the one beside it and one not on the "
              "list are as they are" % name)

    print("== what the refusal says")
    write_list(raw=b'{"v": 1, "hosts": {"build-box": do-not-show-this')
    e = refused(lambda: fl.options(BOX))
    check(str(e) == "Flow can't read its remote access list, so it won't connect to build-box. Restart Flow to write "
          "the list again." and str(e) == fl.sentence("list-unreadable", BOX), "str(): the sentence for the person, "
          "naming the machine")
    check(e.code == "list-unreadable" and e.words == "hosts.json is not JSON" and e.host == BOX,
          "code and words: what is wrong with the file (%r)" % e.words)
    check(e.line == "flow-link: list-unreadable: hosts.json is not JSON" and fl.problem(e.line) == (e.code, e.words)
          and fl.line(e.line) == e.line, "line: both, as the pipe prints its own, and read back the same way")
    check(not any("do-not-show" in t for t in (str(e), e.words, e.line)), "nothing of what is in the file is repeated")
    write_list({"v": 1, "hosts": {BAD: entry("/opt/acme/do not show/pipe")}})
    e = refused(lambda: fl.options(BAD))
    check(e.code == "list-unreadable" and "do not show" not in e.line + str(e) and BAD in str(e)
          and e.words == "hosts.json's entry for this machine has no pipe path that is safe to use",
          "one machine's entry: the same code, its own words (%r), the path never repeated" % e.words)
    write_list({"v": 1, "hosts": {BAD: bad(id="do-not-show -oProxyCommand=id")}})
    e = refused(lambda: fl.options(BAD))
    check(e.code == "list-unreadable" and "do-not-show" not in e.line + str(e) and BAD in str(e)
          and e.words == "hosts.json's entry for this machine has no device id that is safe to use",
          "an id that can't be used: the same code, its own words (%r), the id never repeated" % e.words)

    print("== asked from several threads while the list is rewritten")
    one, two = listed(BOX), {"v": 1, "hosts": {BOX: entry("/opt/acme/flow-link/pipe-2")}}
    write_list(one)
    seen, wrong, stop = set(), [], threading.Event()

    def ask():
        while not stop.is_set():
            try:
                seen.add(tuple(fl.options(BOX)))
            except Exception as err:  # noqa: BLE001 - any error here is the failure
                wrong.append(repr(err))
    threads = [threading.Thread(target=ask, daemon=True) for _ in range(6)]
    for t in threads:
        t.start()
    for i in range(200):
        write_list(two if i % 2 == 0 else one)
    stop.set()
    for t in threads:
        t.join(10)
    check(not wrong and seen <= {tuple(ADDED), tuple(added(pipe="/opt/acme/flow-link/pipe-2"))} and seen,
          "every answer is one of the two lists' own, and none is an error (%s)" % (wrong[:2] or len(seen)))
    check(fl.options(BOX) == ADDED, "and the last list written is the one in force")
    no_list()


# --------------------------------------------------------------------------------------- the words

SENTENCES = {
    "not-running": "Remote access runs only while the Flow app is open, so Flow can't reach build-box. Open Flow, then "
                   "try again.",
    "unknown-host": "Remote access doesn't know build-box any more. Forget it and add it again.",
    "relay-unreachable": "Flow can't reach the relay. Check that its server is on.",
    "relay-refused": "The relay isn't letting %s in. Remove remote access and set it up again." % fm.HERE,
    "relay-untrusted": "The server at the relay's address isn't the relay Flow set up. If you rebuilt it, set up remote "
                       "access again.",
    "machine-unreachable": "Can't reach build-box through the relay. Is it on and connected to the internet?",
    "machine-refused": "build-box isn't letting %s in. Forget it and add it again." % fm.HERE,
    "failed": "Remote access couldn't connect to build-box. Try again in a moment.",
    "list-unreadable": "Flow can't read its remote access list, so it won't connect to build-box. Restart Flow to write "
                       "the list again.",
}


def words_test():
    print("== the pipe's line is found before ssh's own, and each reason reads as a plain sentence")
    check(set(fl.CODES) == set(SENTENCES) and len(fl.CODES) == 9, "nine reasons: the pipe's eight and the list's own")
    check(fm.HERE in ("this Mac", "this computer"), "this machine is named as the rest of Flow names it (%s)" % fm.HERE)
    for code in fl.CODES:
        said = fl.sentence(code, BOX)
        plain = said and said[-1] in ".?" and not any(w in said.lower() for w in BANNED) \
            and len(re.findall(r"[.?!](?=\s|$)", said)) <= 2 and "flow-link" not in said and "%" not in said
        check(said == SENTENCES[code] and plain, "%s: %s" % (code, said))
        text = "flow-link: %s: some words\nkex_exchange_identification: Connection closed by remote host\n" % code
        check(fl.problem(text) == (code, "some words") and fl.line(text) == "flow-link: %s: some words" % code,
              "%s is read from the pipe's line" % code)
    check(fl.sentence("something-new", BOX) == SENTENCES["failed"] and fl.sentence("", BOX) == SENTENCES["failed"],
          "a reason this Flow does not know reads as `failed`")
    check(fl.problem("flow-link: something-new: later words") == ("something-new", "later words"),
          "and is still read from the line, as it was printed")
    check(fl.sentence("machine-refused", "tester@203.0.113.5") == "tester@203.0.113.5 isn't letting %s in. Forget it and "
          "add it again." % fm.HERE and fl.sentence("failed", "100%s") == "Remote access couldn't connect to 100%s. Try "
          "again in a moment.", "the machine is named as it was given, whatever is in its name")

    check(fl.problem(PIPE_FAILED) == ("relay-unreachable", "no answer") and fl.line(PIPE_FAILED) == PIPE_LINE,
          "the pipe's line first and ssh's two after it: the reason is the pipe's")
    check(fm.last_line(PIPE_FAILED) == "Connection closed by UNKNOWN port 65535" and fm.ssh_said(PIPE_FAILED) == PIPE_LINE,
          "the last line is ssh's, which says nothing; ssh_said gives the pipe's")
    crlf = PIPE_FAILED.replace("\n", "\r\n")
    check(fl.problem(crlf) == ("relay-unreachable", "no answer") and fl.line(crlf) == PIPE_LINE
          and fm.ssh_said(crlf) == PIPE_LINE, "the same with lines that end in a carriage return")
    later = "Warning: Permanently added 'build-box' (ED25519) to the list of known hosts.\n" + PIPE_FAILED \
        + "flow-link: failed: a second line\n"
    check(fl.problem(later) == ("relay-unreachable", "no answer"), "a line of ssh's before it, another of the pipe's "
          "after it: the first of the pipe's is the reason")
    check(fl.problem("flow-link: failed:") == ("failed", "") and fl.line("flow-link: failed:  \n") == "flow-link: failed:"
          and fl.problem("flow-link: failed:no space") == ("failed", "no space"), "a line with no words is still its code")
    check(fl.problem("flow-link: failed: " + "w" * 400)[1] == "w" * 300 and len(fl.line("flow-link: failed: " + "w" * 400))
          == 319, "its words are cut at 300 characters")
    check(fl.problem("flow-link: failed: a: b: c") == ("failed", "a: b: c"), "colons in the words stay in the words")
    for what, text in (("nothing", ""), ("None", None), ("bytes", b"flow-link: failed: x"),
                       ("ssh's own lines only", SSH_FAILED + "Connection closed by UNKNOWN port 65535\n"),
                       ("the words in the middle of a line", "ssh said flow-link: failed: x"),
                       ("a space before it", " flow-link: failed: x"),
                       ("a code in capitals", "flow-link: Failed: x"),
                       ("a code with a digit", "flow-link: failed2: x"),
                       ("a code of 41 letters", "flow-link: %s: x" % ("a" * 41)),
                       ("no code", "flow-link: : x"),
                       ("no second colon", "flow-link: failed"),
                       ("another program's name", "flow-links: failed: x")):
        check(fl.problem(text) is None and fl.line(text) is None, "%s is not the pipe's line" % what)
    check(fl.problem("flow-link: %s: x" % ("a" * 40)) == ("a" * 40, "x"), "(a code of 40 letters is)")
    check(fm.ssh_said(SSH_FAILED) == SSH_FAILED.strip() == fm.last_line(SSH_FAILED) and fm.ssh_said("") == ""
          and fm.ssh_said(None) == "", "with no line of the pipe's, ssh_said is the last line, as before")


# --------------------------------------------------------------------------------------- the registry

def probe_test():
    print("== a machine that was not reached through the relay says why")
    no_list()
    ssh = ["ssh"] + ADDED
    stubs({"host": BOX, "code": 255, "err": PIPE_FAILED})
    taken()
    got = fm.probe_remote(BOX, ssh)
    calls = taken(BOX)
    check(got["reachable"] is False and got["error"] == PIPE_LINE, "the first check fails through the pipe: error is "
          "the pipe's line, not ssh's last (%r)" % got["error"])
    check(len(calls) == 1 and calls[0]["argv"][:len(ADDED)] == ADDED, "(the stand-in was called once, with the options)")
    stubs({"host": BOX, "match": "^true$"}, {"host": BOX, "code": 255, "err": PIPE_FAILED})
    got = fm.probe_remote(BOX, ssh)
    check(got["reachable"] is False and got["error"] == PIPE_LINE and len(taken(BOX)) == 2,
          "the connection drops before the second call: the same (%r)" % got["error"])
    stubs({"host": PLAIN, "code": 255, "err": "Warning: something\nssh: Could not resolve hostname plain-box\n"})
    got = fm.probe_remote(PLAIN, ["ssh"])
    check(got["error"] == "ssh: Could not resolve hostname plain-box", "a machine not on remote access: ssh's last "
          "line, as before")
    stubs({"host": PLAIN, "code": 255})
    check(fm.probe_remote(PLAIN, ["ssh"])["error"] == "ssh exited 255", "and with nothing printed, its exit code")

    def ssh_for(host):
        if host == BOX:
            raise fl.LinkError(host, "hosts.json is not JSON")
        if host == RELAY:
            raise ValueError("no such thing")
        return ["ssh"]
    stubs()
    taken()
    found = {m["id"]: m for m in fm.registry(lambda: fm.local_entry({"host": "here"}, {}),
                                             [(BOX, "added"), (RELAY, "added"), (PLAIN, "added")], ssh_for)["machines"]}
    check(found[BOX]["error"] == "flow-link: list-unreadable: hosts.json is not JSON" and not found[BOX]["reachable"],
          "a machine remote access refused to connect to: its line is the error, for the app to word")
    check(found[RELAY]["error"] == "ValueError: no such thing", "any other error is said as before")
    check(found[PLAIN]["reachable"] and [r["host"] for r in taken()] == [PLAIN, PLAIN],
          "and neither hides the machine beside it, the only one ssh was run for")


# --------------------------------------------------------------------------------------- every call site

def fresh_home():
    """HOME as it is before any command: flow's settings, a private folder to sync, one stack with data to send."""
    for name in (".config", ".cache", ".local", "app"):
        shutil.rmtree(str(HOME / name), ignore_errors=True)
    write(CONFIG / "machine.json", json.dumps({"machines": [BOX], "flow_origin": "https://example.com/acme/flow.git"}))
    write(CONFIG / "config.json", '{"codex_effort": "high"}')
    write(CONFIG / "repos/app/repo.json", '{"remote": "acme/app"}')
    write(CONFIG / "repos/app/notes.md", "rule 1\n")
    write(CONFIG / "repos/app/stack/stack.json", '{"web_port_base": 8200, "database": {}, "env_file": "~/app/.env"}')
    write(HOME / "app" / ".env", "EXAMPLE_SETTING=on\n")
    taken()


PAGES = json.dumps([{"name": "shop-export", "path": "/home/tester/work/shop-export", "pages": ["test-report.html"],
                     "modified": 0}])


def in_process(failing):
    """The call sites reached by calling the engine's own functions: what each returned or raised."""
    f = engine()
    out = {"ssh_shared": f.ssh_shared(BOX), "ssh_cmd": f.ssh_cmd(BOX), "rsync_ssh": f.rsync_ssh(BOX),
           "call": f.machine_call_cmd(BOX, "GET", "/api/health")}
    stubs()
    f.remote(BOX, "true")
    flowops.remote_manifest(BOX, "~/.config/flow")
    stubs({"host": BOX, "opt": "-D", "code": 255, "err": failing})
    try:
        f.ensure_proxy(BOX)
        out["proxy"] = "started"
    except f.FlowError as e:
        out["proxy"] = str(e)
    return out


# (name, the stand-in's answers, what to run, the tools it runs for the machine in order)
def site_runs(failing):
    data = {"FLOW_STACK_BIN": str(BIN / "stack-export")}
    return [
        ("flow machines --json", [], lambda: flow("machines", "--json"), "ssh ssh"),
        ("flow machine home", [{"match": "home start --json", "out": '{"port": 8123, "token": "invented"}\n'}],
         lambda: flow("machine", "home", BOX, "--json"), "ssh"),
        ("flow machine call", [], lambda: flow("machine", "call", BOX, "GET", "/api/health"), "ssh"),
        ("flow machine call with a body", [], lambda: flow("machine", "call", BOX, "POST", "/api/cards", "--body-file",
                                                           str(CONFIG / "config.json")), "ssh"),
        ("flow machine add --json", [{"match": "setup-machine.sh", "code": 255, "err": failing}],
         lambda: flow("machine", "add", BOX, "--json"), "ssh"),
        ("flow machine update --json", [{"code": 255, "err": failing}],
         lambda: flow("machine", "update", BOX, "--json"), "ssh"),
        ("flow sync push", [], lambda: flow("sync", "push", BOX, "--yes"), "ssh ssh rsync ssh"),
        ("flow sync push --data --code", [], lambda: flow("sync", "push", BOX, "--yes", "--data", "--code", env=data),
         "ssh ssh rsync ssh ssh ssh ssh rsync ssh ssh"),
        ("flow sync pull", [], lambda: flow("sync", "pull", BOX, "--yes", "--force"), "ssh rsync"),
        ("flow pages", [{"match": "flow pages --here", "out": PAGES}],
         lambda: flow("pages", BOX, "shop", env={"LINK_TEST_RSYNC_EXIT": "1", "SSH_CONNECTION": "invented"}),
         "ssh rsync"),
    ]


def recorded(failing):
    """Every site run once in the HOME as it is: {name: [what the stand-ins wrote down for the machine]}, the last
    answer of each command, and what the in-process sites gave."""
    out, last = {}, {}
    for name, answers, run, _ in site_runs(failing):
        stubs(*answers)
        taken()
        last[name] = run()
        out[name] = taken(BOX)
    taken()
    inside = in_process(failing)
    out["in process: remote, the manifest, the proxy"] = taken(BOX)
    return out, last, inside


def plain(rows):
    """Recorded calls with what differs from run to run made the same: a temporary folder's name, a free port."""
    return [[r["tool"]] + [re.sub(r"flow-sync-[A-Za-z0-9_]+", "flow-sync-X", re.sub(r"127\.0\.0\.1:\d+", "127.0.0.1:PORT", a))
                           for a in r["argv"]] for r in rows]


def without_pair(row):
    """(how many times the two options are in a recorded call, side by side and in their order, the call without
    them). For rsync they are looked for in what -e says, split as a shell would."""
    tool, argv = row[0], list(row[1:])
    if tool == "rsync":
        at = argv.index("-e") + 1
        n, parts = without_pair(["ssh"] + shlex.split(argv[at]))
        return n, [tool] + argv[:at] + [parts[1:]] + argv[at + 1:]
    n, kept, i = 0, [], 0
    while i < len(argv):
        if argv[i:i + len(ADDED)] == ADDED:
            n, i = n + 1, i + len(ADDED)
        else:
            kept.append(argv[i])
            i += 1
    return n, [tool] + kept


def sites_test():
    print("== every place flow runs ssh or rsync: with no list, beside a linked machine, and linked")
    fresh_home()
    off, off_last, off_in = recorded(SSH_FAILED)
    check(not (HOME / ".local" / "state" / "flow" / "link").exists(),
          "with no list, running all of them makes no remote access folder or file")
    for name, _, _, tools in site_runs(SSH_FAILED):
        got = " ".join(r["tool"] for r in off[name])
        check(got == tools, "%s reaches its calls (%s)" % (name, got or "none: %s" % (
            off_last[name].stdout + off_last[name].stderr)[-300:]))
    inside = "in process: remote, the manifest, the proxy"
    check(" ".join(r["tool"] for r in off[inside]) == "ssh ssh ssh", "remote(), the manifest's default ssh and the "
          "connect proxy each ran ssh once")

    # What these arguments are today, written out: nothing in them may move for someone without remote access.
    shared = ["-o", "ControlMaster=auto", "-o", "ControlPath=%s/.ssh/flow-cm-%%C" % HOME, "-o", "ControlPersist=120",
              "-o", "StrictHostKeyChecking=accept-new"]
    check(off_in["ssh_shared"] == shared and off_in["ssh_cmd"] == ["ssh"] + shared,
          "no list: ssh_shared and ssh_cmd are exactly the shared-connection options and the host key rule")
    if re.fullmatch(r"[A-Za-z0-9_@%+=:,./-]+", str(HOME)):
        check(off_in["rsync_ssh"] == " ".join(["ssh"] + shared) == " ".join(off_in["ssh_cmd"]),
              "no list: what rsync's -e is given is those arguments joined by spaces, as before")
    else:
        print("SKIP -e as a plain join: this temporary folder's path has a character a shell quotes (%s)" % HOME)
    remote_call, manifest, proxy = off[inside]
    check(remote_call["argv"] == shared + [BOX, "sh -c %s" % fm.quote(fm.REMOTE_PATH + "true")],
          "no list: remote() runs ssh with those options, the host, and the command")
    check(manifest["argv"][0] == BOX and manifest["argv"][1:3] == ["python3", "-c"],
          "no list: the manifest's default is a plain `ssh <host> python3 -c ...`")
    check(plain([proxy])[0] == ["ssh", "-N", "-D", "127.0.0.1:PORT", "-o", "ExitOnForwardFailure=yes", "-o",
                                "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3", "-o", "ControlMaster=no",
                                "-o", "ControlPath=none", BOX], "no list: the connect proxy's ssh is what it was")
    check(off_in["proxy"].startswith("the SSH proxy to build-box stopped: ssh: connect to host"),
          "(the stand-in proxy ends at once, so no window is opened: %s)" % off_in["proxy"][:60])
    check(off_in["call"] == ["ssh"] + shared + ["-o", "BatchMode=yes", BOX, fm.remote_command(
        "FLOW_NO_UPDATE_NOTICE=1 flow home call GET '/api/health'")], "no list: `flow machine call` is what it was")
    home = json.loads(off_last["flow machine home"].stdout or "{}")
    check(home.get("ssh") == ["ssh"] + shared, "no list: `flow machine home` hands the app the same ssh as before")
    every = [a for rows in off.values() for r in rows for a in r["argv"]]
    check(not any("ProxyCommand" in a or "HostKeyAlias" in a for a in every) and len(every) > 100,
          "no list: no call anywhere carries either option (%d arguments looked at)" % len(every))

    fresh_home()
    write_list(listed(RELAY, PLAIN))
    beside, _, beside_in = recorded(SSH_FAILED)
    same = [name for name in off if plain(beside[name]) == plain(off[name])]
    check(sorted(same) == sorted(off), "a machine that is not linked, beside two that are: every call's arguments equal "
          "the ones with no list at all (%s)" % (", ".join(sorted(set(off) - set(same))) or "%d sites" % len(off)))
    check(beside_in == off_in, "and so are ssh_shared, ssh_cmd, rsync's -e and `flow machine call`")

    fresh_home()
    write_list(listed(BOX, RELAY))
    linked, linked_last, linked_in = recorded(PIPE_FAILED)
    for name in off:
        rows, want = plain(linked[name]), [without_pair(r)[1] for r in plain(off[name])]
        counted = [without_pair(r) for r in rows]
        check(len(rows) == len(want) and all(n == 1 for n, _ in counted) and [r for _, r in counted] == want,
              "%s, linked: each of its %d calls has the two options exactly once, and is otherwise the call with no list%s"
              % (name, len(want), "" if len(rows) == len(want) else " (%d calls, not %d)" % (len(rows), len(want))))
    check(linked_in["ssh_shared"] == shared + ADDED and linked_in["ssh_cmd"] == ["ssh"] + shared + ADDED,
          "linked: ssh_shared ends with the two options, after everything it gave before")
    check(linked_in["rsync_ssh"] == off_in["rsync_ssh"] + " -o ProxyCommand=" + PIPE + " -o HostKeyAlias=flow-" + IDS[BOX],
          "linked: rsync's -e ends with them too, unquoted (neither a pipe path nor an id has anything a shell would "
          "quote)")
    check(linked_in["call"] == ["ssh"] + shared + ADDED + ["-o", "BatchMode=yes", BOX] + off_in["call"][-1:],
          "linked: `flow machine call` puts them before its own options and the host")
    check(linked[inside][1]["argv"][:len(ADDED) + 1] == ADDED + [BOX], "linked: the manifest's default ssh is `ssh -o "
          "ProxyCommand=... -o HostKeyAlias=... <host> ...`")
    check(plain([linked[inside][2]])[0][-(len(ADDED) + 1):] == ADDED + [BOX], "linked: the connect proxy has them just "
          "before the host")
    home = json.loads(linked_last["flow machine home"].stdout or "{}")
    check(home.get("ssh") == ["ssh"] + shared + ADDED and home.get("forward") == ["-N", "-L", "{local}:127.0.0.1:8123", BOX],
          "linked: `flow machine home` hands the app an ssh with the options, for its forward")
    rsyncs = [r for rows in linked.values() for r in rows if r["tool"] == "rsync"]
    check(len(rsyncs) == 5 and all(r["argv"][r["argv"].index("-e") + 1] == linked_in["rsync_ssh"] for r in rsyncs),
          "linked: every rsync call (the private folder pushed twice and pulled, a stack's data, a card's pages) is "
          "given the one helper's -e")
    no_list()


# --------------------------------------------------------------------------------------- refused, and what is said

def refused_test():
    print("== a list that can't be read: a command that would connect stops, and runs no ssh or rsync")
    fresh_home()
    write_list(raw=b'{"v": 1, "hosts": ')
    stubs({"match": "home start --json", "out": '{"port": 8123, "token": "invented"}\n'},
          {"match": "flow pages --here", "out": PAGES})
    sentence = fl.sentence("list-unreadable", BOX)
    for name, args in (("flow machine home", ["machine", "home", BOX, "--json"]),
                       ("flow machine call", ["machine", "call", BOX, "GET", "/api/health"]),
                       ("flow machine add --json", ["machine", "add", BOX, "--json"]),
                       ("flow machine update --json", ["machine", "update", BOX, "--json"]),
                       ("flow sync push", ["sync", "push", BOX, "--yes"]),
                       ("flow sync pull", ["sync", "pull", BOX, "--yes", "--force"]),
                       ("flow pages", ["pages", BOX, "shop"])):
        r = flow(*args, env={"SSH_CONNECTION": "invented"})
        ran, said = taken(), r.stderr.strip().splitlines()[-1:]
        ok = r.returncode == 1 and said == ["flow: " + sentence] and "Traceback" not in r.stderr and ran == []
        check(ok, "%s: exit 1, the plain sentence, and no ssh or rsync was run%s" % (
            name, "" if ok else " (exit %d, %d run, %s)" % (r.returncode, len(ran), said)))
    r = flow("machines", "--json")
    ran, machines = taken(), {m["id"]: m for m in json.loads(r.stdout or "{}").get("machines") or []}
    check(r.returncode == 0 and machines[BOX]["error"] == "flow-link: list-unreadable: hosts.json is not JSON"
          and machines[BOX]["reachable"] is False and machines["local"]["reachable"] and ran == [],
          "flow machines --json: the machine is not reached and its error is the line the app words; this machine is "
          "still listed; no ssh ran")
    r = flow("machines")
    ran, row = taken(), [l for l in r.stdout.splitlines() if l.startswith(BOX)]
    ok = r.returncode == 0 and len(row) == 1 and row[0].split(None, 1)[1] == sentence and "flow-link" not in r.stdout \
        and ran == []
    check(ok, "flow machines, in a terminal: the plain sentence beside the machine%s" % (
        "" if ok else " (%s)" % (row or r.stderr[-200:])))
    f = engine()
    try:
        f.ensure_proxy(BOX)
        e = None
    except f.FlowError as err:
        e = err
    ran = taken()
    check(isinstance(e, f.LinkRefused) and str(e) == sentence and e.line == "flow-link: list-unreadable: hosts.json is "
          "not JSON" and e.code == "list-unreadable" and ran == [], "the connect proxy: refused as the engine's own "
          "error, with the line beside the sentence; no ssh ran")
    try:
        flowops.remote_manifest(BOX, "~/.config/flow")
        e = None
    except flowops.OpsError as err:
        e = err
    ran = taken()
    check(e is not None and str(e) == sentence and ran == [], "the manifest's default ssh: refused with the same "
          "sentence; no ssh ran")

    print("== one machine's entry that can't be used: only that machine is refused")
    write_list({"v": 1, "hosts": {BAD: bad("relative/pipe"), BOX: entry()}})
    stubs()
    r = flow("machine", "call", BAD, "GET", "/api/health")
    ran = taken()
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1:] == ["flow: " + fl.sentence("list-unreadable", BAD)]
          and ran == [], "the machine with the wrong entry: refused, by name, and no ssh ran")
    r = flow("machine", "call", BOX, "GET", "/api/health")
    calls = taken()
    check(r.returncode == 0 and len(calls) == 1 and without_pair(["ssh"] + calls[0]["argv"])[0] == 1,
          "the linked machine beside it: reached, with the options")
    r = flow("machine", "call", PLAIN, "GET", "/api/health")
    calls = taken()
    check(r.returncode == 0 and len(calls) == 1
          and not any("ProxyCommand" in a or "HostKeyAlias" in a for a in calls[0]["argv"]),
          "a machine not on the list: reached as ever, without it")
    no_list()


def said_test():
    print("== the relay can't be reached: what the app is handed, and what a terminal says")
    fresh_home()
    write_list(listed(BOX))
    stubs({"host": BOX, "code": 255, "err": PIPE_FAILED})
    sentence = fl.sentence("relay-unreachable", BOX)

    def events(r, name):
        rows = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        return [x for x in rows if x.get("event") == name]
    r = flow("machines", "--json")
    machines = {m["id"]: m for m in json.loads(r.stdout or "{}").get("machines") or []}
    check(machines[BOX]["error"] == PIPE_LINE and machines[BOX]["reachable"] is False,
          "flow machines --json: error is the pipe's line, for the app to word")
    r = flow("machines")
    row = [l for l in r.stdout.splitlines() if l.startswith(BOX)]
    check(len(row) == 1 and row[0].split(None, 1)[1] == sentence, "flow machines, in a terminal: %s" % sentence)
    r = flow("machine", "add", BOX, "--json")
    end = events(r, "machine_added")
    check(r.returncode == 1 and end and end[-1]["error"] == "could not reach build-box over SSH: " + PIPE_LINE,
          "flow machine add --json: its error ends with the pipe's line, not ssh's last (%s)"
          % (end[-1].get("error") if end else r.stderr[-200:]))
    r = flow("machine", "update", BOX, "--json")
    end = events(r, "machine_updated")
    check(r.returncode == 1 and end and end[-1]["error"] == "could not reach build-box: " + PIPE_LINE
          and end[-1].get("reason") == "unreachable", "flow machine update --json: the same, and it is unreachable, to "
          "try again soon")
    r = flow("machine", "home", BOX, "--json")
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow: could not start flow home on build-box: "
          + PIPE_LINE, "flow machine home: the same")
    r = flow("sync", "push", BOX, "--yes")
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow sync: " + sentence,
          "flow sync, in a terminal: the plain sentence (%s)" % r.stderr.strip()[-120:])
    r = flow("pages", BOX, "shop", env={"SSH_CONNECTION": "invented"})
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow: " + sentence,
          "flow pages, in a terminal: the plain sentence")
    f = engine()
    try:
        f.ensure_proxy(BOX)
        said = None
    except f.FlowError as e:
        said = str(e)
    check(said == sentence, "the connect proxy, in a terminal: the plain sentence (%s)" % said)
    taken()
    no_list()


# --------------------------------------------------------------------------------------- the line ssh hides

PIPES = TMP / "pipes"
RAN = TMP / "pipe-ran"


def pipe(name, body, mode=0o755):
    """A stand-in pipe that can be run: it notes its run (its name, and how many arguments it was given), then does
    what `body` says. Returns its path."""
    return str(write(PIPES / name, "#!/bin/sh\necho %s $# >> %s\n%s\n" % (name, shlex.quote(str(RAN)), body), mode))


def pipe_runs():
    """The runs the stand-in pipes noted since the last look."""
    try:
        rows = RAN.read_text().splitlines()
    except OSError:
        rows = []
    if RAN.exists():
        RAN.unlink()
    return rows


def hidden_test():
    print("== ssh hides the pipe's line on a shared connection that persists: flow asks the pipe itself")
    if not fl.PIPE.fullmatch(str(PIPES / "unreachable")):
        print("SKIP asking the pipe: this temporary folder's path is not one a pipe may have (%s)" % TMP)
        return
    fresh_home()
    line = "flow-link: relay-unreachable: the relay is not answering"
    sentence = fl.sentence("relay-unreachable", BOX)
    failing = pipe("unreachable", "echo '%s' >&2\nexit 1" % line)
    write_list({"v": 1, "hosts": {BOX: entry(failing)}})
    ssh = ["ssh"] + fl.options(BOX)
    stubs({"host": BOX, "code": 255, "err": HIDDEN})
    taken()
    pipe_runs()
    check(fm.ssh_said(HIDDEN) == HIDDEN_LINE and fm.last_line(HIDDEN) == HIDDEN_LINE and pipe_runs() == [],
          "what ssh printed has only its own line, and with no machine named nothing is asked")
    got = fm.probe_remote(BOX, ssh)
    check(got["reachable"] is False and got["error"] == line, "the first check fails and ssh shows only its own line: "
          "error is the pipe's line all the same (%r)" % got["error"])
    check(len(taken(BOX)) == 1 and pipe_runs() == ["unreachable 0"], "ssh ran once, and the pipe once more, by itself, "
          "with no argument")
    stubs({"host": BOX, "match": "^true$"}, {"host": BOX, "code": 255, "err": HIDDEN})
    got = fm.probe_remote(BOX, ssh)
    check(got["reachable"] is False and got["error"] == line and pipe_runs() == ["unreachable 0"],
          "the connection drops before the second call: the same, asked once (%r)" % got["error"])
    stubs({"host": BOX, "code": 255, "err": PIPE_FAILED})
    got = fm.probe_remote(BOX, ssh)
    check(got["error"] == PIPE_LINE and pipe_runs() == [], "an ssh that does show the pipe's line: that line is taken, "
          "and the pipe is not asked")
    stubs()
    got = fm.probe_remote(BOX, ssh)
    check(got["reachable"] is True and pipe_runs() == [], "a machine that answers: the pipe is not asked")
    taken()

    print("== every command that words a failed call says why, and asks once")

    def events(r, name):
        rows = [json.loads(l) for l in r.stdout.splitlines() if l.startswith("{")]
        return [x for x in rows if x.get("event") == name]

    def once(what):
        ran = pipe_runs()
        check(ran == ["unreachable 0"], "%s: the pipe was asked once (%s)" % (what, len(ran)))
    stubs({"host": BOX, "code": 255, "err": HIDDEN})
    r = flow("machines", "--json")
    machines = {m["id"]: m for m in json.loads(r.stdout or "{}").get("machines") or []}
    check(machines[BOX]["error"] == line and machines[BOX]["reachable"] is False,
          "flow machines --json: error is the pipe's line, for the app to word")
    once("flow machines --json")
    r = flow("machines")
    row = [l for l in r.stdout.splitlines() if l.startswith(BOX)]
    check(len(row) == 1 and row[0].split(None, 1)[1] == sentence, "flow machines, in a terminal: %s" % sentence)
    once("flow machines")
    r = flow("machine", "add", BOX, "--json")
    end = events(r, "machine_added")
    check(r.returncode == 1 and end and end[-1]["error"] == "could not reach build-box over SSH: " + line,
          "flow machine add --json: its error ends with the pipe's line (%s)"
          % (end[-1].get("error") if end else r.stderr[-200:]))
    once("flow machine add --json")
    r = flow("machine", "add", BOX)
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow machine add: could not reach build-box over "
          "SSH: " + sentence, "flow machine add, in a terminal: the plain sentence after ssh's own words (%s)"
          % r.stderr.strip()[-160:])
    once("flow machine add")
    r = flow("machine", "update", BOX, "--json")
    end = events(r, "machine_updated")
    check(r.returncode == 1 and end and end[-1]["error"] == "could not reach build-box: " + line
          and end[-1].get("reason") == "unreachable", "flow machine update --json: the same, and it is unreachable")
    once("flow machine update --json")
    r = flow("machine", "home", BOX, "--json")
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow: could not start flow home on build-box: "
          + line, "flow machine home: the same")
    once("flow machine home")
    r = flow("machine", "call", BOX, "GET", "/api/health")
    said = r.stderr.strip().splitlines()
    check(r.returncode == 255 and said == [HIDDEN_LINE, line], "flow machine call: ssh's own line as it came, then the "
          "pipe's (%s)" % said)
    once("flow machine call")
    r = flow("sync", "push", BOX, "--yes")
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow sync: " + sentence,
          "flow sync, in a terminal: the plain sentence (%s)" % r.stderr.strip()[-120:])
    once("flow sync push")
    write(CONFIG / ".sync" / "hosts.json", json.dumps([BOX]))
    r = flow("machine", "prepare", BOX, "--json")
    end = [x for x in events(r, "following") if x.get("step") == "done"]
    check(end and end[-1].get("ok") is False and end[-1].get("notes") == ["settings not sent: flow sync: " + sentence],
          "flow machine prepare --json: its note is what `flow sync` said (%s)"
          % (end[-1].get("notes") if end else r.stderr[-200:]))
    once("flow machine prepare (it runs `flow sync`, which asks; prepare does not ask again)")
    (CONFIG / ".sync" / "hosts.json").unlink()
    r = flow("pages", BOX, "shop", env={"SSH_CONNECTION": "invented"})
    check(r.returncode == 1 and r.stderr.strip().splitlines()[-1] == "flow: " + sentence,
          "flow pages, in a terminal: the plain sentence")
    once("flow pages")
    r = flow("record", "--recent", "--json", env={"FLOW_RECORD_WAIT": "20"})
    try:
        missed = json.loads(r.stdout).get("unreachable")
    except ValueError:
        missed = (r.stdout + r.stderr)[-200:]
    check(r.returncode == 0 and missed == [{"machine": BOX, "error": line}], "flow record --recent --json: the "
          "machine it could not ask says the pipe's line (%s)" % missed)
    once("flow record")
    f = engine()
    try:
        flowops.remote_manifest(BOX, "~/.config/flow")
        said = None
    except flowops.OpsError as e:
        said = str(e)
    check(said == sentence, "the manifest's default ssh (the person's own ssh settings may share connections too): the "
          "plain sentence (%s)" % said)
    once("the manifest's default ssh")
    stubs({"host": BOX, "opt": "-D", "code": 255, "err": HIDDEN})
    try:
        f.ensure_proxy(BOX)
        said = None
    except f.FlowError as e:
        said = str(e)
    check(said == "the SSH proxy to build-box stopped: " + HIDDEN_LINE and pipe_runs() == [], "the connect proxy is a "
          "connection of its own (ControlPath=none), where ssh shows the pipe's line: the pipe is not asked (%s)" % said)

    print("== a call that reached the machine, and a machine that is not on remote access: nothing is asked")
    stubs({"host": BOX, "code": 1, "err": "sh: python3: not found\n"})
    r = flow("machine", "update", BOX, "--json")
    end = events(r, "machine_updated")
    check(end and end[-1]["error"] == "could not reach build-box: sh: python3: not found" and "reason" not in end[-1]
          and pipe_runs() == [], "a command that failed on the machine (exit 1, not ssh's 255): its own words, and the "
          "pipe is not asked")
    stubs({"host": BOX, "match": "home start --json", "out": "not json\n"})
    r = flow("machine", "home", BOX, "--json")
    check(r.returncode == 1 and pipe_runs() == [], "a call that ended well with an answer flow can't read: not asked")
    stubs({"host": PLAIN, "code": 255, "err": HIDDEN})
    r = flow("machine", "update", PLAIN, "--json")
    end = events(r, "machine_updated")
    check(end and end[-1]["error"] == "could not reach plain-box: " + HIDDEN_LINE and pipe_runs() == [],
          "flow machine update for a machine beside it that is not on the list: ssh's last line, as before")
    r = flow("machine", "call", PLAIN, "GET", "/api/health")
    check(r.returncode == 255 and r.stderr.strip().splitlines() == [HIDDEN_LINE] and pipe_runs() == [],
          "flow machine call for it: ssh's own line and nothing after it")
    taken()

    # Every process flowlink starts from here on is written down; the stand-in ssh is started by flowmachines.
    real, started = fl.subprocess, []

    class Watched:
        PIPE, DEVNULL, TimeoutExpired = real.PIPE, real.DEVNULL, real.TimeoutExpired

        @staticmethod
        def Popen(*args, **more):
            started.append((args, more))
            return real.Popen(*args, **more)
    fl.subprocess = Watched
    before = fl.WHY_TIMEOUT
    stubs({"host": PLAIN, "code": 255, "err": HIDDEN}, {"host": BOX, "code": 255, "err": HIDDEN})
    try:
        got = fm.probe_remote(PLAIN, ["ssh"] + fl.options(PLAIN))
        check(got["error"] == HIDDEN_LINE and fl.why(PLAIN) is None and fm.ssh_said(HIDDEN, PLAIN) == HIDDEN_LINE
              and fm.ssh_said(HIDDEN, "") == HIDDEN_LINE and fl.why(None) is None and started == [] and pipe_runs() == [],
              "a machine that is not on the list, in the registry: ssh's last line, and no process is started for it")
        no_list()
        check(fm.probe_remote(BOX, ["ssh"])["error"] == HIDDEN_LINE and fl.why(BOX) is None and started == []
              and not (HOME / ".local").exists(), "no list at all: the same for every machine, and nothing is made")
        write_list({"v": 1, "hosts": {BOX: entry(failing)}})
        check(fl.why(BOX) == line and [a for a, _ in started] == [([failing],)] and "shell" not in started[0][1]
              and started[0][1].get("stdin") is real.DEVNULL and started[0][1].get("stdout") is real.DEVNULL
              and pipe_runs() == ["unreachable 0"],
              "a machine on the list: exactly its pipe is started, as one argument and not through a shell, with its "
              "input at its end, and what the machine sends through it is not read")
        del started[:]

        print("== what the pipe answers: connected, silent, gone, or never")
        fl.WHY_TIMEOUT = 20
        connects = pipe("connects", "printf 'SSH-2.0-x\\r\\n'\ncat > /dev/null\nexit 0")
        write_list({"v": 1, "hosts": {BOX: entry(connects)}})
        stubs({"host": BOX, "code": 255, "err": "tester@build-box: Permission denied (publickey).\r\n"})
        began = time.time()
        got = fm.probe_remote(BOX, ["ssh"] + fl.options(BOX))
        took = time.time() - began
        check(got["error"] == "tester@build-box: Permission denied (publickey)." and pipe_runs() == ["connects 0"]
              and fl.why(BOX) is None, "a pipe that connects (a banner, then exit 0): remote access has nothing to "
              "say, and ssh's own line stands (%r)" % got["error"])
        check(took < 10, "and it saw the end of its input at once: it was not waited on (%.1f s)" % took)
        pipe_runs()
        stubs({"host": BOX, "code": 255, "err": HIDDEN})
        for name, body, mode, what in (
                ("silent", "exit 1", 0o755, "a pipe that fails without a line"),
                ("other", "echo 'sh: something else' >&2\nexit 1", 0o755, "a pipe that fails with other words"),
                ("fine", "echo '%s' >&2\nexit 0" % line, 0o755, "a pipe that ends well, whatever it printed"),
                ("locked", "echo '%s' >&2\nexit 1" % line, 0o644, "a pipe that may not be run")):
            write_list({"v": 1, "hosts": {BOX: entry(pipe(name, body, mode))}})
            got = fm.probe_remote(BOX, ["ssh"] + fl.options(BOX))
            check(fl.why(BOX) is None and got["error"] == HIDDEN_LINE, "%s: ssh's own line stands" % what)
        write_list({"v": 1, "hosts": {BOX: entry(str(PIPES / "gone"))}})
        check(fl.why(BOX) is None and fm.ssh_said(HIDDEN, BOX) == HIDDEN_LINE, "a pipe that is not there: the same")
        pipe_runs()
        # It starts something of its own and waits for it: giving up on the pipe must end both.
        child = PIPES / "hangs.pid"
        hangs = pipe("hangs", "sleep 60 &\necho $! > %s\nwait" % shlex.quote(str(child)))
        write_list({"v": 1, "hosts": {BOX: entry(hangs)}})
        fl.WHY_TIMEOUT = 1
        began = time.time()
        got = fm.probe_remote(BOX, ["ssh"] + fl.options(BOX))
        took = time.time() - began
        check(got["error"] == HIDDEN_LINE and pipe_runs() == ["hangs 0"] and 0.9 < took < 15, "a pipe that never ends "
              "is given up on after the time it is given (1 s here): ssh's own line stands (%.1f s)" % took)
        try:
            os.kill(int(child.read_text()), 0)
            left = True
        except (OSError, ValueError):
            left = False
        check(not left, "and what it had started is ended with it")
        fl.WHY_TIMEOUT = before
        began = time.time()
        check(fl.why(BOX, 0.5) is None and fm.ssh_said(HIDDEN, BOX, 0.5) == HIDDEN_LINE and time.time() - began < 15,
              "a caller with less time gives it less")
        check(before == 25, "by itself it is given 25 s: flow-link answers a pipe within 20 (%s)" % before)
        pipe_runs()
        del started[:]

        print("== a list that can't be read: its own line, and no pipe is run")
        write_list(raw=b'{"v": 1, "hosts": {"build-box": do-not-show-this')
        unreadable = "flow-link: list-unreadable: hosts.json is not JSON"
        check(fl.why(BOX) == unreadable and fl.why(PLAIN) == unreadable and fm.ssh_said(HIDDEN, BOX) == unreadable
              and fm.probe_remote(BOX, ["ssh"])["error"] == unreadable, "hosts.json that is not JSON: the line the app "
              "words, for any machine")
        write_list({"v": 1, "hosts": {BAD: bad("relative/pipe"), BOX: entry(failing)}})
        check(fl.why(BAD) == "flow-link: list-unreadable: hosts.json's entry for this machine has no pipe path that is "
              "safe to use" and fl.why(BOX) == line, "one machine's entry that can't be used: that machine's own line, "
              "and the one beside it is asked as ever")
        check([a for a, _ in started] == [([failing],)] and pipe_runs() == ["unreachable 0"],
              "nothing was run for a list or an entry that can't be read")
    finally:
        fl.subprocess, fl.WHY_TIMEOUT = real, before
    taken()
    no_list()


# --------------------------------------------------------------------------------------- the real rsync

def rsync_test():
    print("== the real rsync splits its -e the way flow quotes it")
    real = "/usr/bin/rsync"
    if not os.path.exists(real):
        print("SKIP the real rsync: %s is not installed" % real)
        return
    f = engine()
    # A home folder whose path has a space, a single quote and a double quote: every option naming a file in it does.
    odd = TMP / "home of tester's \"own\""
    for name in ("id_ed25519", fm.FLOW_KEY):
        write(odd / ".ssh" / name, "not a key\n")
    write(odd / ".local/state/flow/link/hosts.json", json.dumps(listed(BOX)))
    src, dst, bin_dir = TMP / "rsync-src", TMP / "rsync-dst", TMP / "rsync-bin"
    write(src / "notes.md", "rule 1\n")
    write(bin_dir / "ssh", SSH_HERE, 0o755)
    os.environ["HOME"] = str(odd)
    try:
        want, given = f.ssh_cmd(BOX), f.rsync_ssh(BOX)
    finally:
        os.environ["HOME"] = str(HOME)
    control = "ControlPath=%s/.ssh/flow-cm-%%C" % odd
    check(control in want and " " in control and "'" in control and '"' in control and want[-len(ADDED):] == ADDED
          and want.count("-i") == 2, "ssh's arguments for that home folder have a space, a single quote and a double "
          "quote in one of them")
    try:
        back = shlex.split(given)
    except ValueError as e:
        back = "not something a shell can split: %s" % e
    check(back == want and given != " ".join(want), "what -e is given reads back as those arguments, and is not their "
          "plain join (%s)" % (back if back != want else "%d arguments" % len(want)))
    taken()
    r = subprocess.run([real, "-a", "-e", given, str(src) + "/", "%s:%s/" % (BOX, dst)], capture_output=True, text=True,
                       timeout=120, env=dict(os.environ, PATH="%s:/usr/bin:/bin" % bin_dir))
    calls = taken()
    got = calls[0]["argv"] if calls else []
    check(len(calls) == 1 and got[:len(want) - 1] == want[1:] and got[len(want) - 1] == BOX,
          "the real rsync ran the stand-in ssh with each of them as one argument, then the host (%s)"
          % ("%d arguments" % (len(want) - 1) if calls else (r.stderr or r.stdout)[-300:]))
    check(control in got and got[got.index(control) - 1] == "-o", "the one with the space and both quotes arrived whole")
    check(r.returncode == 0 and (dst / "notes.md").read_text() == "rule 1\n" if (dst / "notes.md").exists() else False,
          "and the file was copied through it (%s)" % (r.stderr.strip()[-200:] or "exit %d" % r.returncode))
    plain_home = f.rsync_ssh(PLAIN)
    if re.fullmatch(r"[A-Za-z0-9_@%+=:,./-]+", str(HOME)):
        check(plain_home == " ".join(f.ssh_cmd(PLAIN)), "for an ordinary machine and home folder, -e is the plain join it "
              "always was")
    else:
        print("SKIP -e as a plain join: this temporary folder's path has a character a shell quotes (%s)" % HOME)


# --------------------------------------------------------------------------------------- the guard

TOOLS = ("ssh", "rsync", "scp", "sftp")
# The calls that put remote access's option into a command. For ssh: the shared options (bin/flow ssh_shared, which
# ends with link_options), link_options itself, or the library's own flowlink.options. For rsync: the one -e helper.
BUILDERS = {"ssh": {"ssh_shared", "link_options", "flowlink.options"}, "rsync": {"rsync_ssh"},
            "scp": {"link_options", "flowlink.options"}, "sftp": {"link_options", "flowlink.options"}}
RUNNERS = {"run", "Popen", "call", "check_call", "check_output", "system", "popen"}
# What the guard finds and is right as it is: (file, function, what was found) -> why. Only the definitions themselves
# and literals that run nothing belong here; a new ssh or rsync call is built from the builders above instead.
ALLOWED = {
    ("flow", "rsync_ssh", "join"): "the definition: the one place ssh's arguments become rsync's -e string; every "
                                   "rsync call takes it from here",
    ("flow", "cmd_sync", ("ssh", "rsync")): "the names of the tools `flow sync` looks for on PATH before it starts; "
                                            "nothing is run from this pair",
    ("flowops.py", "check_tools", ("rsync", "`flow sync`")): "doctor's list of optional tools and what each is for; nothing "
                                                        "is run from this pair",
}


def called(node):
    """The names of the functions called anywhere inside `node`: `f(...)` as "f", `m.f(...)` as "m.f" and "f"."""
    out = set()
    for n in ast.walk(node):
        if isinstance(n, ast.Call):
            if isinstance(n.func, ast.Name):
                out.add(n.func.id)
            elif isinstance(n.func, ast.Attribute):
                out.add(n.func.attr)
                if isinstance(n.func.value, ast.Name):
                    out.add("%s.%s" % (n.func.value.id, n.func.attr))
    return out


def first_word(node):
    """The first word of a command written as one string (plain, or with % or an f-string after it), or None."""
    while isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mod, ast.Add)):
        node = node.left
    if isinstance(node, ast.JoinedStr) and node.values:
        node = node.values[0]
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return (node.value.split() or [""])[0]
    return None


def guard_findings(name, source, allowed=None):
    """[(file, function, what, line, words)] for each ssh, rsync, scp or sftp command in a file that is not built
    from the builders: a list or tuple whose first item is the tool's name, with no builder call in the same
    expression; ssh's arguments joined into a string anywhere but the -e helper; a command line written as one string.
    It reads what is written out: a command whose first word comes from a variable is not seen (sites_test runs the
    commands themselves). `allowed`, when given, collects the ALLOWED entries that were met."""
    tree = ast.parse(source, filename=name)
    parent = {}
    for p in ast.walk(tree):
        for c in ast.iter_child_nodes(p):
            parent[c] = p

    def function(node):
        while node in parent:
            node = parent[node]
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                return node.name
        return "<module>"

    out = []

    def found(node, what, words):
        key = (name, function(node), what)
        if key in ALLOWED:
            if allowed is not None:
                allowed.add(key)
            return
        out.append((name, function(node), what, node.lineno, words))

    for n in ast.walk(tree):
        if isinstance(n, (ast.List, ast.Tuple)) and n.elts and isinstance(n.elts[0], ast.Constant) \
                and n.elts[0].value in TOOLS:
            tool, whole = n.elts[0].value, n
            while isinstance(parent.get(whole), ast.BinOp) and isinstance(parent[whole].op, ast.Add):
                whole = parent[whole]
            if not called(whole) & BUILDERS[tool]:
                items = tuple(e.value for e in n.elts) if all(
                    isinstance(e, ast.Constant) and isinstance(e.value, str) for e in n.elts) else "command"
                found(n, items, "a %s command that is not built from %s" % (tool, " or ".join(sorted(BUILDERS[tool]))))
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "join" \
                and any(called(a) & {"ssh_cmd", "ssh_shared"} for a in n.args):
            found(n, "join", "ssh's arguments joined into one string: rsync's -e takes rsync_ssh(host)")
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in RUNNERS and n.args \
                and first_word(n.args[0]) in TOOLS:
            found(n, "string", "a %s command line written as one string" % first_word(n.args[0]))
    return out


BAD_SAMPLES = (
    ("a bare ssh", 'import subprocess\ndef f(host):\n    subprocess.run(["ssh", host, "true"])\n', 1),
    ("a proxy of its own", 'import subprocess\ndef f(host):\n    return subprocess.Popen(["ssh", "-N", "-D", "1080", host])\n', 1),
    ("ssh with options of its own", 'def f(host):\n    return ["ssh", "-o", "BatchMode=yes"] + [host, "true"]\n', 1),
    ("an ssh built up in steps", 'def f(host):\n    cmd = ["ssh"]\n    cmd += ssh_shared(host)\n    return cmd\n', 1),
    ("a default that bypasses the builder", 'def manifest(host, ssh=("ssh",)):\n    return list(ssh) + [host]\n', 1),
    ("rsync with a -e joined by hand", 'import subprocess\ndef f(host, a, b):\n'
     '    subprocess.run(["rsync", "-e", " ".join(ssh_cmd(host)), "-az", a, b])\n', 2),
    ("rsync with no -e at all", 'import subprocess\ndef f(host, a):\n    subprocess.run(["rsync", "-az", a, host + ":x"])\n', 1),
    ("scp", 'import subprocess\ndef f(host, a):\n    subprocess.run(["scp", a, host + ":x"])\n', 1),
    ("sftp", 'import subprocess\ndef f(host):\n    subprocess.run(["sftp", host])\n', 1),
    ("a command line as one string", 'import os, subprocess\ndef f(host):\n    os.system("ssh %s true" % host)\n'
     '    subprocess.run("rsync -az a " + host + ":b", shell=True)\n    subprocess.run(f"scp a {host}:b", shell=True)\n', 3),
)
GOOD_SAMPLE = '''import shutil, subprocess
import flowlink
def f(host, files):
    subprocess.run(["ssh"] + ssh_shared(host) + [host, "true"])
    subprocess.run(ssh_cmd(host) + [host, "true"])
    subprocess.Popen(["ssh", "-N", "-D", "1080"] + link_options(host) + [host])
    subprocess.run(["rsync", "-e", rsync_ssh(host), "-az"] + files + [host + ":x"])
    subprocess.run(["ssh-keygen", "-R", host])
    subprocess.run(["scp"] + link_options(host) + files + [host + ":x"])
    for tool in ["git", "ssh", "rsync"]:
        shutil.which(tool)
    print("ssh -N -L 8091:127.0.0.1:8090 %s" % host)
    return ["ssh"] + flowlink.options(host)
'''


def guard_test():
    print("== the guard sees a command that goes around the builder")
    for what, source, count in BAD_SAMPLES:
        got = guard_findings("example.py", source)
        check(len(got) == count, "%s is reported (%s)" % (what, "; ".join(g[4] for g in got) or "nothing found"))
    check(guard_findings("example.py", GOOD_SAMPLE) == [], "commands built from the builders, other tools, and a "
          "command only printed are not (%s)" % guard_findings("example.py", GOOD_SAMPLE))
    print("== bin/flow and lib/*.py run ssh and rsync only through the builder")
    files = [ROOT / "bin" / "flow"] + sorted((ROOT / "lib").glob("*.py"))
    found, met = [], set()
    for path in files:
        found += guard_findings(path.name, path.read_text(), met)
    for name, function, _, lineno, words in found:
        print("  %s:%d %s(): %s" % (name, lineno, function, words))
    check(not found, "no ssh, rsync, scp or sftp command is built anywhere else, in %d files%s" % (len(files), (
        "\n  Build it from ssh_cmd(host) / ssh_shared(host) (rsync: -e rsync_ssh(host)), so a machine on remote access "
        "is reached through the relay and never dialled. See lib/flowlink.py.") if found else ""))
    stale = sorted(str(k) for k in set(ALLOWED) - met)
    check(not stale, "every allowed exception is still there to allow (%s)" % (", ".join(stale) or len(ALLOWED)))
    # The builders themselves: the shared options end with the link's, and the -e helper quotes what ssh_cmd gives.
    tree = ast.parse((ROOT / "bin" / "flow").read_text())
    defs = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    check("link_options" in called(defs["ssh_shared"]) and "ssh_shared" in called(defs["ssh_cmd"])
          and {"ssh_cmd", "quote"} <= called(defs["rsync_ssh"]) and "options" in called(defs["link_options"]),
          "ssh_cmd is ssh_shared's options, which end with the link's own; rsync_ssh quotes ssh_cmd's")
    uses = sum(1 for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
               and n.func.id == "rsync_ssh")
    check(uses == 4, "the four rsync calls take their -e from rsync_ssh (%d)" % uses)


SUITES = [list_test, words_test, probe_test, sites_test, refused_test, said_test, hidden_test, rsync_test, guard_test]
try:
    for suite in SUITES:
        if len(sys.argv) < 2 or suite.__name__ in sys.argv[1:]:
            suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
sys.exit(1 if failures else 0)
