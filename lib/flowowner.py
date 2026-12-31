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
import os
import queue
import subprocess
import sys
import threading
import time
from pathlib import Path

import flowintent
import flowreasons
import flowres

# How often the watcher looks at what runs on the cards it keeps.
POLL_S = 0.15
# How often it looks at the cards the app follows (GET /api/feed): a change no command reported (an agent's file, an
# older flow) reaches the app within this. One look is a scandir of the card's few folders and its registry, well
# under a millisecond for a card of a few hundred files.
FOLLOW_S = 0.05
# A card nothing has happened on for this long is forgotten (its owner is made again when asked).
IDLE_S = 600
APPLIED_KEEP = 200
# The build asked for while the machine had no turn free (bin/flow BUILD_ASKED), in the card's folder.
BUILD_ASKED = ".build-asked.json"
# A status is built again after this long whatever its stamp says (lib/flowapi.py STATUS_TRUST: what a stamp cannot
# see, such as time passing).
STATUS_TRUST = 30
# A card whose saved requests wait for a newer status than it has (tick): how long after one try the next comes, twice
# as long after each build that failed, so one that keeps failing is not tried at every look.
RETRY_S, RETRY_MAX_S = 1.0, 60.0
# While the boards listen, every card's folders are looked at this often.
BOARD_EVERY = 1.0
# A `board` line goes out at most this often: the app reads the board on each (about 30 ms of the service's time), and
# while cards are busy one could be due every watch tick. A tile's change still goes out within one tick of the gap.
BOARD_GAP_S = 0.5
# With nobody looking, every card is looked at this often: its status built again when what it is built from changed,
# its due work checked from it, and the service's upkeep done for it (Api.upkeep, which reads what only time changes,
# a settle window passing, itself): the work Flow does by itself never waits for an app window to be open.
UPKEEP_S = 60.0


class CardOwner:
    def __init__(self, name, folder):
        self.name = name
        self.dir = Path(folder)
        self.lock = threading.RLock()
        # Counts up from the clock, never from zero: the app ignores a status older (by `rev`) than the one it
        # shows, so a service started again must go on above where the last one ended, or an open card would show
        # what it had for good.
        self.rev = int(time.time() * 1000)
        self.applied = collections.deque(maxlen=APPLIED_KEEP)
        self.subscribers = set()
        self.sig = None
        self.work = {}      # intent id -> Work, for intents carried out now
        self.waiting = {}   # intent id -> flowres.Claim of a saved intent (its place in line)
        self.items = []     # the card's intents (intents.json), oldest first
        self.used = time.time()
        # Its status: (stamp, value, when built, marks, seq, applied) of the last one built; `marks` counts the
        # changes its stamp cannot see (forget_status), so one built before the latest of them is not current; `seq`
        # numbers builds in the order they started, so one that started earlier never replaces one that started
        # later; `applied` is the requests applied before it read its inputs, so the ones it shows. How it
        # is built (the (stamp, build) the last read gave), and a build running in the background (and one more
        # wanted after it).
        self.status = None
        self.marks = 0
        self.seq = 0
        self.status_fns = None
        self.building = False
        self.again = False
        # What the build under way is built from, (stamp, marks), once it has read them; None before (a build that
        # has not read its stamp yet sees every change made so far).
        self.building_from = None
        # Its folders as the watcher last saw them (files_sig), and when its worktrees were last looked at.
        self.files = None
        self.trees = None
        # The claims in shared places its saved requests want (Owner._outside), as last looked at.
        self.outside = ()
        # When the status kept read what it is built from (and the build under way), when what runs on the card last
        # changed (tick), and the build whose status the due work was last checked from (Owner.check_due).
        self.status_read = 0.0
        self.building_read = 0.0
        self.moved_at = 0.0
        self.due_checked = None
        # Builds of its status that failed in a row, and when tick tries again by itself (RETRY_S).
        self.failures = 0
        self.retry_at = 0.0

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
        # The command's output (its log), where a command that refused says why as a reason code.
        self.log = None
        # Cancelled before its process was known: stopped as soon as it is.
        self.cancelled = False


