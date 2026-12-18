#!/usr/bin/env python3
"""A watchdog between an agent and an MCP server over stdio (the test pass's browser): no tool call may hang a pass
silently.

    flowmcpwatch.py [--limit TOOL=SECONDS ...] [--default SECONDS] [--task-dir DIR] -- <server command...>

It passes every JSON-RPC line through both ways, and times each tools/call. One still open past its limit gets an
error result at once, which the agent sees and can retry ("The browser did not answer ... Flow restarted it"); the
server is then stopped with every process under it (the browser included) and started again, initialized with the
agent's own `initialize`, so the next call finds a working browser. A late answer from the old server is dropped.

Why: the Playwright MCP's own --timeout-navigation and --timeout-action cover page.goto and actions only. Opening the
browser's first page (browserContext.newPage), a snapshot, or the video recorder have no timeout of their own, and a
browser that never opens its page leaves browser_navigate waiting forever (seen on a Mac with Chrome 159: the browser
up and idle, no page process, the call open for minutes).

With --task-dir, each restart is said on the card: a line appended to the newest logs/test-*.activity.jsonl (the
activity stream lib/flowprogress.py reads: {"t", "text", "kind", "open"}), and kept in <task>/test-browser.json
({"restarts": [{"at", "tool", "waited"}]}).
"""
import json
import os
import queue
import re
import signal
import subprocess
import sys
import threading
import time

DEFAULT_S = 120
# How long the restarted server has to answer its `initialize`.
START_S = 60
# How long the old server's processes have after SIGTERM before SIGKILL.
STOP_S = 3
TEST_ACTIVITY = re.compile(r"^test-\d{8}-\d{6}\.activity\.jsonl$")
HEALTH = "test-browser.json"


def waited_words(seconds):
    """How long it waited, as the card says it: "90 s", "2 min"."""
    seconds = int(round(seconds))
    return "%d s" % seconds if seconds < 120 else "%d min" % round(seconds / 60.0)


def tree(pid):
    """`pid` and every process under it, parents first."""
    try:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True).stdout
    except OSError:
        return [pid]
    kids = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            kids.setdefault(int(parts[1]), []).append(int(parts[0]))
    seen, todo = [], [pid]
    while todo:
        p = todo.pop(0)
        if p in seen:
            continue
        seen.append(p)
        todo += kids.get(p, [])
    return seen


def stop_tree(proc):
    """Stops a server and everything it started (npx, node, the browser and its helpers): the browser runs in a
    process group of its own, so the group alone would leave it behind."""
    pids = tree(proc.pid)
    for sig in (signal.SIGTERM, signal.SIGKILL):
        for p in pids:
            try:
                os.kill(p, sig)
            except OSError:
                pass
        end = time.time() + STOP_S
        while time.time() < end and any(_alive(p) for p in pids):
            time.sleep(0.1)
        if not any(_alive(p) for p in pids):
            break
    try:
        proc.wait(timeout=1)
    except subprocess.TimeoutExpired:
        pass


def _alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    try:  # a zombie child of ours counts as gone
        done, _ = os.waitpid(pid, os.WNOHANG)
        return done == 0
    except ChildProcessError:
        return True
    except OSError:
        return False


