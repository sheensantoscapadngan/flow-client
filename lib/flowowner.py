"""The owner of each card's live state, inside `flow home` (design.md section 43).

The service keeps one CardOwner per card. It is the single writer of what the person asks on that card: every intent
(lib/flowintent.py) goes through it, one at a time per card. It knows what runs on the card from the card's registry
(lib/flowres.py holders: commands started here, in a terminal, or by an older Flow alike), bumps the card's `rev`
whenever that or its intents change, pushes the change to whoever listens (subscribe), and starts saved intents once
what they wait for is free (drain).

Starting an intent reserves its resources in the registry before its command is even up (a claim the service holds,
`r-<intent>`), so nothing slips in between; the command takes them over as it starts (it runs with FLOW_INTENT set).
A saved intent keeps a waiting claim, so a command started in a terminal takes its turn after it, as the person asked
first. The service watches what runs every POLL_S and reacts at once to the processes it started itself.

What it does not own yet: state.json (Task.save's read-merge-write) and the agents' working files."""
import collections
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import flowintent
import flowreasons
import flowres

POLL_S = 0.25
# A card nothing has happened on for this long is forgotten (its owner is made again when asked).
IDLE_S = 600
APPLIED_KEEP = 200


class CardOwner:
    def __init__(self, name, folder):
        self.name = name
        self.dir = Path(folder)
        self.lock = threading.RLock()
        self.rev = 0
        self.applied = collections.deque(maxlen=APPLIED_KEEP)
        self.subscribers = set()
        self.sig = None
        self.work = {}      # intent id -> Work, for intents carried out now
        self.waiting = {}   # intent id -> flowres.Claim of a saved intent (its place in line)
        self.items = []     # the card's intents (intents.json), oldest first
        self.used = time.time()

    def find(self, intent_id):
        return next((i for i in self.items if i.get("id") == intent_id), None)


class Work:
    def __init__(self, intent, claim):
        self.intent = intent
        self.claim = claim
        self.proc = None
        self.pid = None
        self.thread = None
        self.done = False
        self.code = None
        self.error = None