class Owner:
    def __init__(self, api, poll=POLL_S, follow=FOLLOW_S, upkeep=UPKEEP_S):
        self.api = api
        self.upkeep = upkeep
        # The first look comes `upkeep` after the start: the service builds every card's status as it starts
        # (Api.prewarm), and the due work is checked from those.
        self._upkeep_at = time.time()
        self._upkeep_busy = False
        # The cards whose upkeep (Api.upkeep) runs now, one at a time per card, with the status the next one runs from.
        self._keeping = {}
        self.poll = poll
        self.follow = min(poll, follow)
        self._polled = 0
        self.cards = {}
        self._lock = threading.Lock()
        self._watcher = None
        self._stop = threading.Event()
        # The board's listeners (GET /api/feed?board=1), its rev, and whether a tile may have changed since the last
        # `board` line; the cards on the board as last listed, and when the worktrees and the board were last looked at.
        self.board_subs = set()
        self.board_rev = 0
        self.board_due = False
        self._board_seen = None
        self._board_at = 0
        self._board_said = 0
        self._trees_at = 0
        self._trees_busy = False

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

    def intent(self, name, body, source="app", by="you", due=None):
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
            if due:
                # Started by the owner once due (check_due): dropped again when its set is no longer the one due.
                intent["due"] = due
            if kind_name == "stop":
                return self._stop_all(c, intent)
            if kind_name == "intent.cancel":
                return self.cancel(name, args["intent"], iid)
            if k.records_only:
                return self._records(c, k, intent)
            merged = flowintent.merge_into(c.items, intent)
            if merged is not None:
                self._save(c)
                # This request is in the one already saved: said so, with what that one waits for.
                what = ((merged.get("waits") or {}).get("what") or {}).get("code")
                return dict(self.answer(c, merged), merged=True, id=merged["id"], asked=iid,
                            reason=flowreasons.public("not_needed.saved", {"what": what} if what else {}))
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
            if self._held(c, k, intent, claim):
                pass
            elif not claim.try_take():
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
        self._save(c)
        # What it wrote is looked at now, not at the next watch tick: pushed with the card's head (a new title shows
        # before the command that asked for it ends), and its status built again.
        self.notice(c, force=True)
        if c.waiting:
            # A record can be what a saved request waits for (a fix marked made, for a post): looked at now.
            self.drain(c.name)
        return self.answer(c, intent)

    def _waits(self, c, intent, claim):
        waits = dict(claim.entry.get("waits") or {})
        what = waits.get("what") or {}
        intent["waits"] = {k: v for k, v in waits.items() if k in ("res", "behind", "what", "eta_s", "n", "of")}
        # A wait for one of the machine's turns says its place in line (`n`) and how many cards the machine works on
        # at a time (`of`).
        intent["reason"] = flowreasons.public(flowreasons.wait_code(waits.get("res")),
                                              dict({"what": what.get("code"), "eta_s": waits.get("eta_s")},
                                                   **{k: waits[k] for k in ("n", "of") if waits.get(k)}))

    def _held(self, c, k, intent, claim):
        """Whether a request waits for something besides its resources (flowintent Kind held): then it stays saved,
        saying what it waits for (its place in line kept), after starting the step its click does first (an owed
        check before a post); or it ends failed when it can no longer go. False: its resources decide."""
        held = k.held(self.api, c.name, intent.get("args") or {}, intent, c.items)
        if held is None:
            return False
        if held.fail:
            intent.update(state="failed", reason=flowreasons.public(held.fail), waits=None)
            gone = c.waiting.pop(intent["id"], None)
            if gone is not None:
                gone.release()
            return True
        if held.first:
            kind_name, args = held.first
            first = self.intent(c.name, {"kind": kind_name, "args": args}, source=intent.get("from") or "app",
                                by=intent.get("by") or "you")
            intent["checked"] = first.get("id")
        claim.wait_on(held.waits)
        self._waits(c, intent, claim)
        return True

    def answer(self, c, intent):
        out = flowintent.public(intent)
        out["rev"] = c.rev
        if intent.get("state") == "running":
            out["state"] = "started"
        return out

    def cancel(self, name, intent_id, by_id=None):
        """DELETE /api/tasks/<task>/intents/<id>: takes back a request. A saved one is cancelled now; one starting or
        running is stopped (what it started, as its entry's Stop does), answered `stopping`, and ends cancelled once
        it has; a finished one stays as it ended."""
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
                self._build_unasked(c, i)
                self._changed(c)
                self.drain(name)
            elif i.get("state") in ("starting", "running"):
                return dict(self.answer(c, i), stopping=self._stop_intent(c, intent_id))
            return self.answer(c, i)

    def _build_unasked(self, c, intent):
        """The ask a build in line came from (bin/flow BUILD_ASKED) goes once that build starts or the person takes
        it out of the line, so it is never asked for again by itself: the plan stays approved, and Build puts it
        back."""
        if intent.get("due") == "build":
            try:
                (c.dir / BUILD_ASKED).unlink()
            except OSError:
                pass

    def _stop_intent(self, c, intent_id):
        """Stops what a running intent started: the command carrying it out (its registry entry), else its process
        once known. False when there is nothing of its own to stop (a route running in the service)."""
        w = c.work.get(intent_id)
        if w is not None:
            # Marked first: its follower stops the process itself if it learns the pid only after this look.
            w.cancelled = True
        entry = next((h for h in flowres.holders(c.dir) if h.get("intent") == intent_id and not h.get("reserve")
                      and h.get("pid")), None)
        if entry is None and w is not None and w.pid:
            entry = {"pid": w.pid}
        if entry is not None:
            threading.Thread(target=interrupt, args=([entry], c.dir), daemon=True).start()
            return True
        return w is not None and not flowintent.KINDS[w.intent["kind"]].slow

    # ------------------------------------------------------------------------------------------- carrying out

    def _start(self, c, intent, claim):
        """Carries out an intent whose resources are now reserved for it (its claim holds them): its route is called
        now (starting a command takes a moment), and what it started is followed to its end in the background. A
        kind whose route itself takes long (posting to GitHub) is called in the background too."""
        c.waiting.pop(intent["id"], None)
        self._build_unasked(c, intent)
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
            w.log = obj.get("log") if isinstance(obj.get("log"), str) else None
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
                if w.cancelled and pid:
                    threading.Thread(target=interrupt, args=([{"pid": pid}], c.dir), daemon=True).start()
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
            elif w.code in (130, -2, -15, 143) or self._ended_under(c, w.intent):
                w.intent.update(state="cancelled", reason=flowreasons.public("failed.stopped"))
            else:
                w.intent.update(state="failed", reason=w.error or logged_reason(w.log) or flowreasons.public("failed.engine"))
            self._changed(c)
        # What the work wrote can make more work due (drafts that came stale, fixes made): the status is built again
        # (joined when a build from it is under way), and its due work checked once built (check_due).
        self.ensure(c)
        self.drain(c.name)

    def _ended_under(self, c, intent):
        """Whether the card's work was ended (Mark done, a merge, a delete: lib/flowres.py ended) after this request was
        made: it was stopped with the rest, however it ended, and never failed. Not the request that ends it."""
        if str(intent.get("kind")).startswith("done."):
            return False
        import flowdone
        at = flowdone.ended_ns(c.dir)
        return bool(at and (intent.get("created_ns") or 0) < at) or flowres.ending(c.dir) is not None

    # ------------------------------------------------------------------------------------------- due work

    def check_due(self, c):
        """Starts the work due on the card (flowintent.DUE) from the status it built last, once per build, as each build
        ends and before its status goes out (the tick catches any other): whoever looks at the card, or nobody. Each
        set of due work is one request under an id derived from its key (Due.id_of), so it starts once; a saved one
        whose set is no longer the one due is dropped, said as not needed. Never from a status built before what runs
        last changed: a newer one is coming."""
        with c.lock:
            st = c.status
            if st is None or c.due_checked is not None and st[4] <= c.due_checked or not isinstance(st[1], dict) \
                    or c.status_read < c.moved_at or self._stop.is_set():
                return
            c.due_checked = st[4]
        due = [(d, d.key(st[1])) for d in flowintent.DUE]
        ids = {d.name: d.id_of(key) if key else None for d, key in due}
        with c.lock:
            if c.due_checked != st[4]:
                # A newer build's check took over.
                return
            dropped = False
            for i in c.items:
                if i.get("state") == "saved" and i.get("due") in ids and ids[i["due"]] != i["id"]:
                    i.update(state="not_needed", reason=flowreasons.public("not_needed.not_due"), waits=None)
                    claim = c.waiting.pop(i["id"], None)
                    if claim is not None:
                        claim.release()
                    dropped = True
            if dropped:
                self._changed(c)
        for d, key in due:
            if not key:
                continue
            with c.lock:
                known = c.find(d.id_of(key))
                if known is not None and known.get("state") == "not_needed" and known.get("due"):
                    # Due again after it was dropped (its set came back): asked again.
                    c.items.remove(known)
                elif known is not None:
                    continue
            try:
                self.intent(c.name, {"id": d.id_of(key), "kind": d.kind, "args": dict(d.args)}, source="flow",
                            by=d.by, due=d.name)
            except Exception as e:  # noqa: BLE001 - said in the service's log; the card offers its own way to ask
                print("flow home: %s's due %s did not start: %s" % (c.name, d.name, e), file=sys.stderr, flush=True)
        with c.lock:
            held = c.waiting or any(i.get("state") == "saved" and i.get("due") for i in c.items)
        if held:
            # A saved request held on the status (Comment on all clear defects) is looked at again from this one; so is
            # due work saved before the service started again, whose place in line went with the service before it.
            self.drain(c.name)
        self._keep(c.name, st[1])

    def _keep(self, name, status):
        """The service's upkeep for the card (Api.upkeep: lookups, the base fetch, Flow's own follow-up and walkthrough
        rewrite), from the status just built, in the background: it may ask git or GitHub, and never holds up the
        watcher. One at a time per card; one asked for while it runs runs after it, from the newest status."""
        hook = getattr(self.api, "upkeep", None)
        if hook is None:
            return
        with self._lock:
            busy = name in self._keeping
            self._keeping[name] = status
            if busy:
                return

        def run():
            while True:
                with self._lock:
                    now = self._keeping.get(name)
                try:
                    hook(name, now)
                except Exception as e:  # noqa: BLE001 - said in the service's log; the next build tries again
                    print("flow home: %s's upkeep: %s" % (name, e), file=sys.stderr, flush=True)
                with self._lock:
                    if self._keeping.get(name) is now:
                        self._keeping.pop(name, None)
                        return
        threading.Thread(target=run, daemon=True, name="flow-upkeep-" + name).start()

    def _upkeep_tick(self):
        """Every `upkeep` seconds, every card on this machine, in the background, one after another: kept by the
        owner, its status built again when what it is built from changed (its due work and upkeep then run from it,
        check_due), else its upkeep run again from the status it has, with no read and no window open. A card its
        cleanup took the worktree from has no status to build: its upkeep (its PR looked up) runs as is. First, what the
        service looks after for the machine itself (Api.machine_upkeep)."""
        cards = getattr(self.api, "cards", None)
        if cards is None or self._upkeep_busy or time.time() - self._upkeep_at < self.upkeep:
            return
        self._upkeep_busy = True
        self._upkeep_at = time.time()

        def run():
            try:
                machine = getattr(self.api, "machine_upkeep", None)
                if machine is not None:
                    try:
                        machine()
                    except Exception as e:  # noqa: BLE001 - the next look tries again; the cards are looked after all the same
                        print("flow home: looking after the machine: %s" % e, file=sys.stderr, flush=True)
                for f in cards():
                    if self._stop.is_set():
                        return
                    try:
                        c = self.card(f.parent.name)
                        fns = self._fns(c)
                    except Exception:  # noqa: BLE001 - not a card the service serves (or being deleted)
                        continue
                    if fns is None:
                        self._keep(c.name, None)
                        continue
                    stamp, build = fns
                    now = stamp()
                    with c.lock:
                        current = c.status is not None and c.status[0] == now and c.status[3] == c.marks
                        value = c.status[1] if current else None
                    if current:
                        # Nothing it is built from changed: its upkeep looks again from the same status (what only
                        # time changes, a settle window passing, is the upkeep's own to read).
                        self._keep(c.name, value)
                        continue
                    try:
                        self.api.single_flight(("owner-status", c.name), lambda: self._build(c, stamp, build))
                    except Exception as e:  # noqa: BLE001 - the next look tries again
                        print("flow home: %s's status was not built: %s" % (c.name, e), file=sys.stderr, flush=True)
                        continue
                    self.check_due(c)
                    with c.lock:
                        value = c.status[1] if c.status else None
                        self._publish(c, ["status"], open_=value.get("open") if isinstance(value, dict) else None)
            except Exception as e:  # noqa: BLE001 - the next look tries again
                print("flow home: looking after the cards: %s" % e, file=sys.stderr, flush=True)
            finally:
                self._upkeep_busy = False
        threading.Thread(target=run, daemon=True, name="flow-upkeep").start()

    def due_view(self, name, since=0.0):
        """The card's status as its owner built it last, for a held request (flowintent _together_held): None when
        that status read what it is built from before `since` (the request's click) or before what runs last
        changed; it is then built again, and the request looked at again once it is (check_due)."""
        c = self.cards.get(name)
        if c is None:
            return None
        with c.lock:
            st = c.status
            after = max(since or 0.0, c.moved_at)
            current = st is not None and isinstance(st[1], dict) and c.status_read >= after
            coming = c.building and c.building_read >= after
        if not current and not coming:
            # Built again now (what it is built from may look the same: the click's own write can be what moved); the
            # request is looked at again once it is (check_due drains after each build).
            self.forget_status(name)
        return st[1] if current else None

    def drain(self, name):
        """Starts the card's saved intents whose resources are free, the person's first, then in the order asked.
        One no longer needed is said once and dropped. Flow's own work that yields is stopped for the person's."""
        if self._stop.is_set():
            # Closed (lib/flowapi.py replaced it): nothing more starts from this owner.
            return
        c = self.cards.get(name)
        if c is None:
            c = self.card(name)
        if not (c.dir / "state.json").exists():
            return
        behind_status = False
        import flowdone
        with c.lock:
            changed = False
            over = flowdone.ended_ns(c.dir)
            for intent in flowintent.order(c.items):
                if over and (intent.get("created_ns") or 0) < over and not str(intent["kind"]).startswith("done."):
                    # Its card's work was ended since it was asked: taken back with the rest, as Stop takes it back.
                    intent.update(state="cancelled", reason=flowreasons.public("failed.stopped"), waits=None)
                    claim = c.waiting.pop(intent["id"], None)
                    if claim is not None:
                        claim.release()
                    changed = True
                    continue
                if intent.get("due") and (c.status is None or c.status_read < c.moved_at):
                    # Started by the owner once due: never from before what runs last changed (a review that ended may
                    # have changed what is due). The status is built again, and its check starts or drops it.
                    behind_status = True
                    continue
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
                before = (intent.get("state"), intent.get("waits"))
                if self._held(c, k, intent, claim):
                    changed = changed or before != (intent.get("state"), intent.get("waits"))
                    continue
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
        if behind_status:
            self.ensure(c)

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
        threading.Thread(target=interrupt, args=([entry], c.dir), daemon=True).start()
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
        """What the card shows of its live state: {rev, entries, intents, applied}. `applied` here is every request
        applied to date; a status says which of them it shows (status)."""
        c = self.card(name)
        with c.lock:
            return {"rev": c.rev, "entries": [with_progress(c.dir, public_entry(h)) for h in flowres.holders(c.dir)],
                    "intents": [flowintent.public(i) for i in c.items if i.get("state") in flowintent.OPEN
                                or i.get("state") in ("not_needed", "failed")][-50:],
                    "applied": list(c.applied)}

    # ------------------------------------------------------------------------------------------- the status

    def status(self, name, stamp, build, force=False, wait=True, kept=None):
        """(the card's status, stale, applied): the one built last, at once, while what it is built from (`stamp()`) is the
        same, it was not forgotten (forget_status) and it is under STATUS_TRUST old; otherwise that one still, marked
        stale, while it is built again in the background (once, however many ask), and pushed once built. A card with
        none built yet in this process answers with `kept()` when it gives one (the status saved by an earlier
        service, lib/flowapi.py kept_status), stale, and is built in the background as any stale one. Otherwise only
        a card with none built yet, or `force`, waits for `build()`; with `wait` False (the board) it does not: (None,
        True), the build started in the background and pushed once done. Every status a card shows comes from here,
        built in one piece: what ran and what its files said, read together (bin/flow Task.at), never one laid over
        the other from another moment.

        `applied` is the ids of the requests this status shows the result of, and nothing a later one did: what the
        app goes by to take a click's own result off the card (one listed too early would show the card as it was
        before the click). A current status shows every request applied before its stamp was read just now (what a
        request wrote of the status moved the stamp, or the route that wrote it said so, forget_status); one being
        built again shows those applied before its own build read its inputs (_build)."""
        c = self.card(name)
        with c.lock:
            c.status_fns = (stamp, build)
            have = c.status
        if have is None and not force and kept is not None:
            saved = kept()
            if saved is not None:
                with c.lock:
                    if c.status is None:
                        # No stamp: never current, so built again; until then this is the answer, marked stale.
                        c.status = (None, saved[0], saved[1], c.marks, 0, ())
                    value, applied = c.status[1], c.status[5]
                self.rebuild(c)
                return value, True, list(applied)
        if have is None and not wait and not force:
            self.rebuild(c)
            return None, True, []
        if force:
            # Asked for after a write (a refresh, a route that changed a record): only a build that starts after this
            # request may answer it. One already under way read its inputs before the write: it is waited for (one
            # build of a card at a time), then the card is built again.
            with c.lock:
                asked = c.seq
            while True:
                value, seq, applied = self.api.single_flight(("owner-status", name),
                                                             lambda: self._build(c, stamp, build))
                if seq > asked:
                    self.check_due(c)
                    return value, False, list(applied)
        if have is None:
            value, _, applied = self.api.single_flight(("owner-status", name), lambda: self._build(c, stamp, build))
            self.check_due(c)
            return value, False, list(applied)
        # What was applied, before the stamp is read: a status current for that stamp shows all of it.
        with c.lock:
            applied = tuple(c.applied)
        now = stamp()
        with c.lock:
            fresh, coming = self._current(c, now)
            value = c.status[1]
            if not fresh:
                applied = c.status[5]
        if not fresh and not coming:
            self.rebuild(c)
        return value, not fresh, list(applied)

    def _current(self, c, now):
        """(fresh, coming) for the card's status against its stamp `now` (under c.lock): the one built last is still
        current, or a build under way answers for `now` (it started from it, or has not read its stamp yet). Either
        way no other build is started: the same inputs are built once, however many read or notice them."""
        marks = c.marks
        fresh = c.status is not None and c.status[0] == now and c.status[3] == marks and \
            time.time() - c.status[2] < STATUS_TRUST
        coming = c.building and c.building_from in (None, (now, marks))
        return fresh, coming

    def ensure(self, c):
        """Builds the card's status again in the background when it is not current, unless a build under way answers
        for what it is built from now (the watcher, a report, a written record: what a read would do, with no read)."""
        fns = self._fns(c)
        if fns is None:
            return
        with c.lock:
            if c.status is None:
                # Never built in this service (nobody has read it): built now, for its due work (check_due).
                fns = None
        if fns is None:
            self.rebuild(c)
            return
        moved = c.moved_at
        now = fns[0]()
        with c.lock:
            fresh, coming = self._current(c, now)
            # Built from what runs now, though read a moment before the watcher saw it change: as good as one read
            # after. Its due work and what waits are looked at now, as nothing else may ever move on the card.
            late = fresh and c.status_read < moved
            if late:
                c.status_read = moved
        if late:
            self.check_due(c)
            if c.waiting:
                self.drain(c.name)
        elif not fresh and not coming:
            self.rebuild(c)

    def built(self, name):
        """(the card's status as last built, when it was built), or (None, None): never builds one (search reads
        what the boards keep warm)."""
        c = self.cards.get(name)
        if c is None:
            return None, None
        with c.lock:
            have = c.status
        return (have[1], have[2]) if have and isinstance(have[1], dict) else (None, None)

    def _build(self, c, stamp, build):
        """(the status built, its seq, the requests it shows), kept as the card's status unless a build that started
        later is kept already. The requests it shows are those applied before it read its inputs: a request is
        applied under the card's lock, written before it is listed, so one listed by then is in what `build()` reads.
        One applied after that may or may not be: what it wrote moved the stamp (or a mark), so the status is built
        again."""
        # The marks first: one made while the stamp is read is then built again after this one.
        with c.lock:
            marks = c.marks
            c.seq += 1
            seq = c.seq
        read_at = time.time()
        st = stamp()
        with c.lock:
            c.building_from = (st, marks)
            c.building_read = read_at
            applied = tuple(c.applied)
        value = build()
        with c.lock:
            if c.status is None or c.status[4] < seq:
                c.status = (st, value, time.time(), marks, seq, applied)
                c.status_read = read_at
        return value, seq, applied

    def _fns(self, c):
        """How the card's status is built ((stamp, build)): as the last read gave them, else as the service builds any
        card's (Api.status_fns), so the owner builds the status of a card nobody reads, for its due work. None when
        it cannot (a card its cleanup took the worktree from)."""
        with c.lock:
            if c.status_fns is not None:
                return c.status_fns
        make = getattr(self.api, "status_fns", None)
        try:
            fns = make(c.name) if make else None
        except Exception:  # noqa: BLE001 - a card being deleted
            fns = None
        with c.lock:
            if c.status_fns is None and fns is not None:
                c.status_fns = fns
            return c.status_fns

    def rebuild(self, c):
        """Builds the card's status again in the background, and pushes it once built (a `stale` line for the status,
        and its `open`); one build at a time per card. One asked for meanwhile runs after it only when what the status
        is built from moved since that one started (its stamp, or a change it cannot see): never the same inputs
        twice."""
        if self._fns(c) is None:
            return
        with c.lock:
            if c.building:
                c.again = True
                return
            c.building = True
            c.again = False
            c.building_from = None

        def run():
            while True:
                stamp, build = c.status_fns
                try:
                    self.api.single_flight(("owner-status", c.name), lambda: self._build(c, stamp, build))
                    # Its due work started before the status goes out: whoever reads it sees the work under way, never
                    # a moment of it due with nothing started (a review's "Draft again" before the drafting starts).
                    self.check_due(c)
                    with c.lock:
                        # The newest kept: a build that started later may have finished first.
                        value = c.status[1] if c.status else None
                except Exception as e:  # noqa: BLE001 - the last status stays; the next read or change tries again
                    print("flow home: %s's status was not built again: %s" % (c.name, e), file=sys.stderr,
                          flush=True)
                    value = None
                with c.lock:
                    c.failures = 0 if value is not None else c.failures + 1
                    c.retry_at = time.time() + min(RETRY_MAX_S, RETRY_S * 2 ** min(c.failures, 10)) if c.failures else 0.0
                    if value is not None:
                        self._publish(c, ["status"], open_=value.get("open") if isinstance(value, dict) else None)
                    wanted, c.again = c.again, False
                    if not wanted:
                        c.building, c.building_from = False, None
                        return
                now = c.status_fns[0]()
                with c.lock:
                    if self._current(c, now)[0] and not c.again:
                        c.building, c.building_from = False, None
                        return
                    c.again, c.building_from = False, None
        threading.Thread(target=run, daemon=True, name="flow-status-" + c.name).start()

    def forget_status(self, name):
        """Something the status is built from changed in a way its stamp cannot see (the app started, a route wrote a
        record): it is built again now, and pushed."""
        c = self.cards.get(name)
        if c is None:
            return
        with c.lock:
            c.marks += 1
        self.rebuild(c)

    # ------------------------------------------------------------------------------------------- push

    def subscribe(self, names, board=False):
        """A queue of the lines GET /api/feed sends for these cards (and the board's, with `board`)."""
        q = queue.Queue()
        for n in names:
            c = self.card(n)
            with c.lock:
                c.subscribers.add(q)
                if c.files is None:
                    c.files = files_sig(c)
        if board:
            with self._lock:
                self.board_subs.add(q)
        self._watch()
        return q

    def unsubscribe(self, names, q, board=False):
        for n in names:
            c = self.cards.get(n)
            if c is not None:
                with c.lock:
                    c.subscribers.discard(q)
        with self._lock:
            self.board_subs.discard(q)

    def touch(self, c):
        """The card's intents were changed in place (by the caller, under the card's lock): saved and pushed."""
        self._changed(c)

    def _changed(self, c):
        """The card's intents (or what runs on it) changed: saved, and pushed with the card's live sections."""
        self._save(c)
        self._publish(c)

    def _publish(self, c, stale=(), open_=None):
        """A new rev for the card, pushed to whoever listens: a `card` line with its live sections (what runs, its
        intents, its progress; `open` when a status was just built), then a `stale` line naming what to read again.
        The board hears that a tile may have changed."""
        c.rev += 1
        with self._lock:
            self.board_due = True
        if not c.subscribers:
            return
        live = self.sections(c.name)
        live.pop("rev", None)
        # A `card` line carries no status: it cannot say which requests the status the app holds shows.
        live.pop("applied", None)
        sections = dict(live, head=head_of(c.dir), **progress_of(c.dir))
        if open_ is not None:
            sections["open"] = open_
        lines = [{"type": "card", "card": c.name, "rev": c.rev, "sections": sections}]
        if stale:
            lines.append({"type": "stale", "card": c.name, "rev": c.rev, "what": list(dict.fromkeys(stale))})
        for q in list(c.subscribers):
            for line in lines:
                q.put(line)

    def report(self, name, lines=()):
        """A command's report (POST /api/report): the card is looked at now rather than at the next watch tick."""
        c = self.card(name)
        self.notice(c, force=True)

    def notice(self, c, force=False):
        """What changed in the card's folders since the last look (files_sig): pushed now with the card's live
        sections (its head, what runs, its progress) and the `stale` line for what changed (the walkthrough, the
        comments, the chats, the events), and its status built again when what it is built from changed (pushed once
        built). Everything files_sig sees is in the status's stamp, so a build already under way from it is joined
        (ensure): the watcher and a command's report noticing the same write build it once."""
        # Looked at under the card's lock: the watcher and a report looking at once never take turns pushing an older
        # look over a newer one.
        with c.lock:
            sig = files_sig(c)
            before, c.files = c.files, sig
        if before is None and not force:
            return
        changed = {k for k in set(sig) | set(before or {}) if sig.get(k) != (before or {}).get(k)}
        if not changed and not force:
            return
        what = stale_of(changed)
        with c.lock:
            self._publish(c, [w for w in what if w != "status"])
        if "status" in what or force:
            self.ensure(c)

    # ------------------------------------------------------------------------------------------- watching

    def start(self):
        """Starts watching as the service starts, whether or not anything asks for a card: the work Flow starts by
        itself (check_due, _upkeep_tick) needs no read."""
        self._watch()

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
        """Every `follow`, the cards the app follows; every `poll`, every card kept, the worktrees and the board."""
        while not self._stop.wait(self.follow):
            full = time.time() - self._polled >= self.poll - self.follow / 2
            if full:
                self._polled = time.time()
            for c in list(self.cards.values()):
                if not (full or c.subscribers):
                    continue
                try:
                    self.tick(c)
                except Exception as e:  # noqa: BLE001 - one card's trouble never stops the others
                    print("flow home: watching %s: %s" % (c.name, e), file=sys.stderr, flush=True)
            if not full:
                continue
            try:
                self._trees_tick()
                self._board_tick()
                self._upkeep_tick()
            except Exception as e:  # noqa: BLE001 - the next tick looks again
                print("flow home: watching the board: %s" % e, file=sys.stderr, flush=True)
            self._forget_idle()

    def _trees_tick(self):
        """Every TREE_EVERY, the worktrees of the cards the app follows (git status, in the background, one look at
        a time): a change to the code builds the card's status again and pushes it."""
        import flowapi
        followed = [c for c in list(self.cards.values()) if c.subscribers]
        if not followed or self._trees_busy or time.time() - self._trees_at < flowapi.TREE_EVERY:
            return
        self._trees_busy = True
        self._trees_at = time.time()

        def run():
            try:
                for c in followed:
                    try:
                        state = self.api.task_state(c.dir)
                    except Exception:  # noqa: BLE001 - a card being deleted
                        continue
                    trees = [state.get("worktree")] + [l.get("worktree") for l in state.get("linked") or []
                                                       if isinstance(l, dict)]
                    now = tuple(self.api.tree_stamp_fresh(wt) for wt in trees if wt)
                    with c.lock:
                        before, c.trees = c.trees, now
                    if before is not None and before != now:
                        # The stamp reads the tree_stamp just taken: a build from it already under way is joined.
                        with c.lock:
                            self._publish(c)
                        self.ensure(c)
            finally:
                self._trees_busy = False
        threading.Thread(target=run, daemon=True, name="flow-trees").start()

    def _board_tick(self):
        """While the boards listen: every BOARD_EVERY, every card's folders (a card not open in the app changes its
        tile too) and the list of cards; a `board` line goes out when any changed, at most every BOARD_GAP_S."""
        with self._lock:
            listening = bool(self.board_subs)
        if not listening:
            self._board_seen = None
            return
        if time.time() - self._board_at >= BOARD_EVERY:
            self._board_at = time.time()
            names = [f.parent.name for f in self.api.cards()]
            if self._board_seen is not None and names != self._board_seen:
                with self._lock:
                    self.board_due = True
            self._board_seen = names
            for n in names:
                try:
                    c = self.card(n)
                except Exception:  # noqa: BLE001 - not a card the service serves (or being deleted)
                    continue
                if not c.subscribers:
                    self.notice(c)
        with self._lock:
            due = self.board_due and time.time() - self._board_said >= BOARD_GAP_S
            if due:
                self.board_due = False
                self._board_said = time.time()
                self.board_rev += 1
            line = {"type": "board", "rev": self.board_rev}
            subs = list(self.board_subs) if due else []
        for q in subs:
            q.put(line)

    def tick(self, c):
        """One look at a card: a reservation its command took over is let go, and a change in what runs is
        published and lets saved intents start. A card the app follows is looked at whole (notice)."""
        if c.subscribers:
            self.notice(c)
        self.check_due(c)
        busy = c.waiting or c.work or c.subscribers
        if not busy:
            return
        with c.lock:
            if c.work and flowres.ending(c.dir):
                # The card's work is being ended (Mark done, a merge, a delete): a command that has not reached the
                # registry yet is stopped too. What the service itself posts to GitHub finishes.
                there = {h.get("intent") for h in flowres.holders(c.dir) if not h.get("reserve")}
                for w in list(c.work.values()):
                    if not w.cancelled and w.intent["id"] not in there \
                            and not str(w.intent["kind"]).startswith("done.") \
                            and not (w.claim is not None and "post" in (w.claim.entry.get("holds") or {})):
                        self._stop_intent(c, w.intent["id"])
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
                c.moved_at = time.time()
            # What its saved requests wait for outside the card (the machine's browser, a shared stack profile): a
            # claim another card lets go of frees them as much as one of its own.
            outside = self._outside(c) if c.waiting else ()
            freed = outside != c.outside
            c.outside = outside
        if freed and not moved and c.waiting:
            self.drain(c.name)
        if moved:
            # What runs is in the status's stamp (Api.stamp reads the registry): a build from it under way is joined.
            with c.lock:
                self._publish(c)
            self.ensure(c)
            if c.waiting:
                self.drain(c.name)
        elif c.waiting and not c.building and c.status_read < c.moved_at and time.time() >= c.retry_at:
            c.retry_at = time.time() + RETRY_S
            self.ensure(c)  # the build it joined had read a moment too early to count, or failed

    def _outside(self, c):
        """The claims held in the shared places (flowres scopes) the card's saved requests want, other cards'
        included: (kind, entry, holds) each. Under the card's lock."""
        kinds = {flowres.kind_of(r) for claim in c.waiting.values() for r in claim.wants}
        out = []
        for kind, scope in sorted((self.scopes(c) or {}).items()):
            if scope is None or kind not in kinds:
                continue
            out += [(kind, h.get("id"), repr(sorted((h.get("holds") or {}).items())))
                    for h in flowres._read_claims(Path(scope))]
            if kind == flowres.TURN:
                # The machine's line moves on more than a turn given back: the number it works on at a time changed,
                # a card was put first, or one ahead stopped waiting for a turn.
                out += [(kind, "line", flowres.limit_now(), flowres.order_stamp(scope))]
                out += [(kind, h.get("id"), (h.get("waits") or {}).get("res"))
                        for h in flowres._read_claims(Path(scope)) if not h.get("holds")]
        return tuple(out)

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

