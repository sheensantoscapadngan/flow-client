"""A terminal for the desktop app (app/docs/design.md, "Terminals"): one shell in a pseudo-terminal, relayed over pipes.

    python3 flowpty.py --cwd DIR [--cols N] [--rows N] [-- COMMAND [ARG ...]]

Starts the person's login shell ($SHELL, as `-zsh`), or COMMAND when one is given (the app's `ssh -tt <host> ...` for
a card on another machine), in a new pseudo-terminal whose working folder is DIR, and relays its bytes. The app's main
process runs it with child_process: Python's standard library only, so no native Node module has to be built for each
architecture. It runs on macOS and Linux.

Both directions are frames, so the terminal's bytes, a resize and the end never mix: one type byte, a 4-byte big-endian
length, then the payload.

  app -> helper (stdin)                         helper -> app (stdout)
  i  bytes the person typed or pasted           s  started: {"pid": N}
  r  resize: cols, rows (2 x uint16)            o  the terminal's output bytes
  q  is a program other than the shell          b  the answer to q: {"busy": bool, "name": "vim" | null}
     running in front?                          x  the shell ended: {"code": N, "signal": N | null}
  k  close: end the shell and what it runs      e  it could not start: {"error": "..."}

Closing (k), the end of stdin (the app quit or died) and SIGTERM, SIGHUP or SIGINT to this helper all end the shell
and the programs in front of it (SIGHUP, then SIGKILL after a moment): no shell outlives the app. When the shell ends
by itself, what it printed last is sent, then x, then the helper exits.
"""
import errno
import fcntl
import json
import os
import pwd
import select
import signal
import struct
import subprocess
import sys
import termios
import time

FRAME = struct.Struct(">cI")
MAX_FRAME = 16 * 1024 * 1024
READ = 65536


def frame(kind, payload=b""):
    """One frame: its type byte, its length, its payload."""
    if isinstance(payload, str):
        payload = payload.encode("utf-8")
    return FRAME.pack(kind.encode("ascii"), len(payload)) + payload


def frames(buf):
    """The whole frames at the start of `buf` (a bytearray), taken out of it: [(type, payload)]. A frame cut short stays
    in `buf` for the next read. Raises ValueError for a frame no app sends (too big to be one)."""
    out = []
    while len(buf) >= FRAME.size:
        kind, size = FRAME.unpack_from(buf)
        if size > MAX_FRAME:
            raise ValueError("frame of %d bytes" % size)
        if len(buf) < FRAME.size + size:
            break
        out.append((kind.decode("ascii", "replace"), bytes(buf[FRAME.size:FRAME.size + size])))
        del buf[:FRAME.size + size]
    return out


def winsize(fd, cols, rows):
    """Sets the terminal's size; the program in front gets SIGWINCH from the kernel (ssh passes it on to the machine)."""
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(1, rows), max(1, cols), 0, 0))


def login_shell():
    """The person's shell: $SHELL, else their account's, else /bin/sh."""
    shell = os.environ.get("SHELL") or ""
    if not shell:
        try:
            shell = pwd.getpwuid(os.getuid()).pw_shell
        except KeyError:
            shell = ""
    return shell if shell and os.access(shell, os.X_OK) else "/bin/sh"


def exit_code(status):
    """(code, signal) from a wait status, as a shell says it: a signal's end is 128 + its number."""
    if os.WIFSIGNALED(status):
        sig = os.WTERMSIG(status)
        return 128 + sig, sig
    return (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1), None


def program_name(pgid):
    """The name of the program leading a process group, for "vim is still running"; None when it can't be read."""
    try:
        with open("/proc/%d/comm" % pgid) as f:
            return f.read().strip() or None
    except OSError:
        pass
    try:
        out = subprocess.run(["ps", "-o", "comm=", "-p", str(pgid)], stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, timeout=2).stdout.decode("utf-8", "replace").strip()
    except (OSError, subprocess.SubprocessError):
        return None
    return os.path.basename(out.lstrip("-")) or None


