"""Replaying the commands of a test in a real terminal (app/docs/design.md section 41; shapes: app/docs/shapes-replay.md).

A test that ran commands keeps a recording of each (`flow rec`, lib/flowcast.py), and that recording is all a replay
needs: this module reads a test's commands from it, says why one can't be run again, and runs them again in the
terminal the app opened for them, one after the other in one session, for the person to watch and take over.

    steps(task_dir, sc)                  the test's commands: [{name, command, run, exit, seconds, cut, at}]
    problem(step, task_dir, worktree)    why one can't be run again (a cant_replay code), or None
    ready(step, ...)                     the command as this replay runs it: {argv, folder, env, input, shown, ...}
    Session                              the terminal: plays commands, and becomes the person's shell on take over

What a session does, and never does: it prints a prompt and each recorded command, then runs it with this terminal as
its own, in the folder and environment it was recorded in. Taken over (SIGUSR1), no further command starts: a command
that runs stays in front, and the person's keys go to it; when it ends, or at once when none runs, this process becomes
the person's own shell in that same folder and environment, until they leave it. Stopped (SIGTERM, SIGHUP as the
terminal closes), the command that runs is ended with everything it started. The window sends no command line: what runs
comes from the card's recordings alone. A credential is a placeholder in what is kept and printed, filled in only as the
command starts.

    python3 flowcommands.py --plan FILE  plays a plan by itself (the app's demo, the tests): see plan_main

Stdlib only; macOS and Linux.
"""
import json
import os
import pwd
import re
import signal
import sys
import tempfile
import termios
import time
from pathlib import Path

import flowcast
import flowscenarios

# Why a test's commands can't be run again (lib/flowreasons.json).
NO_COMMANDS = "cant_replay.no_commands"
HIDDEN = "cant_replay.hidden"
INPUT = "cant_replay.input"
FOLDER_GONE = "cant_replay.folder_gone"
SCRIPT_GONE = "cant_replay.script_gone"

# Where a pass with no app to run keeps the change's code it tests, in the card folder (bin/flow suite_copy).
COPY = "suite-env/src"
# Programs whose first argument is the script they run.
INTERPRETERS = re.compile(r"^(?:python[0-9.]*|node|deno|bun|ruby|perl|php|sh|bash|zsh|dash|ksh)$")
PLACEHOLDER = re.compile(r"\{\{(login_email|login_password)\}\}")
# What shlex.join writes a command with: spaces, plain words, '…' and "'" for a quote in one.
QUOTED = re.compile(r"""\s+|'[^']*'|"'"|[^\s'"\\]+""")
# How often a running command is looked at.
LOOK_S = 0.05


# ------------------------------------------------------------------------------------------------- what was recorded

def steps(task_dir, sc):
    """The commands test `sc` (its entry in the card's record) ran, in order, from their recordings: {name, command (as
    it is shown, credentials hidden), run (what `flow rec` kept to run it again, None in a recording from before it did),
    exit, seconds, cut, at (when it started, in epoch seconds)}. A recording that is gone is left out."""
    out = []
    for i, x in enumerate(sc.get("exchanges") or []):
        ref = x.get("cast") if isinstance(x, dict) else None
        path = flowcast.inside(task_dir, ref) if isinstance(ref, str) and not ref.endswith(flowcast.BASE_SUFFIX) else None
        told = flowcast.told(path) if path else None
        if not told or not isinstance(told["header"].get("command"), str):
            continue
        facts, flow = flowcast.facts(told, ref), told["header"].get("flow") or {}
        run = flow.get("run") if isinstance(flow.get("run"), dict) else None
        out.append({"name": _named(sc, i) or _short(told["header"]["command"]), "command": told["header"]["command"],
                    "run": run, "exit": facts["exit"], "seconds": facts["duration"], "cut": facts["cut"],
                    "at": path.stat().st_mtime - (facts["duration"] or 0)})
    return out