# The running code of each kind's work, as its place on the card says it. Drafting a test case the person described is
# Flow's reply in that case's own conversation, as a chat's is: the case's row says it, never the card (bin/flow
# CHAT_LOCKS), as nothing counts drafting a case as a test pass.
WHAT = {"test.again": "running.test", "test.show": "running.test", "go_ahead": "running.setup",
        "step.unblock": "running.test", "fix.make": "running.chat", "post.replies": "running.post",
        "post.comments": "running.post", "address.redraft": "running.address_prepare",
        "address.push_back": "running.address_prepare",
        "check.edits": "running.fixes.check", "chat.card_done": "running.fixes.check", "chat.send": "running.chat",
        "chat.card_send": "running.chat", "chat.edit": "running.chat", "case.draft": "running.chat", "replay.start": "running.replay",
        "repair.send": "running.repair", "done.mark": "running.other", "done.merge": "running.other"}


def interrupt(entries, chose, wait=5.0):
    """Stops the processes behind entries as the card's Stop does (flowapi.interrupt), in the background: the
    person's own stop of work on the card in folder `chose` (a row's Stop, Cancel on a running request)."""
    import flowapi
    try:
        flowapi.interrupt([{"pid": int(e["pid"]), "command": e.get("command") or "flow"} for e in entries
                           if e.get("pid")], wait, chose=chose)
    except Exception:  # noqa: BLE001 - one that outlives both signals is still on the card, and says so there
        pass


