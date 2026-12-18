"""A command's line to the card's owner in `flow home`, when the service runs here (design.md section 43).

A flow command in a terminal behaves the same with and without the service: the same library functions decide
(lib/flownotes.py, lib/flowintent.py, lib/flowres.py); only the transport differs. With the service, a command
  - reports what it does (report): fire and forget, from a sender thread that gathers lines and gives up after
    REPORT_TIMEOUT_S, so a slow or missing service never slows the command;
  - asks the owner to write a record the person shares with Flow (call), so the card has one writer;
Without it (client() is None, or a call fails) the command writes under the files' own short locks.

A command the service itself started for an intent (FLOW_INTENT) or for one of its routes (FLOW_OWNER_CALL) never
asks it to write: that is the owner already. It still reports. Standard library only."""
import json
import os
import queue
import threading
import urllib.error
import urllib.request

REPORT_TIMEOUT_S = 0.3
CALL_TIMEOUT_S = 10
FLUSH_S = 0.1
_client = None
_resolved = False
_lock = threading.Lock()


class Client:
    def __init__(self, port, token):
        self.base = "http://127.0.0.1:%d" % int(port)
        self.token = token
        self.lines = queue.Queue()
        self.sender = None

    def _request(self, method, path, body=None, timeout=CALL_TIMEOUT_S):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={"Authorization": "Bearer " + self.token,
                                              "Content-Type": "application/json", "X-Flow-Intents": "1"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode() or "{}"
        return json.loads(raw)

    def call(self, card, kind, args, intent_id=None):
        """Asks the card's owner to carry out a records-only intent; its answer, or None when the service could not
        be reached or this command is the owner's own (the caller then writes itself)."""
        if inside_owner():
            return None
        try:
            return self._request("POST", "/api/tasks/%s/intents" % card,
                                 {"id": intent_id, "kind": kind, "args": args, "from": "terminal"})
        except (OSError, ValueError, urllib.error.URLError):
            return None

    def report(self, card, line):
        """Tells the owner what a command does now, without waiting."""
        self.lines.put((card, line))
        if self.sender is None or not self.sender.is_alive():
            self.sender = threading.Thread(target=self._send, daemon=True, name="flow-report")
            self.sender.start()

    def _send(self):
        while True:
            try:
                first = self.lines.get(timeout=5)
            except queue.Empty:
                return
            batch = [first]
            try:
                while len(batch) < 50:
                    batch.append(self.lines.get(timeout=FLUSH_S))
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
