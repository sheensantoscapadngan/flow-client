"""Live agent sessions (app/docs/design.md section 45): `flow home` keeps each conversation the person is having with
Claude as one running `claude -p --input-format stream-json` process, and a message goes into it instead of starting
Claude again. Starting Claude and loading its session cost 1.6-3 s on every message before; a live process takes the
next message in a few milliseconds.

What lives here:
  Manager     the live processes of one `flow home`, the turns sent to them, their lifecycle (idle timeout, a cap,
              the least recently used closed first), and the way back to a fresh process when one fails before it
              answered. It serves bin/flow's turns over a Unix socket (FLOW_SESSIONS_SOCK): run_turn hands its message
              over instead of spawning Claude (LiveTurn), and everything else about the turn stays where it was.
  Prepared    turn commands started ahead (`bin/flow <kind> --turn --await`): Python, bin/flow and the turn's reads are
              done while the person types, so Send only hands the words over.
  LiveTurn    the client side: a Popen-like object run_turn reads exactly as it read the spawned Claude.

The stream a turn gives is Claude's own stream-json, the same events `claude -p` prints, so the app and the
transcript see nothing new. Two writers never share one session: a turn holds its `conversation:<id>` (lib/flowres.py,
held by the bin/flow turn), an idle process holds nothing, the manager closes an idle process whose conversation a
terminal took, and a process whose session file changed since its last turn (someone else wrote it) is replaced by
a fresh one before it is used.

Standard library only. Settings: `live_sessions` in config.defaults.json (settings())."""
import hashlib
import json
import os
import queue
import re
import signal
import socket
import subprocess
import threading
import time
import uuid
from pathlib import Path

import flowres

# What config.defaults.json says when nothing overrides it; an Api made without settings (tests, bin/flow's own uses)
# keeps live sessions off.
DEFAULTS = {"enabled": False, "idle_minutes": 20, "max_live": 6, "warm_on_focus": True, "rollover_tokens": 100000,
            "pass_group_items": 6, "max_prepared": 4}
# A message the process never started on within this long: the process is taken as hung, and a fresh one gets it.
HANG_S = 20.0
# How long a closing process gets to end by itself before it is stopped.
CLOSE_S = 5.0
SOCKET_NAME = "sessions.sock"
# The environment variables that make two processes different: the ones Flow's guard and Claude read.
ENV_PREFIXES = ("FLOW_", "ANTHROPIC_", "CLAUDE_", "IS_SANDBOX")
ENV_SKIP = ("FLOW_INTENT", "FLOW_INTENT_AT", "FLOW_BY", "FLOW_OWNER_CALL", "FLOW_SESSIONS_SOCK", "FLOW_TERMINAL",
            "FLOW_NO_UPDATE_NOTICE", "FLOW_TURN_AWAIT", "FLOW_LOG")
EXIT_STOPPED = 130
# Where a card keeps how to start each of its conversations' processes again (Manager.remember), so the first warm
# after flow home restarts still works; never a value whose name looks like a secret (those come from flow home's own
# environment when it starts one). Flow's own variables name no secret (FLOW_GUARD_SECRETS is a list of paths).
LAST_FILE = Path("sessions") / "live.json"
SECRET_NAME = re.compile(r"^(?!FLOW_).*(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|AUTH)", re.I)


def settings(cfg):
    """The live session settings from Flow's settings (`live_sessions`); off when there are none."""
    given = (cfg or {}).get("live_sessions")
    if not isinstance(given, dict):
        return dict(DEFAULTS)
    out = dict(DEFAULTS, enabled=True)
    for k, v in given.items():
        if k not in DEFAULTS:
            continue
        if isinstance(DEFAULTS[k], bool):
            if isinstance(v, bool):
                out[k] = v
        elif isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0:
            out[k] = v
    return out


def signed_env(env):
    """The environment variables that make two processes different, by name."""
    return {k: v for k, v in (env or {}).items() if k.startswith(ENV_PREFIXES) and k not in ENV_SKIP}


def signature(argv, env, cwd):
    """What a process was started with, less its session arguments: a turn that needs anything else gets a new one."""
    args, skip = [], 0
    for a in argv[1:]:
        if skip:
            skip -= 1
            continue
        if a in ("--session-id", "--resume"):
            skip = 1
            continue
        if a == "--fork-session":
            continue
        args.append(a)
    keep = sorted(signed_env(env).items())
    return hashlib.sha256(json.dumps([argv[:1], args, keep, str(cwd)]).encode()).hexdigest()[:16]