def files_sig(c):
    """{name: (mtime, size)} of what the app reads of a card, cheaply (one scandir each, no file read, no git): the
    card's own files, its progress files, its registry's claims, and its address task's files (the comments on its
    PR). Lock and temporary files are left out, and so is intents.json, which the owner itself writes and pushes."""
    import flowapi
    out = {}
    folders = [(c.dir, ""), (c.dir / "progress", "progress/"), (c.dir / ".res" / "holders", "holders/"),
               (c.dir.parent / ("address-" + c.name), "address/")]
    for folder, prefix in folders:
        try:
            entries = list(os.scandir(str(folder)))
        except OSError:
            continue
        for e in entries:
            if e.name.endswith((".lock", ".tmp")) or e.name in (flowintent.FILE, flowintent.LOCK) + \
                    flowapi.STATUS_CACHES:
                continue
            try:
                if e.is_file():
                    st = e.stat()
                    out[prefix + e.name] = (st.st_mtime_ns, st.st_size)
            except OSError:
                continue
    return out


def stale_of(changed):
    """What the app reads again for these changed names (files_sig's): the status for anything it is built from, and
    beside it the walkthrough, the comments on the PR, the chats and the events by their own files. Progress and the
    registry are in the `card` line itself."""
    import flowprogress
    what = []
    live = {flowprogress.FILE, flowprogress.DRAFTING_FILE}
    for n in sorted(changed):
        if n.startswith(("progress/", "holders/")) or n in live:
            if n.startswith("holders/"):
                what.append("status")
            continue
        if n.startswith("address/"):
            what.append("address")
            continue
        if n.startswith("walkthrough"):
            what.append("walkthrough")
        elif n == "chats.json":
            what.append("chats")
        elif n == "events.jsonl":
            what.append("events")
        what.append("status")
    return list(dict.fromkeys(what))


