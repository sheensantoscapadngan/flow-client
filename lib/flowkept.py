"""Lists only GitHub has, kept on disk and asked for again behind what is shown (app/docs/design.md section 14, "Shown
from what is known").

What the pickers list (the repositories `gh` can see, a repository's branches, a pasted link looked up) takes GitHub
seconds to say and hardly changes between two looks. Each such list is one Kept: the last whole answer in the cache
folder, readable only by its owner, and at most one question to GitHub at a time, asked when someone looks at the list
and the answer kept is old. Nothing asks on a timer.

  kept(path, max_age, many)    the Kept of a file, one per process
  Kept.ask(fetch, mode, force) starts the question when it is due; returns the list as it is known now (Known)
  answer(lists, mode, after)   asks each [(Kept, fetch)] and waits as `mode` says; [Known]

`mode` is how long a caller waits:
  now       never: what is known, `refreshing` saying whether GitHub is being asked
  first     only when nothing is known yet (an app that does not ask twice still gets a list)
  current   until the answer is at most `max_age` old (a command, which ends with its answer)
and with `after`, a `rev` the caller has: until one of the lists holds something newer, or no question is under way.

`fetch(old, put)` returns the whole new answer. While it runs it may `put` what it knows so far, which is shown until
the whole answer lands and never kept on disk. A question that fails leaves the last answer in place and says why.
"""
import json
import os
import threading
import time
from pathlib import Path

# A question that failed is not asked again for this long, unless the caller waits for it: every letter typed while
# offline would otherwise ask again.
RETRY = 15
# The longest a caller with `after` waits: past every question's own time limits it would only hold a connection.
WAIT_MAX = 25
FILES_MAX = 200

CHANGED = threading.Condition()
_ALL = {}
_REV = 0


def next_rev():
    """A number later than every one before, also those of an earlier run. Called with CHANGED held."""
    global _REV
    _REV = max(_REV + 1, int(time.time() * 1000))
    return _REV


def write_private(path, data):
    """`data` as JSON at `path`, in place at once, readable only by its owner."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name("%s.%d.%d.tmp" % (path.name, os.getpid(), threading.get_ident()))
    fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(data, f)
    os.replace(str(tmp), str(path))


class Known:
    """A list as it is known at one moment: `data` (None: nothing yet), `at` when GitHub last gave it whole (None:
    never), `refreshing`, `error` (why the last question failed, an exception) and `rev`."""

    def __init__(self, data, at, refreshing, error, rev):
        self.data, self.at, self.refreshing, self.error, self.rev = data, at, refreshing, error, rev


class Kept:
    def __init__(self, path, max_age, many=False):
        self.path, self.max_age, self.many = Path(path), max_age, many
        self.data, self.at, self.stamp = None, None, None
        self.partial, self.error, self.failed, self.busy, self.rev = None, None, 0, False, 0

    def load(self):
        """The file as it is now, read again when another process (or a restart) wrote it. With CHANGED held."""
        try:
            st = os.stat(str(self.path))
            stamp = (st.st_mtime_ns, st.st_size, st.st_ino)
        except OSError:
            stamp = None
        if stamp == self.stamp:
            return
        self.stamp, self.data, self.at = stamp, None, None
        if stamp is None:
            return
        try:
            data = json.loads(self.path.read_text())
        except (OSError, ValueError):
            return
        if isinstance(data, dict) and isinstance(data.get("at"), (int, float)):
            self.data, self.at = data, data["at"]
            self.rev = next_rev()

    def known(self):
        data = self.partial if self.partial is not None else self.data
        return Known(data, self.at, self.busy, self.error, self.rev)

    def due(self, mode, force):
        if force or self.at is None or time.time() - self.at > self.max_age or self.at > time.time() + 60:
            return force or mode == "current" or time.time() - self.failed > RETRY
        return False

    def ask(self, fetch, mode="now", force=False):
        with CHANGED:
            self.load()
            if not self.busy and self.due(mode, force):
                self.busy = True
                threading.Thread(target=self.run, args=(fetch, self.data), daemon=True).start()
            return self.known()

    def run(self, fetch, old):
        def put(data):
            with CHANGED:
                self.partial, self.rev = data, next_rev()
                CHANGED.notify_all()
        data, error = None, None
        try:
            data = dict(fetch(old, put), at=time.time())
        except Exception as e:  # noqa: BLE001 - what failed is the answer's `error`; the last list stays
            error = e
        if data is not None:
            try:
                write_private(self.path, data)
                self.prune()
            except OSError:
                pass  # kept in this process only
        with CHANGED:
            self.busy, self.error, self.rev = False, error, next_rev()
            if data is not None:
                self.data, self.at, self.partial, self.failed = data, data["at"], None, 0
                try:
                    st = os.stat(str(self.path))
                    self.stamp = (st.st_mtime_ns, st.st_size, st.st_ino)
                except OSError:
                    self.stamp = None
            else:
                self.failed = time.time()
                if self.data is not None:
                    self.partial = None
            CHANGED.notify_all()

    def prune(self):
        """A folder of kept lists (`many`) holds the FILES_MAX written last."""
        if not self.many:
            return
        files = sorted(self.path.parent.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        for p in files[FILES_MAX:]:
            p.unlink()


def kept(path, max_age, many=False):
    """The Kept of `path`, one per process. `many`: its folder holds one such file per repository, and nothing else."""
    with CHANGED:
        return _ALL.setdefault(str(path), Kept(path, max_age, many))


def answer(lists, mode="current", after=None, force=False):
    """[Known] of each (Kept, fetch), asked for and waited on as `mode` and `after` say (module docstring)."""
    for k, fetch in lists:
        k.ask(fetch, "now" if after is not None else mode, force)
    until = time.time() + WAIT_MAX

    def wait():
        busy = [k for k, _ in lists if k.busy]
        if not busy:
            return False
        if after is not None:
            return max(k.rev for k, _ in lists) <= after and time.time() < until
        if mode == "first":
            return any(k.at is None for k in busy)
        return mode == "current"
    with CHANGED:
        while wait():
            CHANGED.wait(1)
        return [k.known() for k, _ in lists]
