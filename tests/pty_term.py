"""A real pseudo-terminal for the tests of what runs in one (commands_test.py, run.py replay_terminal_test)."""
import os
import pty
import re
import select
import signal
import sys
import time

PLAIN = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\r")


class Term:
    """A program in a pseudo-terminal, as the app runs one: its output as it comes, keys typed into it."""

    def __init__(self, argv, cwd, env=None):
        self.out = b""
        env = dict(dict(os.environ, **(env or {})), SHELL="/bin/sh", PS1="mine> ", ENV="")
        sys.stdout.flush()
        self.pid, self.fd = pty.fork()
        if self.pid == 0:  # the child, which must never go on as the test
            try:
                os.chdir(cwd)
                os.execvpe(argv[0], argv, env)
            finally:
                os._exit(127)
        os.set_inheritable(self.fd, False)  # or the next terminal's program would keep this one open

    def read(self, wait=0.05):
        if select.select([self.fd], [], [], wait)[0]:
            try:
                self.out += os.read(self.fd, 65536)
            except OSError:
                return False
        return True

    def text(self):
        return PLAIN.sub("", self.out.decode("utf-8", "replace"))

    def until(self, what, seconds=15):
        """Reads until `what` shows (a string, or a function of nothing) or the time is up; whether it did."""
        end = time.time() + seconds
        while time.time() < end:
            if what() if callable(what) else what in self.text():
                return True
            if not self.read():
                break
        return bool(what() if callable(what) else what in self.text())

    def type(self, text):
        os.write(self.fd, text.encode())

    def close(self):
        try:
            os.close(self.fd)
        except OSError:
            pass
        end = time.time() + 5
        while time.time() < end:
            if os.waitpid(self.pid, os.WNOHANG)[0]:
                return True
            time.sleep(0.05)
        os.kill(self.pid, signal.SIGKILL)
        os.waitpid(self.pid, 0)
        return False