class Terminal:
    def __init__(self, argv, cwd, cols, rows, out):
        self.out = out
        self.cwd = cwd
        self.argv = argv
        self.cols = cols
        self.rows = rows
        self.pid = None
        self.master = None
        self.status = None
        self.pending = bytearray()
        self.stopping = False

    def send(self, kind, payload=b""):
        self.out.write(frame(kind, payload))
        self.out.flush()

    def start(self):
        if not os.path.isdir(self.cwd):
            self.send("e", json.dumps({"error": "The folder %s isn't there." % self.cwd}))
            return False
        env = dict(os.environ)
        env.update(TERM="xterm-256color", COLORTERM="truecolor", TERM_PROGRAM="Flow")
        env.pop("TERM_PROGRAM_VERSION", None)
        if self.argv:
            path, argv = self.argv[0], self.argv
        else:
            path = login_shell()
            argv = ["-" + os.path.basename(path)]
        pid, master = os.forkpty()
        if pid == 0:
            # The child: its terminal sized before anything runs in it, Python's ignored signals back to normal
            # (a pipe into `head` would otherwise never end), then the shell.
            try:
                winsize(0, self.cols, self.rows)
                for sig in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN, signal.SIGTTOU):
                    signal.signal(sig, signal.SIG_DFL)
                os.chdir(self.cwd)
                env["PWD"] = self.cwd
                if self.argv:
                    os.execvpe(path, argv, env)
                os.execve(path, argv, env)
            except BaseException as e:  # noqa: BLE001 - nothing may run on in the child
                try:
                    os.write(2, ("Flow could not start %s: %s\r\n" % (path, e)).encode("utf-8", "replace"))
                finally:
                    os._exit(127)
        self.pid, self.master = pid, master
        os.set_blocking(master, False)
        try:
            winsize(master, self.cols, self.rows)
        except OSError:
            pass
        self.send("s", json.dumps({"pid": pid}))
        return True

    def busy(self):
        """Whether a program other than the shell has the terminal (vim, less, a running build), and its name."""
        try:
            fg = os.tcgetpgrp(self.master)
        except OSError:
            return {"busy": False, "name": None}
        if fg <= 0 or fg == self.pid:
            return {"busy": False, "name": None}
        return {"busy": True, "name": program_name(fg)}

    def handle(self, kind, payload):
        if kind == "i":
            self.pending += payload
        elif kind == "r" and len(payload) == 4:
            self.cols, self.rows = struct.unpack(">HH", payload)
            try:
                winsize(self.master, self.cols, self.rows)
            except OSError:
                pass
        elif kind == "q":
            self.send("b", json.dumps(self.busy()))
        elif kind == "k":
            self.stopping = True

    def reap(self, block=False):
        """The shell's wait status once it ended (kept), else None."""
        if self.status is None and self.pid:
            try:
                pid, status = os.waitpid(self.pid, 0 if block else os.WNOHANG)
            except ChildProcessError:
                return self.status
            if pid == self.pid:
                self.status = status
        return self.status

    def drain(self):
        """What the terminal still holds, sent: the shell's last words before x."""
        while True:
            try:
                data = os.read(self.master, READ)
            except OSError:
                return
            if not data:
                return
            self.send("o", data)

    def end(self):
        """Ends the shell and the program in front of it: SIGHUP (a shell passes it on to its jobs), then SIGKILL to
        whatever is still there after a moment."""
        groups = []
        try:
            fg = os.tcgetpgrp(self.master)
            if fg > 0 and fg != self.pid:
                groups.append(fg)
        except OSError:
            pass
        groups.append(self.pid)
        for g in groups:
            try:
                os.killpg(g, signal.SIGHUP)
            except OSError:
                pass
        try:
            os.close(self.master)
        except OSError:
            pass
        deadline = time.monotonic() + 2
        while self.reap() is None and time.monotonic() < deadline:
            time.sleep(0.05)
        for g in groups:
            try:
                os.killpg(g, signal.SIGKILL)
            except OSError:
                pass
        if self.reap() is None:
            self.reap(block=True)

    def run(self):
        stdin = sys.stdin.fileno()
        wake_r, wake_w = os.pipe()
        os.set_blocking(wake_r, False)
        os.set_blocking(wake_w, False)
        signal.set_wakeup_fd(wake_w)
        signal.signal(signal.SIGCHLD, lambda *_: None)

        def stop(*_):
            self.stopping = True
        for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            signal.signal(sig, stop)
        inbuf = bytearray()
        master_open = True
        try:
            while not self.stopping:
                reads = [stdin, wake_r] + ([self.master] if master_open else [])
                writes = [self.master] if self.pending and master_open else []
                r, w, _ = select.select(reads, writes, [], None if master_open else 0.1)
                if wake_r in r:
                    try:
                        while os.read(wake_r, 512):
                            pass
                    except OSError:
                        pass
                if self.master in r:
                    try:
                        data = os.read(self.master, READ)
                    except BlockingIOError:
                        data = None
                    except OSError:
                        data = b""
                    if data:
                        self.send("o", data)
                    elif data is not None:
                        # Every holder of the terminal's other end closed it: the shell is gone or going.
                        master_open = False
                if stdin in r:
                    data = os.read(stdin, READ)
                    if not data:
                        break
                    inbuf += data
                    for kind, payload in frames(inbuf):
                        self.handle(kind, payload)
                if self.master in w and self.pending:
                    try:
                        n = os.write(self.master, self.pending)
                        del self.pending[:n]
                    except BlockingIOError:
                        pass
                    except OSError as e:
                        if e.errno != errno.EAGAIN:
                            self.pending.clear()
                if self.reap(block=not master_open) is not None:
                    if master_open:
                        self.drain()
                    code, sig = exit_code(self.status)
                    self.send("x", json.dumps({"code": code, "signal": sig}))
                    # Jobs the shell left running in the background go with it.
                    try:
                        os.killpg(self.pid, signal.SIGHUP)
                    except OSError:
                        pass
                    return
        except (BrokenPipeError, ValueError):
            pass
        self.end()
        if self.stopping and self.status is not None:
            code, sig = exit_code(self.status)
            try:
                self.send("x", json.dumps({"code": code, "signal": sig}))
            except OSError:
                pass


def parse(args):
    cwd, cols, rows, argv = None, 80, 24, []
    i = 0
    while i < len(args):
        a = args[i]
        if a == "--":
            argv = args[i + 1:]
            break
        if a in ("--cwd", "--cols", "--rows") and i + 1 < len(args):
            v = args[i + 1]
            if a == "--cwd":
                cwd = v
            elif a == "--cols":
                cols = int(v)
            else:
                rows = int(v)
            i += 2
            continue
        raise SystemExit("flowpty: unknown argument %s" % a)
    if not cwd:
        raise SystemExit("flowpty: --cwd is required")
    return cwd, max(1, min(cols, 1000)), max(1, min(rows, 1000)), argv


def main(args=None):
    cwd, cols, rows, argv = parse(sys.argv[1:] if args is None else args)
    term = Terminal(argv, os.path.abspath(os.path.expanduser(cwd)), cols, rows, sys.stdout.buffer)
    try:
        if not term.start():
            return 2
        term.run()
    except BrokenPipeError:
        if term.pid and term.status is None:
            term.end()
    return 0


if __name__ == "__main__":
    sys.exit(main())