def session_arg(argv):
    """The session a turn's argv names: (its id, "new" | "resume" | "fork", the session it forks or None)."""
    get = lambda flag: argv[argv.index(flag) + 1] if flag in argv[:-1] else None  # noqa: E731
    if "--fork-session" in argv:
        return get("--session-id"), "fork", get("--resume")
    if "--resume" in argv:
        return get("--resume"), "resume", None
    return get("--session-id"), "new", None


def resume_argv(argv, session):
    """The argv that continues `session` (after a fork or a first turn, the next process resumes it)."""
    out, skip = [], 0
    for a in argv:
        if skip:
            skip -= 1
            continue
        if a in ("--session-id", "--resume"):
            skip = 1
            continue
        if a == "--fork-session":
            continue
        out.append(a)
    at = out.index("-p") + 1 if "-p" in out else 1
    return out[:at] + ["--resume", session] + out[at:]


def claude_home(env=None):
    return Path((env or os.environ).get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude"))


def session_file(session, env=None):
    """Claude Code's file of a session (<config>/projects/<folder>/<id>.jsonl), or None while there is none."""
    if not session or not re.match(r"^[0-9a-fA-F-]{8,64}$", session):
        return None
    for f in (claude_home(env) / "projects").glob("*/%s.jsonl" % session):
        return f
    return None


def file_stamp(path):
    try:
        s = os.stat(str(path))
        return (s.st_size, s.st_mtime_ns)
    except (OSError, TypeError):
        return None


def context_of(usage):
    """How many tokens a request's context held, from one assistant message's usage."""
    if not isinstance(usage, dict):
        return 0
    return sum(int(usage.get(k) or 0) for k in ("input_tokens", "cache_read_input_tokens",
                                                 "cache_creation_input_tokens"))


class LiveProcess:
    """One running `claude -p --input-format stream-json`: its events read on a thread into a queue."""

    def __init__(self, session, argv, env, cwd, sig, card=None, conversation=None, log=None, clock=time.monotonic):
        self.session, self.argv, self.env, self.cwd, self.sig = session, list(argv), dict(env or {}), cwd, sig
        self.card, self.conversation, self.log = card, conversation, log
        self.clock = clock
        self.proc = None
        self.events = queue.Queue()
        self.turn_lock = threading.Lock()
        self.busy = False
        self.used = clock()
        self.started_at = None
        self.stamp = None       # the session file's (size, mtime) after this process's last turn
        self.context = 0
        self.window = None
        self.turns = 0
        self.ended = False

    def start(self):
        err = open(str(self.log), "a") if self.log else subprocess.DEVNULL
        try:
            self.proc = subprocess.Popen(self.argv, cwd=str(self.cwd), env=self.env, stdin=subprocess.PIPE,
                                         stdout=subprocess.PIPE, stderr=err, universal_newlines=True, bufsize=1,
                                         start_new_session=True)
        finally:
            if err is not subprocess.DEVNULL:
                err.close()
        self.started_at = self.clock()
        # Named beside its card's registry while it runs, so ending the card's work ends it too (flowres.ended).
        beside = flowres.beside(self.card, self.proc.pid) if self.card and Path(self.card).is_dir() else None
        threading.Thread(target=self._read, args=(beside,), daemon=True).start()
        return self

    def _read(self, beside=None):
        proc = self.proc
        try:
            for raw in iter(proc.stdout.readline, ""):
                self.events.put(raw)
        except (OSError, ValueError):
            pass
        self.events.put(None)
        if beside is not None:
            proc.wait()
            beside.release()

    def alive(self):
        return self.proc is not None and self.proc.poll() is None and not self.ended

    def write(self, obj_or_line):
        line = obj_or_line if isinstance(obj_or_line, str) else json.dumps(obj_or_line) + "\n"
        self.proc.stdin.write(line if line.endswith("\n") else line + "\n")
        self.proc.stdin.flush()

    def interrupt(self):
        try:
            self.write({"type": "control_request", "request_id": "flow-%s" % uuid.uuid4().hex[:8],
                        "request": {"subtype": "interrupt"}})
            return True
        except (OSError, ValueError, AttributeError):
            return False

    def close(self, wait=CLOSE_S):
        """Ends the process cleanly: its input closed, so it finishes and exits; the session stays on disk."""
        self.ended = True
        p = self.proc
        if p is None or p.poll() is not None:
            return
        try:
            p.stdin.close()
        except (OSError, ValueError):
            pass
        try:
            p.wait(timeout=wait)
        except subprocess.TimeoutExpired:
            self.kill()

    def kill(self):
        self.ended = True
        p = self.proc
        if p is None or p.poll() is not None:
            return
        try:
            os.killpg(p.pid, signal.SIGTERM)
        except OSError:
            p.terminate()
        try:
            p.wait(timeout=3)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()


class Manager:
    """The live processes of one `flow home`, by agent session id."""

    def __init__(self, settings_fn, logs=None, clock=time.monotonic, hang_s=HANG_S):
        self.settings_fn = settings_fn
        self.logs = Path(logs) if logs else None
        self.clock = clock
        self.hang_s = hang_s
        self.procs = {}
        self.lock = threading.RLock()
        self.server = None
        self.path = None
        self.stats = {"turns": 0, "started": 0, "reused": 0, "fallbacks": 0, "closed": {}}
        self.on_turn = None     # tests: called with (session, the moment a message reached the process)
        self.last = {}          # (card, conversation) -> the argv, env and folder its last turn ran with

    def conf(self):
        return settings(self.settings_fn() if callable(self.settings_fn) else self.settings_fn)

    # ------------------------------------------------------------------------------------------ the socket

    def serve(self, path):
        """Serves bin/flow's turns on a Unix socket at `path` (only this user may open it)."""
        path = Path(path)
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if path.parent.stat().st_uid != os.getuid():
            raise OSError("the folder for live sessions belongs to someone else")
        os.chmod(str(path.parent), 0o700)
        if path.exists() or path.is_symlink():
            path.unlink()
        srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        srv.bind(str(path))
        os.chmod(str(path), 0o600)
        srv.listen(32)
        self.server, self.path = srv, path
        threading.Thread(target=self._accept, daemon=True).start()
        return path

    def _accept(self):
        while self.server is not None:
            try:
                conn, _ = self.server.accept()
            except OSError:
                return
            threading.Thread(target=self._conn, args=(conn,), daemon=True).start()

    def _conn(self, conn):
        f = conn.makefile("rw", encoding="utf-8", newline="\n")
        lock = threading.Lock()

        def out(obj):
            with lock:
                try:
                    f.write(json.dumps(obj) + "\n")
                    f.flush()
                except (OSError, ValueError):
                    pass
        try:
            raw = f.readline()
            req = json.loads(raw) if raw.strip() else {}
            op = req.get("op")
            if op == "turn":
                state = {"lp": None, "gone": False}

                def control():
                    # Later lines on the connection: an interrupt (Ctrl+C, the app's Stop); the connection closing
                    # mid-turn (the command was killed) stops the turn too.
                    for line in iter(f.readline, ""):
                        try:
                            msg = json.loads(line)
                        except ValueError:
                            continue
                        if msg.get("op") == "interrupt" and state["lp"] is not None:
                            state["lp"].interrupt()
                    state["gone"] = True
                    if state["lp"] is not None and state["lp"].busy:
                        state["lp"].interrupt()
                threading.Thread(target=control, daemon=True).start()
                end = self.turn(req, out, state)
                out(dict(end, type="flow_live", event="end"))
            elif op == "warm":
                out({"type": "flow_live", "event": "warm", "started": self.warm(req)})
            elif op == "status":
                out({"type": "flow_live", "event": "status", "live": self.status()})
            else:
                out({"type": "flow_live", "event": "error", "message": "unknown op"})
        except (OSError, ValueError) as e:
            out({"type": "flow_live", "event": "error", "message": str(e)})
        finally:
            try:
                f.close()
                conn.close()
            except OSError:
                pass

    # ------------------------------------------------------------------------------------------ processes

    def _log(self, session):
        if not self.logs:
            return None
        self.logs.mkdir(parents=True, exist_ok=True)
        return self.logs / ("live-%s.log" % session)

    def _start(self, session, argv, env, cwd, sig, card, conversation):
        lp = LiveProcess(session, argv, env, cwd, sig, card, conversation, self._log(session), self.clock).start()
        self.stats["started"] += 1
        self.procs[session] = lp
        self._cap(keep=session)
        return lp

    def _current(self, lp):
        """Whether a running process may take the next turn of its session: alive, and its session file unchanged
        since its last turn (else someone else wrote the session, and this process's view of it is old)."""
        if not lp.alive():
            return False
        if lp.stamp is not None and file_stamp(session_file(lp.session, lp.env)) != lp.stamp:
            return False
        return True

    def get(self, req, fork_ok=True):
        """The process for a turn (made when there is none that fits): (process, forked-to session or None)."""
        argv, env, cwd = req["argv"], req.get("env") or dict(os.environ), req.get("cwd") or os.getcwd()
        session, how, parent = session_arg(argv)
        sig = signature(argv, env, cwd)
        with self.lock:
            if how == "fork":
                lp = self.procs.get(session)
                if lp is None or not lp.alive():
                    lp = self._start(session, argv, env, cwd, sig, req.get("card"), req.get("conversation"))
                return lp, None
            lp = self.procs.get(session)
            if lp is not None and lp.busy and req.get("fork") and fork_ok:
                # Another conversation is answering in this session (an item of the same pass): the message goes
                # to a copy of it, which becomes its own session from now on (a session not yet written, its first
                # answer still coming, is started afresh under the new id: the message carries its opening).
                new = req["fork"]
                fargv = resume_argv(argv, session)
                at = fargv.index("--resume")
                if session_file(session, env) is not None:
                    fargv = fargv[:at + 2] + ["--fork-session", "--session-id", new] + fargv[at + 2:]
                else:
                    fargv = fargv[:at] + ["--session-id", new] + fargv[at + 2:]
                return self._start(new, fargv, env, cwd, signature(fargv, env, cwd), req.get("card"),
                                   req.get("conversation")), new
            if lp is not None and not lp.busy and (lp.sig != sig or not self._current(lp)):
                self.stats["closed"]["replaced"] = self.stats["closed"].get("replaced", 0) + 1
                self.procs.pop(session, None)
                threading.Thread(target=lp.close, daemon=True).start()
                lp = None
            if lp is None:
                if how == "new" and session_file(session, env) is not None:
                    argv = resume_argv(argv, session)
                lp = self._start(session, argv, env, cwd, sig, req.get("card"), req.get("conversation"))
            else:
                self.stats["reused"] += 1
            return lp, None

    def warm(self, req):
        """Starts the process a conversation's next turn will use, with no message (so no tokens): the start is paid
        while the person types. `argv` names it, or without one, `card` and `conversation` do: the process its last
        turn ran in, started again when it was closed. Returns whether it started one."""
        if not self.conf()["enabled"] or (req.get("card") and flowres.ending(req["card"])):
            return False
        if not req.get("argv"):
            with self.lock:
                last = self.last.get((req.get("card"), req.get("conversation"))) or self.remembered(
                    req.get("card"), req.get("conversation"))
            if not last:
                return False
            req = dict(req, argv=last["argv"], env=last["env"], cwd=last["cwd"])
        session, how, _ = session_arg(req["argv"])
        with self.lock:
            lp = self.procs.get(session)
            if lp is not None and lp.alive():
                lp.used = self.clock()
                return False
        lp, _ = self.get(req, fork_ok=False)
        lp.used = self.clock()
        return True

    # ------------------------------------------------------------------------------------------ a turn

    def turn(self, req, out, state=None):
        """Sends one message and passes the turn's events to `out` (raw stream-json lines, as {"line": ...}), until
        its result. A process that fails before it answered anything is replaced once, and the message goes to the
        new one. Returns {code, context, window, live, fell_back, session, stopped}."""
        state = state if state is not None else {"lp": None, "gone": False}
        self.stats["turns"] += 1
        message = req["message"]
        lp, forked = self.get(req)
        if forked:
            out({"type": "flow_live", "event": "forked", "session": forked})
        with lp.turn_lock:
            lp.busy = True
            state["lp"] = lp
            try:
                end = self._run(lp, req, message, out, state)
            finally:
                lp.busy = False
                lp.used = self.clock()
                state["lp"] = None
        if req.get("card") and req.get("conversation"):
            # How to start this conversation's process again once it is closed (warm without argv).
            ran = state.get("ran") or lp
            self.remember(req["card"], req["conversation"],
                          {"argv": resume_argv(ran.argv, ran.session), "env": ran.env, "cwd": ran.cwd})
        return end

    def remember(self, card, conversation, last):
        """Keeps how to start a conversation's process again: here, and in the card's LAST_FILE for after a restart
        (its argv, folder, and the environment that signs it, less anything that looks like a secret)."""
        with self.lock:
            self.last[(card, conversation)] = last
            path = Path(card) / LAST_FILE
            try:
                kept = json.loads(path.read_text()) if path.exists() else {}
            except (OSError, ValueError):
                kept = {}
            env = {k: v for k, v in signed_env(last["env"]).items() if not SECRET_NAME.search(k)}
            kept[conversation] = {"argv": last["argv"], "cwd": str(last["cwd"]), "env": env}
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_name(path.name + ".tmp")
                fd = os.open(str(tmp), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w") as f:
                    f.write(json.dumps(kept, indent=1) + "\n")
                os.replace(str(tmp), str(path))
            except OSError:
                pass  # a head start only: without it, the first message after a restart starts its process

    def remembered(self, card, conversation):
        """How a conversation's process ran before flow home restarted (remember), or None: its environment is this
        flow home's, with the saved values that sign it (a secret's name never saved comes from here, as before)."""
        if not card or not conversation:
            return None
        try:
            saved = json.loads((Path(card) / LAST_FILE).read_text()).get(conversation)
        except (OSError, ValueError, AttributeError):
            return None
        if not isinstance(saved, dict) or not isinstance(saved.get("argv"), list) or not saved["argv"]:
            return None
        env = {k: v for k, v in os.environ.items() if k not in signed_env(os.environ) or SECRET_NAME.search(k)}
        env.update({k: str(v) for k, v in (saved.get("env") or {}).items() if not SECRET_NAME.search(k)})
        last = {"argv": [str(a) for a in saved["argv"]], "env": env, "cwd": str(saved.get("cwd") or card)}
        self.last[(card, conversation)] = last
        return last

    def _run(self, lp, req, message, out, state, retried=False):
        # Anything left over from before (there should be nothing between turns) is not this turn's.
        while True:
            try:
                left = lp.events.get_nowait()
            except queue.Empty:
                break
            if left is None:
                lp.ended = True
                break
        if not lp.alive():
            return self._retry(lp, req, message, out, state, retried, "the process had ended")
        try:
            lp.write(message)
        except (OSError, ValueError):
            return self._retry(lp, req, message, out, state, retried, "the process did not take the message")
        if self.on_turn:
            self.on_turn(lp.session, time.monotonic())
        began, answered, stopped, echo_dropped = False, False, False, False
        result = None
        while True:
            try:
                raw = lp.events.get(timeout=None if began else self.hang_s)
            except queue.Empty:
                lp.kill()
                return self._retry(lp, req, message, out, state, retried, "the process did not start the turn")
            if raw is None:
                lp.ended = True
                if not answered:
                    return self._retry(lp, req, message, out, state, retried, "the process ended")
                return {"code": 1, "context": lp.context, "window": lp.window, "live": True, "fell_back": retried,
                        "session": lp.session, "stopped": False, "error": "the agent ended before it finished"}
            try:
                ev = json.loads(raw)
            except ValueError:
                if raw.strip():
                    out({"line": raw})
                continue
            if not isinstance(ev, dict):
                continue
            kind = ev.get("type")
            if kind == "control_response":
                stopped = True
                continue
            if kind == "user" and not echo_dropped and not answered and not tool_result(ev):
                # The message itself, repeated back (--replay-user-messages): the process took it. The hang watch
                # runs on until the agent itself says something.
                echo_dropped = True
                continue
            began = True
            if kind in ("assistant", "stream_event"):
                answered = True
            if kind == "assistant":
                usage = (ev.get("message") or {}).get("usage")
                if context_of(usage):
                    lp.context = context_of(usage)
            out({"line": raw})
            if kind == "result":
                result = ev
                break
        lp.turns += 1
        for model in (result.get("modelUsage") or {}).values():
            if isinstance(model, dict) and model.get("contextWindow"):
                lp.window = int(model["contextWindow"])
        threading.Thread(target=self._settle, args=(lp, lp.turns), daemon=True).start()
        interrupted = stopped and result.get("subtype") == "error_during_execution"
        code = EXIT_STOPPED if interrupted else (1 if result.get("is_error") else 0)
        return {"code": code, "context": lp.context, "window": lp.window, "live": True, "fell_back": retried,
                "session": lp.session, "stopped": interrupted}

    def _retry(self, lp, req, message, out, state, retried, why):
        """The process failed before it answered: once, a fresh process resumes the session and gets the message
        (what a turn did before live sessions), unseen by the person."""
        with self.lock:
            if self.procs.get(lp.session) is lp:
                self.procs.pop(lp.session, None)
        lp.kill()
        if lp.card and flowres.ending(lp.card):
            # Stopped with the rest of its card's work (a merge, Mark done, a delete): it never starts again.
            return {"code": EXIT_STOPPED, "context": lp.context, "window": lp.window, "live": True, "fell_back": retried,
                    "session": lp.session, "stopped": True}
        if retried:
            return {"code": 1, "context": 0, "window": None, "live": True, "fell_back": True, "session": lp.session,
                    "stopped": False, "error": "the agent could not start: %s" % why}
        self.stats["fallbacks"] += 1
        out({"type": "flow_live", "event": "fallback", "why": why})
        argv = lp.argv
        if session_file(lp.session, lp.env) is not None:
            argv = resume_argv(argv, lp.session)
        with self.lock:
            fresh = self._start(lp.session, argv, lp.env, lp.cwd, lp.sig, lp.card, lp.conversation)
        with fresh.turn_lock:
            fresh.busy = True
            state["lp"] = state["ran"] = fresh
            try:
                return self._run(fresh, req, message, out, state, retried=True)
            finally:
                fresh.busy = False
                fresh.used = self.clock()

    def _settle(self, lp, turns):
        """Records the session file as this process left it, once Claude has finished writing it."""
        path, last = None, None
        for _ in range(20):
            path = path or session_file(lp.session, lp.env)
            now = file_stamp(path)
            if now is not None and now == last:
                break
            last = now
            time.sleep(0.05)
        if lp.turns == turns and not lp.busy:
            lp.stamp = last

    def interrupt(self, session):
        lp = self.procs.get(session)
        return bool(lp and lp.busy and lp.interrupt())

    def end(self, session, why="ended"):
        with self.lock:
            lp = self.procs.pop(session, None)
        if lp is None:
            return False
        self.stats["closed"][why] = self.stats["closed"].get(why, 0) + 1
        lp.close()
        return True

    # ------------------------------------------------------------------------------------------ lifecycle

    def _cap(self, keep=None):
        cap = max(1, int(self.conf()["max_live"]))
        idle = sorted((lp for s, lp in self.procs.items() if not lp.busy and s != keep), key=lambda lp: lp.used)
        while len(self.procs) > cap and idle:
            lp = idle.pop(0)
            self.procs.pop(lp.session, None)
            self.stats["closed"]["cap"] = self.stats["closed"].get("cap", 0) + 1
            threading.Thread(target=lp.close, daemon=True).start()

    def tick(self, holders=None):
        """Once a second: closes processes idle past the timeout, and an idle one whose conversation a terminal took
        (`holders(card, conversation)` lists the registry's entries holding it)."""
        conf = self.conf()
        now = self.clock()
        with self.lock:
            items = list(self.procs.items())
        for session, lp in items:
            if lp.busy:
                continue
            if not lp.alive():
                with self.lock:
                    if self.procs.get(session) is lp:
                        self.procs.pop(session, None)
                continue
            if now - lp.used > conf["idle_minutes"] * 60:
                self.end(session, "idle")
                continue
            if holders and lp.card and lp.conversation:
                try:
                    taken = [h for h in holders(lp.card, lp.conversation)
                             if (h.get("where") or {}).get("kind") == "terminal"]
                except (OSError, ValueError):
                    taken = []
                if taken:
                    self.end(session, "terminal")

    def status(self):
        with self.lock:
            return [{"session": s, "busy": lp.busy, "alive": lp.alive(), "turns": lp.turns, "context": lp.context,
                     "idle_s": int(self.clock() - lp.used), "conversation": lp.conversation}
                    for s, lp in self.procs.items()]

    def close(self):
        srv, self.server = self.server, None
        if srv is not None:
            try:
                srv.close()
            except OSError:
                pass
            try:
                self.path.unlink()
            except OSError:
                pass
        with self.lock:
            items = list(self.procs.values())
            self.procs.clear()
        threads = [threading.Thread(target=lp.close, daemon=True) for lp in items]
        for th in threads:
            th.start()
        for th in threads:
            th.join(timeout=CLOSE_S + 4)


def tool_result(ev):
    content = (ev.get("message") or {}).get("content")
    return isinstance(content, list) and any(isinstance(c, dict) and c.get("type") == "tool_result" for c in content)


# ---------------------------------------------------------------------------------------------- the client


class LiveTurn:
    """A turn handed to `flow home`'s manager, read by run_turn as it read the spawned Claude: `stdout` gives the
    turn's stream-json lines, wait() its exit code, send_signal(SIGINT) interrupts it (the process stays up)."""

    def __init__(self, sock, request):
        self.sock = sock
        self.request = request
        self.returncode = None
        self.pid = None
        self.end = {}
        self._f = sock.makefile("rw", encoding="utf-8", newline="\n")
        self._f.write(json.dumps(request) + "\n")
        self._f.flush()
        self.stdout = self

    def readline(self):
        while True:
            try:
                raw = self._f.readline()
            except (OSError, ValueError):
                raw = ""
            if not raw:
                if self.returncode is None:
                    self.returncode = 1
                    self.end = dict(self.end, error=self.end.get("error") or "flow home went away mid-turn")
                return ""
            try:
                obj = json.loads(raw)
            except ValueError:
                continue
            if obj.get("type") != "flow_live":
                return raw if "line" not in obj else obj["line"] if obj["line"].endswith("\n") else obj["line"] + "\n"
            ev = obj.get("event")
            if ev == "end":
                self.end = obj
                self.returncode = int(obj.get("code") or 0)
                return ""
            if ev == "forked":
                self.end["forked"] = obj.get("session")
            elif ev == "fallback":
                self.end["fallback"] = obj.get("why")
            elif ev == "error":
                self.end["error"] = obj.get("message")

    def __iter__(self):
        return iter(self.readline, "")

    def poll(self):
        return self.returncode

    def wait(self, timeout=None):
        while self.returncode is None:
            if self.readline() == "" and self.returncode is None:
                self.returncode = 1
        return self.returncode

    def send_signal(self, sig):
        try:
            self._f.write(json.dumps({"op": "interrupt"}) + "\n")
            self._f.flush()
        except (OSError, ValueError):
            pass

    def kill(self):
        self.send_signal(signal.SIGINT)
        try:
            self.sock.close()
        except OSError:
            pass
        if self.returncode is None:
            self.returncode = EXIT_STOPPED


def connect(path=None, timeout=1.0):
    """A connection to the manager at FLOW_SESSIONS_SOCK, or None when there is no live session service."""
    path = path or os.environ.get("FLOW_SESSIONS_SOCK")
    if not path or not os.path.exists(path):
        return None
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        s.connect(path)
    except OSError:
        s.close()
        return None
    s.settimeout(None)
    return s


def live_turn(argv, env, cwd, message, card=None, conversation=None, kind=None, fork=None):
    """Hands one turn to the manager: a LiveTurn, or None when there is none (the caller starts Claude itself)."""
    s = connect()
    if s is None:
        return None
    try:
        return LiveTurn(s, {"op": "turn", "argv": list(argv), "env": dict(env), "cwd": str(cwd), "message": message,
                            "card": str(card) if card else None, "conversation": conversation, "kind": kind,
                            "fork": fork, "pid": os.getpid()})
    except OSError:
        return None


def warm_live(argv, env, cwd, card=None, conversation=None):
    """Asks the manager to start the process a conversation's next turn will use (no message): the one `argv` names,
    or with none, the one `conversation`'s last turn ran in. Never fails."""
    s = connect()
    if s is None:
        return False
    try:
        f = s.makefile("rw", encoding="utf-8", newline="\n")
        f.write(json.dumps({"op": "warm", "argv": list(argv) if argv else None, "env": dict(env) if env else None,
                            "cwd": str(cwd) if cwd else None, "card": str(card) if card else None,
                            "conversation": conversation}) + "\n")
        f.flush()
        s.settimeout(30)
        line = f.readline()
        return bool(json.loads(line).get("started")) if line else False
    except (OSError, ValueError):
        return False
    finally:
        s.close()


# ---------------------------------------------------------------------------------------------- prepared turns


class Prepared:
    """Turn commands started before the person sends (`bin/flow <kind> --turn` with FLOW_TURN_AWAIT=1), one per
    conversation: each has loaded bin/flow and done its turn's reads, and waits for the message on its stdin. take()
    hands one over for a message, or None when there is none (the caller starts the command as before)."""

    def __init__(self, max_fn, clock=time.monotonic):
        self.max_fn = max_fn
        self.clock = clock
        self.waiting = {}   # key -> (proc, started, log, env)
        self.lock = threading.Lock()

    def start(self, key, argv, cwd, env, log):
        """Starts one for `key` unless one is waiting already. Returns whether it started one."""
        with self.lock:
            have = self.waiting.get(key)
            if have and have[0].poll() is None:
                return False
            Path(log).parent.mkdir(parents=True, exist_ok=True)
            with open(str(log), "w") as err:
                proc = subprocess.Popen(argv, cwd=str(cwd), env=dict(env, FLOW_TURN_AWAIT="1"),
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err,
                                        universal_newlines=True, start_new_session=True)
            self.waiting[key] = (proc, self.clock(), Path(log), dict(env))
            gone = self._over()
        for proc in gone:
            end_waiting(proc)
        return True

    def take(self, key):
        """The command waiting for `key`'s message: (process, its log, the environment it started with), or None."""
        with self.lock:
            have = self.waiting.pop(key, None)
        if not have:
            return None
        if have[0].poll() is not None:
            return None
        return have[0], have[2], have[3]

    def drop(self, key):
        with self.lock:
            have = self.waiting.pop(key, None)
        if have:
            end_waiting(have[0])

    def _over(self):
        cap = max(0, int(self.max_fn()))
        gone = []
        while len(self.waiting) > cap:
            key = min(self.waiting, key=lambda k: self.waiting[k][1])
            gone.append(self.waiting.pop(key)[0])
        return gone

    def tick(self, idle_s):
        """Ends the ones nobody sent a message to for `idle_s`, and forgets the ones that ended."""
        with self.lock:
            old = [k for k, v in self.waiting.items() if v[0].poll() is not None or self.clock() - v[1] > idle_s]
            gone = [self.waiting.pop(k)[0] for k in old]
        for proc in gone:
            end_waiting(proc)

    def close(self):
        with self.lock:
            gone = [v[0] for v in self.waiting.values()]
            self.waiting.clear()
        for proc in gone:
            end_waiting(proc)


# What a message may change of a prepared command's environment (prepared_turn applies it): the intent it carries out
# (lib/flowres.py) and the browser it may drive. Any other difference means it was prepared for something else.
MESSAGE_ENV = ("FLOW_INTENT", "FLOW_BY", "FLOW_INTENT_AT", "FLOW_BROWSER", "FLOW_CDP_ENDPOINT")


def env_diff(before, now):
    """What changed from environment `before` to `now`: {name: value, or None when it went}."""
    out = {k: v for k, v in now.items() if before.get(k) != v}
    out.update({k: None for k in before if k not in now})
    return out


def socket_path():
    """Where this flow home serves live sessions: a folder of the user's own in the temporary folder (a Unix socket's
    path must stay short), one socket per process."""
    import tempfile
    return Path(tempfile.gettempdir()) / ("flow-%d" % os.getuid()) / ("s%d.sock" % os.getpid())


def end_waiting(proc):
    """A prepared turn nobody sent a message to: its input closed, it ends without doing anything."""
    try:
        proc.stdin.close()
    except (OSError, ValueError):
        pass
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()


def await_message(stream=None):
    """In a prepared turn command: the message the person sent, as {args: the turn's arguments for it (--message-file,
    attachments...), env: what changed of the environment (env_diff, MESSAGE_ENV only)}, or None when the command was
    ended without one."""
    stream = stream or __import__("sys").stdin
    line = stream.readline()
    if not line.strip():
        return None
    try:
        got = json.loads(line)
    except ValueError:
        return None
    return got if isinstance(got, dict) else None
