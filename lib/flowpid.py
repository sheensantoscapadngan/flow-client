"""Whether a process still runs: the one check every part of Flow uses (the registry's holders, the service's own
commands, progress, cleanups, replays, previews, the browser).

A process that has exited but that its parent has not reaped yet (a zombie) is gone: it does nothing and holds
nothing, though `kill(pid, 0)` still finds it. Counting it as running made a card show work still running after it
ended, and kept what Flow does by itself from starting, for as long as the parent left it unreaped. A process of
another user (PermissionError) runs. Standard library only, cheap enough for every status read: no `ps`."""
import ctypes
import ctypes.util
import errno
import os
import sys

_LIBPROC = None


def alive(pid):
    """Whether `pid` names a process that runs now (not exited, not a zombie)."""
    try:
        pid = int(pid)
    except (TypeError, ValueError, OverflowError):
        return False
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except PermissionError:
        return True
    except (OSError, OverflowError):
        return False
    return not zombie(pid)


def born(pid):
    """When the process `pid` started, in seconds since the epoch, to the second (as `ps` tells its age), or None when
    it cannot tell. A pid is used again once its process is gone, so whoever keeps a pid to know that a process still
    runs can keep when it noted it too, and compare (lib/flowchats.py mark_held). Asks `ps`: for a look at a mark
    someone holds, never for every status read."""
    import subprocess
    import time
    try:
        r = subprocess.run(["ps", "-o", "etime=", "-p", str(int(pid))], capture_output=True, text=True, timeout=5)
    except (OSError, TypeError, ValueError, OverflowError, subprocess.SubprocessError):
        return None
    ran = ran_s(r.stdout.strip()) if r.returncode == 0 and r.stdout.strip() else None
    return None if ran is None else time.time() - ran


def children(pid):
    """The processes `pid` started that still run (their pids; zombies left out), or None when it cannot tell. Asks
    `ps`, so this is for a look every few seconds, never for every status read."""
    import subprocess
    try:
        r = subprocess.run(["ps", "-axo", "pid=,ppid=,stat="], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    out = []
    for line in r.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 3 and parts[1] == str(pid) and not parts[2].startswith("Z") and parts[0].isdigit():
            out.append(int(parts[0]))
    return out


def table():
    """Every process that runs now, zombies left out: {pid: (parent, process group, seconds it has run)}, or None when it
    cannot tell. Asks `ps`, so this is for a look when something is stopped, never for a status read."""
    import subprocess
    try:
        r = subprocess.run(["ps", "-axo", "pid=,ppid=,pgid=,stat=,etime="], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0:
        return None
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split()
        if len(parts) == 5 and all(p.isdigit() for p in parts[:3]) and not parts[3].startswith("Z"):
            out[int(parts[0])] = (int(parts[1]), int(parts[2]), ran_s(parts[4]))
    return out


def ran_s(etime):
    """`ps`'s elapsed time ([[days-]hours:]minutes:seconds) in seconds, or None."""
    days, _, clock = etime.rpartition("-")
    try:
        parts = [int(p) for p in clock.split(":")]
        total = int(days or 0) * 86400
    except ValueError:
        return None
    for n, p in enumerate(reversed(parts)):
        total += p * 60 ** n
    return total


def family(pid, rows):
    """`pid` and the processes working for it, from table(): its process group when it leads one (a command and the
    agents it started), else what descends from it in its own group. Never one it started in a group of its own (a
    browser, a service), which outlives the command by design."""
    if pid not in rows:
        return {pid}
    group = rows[pid][1]
    if group == pid:
        return {p for p, row in rows.items() if row[1] == pid}
    out, more = {pid}, True
    while more:
        found = {p for p, row in rows.items() if row[0] in out and row[1] == group} - out
        out |= found
        more = bool(found)
    return out


def above(pid, rows):
    """The processes `pid` was started from (its parent, that one's parent, ...), from table()."""
    out = set()
    while pid in rows and rows[pid][0] > 1 and rows[pid][0] not in out:
        pid = rows[pid][0]
        out.add(pid)
    return out


def zombie(pid):
    """Whether `pid` has exited and waits for its parent to reap it. False when it cannot tell."""
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/%d/stat" % pid) as f:
                stat = f.read()
        except OSError:
            return False
        # "pid (comm) S ...": the state follows the last ")", as comm may hold spaces and parentheses.
        return stat[stat.rfind(")") + 2:stat.rfind(")") + 3] == "Z"
    if sys.platform == "darwin":
        return _darwin_status(pid) == _SZOMB
    return False


# macOS: proc_pidinfo(PROC_PIDTBSDINFO) fills a struct proc_bsdinfo, whose second field is the process's status
# (sys/proc_info.h; SZOMB in sys/proc.h).
_PROC_PIDTBSDINFO = 3
_PROC_BSDINFO_SIZE = 136
_SZOMB = 5


def _darwin_status(pid):
    global _LIBPROC
    try:
        if _LIBPROC is None:
            _LIBPROC = ctypes.CDLL(ctypes.util.find_library("proc") or "/usr/lib/libproc.dylib", use_errno=True)
            _LIBPROC.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p,
                                              ctypes.c_int]
            _LIBPROC.proc_pidinfo.restype = ctypes.c_int
        buf = ctypes.create_string_buffer(_PROC_BSDINFO_SIZE)
        ctypes.set_errno(0)
        got = _LIBPROC.proc_pidinfo(pid, _PROC_PIDTBSDINFO, 0, buf, _PROC_BSDINFO_SIZE)
        if got < 8:
            # The kernel keeps no BSD info for a zombie: asked for one that kill() still finds, it says "no such
            # process" (another user's process answers "not permitted" instead).
            return _SZOMB if ctypes.get_errno() == errno.ESRCH else None
        return int.from_bytes(buf.raw[4:8], sys.byteorder)
    except (OSError, AttributeError, ValueError):
        return None