def head_of(card_dir):
    """What the card's head shows that its state.json says outright, read in a moment rather than built: its title
    (worded as its status words it, lib/flowtickets.py card_title) and, on a build card, the furthest stage it reached.
    A `card` line carries it, and every status read lays it over the status it answers with (lib/flowapi.py status),
    so a rename or a stage reached shows at once, before the status is built again. {} when there is nothing to say."""
    import json
    import flowtickets
    try:
        state = json.loads((Path(card_dir) / "state.json").read_text())
    except (OSError, ValueError):
        return {}
    if not isinstance(state, dict):
        return {}
    out = {}
    title = flowtickets.card_title(state, card_dir) or state.get("ticket")
    if isinstance(title, str) and title:
        out["title"] = title
    reached = (state.get("reached") or {}).get("stage") if isinstance(state.get("reached"), dict) else None
    if reached and (state.get("kind") or "build") == "build":
        out["reached"] = {"stage": reached}
    return out


def with_head(status, head):
    """A card's status with its head (head_of) laid over it: the same title and stage its `card` lines carry."""
    if not head or not isinstance(status, dict) or not isinstance(status.get("task"), dict):
        return status
    out = dict(status)
    if head.get("title"):
        out["task"] = dict(status["task"], title=head["title"])
    if head.get("reached"):
        out["reached"] = head["reached"]
    return out


def progress_of(card_dir):
    """The card's progress as its status carries it: `working` (its lead command) and `drafting`."""
    import flowprogress
    return {"working": flowprogress.current(card_dir),
            "drafting": flowprogress.read(card_dir, name=flowprogress.DRAFTING_FILE)}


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


def logged_reason(log):
    """The reason code a command that failed gave on its last `flow-reason:` line (bin/flow main, for a Refusal), read
    from the end of its log; None when it gave none."""
    import flowapi
    if not log:
        return None
    try:
        with open(log, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - 16384))
            tail = f.read().decode("utf-8", "replace")
    except OSError:
        return None
    found = flowapi.flow_reason(type("Out", (), {"stderr": tail, "stdout": ""})())
    return flowreasons.public(found["code"], found.get("fields")) if found else None


def reason_of(e):
    """{code, fields} for an error: its own reason code when it has one, else the engine's."""
    code = getattr(e, "code", None) if isinstance(e, flowreasons.Refusal) else (
        getattr(e, "refusal", None) or getattr(e, "reason", None))
    if isinstance(code, str) and flowreasons.is_known(code):
        return flowreasons.public(code, getattr(e, "fields", None) or {})
    return flowreasons.public("failed.engine")