def _named(sc, i):
    """What the test's command `i` is for: the step its check names, else what the check says."""
    for c in sc.get("checks") or []:
        if not isinstance(c, dict) or c.get("exchange") != i or isinstance(c.get("exchange"), bool):
            continue
        at, listed = c.get("step"), sc.get("steps") or []
        step = listed[at] if isinstance(at, int) and not isinstance(at, bool) and 0 <= at < len(listed) else None
        for text in ((step or {}).get("name") if isinstance(step, dict) else None, c.get("what")):
            if isinstance(text, str) and text.strip():
                return " ".join(text.split())
    return None


def _short(command):
    line = command.strip().splitlines()[0] if command.strip() else "the command"
    return line if len(line) <= 80 else line[:79].rstrip() + "…"


def key(found):
    """Which recordings these are, so a replay of earlier ones is told from one of these."""
    return "commands:%d" % int(max(s["at"] + (s["seconds"] or 0) for s in found) * 1000)


def _argv(step):
    """The recorded command as arguments, or None when a credential was taken out of it. A recording from before `run`
    has it as `flow rec` wrote it, quoted for a shell, which reads back exactly."""
    run = step["run"]
    if run is not None:
        argv = run.get("argv")
        return argv if isinstance(argv, list) and argv and all(isinstance(a, str) for a in argv) else None
    if "<hidden>" in step["command"]:
        return None
    return _words(step["command"])


def _words(command):
    """The arguments shlex.join wrote as `command`, or None for text it never writes. Not shlex.split, which takes ever
    longer a character the longer a word is, and a card's older recordings are read each time its replays are asked for."""
    words, at, apart = [], 0, True
    while at < len(command):
        m = QUOTED.match(command, at)
        if not m:
            return None
        at, piece = m.end(), m.group()
        if piece.isspace():
            apart = True
            continue
        if apart:
            words.append([])
            apart = False
        words[-1].append(piece[1:-1] if piece[0] in "'\"" else piece)
    return ["".join(w) for w in words] or None


def folder_of(step, task_dir, worktree):
    """The folder the command ran in. A recording from before that was kept: the copy of the code that a pass with no app
    works in, where the card has one, else the card's worktree."""
    task_dir = Path(task_dir)
    where = (step["run"] or {}).get("in")
    if not isinstance(where, dict):
        return task_dir / COPY if (task_dir / "suite-env").is_dir() else Path(worktree)
    base = {"worktree": Path(worktree), "copy": task_dir / COPY, "card": task_dir}.get(where.get("of"), Path("/"))
    return base / str(where.get("path") or "")


def problem(step, task_dir, worktree):
    """Why the command can't be run again, as a cant_replay code, or None."""
    argv, run = _argv(step), step["run"] or {}
    withheld = [n for n in run.get("withheld") or [] if n not in os.environ]
    if argv is None or withheld:
        return HIDDEN
    if run.get("input") is False:
        return INPUT
    folder = folder_of(step, task_dir, worktree)
    if not folder.is_dir():
        return FOLDER_GONE
    # The program, when it is a file, and the script an interpreter runs. Any other path may be one the command makes.
    files = argv[:1] if "/" in argv[0] else []
    if INTERPRETERS.match(os.path.basename(argv[0])) and len(argv) > 1 and not argv[1].startswith("-"):
        files = files + argv[1:2]
    return None if all((folder / f).exists() for f in files) else SCRIPT_GONE


def why_not(found, task_dir, worktree):
    """Why a test's commands can't be replayed: the first one's reason that can't be run again, or None."""
    return next((p for p in (problem(s, task_dir, worktree) for s in found) if p), None)


# ------------------------------------------------------------------------------------------------- as it runs now

class NeedsLogin(Exception):
    """A command names the stack's login, and there is none."""


