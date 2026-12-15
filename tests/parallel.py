#!/usr/bin/python3
"""Runs every engine test at once across the Mac's cores: python3 tests/parallel.py [-j N] [suite ...]

Running the tests fast
    python3 tests/parallel.py              every suite in run.py, plus every other tests/*_test.py file
    python3 tests/parallel.py -j 4         four workers (default: CPU count minus 1)
    python3 tests/parallel.py api_test unit_test    only these (run.py suite names, or a tests/*_test.py file's name)

It gives the same checks and the same verdict as running each file serially, in a fraction of the time. It ends
with "ALL PASSED" or "N FAILED" and exits 0 or 1, as run.py does. Each failing check is printed with its suite; the
full output of every job is in ~/.cache/flow-tests/logs/<when>-<pid>/<suite>.log (the last five runs are kept;
the folder is printed at the end).

Runs at the same time on one Mac: full runs (no suites named) go one at a time, since two would only share the cores;
a later one waits. A run of named suites does not queue: it runs beside whatever else is going. Either way, the
timing-sensitive suites (ALONE) wait until no other run's jobs are running, and other runs' jobs wait while they run.
A run that waits says so, with every run going on now: where, since when, and what it is doing (once a minute, and
whenever that changes).

How: each run.py suite is its own `python3 tests/run.py <suite>` process (each has its own throwaway TMP and HOME),
taken from one queue by N workers, longest first by the durations recorded last time (kept in
~/.cache/flow-tests/timings.json, never in the repository). Every other tests/*_test.py file (unit_test.py,
stack_test.py, ops_test.py, ...) is one more job in the same queue. Suites whose checks depend on timing (a Ctrl+C
sent a second into a review, a turn stopped mid-sleep) run after the rest, one at a time, with nothing else running:
see ALONE. Ctrl+C stops every job and exits 130. Other heavy work on the Mac
(a serial run.py, the app's Playwright suites) slows every job and can still make a timing check fail; run the
failing suite again on its own before believing it.

Shared between suites, and why that is safe in parallel: `flow home` and the agent browser listen on ports picked
free per test (free_port(), bind to 0), never the default 8090; the stand-in Linear server binds to 0; the fixture
stack profile's web_port_base 8100 and the slot URLs are only text (flow-stack and curl are stand-ins); every
process check (pgrep) is scoped to its own TMP; nothing else is written outside each process's TMP.
"""
import ast
import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
RUN_PY = os.path.join(HERE, "run.py")
# Every other tests/*_test.py is a whole test file of its own (unit_test, stack_test, ops_test, ...), one job each.
SCRIPTS = tuple(sorted(f[:-3] for f in os.listdir(HERE) if f.endswith("_test.py")))
# Checks that measure time or race a sleeping stand-in; they flake when the machine is busy, so they run at the end,
# alone. A name here that no longer exists is ignored. preview_test gives the stand-in app five seconds to answer:
# alone it passes in ten seconds, among seven busy jobs it failed six checks.
ALONE = ("build_tests", "chat_test")
CACHE = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "flow-tests")
TIMINGS = os.path.join(CACHE, "timings.json")
LOGS = os.path.join(CACHE, "logs")
RUNS = os.path.join(CACHE, "runs")  # one file per run going on now, to say who a waiting run waits for
KEEP_LOGS = 5  # runs whose log folders are kept


def run_py_suites():
    """The suite names in run.py's `suites = (...)` tuple, in order, read without running run.py."""
    tree = ast.parse(open(RUN_PY).read(), RUN_PY)
    for node in tree.body:
        if (isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "suites" for t in node.targets)
                and isinstance(node.value, (ast.Tuple, ast.List))):
            return [e.id for e in node.value.elts if isinstance(e, ast.Name)]
    sys.exit("parallel.py: no `suites = (...)` tuple in %s" % RUN_PY)


def load_timings():
    try:
        return {k: float(v) for k, v in json.load(open(TIMINGS)).items()}
    except (OSError, ValueError, AttributeError, TypeError):
        return {}


