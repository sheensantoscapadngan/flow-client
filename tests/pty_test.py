#!/usr/bin/python3
"""Tests lib/flowpty.py (the desktop app's terminals: a shell in a pseudo-terminal, relayed in frames):
python3 tests/pty_test.py

Each check runs the helper as the app does, a child process with pipes, and talks to it in frames: the shell starts in
the folder given, echoes what is typed, takes a resize (stty size), says how it ended, answers whether a program is
running in front, and never outlives the helper (the end of its input, SIGTERM, or Close). HOME is a throwaway folder
and the shell is /bin/sh, so nobody's startup files run.
"""
import json
import re
import os
import signal
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

TMP = Path(os.path.realpath(tempfile.mkdtemp(prefix="flow-pty-tests-")))
HOME = TMP / "home"
HOME.mkdir()
WORK = TMP / "acme-shop"
WORK.mkdir()
ROOT = Path(__file__).resolve().parent.parent
HELPER = ROOT / "lib" / "flowpty.py"
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "lib"))
import flowpty  # noqa: E402

ENV = {"HOME": str(HOME), "SHELL": "/bin/sh", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C", "PS1": "$ ", "ENV": ""}
failures = []


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # A zombie still answers kill 0 until its parent reaps it; ps says Z.
    out = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], stdout=subprocess.PIPE, text=True).stdout.strip()
    return bool(out) and not out.startswith("Z")


class Helper:
    def __init__(self, cwd=WORK, cols=80, rows=24, argv=None):
        args = [sys.executable, str(HELPER), "--cwd", str(cwd), "--cols", str(cols), "--rows", str(rows)]
        if argv:
            args += ["--"] + argv
        self.p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=ENV)
        os.set_blocking(self.p.stdout.fileno(), False)
        self.buf = bytearray()
        self.output = bytearray()
        self.got = []

    def send(self, kind, payload=b""):
        self.p.stdin.write(flowpty.frame(kind, payload))
        self.p.stdin.flush()

    def type(self, text):
        self.send("i", text.encode())

    def pump(self, until, timeout=10):
        """Reads frames until `until()` holds; False when it never did."""
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if until():
                return True
            try:
                data = os.read(self.p.stdout.fileno(), 65536)
            except BlockingIOError:
                time.sleep(0.02)
                continue
            if not data:
                return until()
            self.buf += data
            for kind, payload in flowpty.frames(self.buf):
                self.got.append((kind, payload))
                if kind == "o":
                    self.output += payload
        return until()

    def frame_of(self, kind):
        return next((json.loads(p) for k, p in self.got if k == kind), None)

    def saw(self, text):
        return self.pump(lambda: text.encode() in self.output)

    def close(self):
        try:
            self.p.stdin.close()
        except OSError:
            pass
        try:
            self.p.wait(10)
        except subprocess.TimeoutExpired:
            self.p.kill()
            self.p.wait()


def frames_test():
    buf = bytearray(flowpty.frame("o", b"\x00\xffbinary") + flowpty.frame("r", struct.pack(">HH", 120, 40)))
    cut = bytearray(buf[:-2])
    got = flowpty.frames(cut)
    check(got == [("o", b"\x00\xffbinary")] and len(cut) == flowpty.FRAME.size + 2,
          "frames: a whole frame is taken and one cut short waits for the rest")
    whole = flowpty.frames(buf)
    check(whole[1] == ("r", struct.pack(">HH", 120, 40)) and not buf, "frames: binary output and a resize stay apart")
    try:
        flowpty.frames(bytearray(struct.pack(">cI", b"i", flowpty.MAX_FRAME + 1)))
        check(False, "frames: a frame too big to be the app's is refused")
    except ValueError:
        check(True, "frames: a frame too big to be the app's is refused")
    check(flowpty.parse(["--cwd", "/tmp", "--cols", "5000", "--", "ssh", "-tt", "build-box"]) == ("/tmp", 1000, 24, ["ssh", "-tt", "build-box"]),
          "arguments: a command after --, sizes kept within reason")