class Owner:
    def __init__(self, api, poll=POLL_S):
        self.api = api
        self.poll = poll
        self.cards = {}
        self._lock = threading.Lock()
        self._watcher = None
        self._stop = threading.Event()

    # ------------------------------------------------------------------------------------------- cards

    def card(self, name):
        """The owner of card `name`, made (and its saved intents put back in line) the first time it is asked for."""
        d = self.api.task_dir(name)
        with self._lock:
            c = self.cards.get(name)
            if c is None:
                c = self.cards[name] = CardOwner(name, d)
                fresh = True
            else:
                fresh = False
        c.used = time.time()
        if fresh:
            with c.lock:
                self._load(c)
        self._watch()
        return c

    def _load(self, c):
        """The card's intents from intents.json, with the old show-queue.json made into intents once; each saved one
        takes its place in line again, and one carried out by a service that is gone counts as ended."""
        with flowintent.locked(c.dir):
            items = flowintent.load(c.dir)
            items += flowintent.migrate_show_queue(c.dir)
            live = {h.get("intent") for h in flowres.holders(c.dir) if h.get("intent")}
            for i in items:
                if i.get("state") in ("starting", "running") and i["id"] not in live:
                    i["state"] = "done"
            flowintent.save(c.dir, items)
        c.items = items
        if flowintent.order(items):
            self.drain(c.name)

    def _save(self, c):
        with flowintent.locked(c.dir):
            flowintent.save(c.dir, c.items)

    def scopes(self, c):
        return self.api.res_scopes(c.dir)

    def _hold_place(self, c, intent):
        """A waiting claim for a saved intent: its place in line, which commands started elsewhere respect."""
        if intent["id"] in c.waiting:
            return c.waiting[intent["id"]]
        k = flowintent.KINDS[intent["kind"]]
        claim = flowres.Claim(flowres.card_of(c.dir), c.dir, k.wants(intent.get("args") or {}),
                              {"code": what_of(intent["kind"])}, by=intent.get("by") or "you", intent=intent["id"],
                              reserve=True, scopes=self.scopes(c), extra={"kind": intent["kind"]})
        claim.entry["created"] = intent.get("created_ns") or claim.entry["created"]
        c.waiting[intent["id"]] = claim
        return claim

    # ------------------------------------------------------------------------------------------- intents

    def intent(self, name, body, source="app", by="you"):
        """POST /api/tasks/<task>/intents {id?, kind, args}: the person's request, done at once, started at once, or
        saved until what it waits for is free. Answers {id, state, rev, ...}: done (with `result`), started (with its
        `entry`), saved (with `waits` and its `reason` code), or not_needed (with its `reason`)."""
        body = body if isinstance(body, dict) else {}
        kind_name = body.get("kind")
        k = flowintent.KINDS.get(kind_name)
        if k is None:
            raise flowreasons.Refusal("failed.unknown_kind")
        iid = body.get("id") or flowintent.new_id()
        if not isinstance(iid, str) or not flowintent.ID.match(iid):
            raise flowreasons.Refusal("failed.bad_request")
        try:
            args = k.check(body.get("args"))
        except ValueError as e:
            raise self.api_error(400, str(e))
        if not k.card:
            return self._machine(k, iid, args)
        c = self.card(name)
        with c.lock:
            known = c.find(iid)
            if known is not None:
                return self.answer(c, known)
            intent = flowintent.make(kind_name, args, by=by, source=source, intent_id=iid)
            if kind_name == "stop":
                return self._stop_all(c, intent)
            if kind_name == "intent.cancel":
                return self.cancel(name, args["intent"], iid)
            if k.records_only:
                return self._records(c, k, intent)
            merged = flowintent.merge_into(c.items, intent)
            if merged is not None:
                self._save(c)
                return dict(self.answer(c, merged), merged=True, id=merged["id"], asked=iid)
            if len([i for i in c.items if i.get("state") == "saved"]) >= flowintent.MAX_SAVED:
                raise flowreasons.Refusal("failed.too_many", of=flowintent.MAX_SAVED)
            moot = k.revalidate(self.api, name, args)
            if moot:
                intent.update(state="not_needed", reason=flowreasons.public(*moot))
                c.items.append(intent)
                self._changed(c)
                return self.answer(c, intent)
            c.items.append(intent)
            claim = self._hold_place(c, intent)
            found = claim.try_take()
            if not found:
                self._start(c, intent, claim)
            else:
                self._waits(c, intent, claim)
            self._changed(c)
            return self.answer(c, intent)

    def api_error(self, code, message, reason=None):
        import flowapi
        return flowapi.ApiError(code, message, reason)

    def _machine(self, k, iid, args):
        method, path, body = k.request("", args)
        code, obj = self.api.route(method, path, {}, body)
        return {"id": iid, "state": "done", "result": obj}

    def _records(self, c, k, intent):
        """A records-only intent: written now, under the card's lock (the single writer of its records)."""
        method, path, body = k.request(c.name, intent["args"])
        try:
            code, obj = self.api.route(method, path, {}, body)
        except Exception as e:  # noqa: BLE001 - recorded as failed, then answered as the error it is
            intent.update(state="failed", reason=reason_of(e))
            c.items.append(intent)
            self._changed(c)
            raise
        if hasattr(obj, "__next__"):
            obj = drain_stream(obj)
        intent.update(state="done", result=obj if isinstance(obj, (dict, list)) else None)
        c.items.append(intent)
        c.applied.append(intent["id"])
        self._changed(c)
        return self.answer(c, intent)

    def _waits(self, c, intent, claim):
        waits = dict(claim.entry.get("waits") or {})
        what = waits.get("what") or {}
        intent["waits"] = {k: v for k, v in waits.items() if k in ("res", "behind", "what", "eta_s")}
        intent["reason"] = flowreasons.public(flowreasons.wait_code(waits.get("res")),
                                              {"what": what.get("code"), "eta_s": waits.get("eta_s")})

    def answer(self, c, intent):
        out = flowintent.public(intent)
        out["rev"] = c.rev
        if intent.get("state") == "running":
            out["state"] = "started"
        return out

    def cancel(self, name, intent_id, by_id=None):
        """DELETE /api/tasks/<task>/intents/<id>: takes back a saved intent. One already running is stopped with its
        entry's Stop instead; a finished one stays as it ended."""
        c = self.card(name)
        with c.lock:
            i = c.find(intent_id)
            if i is None:
                raise self.api_error(404, "no such request on this card")
            if i.get("state") == "saved":
                i.update(state="cancelled", reason=flowreasons.public("failed.cancelled"))
                claim = c.waiting.pop(intent_id, None)
                if claim is not None:
                    claim.release()
                self._changed(c)
                self.drain(name)
            return self.answer(c, i)

    # ------------------------------------------------------------------------------------------- carrying out

    def _start(self, c, intent, claim):
        """Carries out an intent whose resources are now reserved for it (its claim holds them): its route is called
        now (starting a command takes a moment), and what it started is followed to its end in the background. A
        kind whose route itself takes long (posting to GitHub) is called in the background too."""
        c.waiting.pop(intent["id"], None)
        intent.update(state="running", waits=None, reason=None, entry=claim.id, started=time.strftime(
            "%Y-%m-%dT%H:%M:%SZ", time.gmtime()))
        claim.update(what={"code": what_of(intent["kind"])})
        w = c.work[intent["id"]] = Work(intent, claim)
        if flowintent.KINDS[intent["kind"]].slow:
            w.thread = threading.Thread(target=lambda: self._follow(c, w, self._call(c, w)), daemon=True)
            w.thread.start()
            return
        obj = self._call(c, w)
        if w.done:
            return
        w.thread = threading.Thread(target=self._follow, args=(c, w, obj), daemon=True)
        w.thread.start()

    def _call(self, c, w):
        """Calls the intent's route (or its own run method), with FLOW_INTENT set for the commands it starts; an
        error ends the intent as failed."""
        k = flowintent.KINDS[w.intent["kind"]]
        args = w.intent.get("args") or {}
        try:
            with self.api.intent_env(w.intent["id"], w.intent.get("by") or "you", w.intent.get("created_ns")):
                if k.run:
                    obj = getattr(self.api, k.run)(c.name, args)
                else:
                    method, path, body = k.request(c.name, args)
                    code, obj = self.api.route(method, path, {}, body)
        except Exception as e:  # noqa: BLE001 - the intent failed; the person sees why and retries
            w.code, w.error = 1, reason_of(e)
            self.finished(c, w)
            return None
        if isinstance(obj, dict):
            w.intent["result"] = {k2: v for k2, v in obj.items() if k2 != "log"}
        return obj

    def _follow(self, c, w, obj):
        """Waits for what the intent started: a command's process, or a turn's stream, to its exit code."""
        if w.done:
            return
        try:
            if hasattr(obj, "__next__"):
                w.code = stream_exit(obj)
            else:
                pid = started_pid(obj)
                w.pid = pid
                w.proc = self.api.proc_of(pid) if pid else None
                if w.proc is not None:
                    w.code = w.proc.wait()
                elif pid:
                    while flowres._pid_alive(pid):
                        time.sleep(self.poll)
                    w.code = 0
                else:
                    w.code = 0
        except Exception as e:  # noqa: BLE001
            w.code, w.error = 1, reason_of(e)
        self.finished(c, w)

    def finished(self, c, w):
        if w.done:
            return
        w.done = True
        with c.lock:
            c.work.pop(w.intent["id"], None)
            if w.claim is not None:
                w.claim.release()
            if w.code == 0:
                w.intent.update(state="done")
                c.applied.append(w.intent["id"])
            elif w.code in (130, -2, -15, 143):
                w.intent.update(state="cancelled", reason=flowreasons.public("failed.stopped"))
            else:
                w.intent.update(state="failed", reason=w.error or flowreasons.public("failed.engine"))
            self._changed(c)
        self.drain(c.name)

    def drain(self, name):
        """Starts the card's saved intents whose resources are free, the person's first, then in the order asked.
        One no longer needed is said once and dropped. Flow's own work that yields is stopped for the person's."""
        c = self.cards.get(name)
        if c is None:
            c = self.card(name)
        if not (c.dir / "state.json").exists():
            return
        with c.lock:
            changed = False
            for intent in flowintent.order(c.items):
                k = flowintent.KINDS[intent["kind"]]
                moot = k.revalidate(self.api, name, intent.get("args") or {})
                if moot:
                    intent.update(state="not_needed", reason=flowreasons.public(*moot), waits=None)
                    claim = c.waiting.pop(intent["id"], None)
                    if claim is not None:
                        claim.release()
                    changed = True
                    continue
                claim = self._hold_place(c, intent)
                found = claim.try_take()
                if not found:
                    self._start(c, intent, claim)
                    changed = True
                    continue
                if (intent.get("by") or "you") == "you" and all(f.get("yields") and f.get("holds") for f in found):
                    for f in found:
                        flowres.stop_entry(f)
                before = intent.get("waits")
                self._waits(c, intent, claim)
                changed = changed or before != intent.get("waits")
            if changed:
                self._changed(c)

    # ------------------------------------------------------------------------------------------- stop

    def stop_entry(self, name, entry_id, confirm=False):
        """POST /api/tasks/<task>/work/<entry>/stop {confirm?}: stops one entry, answering at once (202 {stopping});
        an interactive session in a terminal needs `confirm`, since stopping it ends someone's conversation."""
        c = self.card(name)
        entry = next((h for h in flowres.holders(c.dir) if h.get("id") == entry_id), None)
        if entry is None:
            work = next((w for w in c.work.values() if w.claim is not None and w.claim.id == entry_id), None)
            if work is None:
                return {"stopping": False, "result": "not running"}
            entry = {"pid": work.pid, "stop": {"confirm": False}}
        if (entry.get("stop") or {}).get("confirm") and not confirm:
            raise flowreasons.Refusal("failed.bad_request")
        threading.Thread(target=interrupt, args=([entry],), daemon=True).start()
        return {"stopping": True}

    def _stop_all(self, c, intent):
        """The card's Stop as an intent: what waits is taken back now, and everything running stops in the
        background (Api.stop), so the answer comes at once."""
        self.cancel_saved(c.name)
        intent.update(state="done")
        c.items.append(intent)
        self._changed(c)
        threading.Thread(target=self._stop_running, args=(c.name,), daemon=True).start()
        return self.answer(c, intent)

    def _stop_running(self, name):
        try:
            self.api.stop(name)
        except Exception as e:  # noqa: BLE001 - said in the service's log; the registry shows what still runs
            print("flow home: stopping %s: %s" % (name, e), file=sys.stderr, flush=True)

    def cancel_saved(self, name):
        """Takes back every saved intent of the card (its Stop): none of them starts after it."""
        c = self.card(name)
        with c.lock:
            n = 0
            for i in c.items:
                if i.get("state") == "saved":
                    i.update(state="cancelled", reason=flowreasons.public("failed.stopped"), waits=None)
                    claim = c.waiting.pop(i["id"], None)
                    if claim is not None:
                        claim.release()
                    n += 1
            if n:
                self._changed(c)
            return n

    # ------------------------------------------------------------------------------------------- reads

    def sections(self, name):
        """What the card shows of its live state: {rev, entries, intents, applied}."""
        c = self.card(name)
        with c.lock:
            return {"rev": c.rev, "entries": [with_progress(c.dir, public_entry(h)) for h in flowres.holders(c.dir)],
                    "intents": [flowintent.public(i) for i in c.items if i.get("state") in flowintent.OPEN
                                or i.get("state") in ("not_needed", "failed")][-50:],
                    "applied": list(c.applied)}

    # ------------------------------------------------------------------------------------------- push

    def subscribe(self, names):
        q = queue.Queue()
        for n in names:
            c = self.card(n)
            with c.lock:
                c.subscribers.add(q)
        return q

    def unsubscribe(self, names, q):
        for n in names:
            c = self.cards.get(n)
            if c is not None:
                with c.lock:
                    c.subscribers.discard(q)

    def touch(self, c):
        """The card's intents were changed in place (by the caller, under the card's lock): saved and pushed."""
        self._changed(c)

    def _changed(self, c):
        c.rev += 1
        self._save(c)
        line = {"type": "card", "card": c.name, "rev": c.rev}
        for q in list(c.subscribers):
            q.put(line)

    # ------------------------------------------------------------------------------------------- watching

    def _watch(self):
        with self._lock:
            if self._watcher is None or not self._watcher.is_alive():
                self._watcher = threading.Thread(target=self._loop, daemon=True, name="flow-owner")
                self._watcher.start()

    def close(self):
        """Stops watching, and lets go of every place in line and reservation this owner keeps (as its process
        ending would)."""
        self._stop.set()
        for c in list(self.cards.values()):
            with c.lock:
                for claim in list(c.waiting.values()) + [w.claim for w in c.work.values() if w.claim is not None]:
                    claim.release()
                c.waiting.clear()

    def _loop(self):
        while not self._stop.wait(self.poll):
            for c in list(self.cards.values()):
                try:
                    self.tick(c)
                except Exception as e:  # noqa: BLE001 - one card's trouble never stops the others
                    print("flow home: watching %s: %s" % (c.name, e), file=sys.stderr, flush=True)
            self._forget_idle()

    def tick(self, c):
        """One look at a card: a reservation its command took over is let go, and a change in what runs is
        published and lets saved intents start."""
        busy = c.waiting or c.work or c.subscribers
        if not busy:
            return
        with c.lock:
            for w in list(c.work.values()):
                if w.claim is not None and w.claim.entry.get("holds") and not w.claim._written():
                    # The command holds its resources itself now: the reservation goes.
                    w.claim.release()
                    w.claim = None
            entries = flowres.holders(c.dir)
            sig = tuple((h.get("id"), repr(sorted((h.get("holds") or {}).items())), repr(h.get("waits")),
                         repr(h.get("what"))) for h in entries)
            moved = sig != c.sig
            c.sig = sig
        if moved:
            with c.lock:
                self._changed(c)
            if c.waiting:
                self.drain(c.name)

    def _forget_idle(self):
        """Forgets a card idle for IDLE_S, and at once one whose folder is gone (deleted, or a test's)."""
        now = time.time()
        with self._lock:
            for n, c in list(self.cards.items()):
                gone = not (c.dir / "state.json").exists()
                if gone or (not c.work and not c.waiting and not c.subscribers and now - c.used > IDLE_S):
                    self.cards.pop(n, None)
                    if gone:
                        for claim in list(c.waiting.values()):
                            claim.release()


