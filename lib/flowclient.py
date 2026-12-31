"""A command's line to the card's owner in `flow home`, when the service runs here (design.md section 43).

A flow command in a terminal behaves the same with and without the service: the same library functions decide
(lib/flownotes.py, lib/flowintent.py, lib/flowres.py); only the transport differs. With the service, a command
  - reports what it does (report: POST /api/report, design.md section 46): fire and forget, from a sender thread that
    sends each line at once (with any that came meanwhile) and gives up after REPORT_TIMEOUT_S, so a slow or missing
    service never slows the command; the lines still waiting as it ends get that long to go out (flush);
  - asks the owner to write a record the person shares with Flow (call), so the card has one writer: the owner runs
    the same command for it (its route), and this one prints what that answered (bin/flow owner_write);
Without it (client() is None, or the service can't be reached) the command writes under the files' own short locks.
A refusal from the owner is the command's own; so is an answer that never came (it may have written).

A command the service itself started for an intent (FLOW_INTENT) or for one of its routes (FLOW_OWNER_CALL) never
asks it to write: that is the owner already. It still reports. Standard library only."""
import atexit
import json
import os
import queue
import socket
import threading
import time
import urllib.error
import urllib.request

REPORT_TIMEOUT_S = 0.3
CALL_TIMEOUT_S = 10
# Making room for an app stops other apps, each a `flow stack down` (lib/flowapi.py ROOM_DEADLINE_S, and some to spare).
ROOM_TIMEOUT_S = 150
_client = None
_resolved = False
_lock = threading.Lock()


class Refused(Exception):
    """The owner's answer to a call that it refused ({error, reason?, fields?}, the HTTP status), or no answer in time
    (status None)."""

    def __init__(self, status, answer):
        Exception.__init__(self, str(answer.get("error") or "flow home refused that"))
        self.status = status
        self.reason = answer.get("reason")
        self.fields = answer.get("fields") if isinstance(answer.get("fields"), dict) else {}


class Client:
    def __init__(self, port, token):
        self.base = "http://127.0.0.1:%d" % int(port)
        self.token = token
        self.lines = queue.Queue()
        self.sender = None
        self.flushing = False

    def _request(self, method, path, body=None, timeout=CALL_TIMEOUT_S):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Authorization": "Bearer " + self.token,
                                              "Content-Type": "application/json", "X-Flow-Intents": "1"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode() or "{}"
        return json.loads(raw)

    def call(self, card, kind, args, intent_id=None, timeout=CALL_TIMEOUT_S):
        """Asks the card's owner to carry out a records-only intent; its answer, or None when the service could not
        be reached or this command is the owner's own (the caller then writes itself). Raises Refused when the owner
        answered with a refusal, or did not answer within `timeout`: it may have written, so the caller never writes
        a second time."""
        if inside_owner():
            return None
        try:
            return self._request("POST", "/api/tasks/%s/intents" % card,
                                 {"id": intent_id, "kind": kind, "args": args, "from": "terminal"}, timeout=timeout)
        except urllib.error.HTTPError as e:
            try:
                answer = json.loads(e.read().decode() or "{}")
            except (OSError, ValueError):
                answer = {}
            raise Refused(e.code, answer if isinstance(answer, dict) else {})
        except (OSError, ValueError, urllib.error.URLError) as e:
            if isinstance(e, socket.timeout) or isinstance(getattr(e, "reason", None), socket.timeout):
                raise Refused(None, {"error": "flow home took too long to answer; what you asked may still be saved "
                                              "there, so look before asking again"})
            return None

    def ask(self, card, kind, args, timeout=CALL_TIMEOUT_S):
        """Asks the card's owner for work the person asked for in a conversation (bin/flow edits_kept): it is kept on the
        card and starts once what it needs is free. Unlike `call`, also from a turn the service itself started: this is a
        new request, not the one the turn carries out. Its answer, or None when the service could not be reached."""
        try:
            return self._request("POST", "/api/tasks/%s/intents" % card, {"kind": kind, "args": args, "from": "app"},
                                 timeout=timeout)
        except urllib.error.HTTPError as e:
            try:
                answer = json.loads(e.read().decode() or "{}")
            except (OSError, ValueError):
                answer = {}
            raise Refused(e.code, answer if isinstance(answer, dict) else {})
        except (OSError, ValueError, urllib.error.URLError):
            return None

    def room(self, card, timeout=ROOM_TIMEOUT_S):
        """Asks the service to make room for the card's app, which the command is about to start (POST /api/apps/room,
        lib/flowapi.py app_room): its answer {stopped, full}, or None when it could not be reached, refused, took
        longer than `timeout` or is a Flow from before the route. The command starts the app either way. Also from a
        command the service itself started: nothing of the service waits on this one."""
        try:
            return self._request("POST", "/api/apps/room", {"card": card}, timeout=timeout)
        except (OSError, ValueError, urllib.error.URLError):
            return None

    def report(self, card, line):
        """Tells the owner what a command does now, without waiting."""
        self.lines.put((card, line))
        if self.sender is None or not self.sender.is_alive():
            self.sender = threading.Thread(target=self._send, daemon=True, name="flow-report")
            self.sender.start()
            if not self.flushing:
                self.flushing = True
                atexit.register(self.flush)

    def flush(self, timeout=REPORT_TIMEOUT_S * 2):
        """Lets the reports still waiting go out as the command ends, waiting at most `timeout`: the sender is a
        daemon, and a command that ends right after its last event must not take that event's report with it."""
        deadline = time.time() + timeout
        while (self.lines.unfinished_tasks or 0) > 0 and time.time() < deadline:
            time.sleep(0.01)

    def _send(self):
        while True:
            try:
                first = self.lines.get(timeout=5)
            except queue.Empty:
                return
            # Sent at once, with whatever else came meanwhile (never held back to gather more: the app is waiting).
            batch = [first]
            try:
                while len(batch) < 50:
                    batch.append(self.lines.get_nowait())
            except queue.Empty:
                pass
            by_card = {}
            for card, line in batch:
                by_card.setdefault(card, []).append(line)
            for card, lines in by_card.items():
                try:
                    self._request("POST", "/api/report", {"card": card, "lines": lines}, timeout=REPORT_TIMEOUT_S)
                except (OSError, ValueError, urllib.error.URLError):
                    pass
            for _ in batch:
                self.lines.task_done()


def inside_owner():
    """Whether this command was started by the service for an intent or a route: it never calls back into it."""
    return bool(os.environ.get("FLOW_INTENT") or os.environ.get("FLOW_OWNER_CALL"))


def client(find=None):
    """The client for this machine's service, or None when none runs. `find` is bin/flow's: () -> (port, token) of
    the running service, or None. Looked up once per process."""
    global _client, _resolved
    if os.environ.get("FLOW_NO_OWNER"):
        return None
    with _lock:
        if not _resolved and find is not None:
            _resolved = True
            try:
                found = find()
            except Exception:  # noqa: BLE001 - no service is the same as one that cannot be told
                found = None
            if found and found[0] and found[1]:
                _client = Client(found[0], found[1])
        return _client


def reset():
    """Forgets the looked-up client (tests)."""
    global _client, _resolved
    with _lock:
        _client, _resolved = None, False