def shell_test():
    h = Helper()
    try:
        check(h.pump(lambda: h.frame_of("s") is not None), "the helper says it started, with the shell's pid")
        h.type("pwd\n")
        check(h.saw(str(WORK)), "the shell starts in the folder it was given")
        h.type("echo hello-$((40+2))\n")
        check(h.saw("hello-42"), "what is typed reaches the shell and its output comes back")
        h.type("stty size\n")
        check(h.saw("24 80"), "the terminal starts at the size asked for")
        h.send("r", struct.pack(">HH", 132, 43))
        h.type("stty size\n")
        check(h.saw("43 132"), "a resize reaches the terminal (stty size)")
        h.type("printf 'A\\001\\377Z\\n'\n")
        check(h.pump(lambda: b"A\x01\xffZ" in h.output), "binary output passes through untouched")
        h.type("echo $TERM\n")
        check(h.saw("xterm-256color"), "TERM says the terminal takes colours")
        h.send("q")
        check(h.pump(lambda: h.frame_of("b") is not None) and h.frame_of("b")["busy"] is False,
              "at the prompt, no program but the shell is running")
        h.type("exit 3\n")
        check(h.pump(lambda: h.frame_of("x") is not None), "the shell ending is reported")
        check((h.frame_of("x") or {}).get("code") == 3, "with its exit code")
        h.p.wait(10)
        check(h.p.returncode == 0, "and the helper exits after it")
    finally:
        h.close()


def busy_and_eof_test():
    h = Helper()
    try:
        h.type("sh -c 'echo SLEE\"\"PER=$$.; exec sleep 1000'\n")
        found = lambda: re.search(rb"SLEEPER=(\d+)\.", bytes(h.output))  # noqa: E731
        check(h.pump(lambda: found() is not None), "a program runs in front of the shell")
        pid = int(found().group(1))
        shell = h.frame_of("s")["pid"]
        time.sleep(0.2)
        h.send("q")
        check(h.pump(lambda: h.frame_of("b") is not None), "the helper answers what is running")
        b = h.frame_of("b") or {}
        check(b.get("busy") is True and b.get("name") == "sleep", "it names the program in front: %r" % b)
        h.p.stdin.close()
        h.p.wait(10)
        time.sleep(0.2)
        check(not alive(pid), "the end of the helper's input ends the program in front")
        check(not alive(shell), "and the shell")
    finally:
        h.close()


def sigterm_test():
    h = Helper()
    try:
        h.pump(lambda: h.frame_of("s") is not None)
        shell = h.frame_of("s")["pid"]
        h.type("echo ready\n")
        h.saw("ready")
        h.p.send_signal(signal.SIGTERM)
        h.p.wait(10)
        time.sleep(0.2)
        check(not alive(shell), "SIGTERM to the helper (the app quitting) ends the shell")
    finally:
        h.close()


def close_test():
    h = Helper()
    try:
        h.pump(lambda: h.frame_of("s") is not None)
        shell = h.frame_of("s")["pid"]
        h.type("vi_like() { sleep 1000; }; vi_like\n")
        time.sleep(0.3)
        h.send("k")
        check(h.pump(lambda: h.frame_of("x") is not None), "Close ends the terminal and says so")
        h.p.wait(10)
        check(not alive(shell), "nothing it started is left")
    finally:
        h.close()


def command_test():
    h = Helper(argv=["/bin/sh", "-c", "echo from-$0; exit 7"])
    try:
        check(h.saw("from-/bin/sh"), "a command given after -- runs instead of the login shell")
        check(h.pump(lambda: h.frame_of("x") is not None) and h.frame_of("x")["code"] == 7, "and its exit code comes back")
    finally:
        h.close()
    h = Helper(cwd=TMP / "not-here")
    try:
        check(h.pump(lambda: h.frame_of("e") is not None) and "isn't there" in h.frame_of("e")["error"],
              "a folder that is not there is said plainly, and nothing starts")
    finally:
        h.close()


for suite in (frames_test, shell_test, busy_and_eof_test, sigterm_test, close_test, command_test):
    print("== " + suite.__name__)
    suite()

if failures:
    print("\n%d FAILED" % len(failures))
    sys.exit(1)
print("\nALL PASSED")