def ready(step, task_dir, worktree, env, login=None, swap=lambda v: v):
    """The command as this replay runs it: {argv, folder, env, input, shown, exit, seconds, cut}. `env` is what it starts
    from, with what the test had changed laid over; `swap` puts this replay's fresh values and addresses in (a function
    of a value); `login` fills in {{login_email}} and {{login_password}}, which `shown` keeps as they are."""
    run = step["run"] or {}
    argv = swap(_argv(step))
    given = swap(run["input"]) if isinstance(run.get("input"), str) else None
    changed = {k: v for k, v in swap(run.get("env") or {}).items() if isinstance(v, str)}

    def filled(text):
        def one(m):
            value = (login or {}).get(m.group(1)[len("login_"):])
            if not value:
                raise NeedsLogin()
            return value
        return PLACEHOLDER.sub(one, text)
    out = dict(env, **{k: filled(v) for k, v in changed.items()})
    first = [p for p in run.get("path") or [] if isinstance(p, str)]
    here = [p for p in out.get("PATH", "").split(os.pathsep) if p]
    out["PATH"] = os.pathsep.join([p for p in first if p not in here] + here)
    folder = str(folder_of(step, task_dir, worktree))
    return {"argv": [filled(a) for a in argv], "folder": folder, "env": dict(out, PWD=folder),
            "input": filled(given) if given is not None else None, "shown": shown(argv),
            "exit": step["exit"], "seconds": step["seconds"], "cut": step["cut"]}


def shown(argv):
    return flowcast.shown_command(argv)


# ------------------------------------------------------------------------------------------------- how it ended

def ended(cmd, code):
    """How a command's end compares with the recording's: None when it ended as it did then; {"stop": why} for one that
    worked then and fails now, where the replay ends; {"differs": what} for one that failed then and ends otherwise now,
    after which the replay goes on, as the test itself did."""
    then = cmd["exit"]
    if then is None or cmd["cut"] in ("time", "stopped") or code == then:
        return None
    if then == 0:
        return {"stop": "it failed (exit %d), and it worked when the test ran" % code}
    return {"differs": "it works now, and it failed when the test ran" if code == 0 else
            "it failed another way than when the test ran (exit %d, not %d)" % (code, then)}


# ------------------------------------------------------------------------------------------------- the terminal

class TakenOver(BaseException):
    """The person took the terminal over while no command ran."""


def person_shell(env):
    shell = env.get("SHELL") or ""
    if not os.path.isabs(shell) or not os.access(shell, os.X_OK):
        try:
            shell = pwd.getpwuid(os.getuid()).pw_shell
        except KeyError:
            shell = ""
    return shell if shell and os.access(shell, os.X_OK) else "/bin/sh"