# ----------------------------------------------------------------------------------------------- helpers

WHAT = {"test.again": "running.test", "test.show": "running.test", "go_ahead": "running.setup",
        "step.unblock": "running.test", "fix.make": "running.chat", "post.replies": "running.post",
        "post.comments": "running.post", "address.redraft": "running.address_prepare",
        "check.edits": "running.fixes.check", "chat.card_done": "running.fixes.check", "chat.send": "running.chat",
        "chat.card_send": "running.chat", "case.draft": "running.other", "replay.start": "running.replay",
        "repair.send": "running.repair", "done.mark": "running.other", "done.merge": "running.other"}


def interrupt(entries, wait=5.0):
    """Stops the processes behind entries as the card's Stop does (flowapi.interrupt), in the background."""
    import flowapi
    try:
        flowapi.interrupt([{"pid": int(e["pid"]), "command": e.get("command") or "flow"} for e in entries
                           if e.get("pid")], wait)
    except Exception:  # noqa: BLE001 - one that outlives both signals is still on the card, and says so there
        pass


def what_of(kind_name):
    if kind_name.startswith("start."):
        return flowreasons.running_code(kind_name[len("start."):])
    return WHAT.get(kind_name, "running.other")


def public_entry(h):
    """A registry entry as the app sees it: no lock path."""
    return {k: v for k, v in h.items() if k not in ("lock", "mirror", "file")}