def save_timings(measured):
    """Merges this run's durations into the cache; a concurrent run's entries are kept."""
    try:
        os.makedirs(CACHE, exist_ok=True)
        data = dict(load_timings(), **measured)
        fd, tmp = tempfile.mkstemp(dir=CACHE, prefix=".timings-")
        with os.fdopen(fd, "w") as f:
            json.dump(data, f, indent=1, sort_keys=True)
        os.replace(tmp, TIMINGS)
    except OSError:
        pass


def fmt(seconds):
    return "%d:%02d" % divmod(int(seconds), 60)


class Presence:
    """This run's file in RUNS: where it runs, since when, and what it is doing now."""

    def __init__(self, what):
        os.makedirs(RUNS, exist_ok=True)
        self.path = os.path.join(RUNS, "%d.json" % os.getpid())
        self.info = {"pid": os.getpid(), "dir": os.path.dirname(HERE), "since": time.time(), "what": what}

    def set(self, doing):
        self.info["doing"] = doing
        try:
            with open(self.path + ".tmp", "w") as f:
                json.dump(self.info, f)
            os.replace(self.path + ".tmp", self.path)
        except OSError:
            pass

    def remove(self):
        try:
            os.remove(self.path)
        except OSError:
            pass


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except OSError:
        return True


def others():
    """Every other run going on now, one line each; files of runs that are gone are removed."""
    lines = []
    for name in sorted(os.listdir(RUNS)) if os.path.isdir(RUNS) else []:
        path = os.path.join(RUNS, name)
        try:
            info = json.load(open(path))
            pid = int(info["pid"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
        if pid == os.getpid():
            continue
        if not alive(pid):
            try:
                os.remove(path)
            except OSError:
                pass
            continue
        lines.append("pid %d in %s since %s (%s): %s" % (pid, info.get("dir"), time.strftime(
            "%H:%M", time.localtime(info.get("since", 0))), info.get("what"), info.get("doing")))
    return lines


def take(lock, mode, why):
    """flock()s `lock`; while it waits, says why and who is going on now, once a minute and whenever that changes."""
    try:
        fcntl.flock(lock, mode | fcntl.LOCK_NB)
        return
    except OSError:
        pass
    began, said, last = time.time(), None, 0.0
    while True:
        try:
            fcntl.flock(lock, mode | fcntl.LOCK_NB)
            return
        except OSError:
            pass
        now = others()
        if now != said or time.time() - last >= 60:
            print("%sWaiting %s (%s so far). Going on now:\n%s" % (
                "\r\x1b[K" if sys.stdout.isatty() else "", why, fmt(time.time() - began),
                "\n".join("  " + l for l in now) or "  a run of an older parallel.py, which does not say"))
            sys.stdout.flush()
            said, last = now, time.time()
        time.sleep(1)


class Job:
    def __init__(self, name, logs):
        self.name = name
        script = name + ".py" if name in SCRIPTS else "run.py"
        self.cmd = [sys.executable, os.path.join(HERE, script)] + ([] if name in SCRIPTS else [name])
        self.log = os.path.join(logs, name + ".log")
        self.proc = None
        self.seconds = 0.0
        self.code = None
        self.fails = []
        self.passes = 0
        self.summary = None

    def run(self):
        began = time.time()
        with open(self.log, "w") as out:
            self.proc = subprocess.Popen(self.cmd, cwd=os.path.dirname(HERE), stdin=subprocess.DEVNULL, stdout=out,
                                         stderr=subprocess.STDOUT, start_new_session=True,
                                         env=dict(os.environ, PYTHONUNBUFFERED="1"))
            self.code = self.proc.wait()
        self.seconds = time.time() - began
        text = open(self.log, errors="replace").read()
        lines = text.splitlines()
        self.fails = [l[5:] for l in lines if l.startswith("FAIL ")]
        self.passes = sum(1 for l in lines if l.startswith("PASS "))
        self.summary = next((l for l in reversed(lines) if l == "ALL PASSED" or l.endswith(" FAILED")), None)
        if self.code not in (0, 1) or self.summary is None or (self.code == 1 and not self.fails):
            # Stopped before its summary (a traceback, a signal): one failure, shown with the end of its output.
            tail = " | ".join(l.strip() for l in lines[-4:] if l.strip())
            self.fails.append("the job stopped with exit %s before finishing: %s" % (self.code, tail[-300:]))

    def stop(self):
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGINT)
            except OSError:
                pass


class Progress:
    def __init__(self, total):
        self.total, self.done, self.failed = total, 0, 0
        self.began = time.time()
        self.running = []
        self.lock = threading.Lock()
        self.tty = sys.stdout.isatty()

    def line(self):
        width = shutil.get_terminal_size((100, 20)).columns
        text = "[%d/%d] %s, %d failed, running: %s" % (self.done, self.total, fmt(time.time() - self.began),
                                                       self.failed, ", ".join(j.name for j in self.running) or "-")
        return text if len(text) < width else text[:width - 2] + "…"

    def started(self, job):
        with self.lock:
            self.running.append(job)
            if self.tty:
                sys.stdout.write("\r\x1b[K" + self.line())
                sys.stdout.flush()

    def finished(self, job):
        with self.lock:
            self.running.remove(job)
            self.done += 1
            self.failed += len(job.fails)
            verdict = "ok  " if not job.fails else "FAIL"
            note = "%s %-28s %6s  %s" % (verdict, job.name, fmt(job.seconds),
                                         "" if not job.fails else "%d failed" % len(job.fails))
            if self.tty:
                sys.stdout.write("\r\x1b[K%s\n%s" % (note.rstrip(), self.line()))
            else:
                sys.stdout.write("[%d/%d] %s\n" % (self.done, self.total, note.rstrip()))
            sys.stdout.flush()

    def tick(self):
        if self.tty:
            with self.lock:
                sys.stdout.write("\r\x1b[K" + self.line())
                sys.stdout.flush()

    def end(self):
        if self.tty:
            sys.stdout.write("\r\x1b[K")
            sys.stdout.flush()


def run_pool(jobs, workers, progress, stopping):
    queue = list(jobs)
    lock = threading.Lock()

    def worker():
        while not stopping.is_set():
            with lock:
                if not queue:
                    return
                job = queue.pop(0)
            progress.started(job)
            try:
                job.run()
            except Exception as e:  # e.g. the log could not be written: the job fails, the other workers go on
                job.code = job.code if job.code is not None else -1
                job.fails.append("parallel.py could not run it: %s" % e)
            progress.finished(job)

    threads = [threading.Thread(target=worker, daemon=True) for _ in range(max(1, min(workers, len(jobs))))]
    for t in threads:
        t.start()
    while any(t.is_alive() for t in threads):
        for t in threads:
            t.join(1)
        progress.tick()


def main(argv):
    workers, names = max(1, (os.cpu_count() or 2) - 1), []
    args = list(argv)
    while args:
        a = args.pop(0)
        if a in ("-h", "--help"):
            print(__doc__)
            return 0
        if a == "-j" or a.startswith("-j"):
            value = a[2:] or (args.pop(0) if args else "")
            if not value.isdigit() or int(value) < 1:
                sys.exit("parallel.py: -j needs a number of workers, at least 1")
            workers = int(value)
        elif a.startswith("-"):
            sys.exit("parallel.py: unknown option %s (try --help)" % a)
        else:
            names.append(a)
    suites = run_py_suites()
    known = suites + list(SCRIPTS)
    unknown = sorted(set(names) - set(known))
    if unknown:
        sys.exit("Unknown test suites: %s" % ", ".join(unknown))
    chosen = [n for n in known if not names or n in names]
    presence = Presence("every suite" if not names else ", ".join(chosen) if len(chosen) <= 3
                        else "%d suites" % len(chosen))
    def interrupt(signum, frame):
        raise KeyboardInterrupt
    # A kill or a closed terminal stops the jobs as Ctrl+C does, instead of leaving them running on their own.
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)
    # Started in the background by a shell, SIGINT comes ignored, and the jobs would inherit that and ignore the
    # SIGINT that stops them.
    signal.signal(signal.SIGINT, signal.default_int_handler)
    try:
        return run(chosen, workers, not names, presence)
    except KeyboardInterrupt:  # while waiting for another run, before any job started
        print("\nStopped before any job started.")
        return 130
    finally:
        presence.remove()