class Session:
    """The terminal on standard input and output, for one replay. `on_taken()` is called once, as soon as the person
    took over, whether or not a command runs. listen() takes the signals: SIGUSR1 takes over; SIGTERM and SIGHUP stop
    (KeyboardInterrupt)."""

    def __init__(self, on_taken=lambda: None):
        self.on_taken = on_taken
        self.taken = self.told = False
        self.locks = []  # what the shell keeps open too: the files that say this process lives (lib/flowplay.py
        # lock_terminal, lib/flowres.py beside), by their descriptors
        self.running = None  # the command in front (its process id; 0 while it starts)
        self.folder, self.env = os.getcwd(), dict(os.environ)
        self.tty = os.isatty(0)
        self.attrs = termios.tcgetattr(0) if self.tty else None

    def listen(self):
        signal.signal(signal.SIGTTOU, signal.SIG_IGN)  # it moves the terminal between itself and each command
        signal.signal(signal.SIGUSR1, self._take)
        for sig in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, self._stop)

    def deaf(self):
        """Nothing changes how it ends from here."""
        for sig in (signal.SIGUSR1, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_IGN)

    def _take(self, *_):
        if self.taken:
            return
        self.taken = True
        if self.running is None:
            raise TakenOver()

    def _stop(self, *_):
        for sig in (signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_IGN)
        raise KeyboardInterrupt

    # ------------------------------------------------------------------------------------------ what it prints

    def write(self, text):
        try:
            os.write(1, text.encode("utf-8", "replace"))
        except OSError:  # the terminal is gone
            pass

    def note(self, text):
        """A line of Flow's own, apart from what the commands print."""
        self.write("\x1b[2m# %s\x1b[0m\r\n" % " ".join(str(text).split()))

    def prompt(self, shown):
        self.write("\x1b[1;32m$\x1b[0m %s\r\n" % shown.replace("\n", "\r\n"))

    # ------------------------------------------------------------------------------------------ a command

    def pause(self, seconds):
        time.sleep(max(0, seconds))

    def play(self, cmd):
        """Runs one command (ready()) in front, and returns its exit code. Raises TakenOver once it ended when the person
        took over meanwhile. One the recording cut (it ran too long, or was stopped) runs as long as it did then, then
        is ended, unless the person took it over."""
        self.folder, self.env = cmd["folder"], cmd["env"]
        self.prompt(cmd["shown"])
        limit = time.monotonic() + (cmd["seconds"] or 0) if cmd["cut"] in ("time", "stopped") else None
        given = None
        if cmd["input"] is not None:
            given = tempfile.TemporaryFile()
            given.write(cmd["input"].encode("utf-8"))
            given.seek(0)
        self.running = 0
        pid = None
        try:
            pid = os.fork()
            if pid == 0:
                self._become(cmd, given)
            self.running = pid
            self._own_group(pid)
            status = self._wait(pid, limit)
            pid = None
        finally:
            if given is not None:
                given.close()
            if pid:
                flowcast.end_group(pid)
            self._back()
            self.running = None
        code, by = flowcast.exit_code(status) if status is not None else (0, None)
        if self.taken:
            raise TakenOver()
        if os.WIFSIGNALED(status or 0) and os.WTERMSIG(status) == signal.SIGINT:
            raise KeyboardInterrupt  # Ctrl+C, where the person runs it in a terminal of their own
        return code

    def _become(self, cmd, given):
        """The child: a job of its own in front of the terminal, then the command."""
        try:
            self._own_group(0)
            for sig in (signal.SIGPIPE, signal.SIGXFSZ, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP, signal.SIGTTIN,
                        signal.SIGTERM, signal.SIGHUP, signal.SIGUSR1, signal.SIGTTOU):
                signal.signal(sig, signal.SIG_DFL)
            if given is not None:
                os.dup2(given.fileno(), 0)
            os.chdir(cmd["folder"])
            os.execvpe(cmd["argv"][0], cmd["argv"], cmd["env"])
        except BaseException as e:  # noqa: BLE001 - nothing may run on in the child
            try:
                why = "isn’t on this machine" if isinstance(e, FileNotFoundError) else "couldn’t start: %s" % e
                os.write(2, ("%s %s\r\n" % (cmd["argv"][0], why)).encode("utf-8", "replace"))
            finally:
                os._exit(127)

    def _own_group(self, pid):
        """Both sides do this, so whichever runs first, the command is in front before it reads a key."""
        try:
            os.setpgid(pid, pid)
        except OSError:
            pass
        if self.tty:
            try:
                os.tcsetpgrp(1, pid or os.getpid())
            except OSError:
                pass

    def _back(self):
        """This process in front again, the terminal as it was before the command."""
        if not self.tty:
            return
        try:
            os.tcsetpgrp(1, os.getpgrp())
            termios.tcsetattr(1, termios.TCSADRAIN, self.attrs)
        except (OSError, termios.error):
            pass
        self.write("\x1b[0m\x1b[?25h")

    def _wait(self, pid, limit):
        while True:
            done, status = os.waitpid(pid, os.WNOHANG | os.WUNTRACED)
            if done == pid and os.WIFSTOPPED(status):
                # Ctrl+Z, with no shell to give it to yet: it carries on in front.
                self._own_group(pid)
                os.killpg(pid, signal.SIGCONT)
            elif done == pid:
                return status
            if self.taken:
                self._tell()
            elif limit is not None and time.monotonic() > limit:
                return flowcast.end_group(pid)
            time.sleep(LOOK_S)

    # ------------------------------------------------------------------------------------------ the person's

    def _tell(self):
        if not self.told:
            self.told = True
            self.on_taken()

    def shell(self):
        """This process becomes the person's shell, in the last command's folder and environment. Never returns."""
        self._tell()
        for sig in (signal.SIGUSR1, signal.SIGTERM, signal.SIGHUP, signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP,
                    signal.SIGTTIN, signal.SIGTTOU, signal.SIGPIPE):
            signal.signal(sig, signal.SIG_DFL)
        try:
            os.chdir(self.folder)
        except OSError:
            pass
        for fd in self.locks:
            os.set_inheritable(fd, True)
        shell = person_shell(self.env)
        self.write("\r\n")
        os.execve(shell, [os.path.basename(shell)], self.env)

    def linger(self):
        """After the replay's end: the terminal stays as it is until the person takes it over (raises TakenOver) or it
        closes (returns)."""
        try:
            while True:
                time.sleep(60)
        except KeyboardInterrupt:
            return