class Watch:
    def __init__(self, cmd, limits=None, default=DEFAULT_S, task_dir=None, out=None, clock=time.time):
        self.cmd, self.limits, self.default = cmd, dict(limits or {}), default
        self.task_dir, self.clock = task_dir, clock
        self.out = out or sys.stdout
        self.lock = threading.RLock()
        self.write_lock = threading.Lock()
        self.pending = {}  # client request id -> {"tool", "start", "limit", "gen"}
        self.init = None  # the client's initialize params
        self.initialized = False
        self.gen = 0
        self.proc = None
        self.ready = threading.Event()
        self.closing = False
        self.restarts = 0

    # ---------------------------------------------------------------------------------------------- the server
    def start(self):
        with self.lock:
            self.gen += 1
            gen = self.gen
            self.ready.clear()
            self.proc = subprocess.Popen(self.cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)
            proc = self.proc
        threading.Thread(target=self._read_server, args=(proc, gen), daemon=True).start()
        if self.init is not None:
            # A restart: the agent initialized the first server; this one gets the same, and its answer stays here.
            self._send({"jsonrpc": "2.0", "id": "flow-watch-init-%d" % gen, "method": "initialize",
                        "params": self.init}, proc)
            if not self.ready.wait(START_S):
                return
            if self.initialized:
                self._send({"jsonrpc": "2.0", "method": "notifications/initialized"}, proc)
        else:
            self.ready.set()

    def _send(self, msg, proc=None):
        proc = proc or self.proc
        try:
            proc.stdin.write((json.dumps(msg) + "\n").encode())
            proc.stdin.flush()
        except (OSError, ValueError, AttributeError):
            pass

    def _reply(self, msg):
        with self.write_lock:
            try:
                self.out.write(json.dumps(msg) + "\n")
                self.out.flush()
            except (OSError, ValueError):
                pass

    def _read_server(self, proc, gen):
        for raw in proc.stdout:
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            mid = msg.get("id")
            if mid == "flow-watch-init-%d" % gen:
                self.ready.set()
                continue
            if "method" not in msg and mid is not None:
                with self.lock:
                    call = self.pending.get(mid)
                    if call is None or call["gen"] != gen:
                        continue  # answered already (timed out), or an answer from a server since stopped
                    del self.pending[mid]
            elif gen != self.gen:
                continue  # a notice or a request from a server since stopped
            self._reply(msg)
        # The server ended. Calls still waiting on it will never be answered: they end now, and the next server starts.
        with self.lock:
            if gen != self.gen or self.closing:
                return
            stuck = [mid for mid, c in self.pending.items() if c["gen"] == gen and c["limit"] is not None]
        for mid in stuck:
            self._fail(mid, "The browser stopped. Flow is starting it again: call the tool again.")
        self.restart(None)

    # ----------------------------------------------------------------------------------------------- the agent
    def limit(self, tool, args):
        limit = self.limits.get(tool, self.default)
        if tool == "browser_wait_for" and isinstance(args, dict):
            try:
                limit = max(limit, float(args.get("time") or 0) + 60)
            except (TypeError, ValueError):
                pass
        return limit

    def from_client(self, msg):
        if not isinstance(msg, dict):
            return
        method, mid = msg.get("method"), msg.get("id")
        if method == "initialize":
            self.init = msg.get("params") or {}
        elif method == "notifications/initialized":
            self.initialized = True
        self.ready.wait(START_S)
        if method and mid is not None:
            # Every request the agent sends waits for its answer here; a tool call also against its limit.
            p = msg.get("params") or {}
            tool = str(p.get("name") or "") if method == "tools/call" else None
            with self.lock:
                self.pending[mid] = {"tool": tool, "start": self.clock(), "gen": self.gen, "msg": msg,
                                     "limit": self.limit(tool, p.get("arguments")) if tool is not None else None}
        self._send(msg)

    def _fail(self, mid, text):
        with self.lock:
            self.pending.pop(mid, None)
        self._reply({"jsonrpc": "2.0", "id": mid, "result": {"content": [{"type": "text", "text": text}],
                                                              "isError": True}})

    def check(self):
        """Ends every call open past its limit, and restarts the server under it. Returns the calls it ended."""
        now = self.clock()
        with self.lock:
            late = [(mid, c) for mid, c in self.pending.items()
                    if c["limit"] is not None and now - c["start"] >= c["limit"]]
        if not late:
            return []
        mid, c = late[0]
        waited = now - c["start"]
        self._fail(mid, (
            "The browser did not answer %s for %s, so Flow stopped it and started a new one. The new browser has no "
            "page open, is signed out, and is not recording: open the page again (sign in again if the scenario needs "
            "it), start the scenario's video again if one was recording, and carry on from where you were. If the "
            "same step hangs again, mark the scenario untestable and say the browser stopped answering."
            % (c["tool"], waited_words(waited))))
        with self.lock:
            others = [m for m, o in self.pending.items() if o["gen"] == c["gen"] and o["limit"] is not None]
        for m in others:
            self._fail(m, "The browser was restarted while this call waited (another call hung). Call it again.")
        self.restart(c["tool"], waited)
        return [mid] + others

    def restart(self, tool, waited=None):
        with self.lock:
            if self.closing:
                return
            old = self.proc
            self.gen += 1  # answers from the old server are dropped from here on
        self.restarts += 1
        if tool:
            self.say(tool, waited)
        if old is not None:
            stop_tree(old)
        self.start()
        # Anything else the agent asked the old server (a tools/list) goes to the new one.
        with self.lock:
            again = [(mid, c) for mid, c in self.pending.items() if c["gen"] != self.gen and c["limit"] is None]
            for mid, c in again:
                c["gen"] = self.gen
        for _, c in again:
            self._send(c["msg"])

    def say(self, tool, waited):
        """The restart on the card, in plain words, and in the task's browser health file."""
        if not self.task_dir:
            return
        now = time.time()
        text = "The test browser didn't answer for %s; Flow restarted it" % waited_words(waited)
        logs = os.path.join(self.task_dir, "logs")
        try:
            names = [e for e in os.scandir(logs) if TEST_ACTIVITY.match(e.name)]
            newest = max(names, key=lambda e: e.stat().st_mtime).path if names else None
        except OSError:
            newest = None
        if newest:
            try:
                with open(newest, "a") as f:
                    f.write(json.dumps({"t": now, "text": text, "kind": "error", "open": None}) + "\n")
            except OSError:
                pass
        path = os.path.join(self.task_dir, HEALTH)
        try:
            with open(path) as f:
                health = json.load(f)
        except (OSError, ValueError):
            health = {}
        if not isinstance(health, dict) or not isinstance(health.get("restarts"), list):
            health = {"restarts": []}
        health["restarts"] = (health["restarts"] + [{"at": now, "tool": tool, "waited": round(waited or 0)}])[-20:]
        try:
            tmp = path + ".tmp"
            with open(tmp, "w") as f:
                json.dump(health, f)
            os.replace(tmp, path)
        except OSError:
            pass

    def close(self):
        with self.lock:
            self.closing = True
            proc = self.proc
        if proc is None:
            return
        try:
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            stop_tree(proc)