def run(chosen, workers, full, presence):
    timings = load_timings()
    os.makedirs(CACHE, exist_ok=True)
    # Full runs go one at a time: two would only share the cores. A run of named suites does not queue.
    if full:
        queue = open(os.path.join(CACHE, "run.lock"), "a+")
        presence.set("waiting for the full run before it")
        take(queue, fcntl.LOCK_EX, "for the full run before this one to finish")
        queue.seek(0)
        queue.truncate()
        queue.write("pid %d in %s" % (os.getpid(), os.path.dirname(HERE)))  # what older versions print
        queue.flush()
    # Shared by every run's pooled jobs, held alone by a run's timing-sensitive suites.
    quiet = open(os.path.join(CACHE, "quiet.lock"), "a+")
    # Each run has its own log folder, so a run that was waiting for this lock never wipes the one before it.
    os.makedirs(LOGS, exist_ok=True)
    for old in sorted(d for d in os.listdir(LOGS) if os.path.isdir(os.path.join(LOGS, d)))[:-(KEEP_LOGS - 1)]:
        pid = old.rsplit("-", 1)[-1]
        if not (pid.isdigit() and alive(int(pid))):  # never the folder of a run still going
            shutil.rmtree(os.path.join(LOGS, old), ignore_errors=True)
    for stray in (f for f in os.listdir(LOGS) if f.endswith(".log")):  # the flat layout of earlier versions
        os.remove(os.path.join(LOGS, stray))
    logs = os.path.join(LOGS, "%s-%d" % (time.strftime("%Y%m%d-%H%M%S"), os.getpid()))
    os.makedirs(logs)
    # Unknown durations count as long, so a new suite starts early instead of finishing last.
    pooled = sorted((Job(n, logs) for n in chosen if n not in ALONE), key=lambda j: -timings.get(j.name, 1e9))
    alone = [Job(n, logs) for n in ALONE if n in chosen]
    print("%d jobs: %d on %d workers, then %d alone (%s)" % (len(pooled) + len(alone), len(pooled), workers, len(alone),
                                                             ", ".join(j.name for j in alone) or "none"))
    progress = Progress(len(pooled) + len(alone))
    stopping = threading.Event()
    began = time.time()
    try:
        if pooled:
            presence.set("waiting for another run's timing-sensitive suites")
            take(quiet, fcntl.LOCK_SH, "while another run's timing-sensitive suites run alone")
            presence.set("%d jobs on %d workers" % (len(pooled), workers))
            run_pool(pooled, workers, progress, stopping)
            fcntl.flock(quiet, fcntl.LOCK_UN)
        split = time.time()
        if alone:
            presence.set("waiting to run %s alone" % ", ".join(j.name for j in alone))
            take(quiet, fcntl.LOCK_EX, "for other runs' jobs to finish, to run %s alone"
                 % ", ".join(j.name for j in alone))
            split = time.time()
            presence.set("running %s alone" % ", ".join(j.name for j in alone))
            run_pool(alone, 1, progress, stopping)
    except KeyboardInterrupt:
        stopping.set()
        progress.end()
        print("\nStopping every job…")
        everyone = pooled + alone
        for job in everyone:
            job.stop()
        time.sleep(0.5)  # a worker may have started one more job as the interrupt came
        for job in everyone:
            job.stop()
        deadline = time.time() + 30
        for job in everyone:
            while job.proc and job.proc.poll() is None and time.time() < deadline:
                time.sleep(0.1)
            if job.proc and job.proc.poll() is None:
                os.killpg(job.proc.pid, signal.SIGKILL)
        print("Stopped. Logs: %s" % logs)
        return 130
    progress.end()
    finished = [j for j in pooled + alone if j.code is not None]
    save_timings({j.name: round(j.seconds, 1) for j in finished})
    # A job that never ran (its worker died) is a failure, never a silent pass.
    fails = [(j.name, f) for j in finished for f in j.fails] + [(j.name, "the job never ran")
                                                                for j in pooled + alone if j.code is None]
    print("\n%d checks passed in %d jobs: %s in all (%s on %d workers, %s alone)"
          % (sum(j.passes for j in finished), len(finished), fmt(time.time() - began), fmt(split - began), workers,
             fmt(time.time() - split)))
    if fails:
        print()
        for name, f in fails:
            print("FAIL [%s] %s" % (name, f))
    print("\nFull output of every job: %s" % logs)
    print("\n%s" % ("ALL PASSED" if not fails else "%d FAILED" % len(fails)))
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