def play_all(session, commands, on_step, pace):
    """Plays `commands` ([(n, name, ready command)]) one after the other: {"why": "done", "differs"?} or {"why":
    "broke", step, name, reason}. `on_step(n, name)` as each starts."""
    differs = []
    for i, (n, name, cmd) in enumerate(commands):
        if i:
            session.pause(pace)
            session.write("\r\n")
        on_step(n, name)
        got = ended(cmd, session.play(cmd))
        if got and "stop" in got:
            return {"why": "broke", "at": "command", "step": n, "name": name, "reason": got["stop"]}
        if got:
            session.note("This command ended differently: %s." % got["differs"])
            differs.append((n, got["differs"]))
    return {"why": "done", **({"differs": differs_line(differs)} if differs else {})}


def differs_line(differs):
    n, what = differs[0]
    more = len(differs) - 1
    return "Step %d ended differently: %s.%s" % (n, what, " So did %d more." % more if more else "")


# ------------------------------------------------------------------------------------------------- by itself

def plan_main(path):
    """Plays a plan with no card behind it: {state: FILE (rewritten as it goes), folder, steps: [{name, argv, exit?,
    seconds?, cut?}], pace?, env?, gate?}. `gate`: a file it waits for before the first command. The app's demo and the tests run it in a real terminal. The state file is what the
    engine keeps of a replay: {state, step, of, pid, started, name?, reason?, message?, differs?, after?}."""
    import flowplay
    plan = json.loads(Path(path).read_text())
    found = plan["steps"]
    state = {"state": "playing", "step": 0, "of": len(found), "pid": os.getpid(), "started": str(time.time())}

    def save(**fields):
        state.update(fields)
        tmp = plan["state"] + ".tmp"
        Path(tmp).write_text(json.dumps(state))
        os.replace(tmp, plan["state"])

    def taken():
        after = state["state"] if state["state"] != "playing" else None
        save(state="taken_over", after=after, message=flowplay.ended_message(
            "taken_over", step=state["step"], of=state["of"], after=after))
    session = Session(on_taken=taken)
    session.folder, session.env = plan["folder"], dict(os.environ, **plan.get("env") or {})
    session.listen()
    commands = [(n, s["name"], {"argv": s["argv"], "folder": plan["folder"], "env": session.env, "input": None,
                                "shown": shown(s["argv"]), "exit": s.get("exit", 0), "seconds": s.get("seconds"),
                                "cut": s.get("cut")}) for n, s in enumerate(found, 1)]
    save()
    try:
        while plan.get("gate") and not os.path.exists(plan["gate"]):
            session.pause(LOOK_S)
        end = play_all(session, commands, lambda n, name: save(step=n), plan.get("pace", 1.0))
        save(**dict({k: v for k, v in end.items() if k != "why"}, state=end["why"], message=flowplay.ended_message(
            end["why"], name=end.get("name"), step=state["step"], of=state["of"], reason=end.get("reason"),
            differs=end.get("differs"))))
        session.linger()
    except TakenOver:
        session.shell()
    except KeyboardInterrupt:
        save(state="stopped", message=flowplay.ended_message("stopped", step=state["step"], of=state["of"]))
        return 1
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--plan":
        raise SystemExit("usage: flowcommands.py --plan FILE")
    sys.exit(plan_main(sys.argv[2]))