def main(argv):
    limits, default, task_dir = {}, DEFAULT_S, None
    if "--" not in argv:
        sys.stderr.write(__doc__)
        return 2
    at = argv.index("--")
    opts, cmd = argv[:at], argv[at + 1:]
    i = 0
    while i < len(opts):
        if opts[i] == "--limit":
            name, _, sec = opts[i + 1].partition("=")
            limits[name] = float(sec)
            i += 2
        elif opts[i] == "--default":
            default = float(opts[i + 1])
            i += 2
        elif opts[i] == "--task-dir":
            task_dir = opts[i + 1]
            i += 2
        else:
            sys.stderr.write("flowmcpwatch: unknown option %s\n" % opts[i])
            return 2
    watch = Watch(cmd, limits, default, task_dir)
    try:
        return serve(watch)
    finally:
        watch.close()


def serve(watch):
    watch.start()
    lines = queue.Queue()

    def read_client():
        for raw in sys.stdin:
            lines.put(raw)
        lines.put(None)
    threading.Thread(target=read_client, daemon=True).start()
    while True:
        try:
            raw = lines.get(timeout=1)
        except queue.Empty:
            watch.check()
            continue
        if raw is None:
            break
        try:
            watch.from_client(json.loads(raw))
        except ValueError:
            pass
        watch.check()
    return 0


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    sys.exit(main(sys.argv[1:]))