def with_progress(card_dir, entry):
    """An entry with how far along it is now (its own progress file, lib/flowprogress.py), when it keeps one."""
    import flowprogress
    rel = (entry.get("progress") or {}).get("file")
    if not rel or entry.get("reserve"):
        return entry
    folder = Path(card_dir).parent / entry["folder"] if entry.get("folder") else Path(card_dir)
    w = flowprogress.read(folder, name=rel)
    return dict(entry, working=w) if w and w.get("pid") == entry.get("pid") else entry


def started_pid(obj):
    if not isinstance(obj, dict):
        return None
    if isinstance(obj.get("pid"), int):
        return obj["pid"]
    started = obj.get("started")
    if isinstance(started, dict) and isinstance(started.get("pid"), int):
        return started["pid"]
    return None


def stream_exit(lines):
    """Follows a turn's stream to its end; its exit code (130 when it was stopped)."""
    code = 0
    for line in lines:
        if isinstance(line, dict) and line.get("event") == "exit":
            code = 130 if line.get("stopped") else int(line.get("code") or 0)
    return code


def drain_stream(lines):
    last = None
    for line in lines:
        last = line
    return last


def reason_of(e):
    """{code, fields} for an error: its own reason code when it has one, else the engine's."""
    code = getattr(e, "code", None) if isinstance(e, flowreasons.Refusal) else getattr(e, "reason", None)
    if isinstance(code, str) and flowreasons.is_known(code):
        return flowreasons.public(code, getattr(e, "fields", None) or {})
    return flowreasons.public("failed.engine")
