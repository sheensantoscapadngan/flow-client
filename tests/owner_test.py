#!/usr/bin/python3
"""The owner of each card's live state (lib/flowowner.py) and its intents (lib/flowintent.py): one writer per card,
requests answered at once (done, started, or saved with why), saved ones starting by themselves when what they wait
for frees, merged, taken back, dropped once not needed, and kept across a restart: python3 tests/owner_test.py

Runs against a stand-in for the service's Api in a temp folder with invented cards; nothing outside it is touched."""
import contextlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(os.path.dirname(HERE), "lib")
TMP = Path(tempfile.mkdtemp(prefix="flow-owner-"))
sys.path.insert(0, LIB)
import flowapi  # noqa: E402
import flowintent  # noqa: E402
import flowowner  # noqa: E402
import flowres  # noqa: E402

failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


# A command an intent starts: it takes its wants as the real ones do (flowres, FLOW_INTENT from its environment),
# writes what it ran, and holds them for a moment.
COMMAND = r"""
import json, os, sys, time
sys.path.insert(0, %r)
import flowres
folder, wants, log, hold = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3], float(sys.argv[4])
with flowres.phase(folder, wants, {"code": "running.test"}):
    open(log, "a").write(os.environ.get("FLOW_INTENT", "-") + "\n")
    time.sleep(hold)
""" % LIB


class FakeApi:
    """The parts of flowapi.Api the owner uses."""

    def __init__(self, work, hold=0.3):
        self.work = work
        self.calls = []
        self.busy_now = 0
        self.busy_max = 0
        self.hold = hold
        self.procs = {}
        self._local = threading.local()
        self.moot = set()
        self.lock = threading.Lock()

    def task_dir(self, name):
        d = self.work / name
        if not (d / "state.json").exists():
            raise KeyError(name)
        return d

    def res_scopes(self, d):
        return {}

    @contextlib.contextmanager
    def intent_env(self, iid, by="you", at=None):
        self._local.env = {"FLOW_INTENT": iid, "FLOW_INTENT_AT": str(at or 0)}
        try:
            yield
        finally:
            self._local.env = None

    def route(self, method, path, query, body):
        with self.lock:
            self.busy_now += 1
            self.busy_max = max(self.busy_max, self.busy_now)
        time.sleep(0.01)
        with self.lock:
            self.calls.append((method, path, body))
            self.busy_now -= 1
        return 200, {"ok": True}

    def spawn(self, name, wants):
        env = dict(os.environ, **(getattr(self._local, "env", None) or {}))
        p = subprocess.Popen([sys.executable, "-c", COMMAND, str(self.task_dir(name)), json.dumps(wants),
                              str(self.work / name / "ran.log"), str(self.hold)], env=env)
        self.procs[p.pid] = p
        return {"started": "test", "pid": p.pid}

    def retest_now(self, name, args):
        return self.spawn(name, flowintent.TEST)

    def retest_moot(self, name, args):
        return ("not_needed.running", {"what": "running.test"}) if name in self.moot else None

    def proc_of(self, pid):
        return self.procs.pop(pid, None)

    def stop(self, name):
        pass

    def step_moot(self, name, case):
        return None

    def pr_is_open(self, name):
        return False

    def post_waits(self, name, args):
        # What bin/flow post_wait says for the card now (post_held_test sets it).
        return getattr(self, "post_wait", None)

    def replies_moot(self, name, args):
        return None


def card(name):
    d = TMP / "work" / name
    d.mkdir(parents=True, exist_ok=True)
    (d / "state.json").write_text("{}")
    return d


HOLDER = r"""
import json, sys
sys.path.insert(0, %r)
import flowres
with flowres.phase(sys.argv[1], json.loads(sys.argv[2]), {"code": sys.argv[3]}):
    print("held", flush=True)
    sys.stdin.read()
""" % LIB


def hold(folder, wants, what):
    p = subprocess.Popen([sys.executable, "-c", HOLDER, str(folder), json.dumps(wants), what],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    p.stdout.readline()
    return p


def wait_for(cond, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if cond():
            return True
        time.sleep(0.02)
    return cond()


def ran(name):
    p = TMP / "work" / name / "ran.log"
    return p.read_text().split() if p.exists() else []


def serial_test():
    card("shop-titles")
    api = FakeApi(TMP / "work")
    owner = flowowner.Owner(api)
    answers = []

    def one(i):
        answers.append(owner.intent("shop-titles", {"id": "c-t%d" % i, "kind": "card.title", "args": {"title": "x%d" % i}}))

    ts = [threading.Thread(target=one, args=(i,)) for i in range(20)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    check(len(api.calls) == 20 and all(a["state"] == "done" for a in answers),
          "20 records written at once from 20 threads: every one done, none lost")
    check(api.busy_max == 1, "one writer per card: the writes never overlap")
    again = owner.intent("shop-titles", {"id": "c-t3", "kind": "card.title", "args": {"title": "x3"}})
    check(len(api.calls) == 20 and again["state"] == "done", "the same id again is answered as it was, not redone")
    check("c-t3" in owner.sections("shop-titles")["applied"], "applied ids are listed for the app to reconcile")
    owner.close()


def start_test():
    d = card("shop-free")
    api = FakeApi(TMP / "work", hold=0.5)
    owner = flowowner.Owner(api)
    got = owner.intent("shop-free", {"id": "c-free", "kind": "test.again", "args": {}})
    check(got["state"] == "started" and got.get("entry") == "r-c-free", "with the app free, Test again starts now")
    check(wait_for(lambda: ran("shop-free") == ["c-free"]), "its command runs for that intent (FLOW_INTENT)")
    entries = flowres.holders(d)
    check(not any(e.get("reserve") for e in entries) and any(e.get("intent") == "c-free" for e in entries),
          "the command holds the resources itself; the service's reservation is gone")
    check(wait_for(lambda: owner.card("shop-free").find("c-free")["state"] == "done"), "it ends done")
    owner.close()


def saved_test():
    d = card("shop-busy")
    api = FakeApi(TMP / "work", hold=0.2)
    owner = flowowner.Owner(api)
    review = hold(d, {"code": "read", "app": "drive"}, "running.review.test")
    try:
        got = owner.intent("shop-busy", {"id": "c-wait", "kind": "test.again", "args": {"scenarios": ["T2"]}})
        check(got["state"] == "saved", "with the review in its test pass, Test again is saved, not refused")
        check((got.get("waits") or {}).get("res") == "app" and got.get("reason", {}).get("code") == "wait.app"
              and got["reason"]["fields"].get("what") == "running.review.test",
              "it says why: waiting for the app, behind the review's test pass (%s)" % got.get("reason"))
        two = owner.intent("shop-busy", {"id": "c-wait2", "kind": "test.again", "args": {"scenarios": ["T3"]}})
        item = owner.card("shop-busy").find("c-wait")
        check(two.get("merged") and item["args"]["scenarios"] == ["T2", "T3"],
              "a second Test again merges into the waiting one")
        check(two.get("reason") == {"code": "not_needed.saved", "fields": {"what": "running.review.test"}}
              and two["state"] == "saved" and (two.get("waits") or {}).get("res") == "app",
              "and says it is already saved, starting when the review's test pass ends (%s)" % two.get("reason"))
        doc = owner.intent("shop-busy", {"id": "c-doc", "kind": "start.doc", "args": {}})
        check(doc["state"] == "started", "the walkthrough, which shares nothing with the test pass, starts at once")
        check(not ran("shop-busy"), "nothing tested while the review drives the app")
        freed = time.time()
        review.stdin.close()
        review.wait()
        check(wait_for(lambda: ran("shop-busy") == ["c-wait"], 3), "once the review's test pass ends, it starts by "
              "itself (%.2fs)" % (time.time() - freed))
        check(time.time() - freed < 1.5, "within a moment of the app freeing")
    finally:
        if review.poll() is None:
            review.kill()
    owner.close()


def cancel_moot_test():
    d = card("shop-cancel")
    api = FakeApi(TMP / "work")
    owner = flowowner.Owner(api)
    blocker = hold(d, {"app": "drive"}, "running.test")
    try:
        owner.intent("shop-cancel", {"id": "c-one", "kind": "test.again", "args": {}})
        got = owner.cancel("shop-cancel", "c-one")
        check(got["state"] == "cancelled", "a saved request can be taken back")
        check(not [h for h in flowres.holders(d) if h.get("intent") == "c-one"], "and its place in line goes with it")
        owner.intent("shop-cancel", {"id": "c-two", "kind": "test.again", "args": {}})
        api.moot.add("shop-cancel")
        blocker.stdin.close()
        blocker.wait()
        check(wait_for(lambda: owner.card("shop-cancel").find("c-two")["state"] == "not_needed"),
              "a saved request no longer needed by the time it could start is dropped, saying why")
        check(not ran("shop-cancel"), "and nothing ran for it")
    finally:
        if blocker.poll() is None:
            blocker.kill()
    owner.close()


def restart_test():
    d = card("shop-restart")
    (d / "show-queue.json").write_text(json.dumps({"show": ["R1"], "retest": ["T4"], "all": False}))
    api = FakeApi(TMP / "work")
    blocker = hold(d, {"app": "drive"}, "running.review.test")
    try:
        owner = flowowner.Owner(api)
        items = owner.card("shop-restart").items
        kinds = sorted(i["kind"] for i in items)
        check(kinds == ["test.again", "test.show"] and not (d / "show-queue.json").exists(),
              "the old show-queue.json becomes intents once, and is gone")
        owner.close()
        # The service restarts: the saved ones are still there and still in line.
        later = flowowner.Owner(api)
        items = later.card("shop-restart").items
        check(sorted(i["kind"] for i in items if i["state"] == "saved") == ["test.again", "test.show"],
              "after a restart the saved requests are still saved")
        check(len([h for h in flowres.holders(d) if h.get("reserve") and h.get("waits")]) == 2,
              "and take their places in line again")
        later.close()
    finally:
        blocker.kill()
        blocker.wait()


def order_test():
    """A command started in a terminal waits behind what the person asked for in the app first."""
    d = card("shop-line")
    api = FakeApi(TMP / "work", hold=0.2)
    owner = flowowner.Owner(api)
    blocker = hold(d, {"app": "drive"}, "running.review.test")
    try:
        owner.intent("shop-line", {"id": "c-first", "kind": "test.again", "args": {}})
        terminal = subprocess.Popen([sys.executable, "-c", COMMAND, str(d), json.dumps({"app": "drive"}),
                                     str(d / "ran.log"), "0.1"], env=dict(os.environ, FLOW_INTENT="terminal"))
        time.sleep(0.3)
        blocker.stdin.close()
        blocker.wait()
        terminal.wait(10)
        check(wait_for(lambda: ran("shop-line") == ["c-first", "terminal"]),
              "the app's saved request goes first, the terminal's after (%s)" % ran("shop-line"))
    finally:
        if blocker.poll() is None:
            blocker.kill()
    owner.close()


def moot_reasons_test():
    """Why a saved request is no longer needed, read from the card's files by the service's own checks (flowapi)."""
    d, folder = card("shop-moot"), card("address-shop-moot")

    class Files:
        step_moot, replies_moot = flowapi.Api.step_moot, flowapi.Api.replies_moot

        def task_dir(self, name):
            return TMP / "work" / name

        def address_folder(self, name, d):
            return folder

    def report(sc):
        (d / "test-report.md").write_text("# Test report\n\n```json\n%s\n```\n" % json.dumps({"scenarios": [sc]}))
    go_ahead = flowintent.KINDS["go_ahead"]
    report({"id": "T2", "result": "needs-you"})
    check(go_ahead.revalidate(Files(), "shop-moot", {"thread": "step:T2"}) is None,
          "a Go ahead on a step that still waits on the person is still needed")
    report({"id": "T2", "result": "pass"})
    check(go_ahead.revalidate(Files(), "shop-moot", {"thread": "step:T2"}) == ("not_needed.test_ran", {"scenario": "T2"}),
          "a test pass since ran it: not needed, the pass ran it")
    report({"id": "T2", "result": "fail", "by": "you"})
    check(flowapi.Api.step_moot(Files(), "shop-moot", "T2") == ("not_needed.not_waiting", {}),
          "the person marked it: it waits on them no more")
    (folder / "state.json").write_text(json.dumps({"address": {"posted": ["PRRT_1-100"]}}))
    post = flowintent.KINDS["post.replies"]
    check(post.revalidate(Files(), "shop-moot", {"replies": [{"key": "PRRT_1-100", "text": "Done."}]})
          == ("not_needed.posted_already", {}), "a saved Post whose replies are all up already is not needed")
    check(post.revalidate(Files(), "shop-moot", {"replies": [{"key": "PRRT_1-100", "text": "Done."},
                                                             {"key": "PRRT_2-200", "text": "Kept."}]}) is None,
          "one still to post: it goes ahead")
    browser = flowapi.ApiError(409, "Replay needs Flow's own browser.", "no_browser", refusal="cant_replay.no_browser")
    gone = flowapi.ApiError(409, "the task's worktree is gone", refusal="failed.worktree_gone")
    check(browser.reason == "no_browser" and flowowner.reason_of(browser) == {"code": "cant_replay.no_browser", "fields": {}}
          and gone.reason == "failed.worktree_gone" and flowowner.reason_of(gone)["code"] == "failed.worktree_gone",
          "a refusal keeps the older word the app reads as its reason, and an intent failing on it records its code")


# A command that refuses, as bin/flow main does: its words, then its reason code on a `flow-reason:` line, into its log.
REFUSING = r"""
import json, sys, time
log = open(sys.argv[1], "a")
time.sleep(0.1)
log.write("flow: the branch could not be pushed (git says why above)\n")
log.write("flow-reason: " + json.dumps({"code": "failed.push_refused", "fields": {"why": "signin"}}) + "\n")
log.close()
sys.exit(1)
"""


def failed_reason_test():
    """A request whose command refuses with a reason code ends failed with that code, not the engine's generic one,
    so the app can say why plainly."""
    card("shop-refused")
    api = FakeApi(TMP / "work")

    def refusing(name, args):
        log = TMP / "work" / name / "app-test.log"
        p = subprocess.Popen([sys.executable, "-c", REFUSING, str(log)])
        api.procs[p.pid] = p
        return {"started": "test", "pid": p.pid, "log": str(log)}
    api.retest_now = refusing
    owner = flowowner.Owner(api)
    got = owner.intent("shop-refused", {"id": "c-refused", "kind": "test.again", "args": {}})
    check(got["state"] == "started", "the request starts")
    item = lambda: owner.card("shop-refused").find("c-refused")
    check(wait_for(lambda: item()["state"] == "failed"), "its command fails, so the request ends failed")
    check(item().get("reason") == {"code": "failed.push_refused", "fields": {"why": "signin"}},
          "with the reason the command gave, read from its log (%s)" % item().get("reason"))
    listed = [i for i in owner.sections("shop-refused")["intents"] if i["id"] == "c-refused"]
    check(listed and listed[0]["state"] == "failed", "and the card's live state lists it failed, for the app")
    owner.close()


def cancel_running_test():
    """Cancel on a request already running stops what it started; it ends cancelled, nothing left running."""
    d = card("shop-running")
    api = FakeApi(TMP / "work", hold=30)
    owner = flowowner.Owner(api)
    got = owner.intent("shop-running", {"id": "c-long", "kind": "test.again", "args": {}})
    check(got["state"] == "started", "the request starts")
    check(wait_for(lambda: ran("shop-running") == ["c-long"]), "its command runs")
    took = time.time()
    out = owner.cancel("shop-running", "c-long")
    check(out.get("stopping") is True and out["state"] == "started", "Cancel on it answers that it is stopping it")
    item = lambda: owner.card("shop-running").find("c-long")
    check(wait_for(lambda: item()["state"] == "cancelled", 8), "it ends cancelled (%s, %.1fs)"
          % (item()["state"], time.time() - took))
    check(not [h for h in flowres.holders(d) if h.get("intent") == "c-long"], "and nothing of it is left running")
    owner.close()


def post_held_test():
    """Post replies and push: taken at once whatever runs; it waits only for what post_wait names (an edit in progress,
    an owed check that it starts first), says so, and fails plainly when the check leaves the edits owed."""
    d = card("shop-post")
    api = FakeApi(TMP / "work")
    owner = flowowner.Owner(api)
    args = {"replies": [{"key": "PRRT_1-100", "text": "Done."}], "push": True}
    # A chat turn answering holds the code in case it edits: post_wait says nothing holds the post.
    chat = hold(d, {"code": "write", "conversation:chat-c1": "turn"}, "running.chat")
    try:
        api.post_wait = None
        got = owner.intent("shop-post", {"id": "c-post1", "kind": "post.replies", "args": args})
        check(got["state"] in ("started", "done"), "with a chat turn answering, Post starts at once (%s)" % got["state"])
        check(wait_for(lambda: owner.card("shop-post").find("c-post1")["state"] == "done"), "and posts")
        # The turn changes the code: Post is taken, saved, and says what it waits for.
        api.post_wait = {"code": "wait.entry", "what": {"code": "running.chat"}, "behind": "w-1", "line": "x"}
        got = owner.intent("shop-post", {"id": "c-post2", "kind": "post.replies", "args": args})
        check(got["state"] == "saved" and got["reason"]["code"] == "wait.entry"
              and got["reason"]["fields"].get("what") == "running.chat",
              "an edit in progress keeps Post waiting, saying it waits for Flow's reply (%s)" % got.get("reason"))
        api.post_wait = None
        chat.stdin.close()
        chat.wait()
        check(wait_for(lambda: owner.card("shop-post").find("c-post2")["state"] == "done"),
              "once the turn ends, the saved Post goes by itself")
    finally:
        if chat.poll() is None:
            chat.kill()
    # Edits owed their check: the check starts first, then Post goes once it settled them.
    api.post_wait = {"code": "wait.check", "what": None, "behind": None, "line": "x"}
    got = owner.intent("shop-post", {"id": "c-post3", "kind": "post.replies", "args": args})
    items = owner.card("shop-post").items
    checks = [i for i in items if i["kind"] == "check.edits"]
    check(got["state"] == "saved" and got["reason"]["code"] == "wait.check" and len(checks) == 1
          and got.get("waits", {}).get("res") == "check",
          "with edits owed their check, Post starts the check and waits for it (%s)" % got.get("reason"))
    check(wait_for(lambda: owner.card("shop-post").find("c-post3")["state"] == "failed")
          and owner.card("shop-post").find("c-post3")["reason"]["code"] == "failed.check_unsettled",
          "a check that leaves the edits owed fails the post, saying why, never waiting for ever")
    api.post_wait = {"code": "wait.check", "what": None, "behind": None, "line": "x"}
    blocker = hold(d, {"code": "read"}, "running.fixes.check")
    try:
        owner.intent("shop-post", {"id": "c-post4", "kind": "post.replies", "args": args})
        api.post_wait = None
        blocker.stdin.close()
        blocker.wait()
        check(wait_for(lambda: owner.card("shop-post").find("c-post4")["state"] == "done"),
              "once the check settled the edits, the post goes by itself")
    finally:
        if blocker.poll() is None:
            blocker.kill()
    owner.close()


def ended_card_test():
    """What was asked of a card before Mark done, a merge or a delete ended its work (lib/flowres.py ended) never starts
    after it, and what it stopped is taken back, never failed."""
    folder = card("shop-ended")
    api = FakeApi(TMP / "work", hold=60)
    owner = flowowner.Owner(api)
    owner.start()
    try:
        running = owner.intent("shop-ended", {"kind": "test.again", "args": {}})
        saved = owner.intent("shop-ended", {"kind": "test.show", "args": {}})
        flows = owner.intent("shop-ended", {"kind": "test.again", "args": {"scenarios": ["T2"]}}, by="flow")
        find = lambda a: owner.card("shop-ended").find(a["id"])["state"]  # noqa: E731
        check(wait_for(lambda: ran("shop-ended"), 20) and find(running) == "running" and find(saved) == "saved"
              and find(flows) == "saved", "a test runs, and two more wait for it, one of them Flow's own (%s, %s, %s)"
              % (find(running), find(saved), find(flows)))
        # As the cleanup writes it, before it stops anything (lib/flowdone.py run).
        (folder / "done.json").write_text(json.dumps({"started": "now", "ended_ns": time.time_ns()}))
        with flowres.ended(folder, {"code": "running.other"}, command="done", grace=(2.0, 2.0, 2.0)):
            pass
        check(wait_for(lambda: {find(running), find(saved), find(flows)} == {"cancelled"}, 10),
              "all of it was taken back, and none failed (%s, %s, %s)" % (find(running), find(saved), find(flows)))
        time.sleep(0.6)
        check(len(ran("shop-ended")) == 1 and not flowres.holders(folder), "nothing started after it, and nothing runs (%s, %s)" % (ran("shop-ended"), flowres.holders(folder)))
        again = owner.intent("shop-ended", {"kind": "test.again", "args": {}})
        check(wait_for(lambda: len(ran("shop-ended")) == 2, 20) and find(again) == "running",
              "what the person asks for afterwards runs (%s, %s)" % (ran("shop-ended"), find(again)))
        with flowres.ended(folder, {"code": "running.other"}, command="done", grace=(2.0, 2.0, 2.0)):
            pass
    finally:
        owner.close()


def kinds_test():
    check(set(flowintent.KINDS) >= {"decide", "address.decide", "step.mark", "go_ahead", "test.again", "fix.make",
                                    "post.replies", "chat.send", "replay.start", "start.test", "start.review"},
          "every action has a kind")
    exported = json.loads((Path(LIB) / "flowintent_kinds.json").read_text())
    check(exported == flowintent.kinds_json(), "lib/flowintent_kinds.json lists every kind as the engine has them")
    post = flowintent.KINDS["post.replies"]
    merged = post.merge({"replies": [{"key": "PRRT_1-100", "text": "Done."}, {"key": "PRRT_2-200", "text": "Kept."}],
                         "push": True},
                        {"replies": [{"key": "PRRT_2-200", "text": "Kept it as is."}, {"key": "PRRT_3-300", "text": "No."}]})
    check(merged["replies"] == [{"key": "PRRT_1-100", "text": "Done."}, {"key": "PRRT_2-200", "text": "Kept it as is."},
                                {"key": "PRRT_3-300", "text": "No."}] and merged["push"] is True,
          "a second Post while one waits joins it: every reply by thread, the later text winning, pushing if either "
          "asked (%r)" % merged)
    push = flowintent.KINDS["address.push_back"]
    check(push.wants({"key": "PRRT_1-100"}) == {"conversation:address-prepare": "turn"}
          and push.target({"key": "PRRT_1-100"}) == "push_back:PRRT_1-100" and push.slow,
          "Push back drafts in the comments' read-ahead conversation, one per thread")
    for name, k in flowintent.KINDS.items():
        if not k.records_only:
            flowres.check_wants(k.wants({"thread": "step:T2", "case": "T2", "session": "discuss", "chat": "a1"}))
    check(True, "every kind's wants are resources the registry knows")


class DueApi(FakeApi):
    """A service whose cards have a status, built by the owner itself (status_fns) with nobody reading it: a review
    card whose `decide` completes triage, and a build card whose decision leaves a fix waiting."""

    def __init__(self, work):
        super().__init__(work)
        self.statuses = {}
        self.stamps = {}
        self.builds = 0

    def single_flight(self, key, compute):
        return compute()

    def cards(self):
        return [self.work / n / "state.json" for n in sorted(self.statuses)]

    def upkeep(self, name, status):
        # What Api.upkeep does from each status built: the follow-up after a push, the walkthrough rewrite, lookups.
        self.upkept = getattr(self, "upkept", []) + [(name, (status or {}).get("followup"))]

    def set_status(self, name, status):
        self.statuses[name] = status
        self.stamps[name] = self.stamps.get(name, 0) + 1

    def status_fns(self, name):
        d = self.task_dir(name)

        def build():
            self.builds += 1
            return json.loads(json.dumps(self.statuses.get(name)))
        # As Api.stamp: what the status is built from, the card's registry included.
        return (lambda: (self.stamps.get(name, 0), tuple(h.get("id") for h in flowres.holders(d))), build)

    def route(self, method, path, query, body):
        code, obj = super().route(method, path, query, body)
        name = path.split("/")[3]
        if path.endswith("/decisions"):
            # `flow decide`: the last finding decided, so triage is complete and its comment waits to be drafted.
            s = self.statuses[name]
            if s["task"]["kind"] == "review":
                s["triage"] = {"complete": True, "decisions": [{"id": "TRI-1", "decision": "comment"}]}
                s["comments"]["to_draft"] = ["TRI-1"]
            else:
                s["findings"]["fixes_due"] = True
                s["discuss"]["points"].append({"id": "D-2", "decision": "change", "status": "pending"})
            self.set_status(name, s)
        if path.endswith("/actions/draft-comments") and getattr(self, "drafts_write", True):
            s = self.statuses[name]
            s["comments"]["drafts"] = [{"n": 1, "ids": s["comments"]["to_draft"], "posted": False}]
            s["comments"]["to_draft"] = []
            self.set_status(name, s)
        return code, obj

    def started(self, name, action):
        return [c for c in self.calls if c[1] == "/api/tasks/%s/%s" % (name, action)]


def review_status():
    return {"task": {"kind": "review"}, "triage": {"complete": False}, "followup": {},
            "comments": {"drafts": [], "posted": [], "to_draft": []}}


def ticks(owner, name, seconds=1.0):
    """The owner's own thread at work for a while (it ticks every POLL_S), with no read of the card's status."""
    owner.card(name)
    time.sleep(seconds)


def due_draft_test():
    """The report: the findings decided on a review, and the person gone to another card. Nobody reads the card's
    status and no page is open: the owner builds the status itself, sees the drafting due and starts it, once."""
    card("shop-due")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api)
    api.owner = owner
    api.set_status("shop-due", review_status())
    got = owner.intent("shop-due", {"id": "c-decide", "kind": "decide", "args": {"key": "TRI-1", "decision": "comment"}})
    check(got["state"] == "done", "deciding the last finding is a record, done at once")
    check(wait_for(lambda: len(api.started("shop-due", "actions/draft-comments")) == 1, 5),
          "with no page open and no status read, Flow starts drafting the comments by itself")
    ticks(owner, "shop-due")
    check(len(api.started("shop-due", "actions/draft-comments")) == 1, "exactly once, however many ticks and builds")
    item = [i for i in owner.card("shop-due").items if i["kind"] == "start.draft-comments"]
    check(len(item) == 1 and item[0]["id"].startswith("due-draft-") and item[0]["by"] == "you",
          "as one request with an id from the set of drafts due (%s)" % [i["id"] for i in item])
    owner.close()
    # A restart: the drafting is in intents.json, so the new owner does not start it again, even while still due.
    api.drafts_write = False
    later = flowowner.Owner(api)
    api.owner = later
    ticks(later, "shop-due")
    check(len(api.started("shop-due", "actions/draft-comments")) == 1, "a restart does not start it a second time")
    later.close()


def due_failed_test():
    """A drafting that fails waits for the person's Draft again: never started over and over."""
    card("shop-due-fail")
    api = DueApi(TMP / "work")
    api.drafts_write = False
    owner = flowowner.Owner(api, upkeep=0.5)
    api.owner = owner
    owner.start()
    s = review_status()
    s["triage"] = {"complete": True}
    s["comments"]["to_draft"] = ["TRI-1"]
    api.set_status("shop-due-fail", s)
    check(wait_for(lambda: len(api.started("shop-due-fail", "actions/draft-comments")) == 1, 5),
          "drafts already due when the service starts are drafted with nobody looking")
    api.set_status("shop-due-fail", api.statuses["shop-due-fail"])
    owner.forget_status("shop-due-fail")
    ticks(owner, "shop-due-fail")
    check(len(api.started("shop-due-fail", "actions/draft-comments")) == 1,
          "an attempt that left them due is not started again by itself")
    owner.close()


def due_unheld_test():
    """Drafting what was decided waits for nothing else on the PR: with a review running, or the author's new commits
    in, it starts at once; only another drafting (its conversation) holds it."""
    d = card("shop-due-review")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api)
    api.owner = owner
    api.set_status("shop-due-review", review_status())
    review = hold(d, {"code": "write", "conversation:review": "turn"}, "running.review")
    try:
        owner.intent("shop-due-review", {"id": "c-decide", "kind": "decide",
                                         "args": {"key": "TRI-1", "decision": "comment"}})
        check(wait_for(lambda: len(api.started("shop-due-review", "actions/draft-comments")) == 1, 5),
              "with a review running, the drafting due starts at once")
    finally:
        review.stdin.close()
        review.wait()
    owner.close()
    d = card("shop-due-pushed")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api)
    api.owner = owner
    s = review_status()
    s["comments"]["posted"] = [{"ids": ["TRI-0"]}]
    s["comments"]["to_draft"] = ["TRI-2"]
    s["followup"] = {"author_pushed": True, "undecided": []}
    api.set_status("shop-due-pushed", s)
    other = hold(d, {"conversation:comments": "turn"}, "running.comments")
    try:
        owner.card("shop-due-pushed")
        owner.forget_status("shop-due-pushed")
        item = lambda: next((i for i in owner.card("shop-due-pushed").items if i["kind"] == "start.draft-comments"), None)
        check(wait_for(lambda: item() is not None and item()["state"] == "saved", 5)
              and item()["reason"]["code"] == "wait.conversation",
              "with the author's new commits in, it is due too; another drafting running holds it, saying so (%s)"
              % (item() or {}).get("reason"))
        other.stdin.close()
        other.wait()
        check(wait_for(lambda: len(api.started("shop-due-pushed", "actions/draft-comments")) == 1, 5),
              "and it starts once that one ends")
    finally:
        if other.poll() is None:
            other.kill()
    owner.close()


def due_fixes_test():
    """A build card: a decision recorded after the build leaves its fix waiting; the fix starts with no page open."""
    card("shop-due-fix")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api)
    api.owner = owner
    api.set_status("shop-due-fix", {"task": {"kind": "build"}, "findings": {"fixes_due": False},
                                    "discuss": {"points": [{"id": "D-1", "decision": "change", "status": "applied"}]}})
    owner.intent("shop-due-fix", {"id": "c-later", "kind": "decide", "args": {"key": "LATE-1", "decision": "change"}})
    check(wait_for(lambda: len(api.started("shop-due-fix", "fix")) == 1, 5),
          "the decision's fix starts by itself, with nobody reading the card")
    ticks(owner, "shop-due-fix")
    check(len(api.started("shop-due-fix", "fix")) == 1, "once for that set of fixes")
    owner.close()


def due_late_build_test():
    """What held the code lets go, and the status is read from what runs then, a moment before the watcher sees it. That
    status is as good as a later one: with nothing else moving on the card, the fix it was due starts all the same."""
    d = card("shop-due-late")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api, poll=60, follow=60)  # looked at by hand only
    api.owner = owner
    api.set_status("shop-due-late", {"task": {"kind": "build"}, "findings": {"fixes_due": True},
                                     "discuss": {"points": [{"id": "D-1", "decision": "change", "status": "pending"}]}})
    other = hold(d, {"code": "read"}, "running.run.reviews")
    slow, reading = threading.Event(), threading.Event()
    plain = api.status_fns

    def status_fns(name):
        stamp, build = plain(name)

        def held():
            reading.set()
            slow.wait(10)
            return build()
        return stamp, held
    try:
        c = owner.card("shop-due-late")
        owner.rebuild(c)
        check(wait_for(lambda: [i["state"] for i in c.items] == ["saved"] and not c.building, 5),
              "the fix waits for what holds the code (%s)" % [i["state"] for i in c.items])
        owner.tick(c)
        check(wait_for(lambda: not c.building and c.status_read > c.moved_at, 5), "its status is up to date meanwhile")
        other.stdin.close()
        other.wait()
        api.status_fns, c.status_fns = status_fns, None
        owner.rebuild(c)
        check(reading.wait(5), "the status is read once it let go")
        owner.tick(c)
        slow.set()
        check(wait_for(lambda: not c.building, 5), "and is built after the watcher saw that")
        for _ in range(3):
            owner.tick(c)
        check(wait_for(lambda: len(api.started("shop-due-late", "fix")) == 1, 3), "the fix starts, with nothing else moving")
    finally:
        slow.set()
        if other.poll() is None:
            other.kill()
        owner.close()


def failing_status_test():
    """A request waits, and the card's status can't be built: tried again, further and further apart, not at each look."""
    d = card("shop-failing")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api, poll=60, follow=60)  # looked at by hand only
    api.owner = owner
    api.set_status("shop-failing", {"task": {"kind": "build"}, "findings": {"fixes_due": True},
                                    "discuss": {"points": [{"id": "D-1", "decision": "change", "status": "pending"}]}})
    other = hold(d, {"code": "read"}, "running.run.reviews")
    tries, broken, plain = [], [True], api.status_fns

    def status_fns(name):
        stamp, build = plain(name)

        def counted():
            tries.append(time.time())
            if broken[0]:
                raise ValueError("a file it reads is half written")
            return build()
        return stamp, counted
    try:
        c = owner.card("shop-failing")
        owner.rebuild(c)
        check(wait_for(lambda: c.waiting and not c.building, 5), "the fix waits in line")
        api.status_fns, c.status_fns = status_fns, None
        other.stdin.close()
        other.wait()
        until = time.time() + 4
        while time.time() < until:
            owner.tick(c)
            time.sleep(0.02)
        check(2 <= len(tries) <= 4, "a status that can't be built is tried a few times in 4 s, not at each of its looks (%d)" % len(tries))
        broken[0] = False
        until = time.time() + 12
        while time.time() < until and not api.started("shop-failing", "fix"):
            owner.tick(c)
            time.sleep(0.02)
        check(len(api.started("shop-failing", "fix")) == 1 and wait_for(lambda: c.failures == 0, 5), "once it can be, the fix starts with nothing else moving")
    finally:
        if other.poll() is None:
            other.kill()
        owner.close()


def restarted_due_test():
    """Due work saved behind something that runs, and the service starts again (the app was updated) before it could
    start: the new one starts it once its turn comes, whether what it waited for ended before or after."""
    for name, ends_first in (("shop-restart-before", True), ("shop-restart-after", False)):
        d = card(name)
        api = DueApi(TMP / "work")
        api.set_status(name, {"task": {"kind": "build"}, "findings": {"fixes_due": True},
                              "discuss": {"points": [{"id": "D-1", "decision": "change", "status": "pending"}]}})
        other = hold(d, {"code": "read"}, "running.run.reviews")
        first = later = None

        def ended():
            other.stdin.close()
            other.wait()
        try:
            api.owner = first = flowowner.Owner(api)
            first.start()
            first.rebuild(first.card(name))
            check(wait_for(lambda: [i["state"] for i in first.card(name).items] == ["saved"], 5), "%s: the fix is saved" % name)
            first.close()
            if ends_first:
                ended()
            api.owner = later = flowowner.Owner(api)
            later.start()
            later.rebuild(later.card(name))
            if not ends_first:
                check(wait_for(lambda: later.card(name).waiting, 5) and not api.started(name, "fix"), "%s: it waits in line again" % name)
                ended()
            check(wait_for(lambda: api.started(name, "fix"), 10), "%s: the new service starts it" % name)
            time.sleep(0.5)
            check(len(api.started(name, "fix")) == 1, "%s: once" % name)
        finally:
            if other.poll() is None:
                other.kill()
            for o in (first, later):
                if o is not None:
                    o.close()


class StreamApi(FakeApi):
    """A route that answers a stream and does its work on a thread of its own (flowapi.Api.background), as Fix it does:
    its command takes what the request reserved."""
    intent_env = flowapi.Api.intent_env
    background = flowapi.Api.background

    def route(self, method, path, query, body):
        def work(put):
            env = dict(os.environ, **(getattr(self._local, "intent", None) or {}))
            wants = {"code": "write", "conversation:discuss": "turn"}
            p = subprocess.Popen([sys.executable, "-c", COMMAND, str(self.task_dir("shop-stream")), json.dumps(wants),
                                  str(self.work / "shop-stream" / "ran.log"), "0"], env=env)
            self.procs[p.pid] = p
            put({"type": "flow", "event": "exit", "code": p.wait()})
        return 200, self.background(work)


def stream_intent_test():
    """A command started from a route's own thread takes over its request's reservation, and never waits behind it: Fix
    it waited for itself for ever."""
    d = card("shop-stream")
    api = StreamApi(TMP / "work")
    owner = flowowner.Owner(api)
    try:
        owner.intent("shop-stream", {"id": "c-stream", "kind": "fix.make", "args": {}})
        check(wait_for(lambda: owner.card("shop-stream").find("c-stream")["state"] == "done", 8),
              "Fix it's command runs, and its request ends (%s)" % {k: owner.card("shop-stream").find("c-stream").get(k)
                                                                    for k in ("state", "reason")})
        ran = (d / "ran.log").read_text().split() if (d / "ran.log").exists() else []
        check(ran == ["c-stream"], "it carries the request it was started for (%s)" % ran)
    finally:
        for p in list(api.procs.values()):
            if p.poll() is None:
                p.kill()
        owner.close()


def due_together_test():
    """Comment on all clear defects: saved at the click in the engine (it survives a restart), and posted as one review
    once every comment is drafted."""
    card("shop-together")
    api = DueApi(TMP / "work")
    owner = flowowner.Owner(api)
    api.owner = owner
    api.set_status("shop-together", review_status())
    # The drafting runs and has not written the drafts yet.
    api.drafts_write = False
    owner.intent("shop-together", {"id": "c-all", "kind": "decide", "args": {"key": "TRI-1", "decision": "comment"}})
    got = owner.intent("shop-together", {"id": "c-together", "kind": "post.comments", "args": {"together": ["TRI-1"]}})
    check(got["state"] == "saved", "the post together is saved while its comments are still to draft (%s)" % got["state"])
    check(wait_for(lambda: len(api.started("shop-together", "actions/draft-comments")) == 1, 5), "drafting starts")
    owner.close()
    later = flowowner.Owner(api)
    api.owner = later
    later.card("shop-together")
    check(later.card("shop-together").find("c-together")["state"] == "saved", "after a restart it is still saved")
    s = api.statuses["shop-together"]
    s["comments"]["drafts"] = [{"n": 1, "ids": ["TRI-1"], "posted": False}]
    s["comments"]["to_draft"] = []
    api.set_status("shop-together", s)
    later.forget_status("shop-together")
    check(wait_for(lambda: later.card("shop-together").find("c-together")["state"] == "done", 5),
          "once drafted, they go up together, by themselves")
    posts = [c[2] for c in api.calls if c[1].endswith("/comments/post")]
    check(posts == [{"together": ["TRI-1"]}], "posted once, as the click asked (%s)" % posts)
    later.close()


SCOPED_HOLDER = r"""
import json, sys
from pathlib import Path
sys.path.insert(0, %r)
import flowres
with flowres.phase(sys.argv[1], json.loads(sys.argv[2]), {"code": "running.replay"},
                   scopes={"browser": Path(sys.argv[3])}):
    print("held", flush=True)
    sys.stdin.read()
""" % LIB


def cross_card_test():
    """A request saved behind another card's claim on a shared resource (the machine's browser) starts once that
    claim frees, though nothing on its own card changed."""
    a, b = card("shop-browser-a"), card("shop-browser-b")
    scope = TMP / "browser"
    scope.mkdir(exist_ok=True)
    api = FakeApi(TMP / "work")
    api.res_scopes = lambda d: {"browser": scope}
    owner = flowowner.Owner(api)
    other = subprocess.Popen([sys.executable, "-c", SCOPED_HOLDER, str(b), json.dumps({"browser": "whole"}),
                              str(scope)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    other.stdout.readline()
    try:
        got = owner.intent("shop-browser-a", {"id": "c-replay", "kind": "replay.start", "args": {}})
        check(got["state"] == "saved" and (got.get("waits") or {}).get("res") == "browser",
              "a replay is saved while another card's replay has the browser (%s)" % got.get("waits"))
        # The owner has looked at the card since: nothing on it changes from here on.
        time.sleep(0.6)
        other.stdin.close()
        other.wait()
        check(wait_for(lambda: owner.card("shop-browser-a").find("c-replay")["state"] != "saved", 3),
              "once the other card lets go of the browser, it starts by itself (%s)"
              % owner.card("shop-browser-a").find("c-replay")["state"])
    finally:
        if other.poll() is None:
            other.kill()
    owner.close()


def due_upkeep_test():
    """Flow's own follow-up after the author pushed, the walkthrough rewrite and the lookups run on the owner's own
    schedule, from a status it builds itself: no read, no app window."""
    card("shop-pushed")
    api = DueApi(TMP / "work")
    s = review_status()
    s["followup"] = {"author_pushed": True}
    api.set_status("shop-pushed", s)
    owner = flowowner.Owner(api, upkeep=0.5)
    api.owner = owner
    owner.start()
    check(wait_for(lambda: ("shop-pushed", {"author_pushed": True}) in getattr(api, "upkept", []), 5),
          "the card's upkeep runs from a status the owner built, with no read of it")
    api.set_status("shop-pushed", dict(s, followup={"author_pushed": True, "head": "h2"}))
    check(wait_for(lambda: ("shop-pushed", {"author_pushed": True, "head": "h2"}) in api.upkept, 5),
          "and again, from the new status, once what it is built from changed")
    owner.close()


class LineApi(DueApi):
    """A service on a machine that works on so many cards at a time: Build starts a command that holds the build's
    conversation and one of the machine's turns, as `flow run` does."""

    def __init__(self, work, scope, hold=0.6):
        super().__init__(work)
        self.hold = hold
        self.scope = scope

    def res_scopes(self, d):
        return {"turn": self.scope}

    def spawn(self, name, wants):
        env = dict(os.environ, **(getattr(self._local, "env", None) or {}))
        p = subprocess.Popen([sys.executable, "-c", LINE_COMMAND, str(self.task_dir(name)), json.dumps(wants),
                              str(self.work / name / "ran.log"), str(self.hold), str(self.scope)], env=env)
        self.procs[p.pid] = p
        return {"started": "run", "pid": p.pid}

    def route(self, method, path, query, body):
        code, obj = super().route(method, path, query, body)
        if path.endswith("/actions/run"):
            return 200, self.spawn(path.split("/")[3], flowintent.action_wants("run"))
        return code, obj


LINE_COMMAND = r"""
import json, os, sys, time
from pathlib import Path
sys.path.insert(0, %r)
import flowres
folder, wants, log, hold, scope = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3], float(sys.argv[4]), sys.argv[5]
flowres.turn_limit = lambda: 1
with flowres.phase(folder, wants, {"code": "running.run"}, scopes={"turn": Path(scope)}):
    open(log, "a").write(os.environ.get("FLOW_INTENT", "-") + "\n")
    time.sleep(hold)
""" % LIB


def build_status(asked=None, action="run"):
    return {"task": {"kind": "build"}, "next": {"action": action}, "line": {"asked": asked} if asked else None}


def line_test():
    """The machine works on one card at a time here: a second Build is saved with its place in line and starts by
    itself when the first is done; Build next changes who goes first; one taken out of the line never starts."""
    print("== builds wait their turn on the machine, and start by themselves")
    names = ["shop-line-%d" % i for i in range(1, 5)]
    for n in names:
        card(n)
    scope = flowres.turn_scope(TMP / "line-cache")
    was = flowres.turn_limit
    flowres.turn_limit = lambda: 1
    api = LineApi(TMP / "work", scope, hold=1.2)
    for n in names:
        api.set_status(n, build_status())
    owner = flowowner.Owner(api)
    api.owner = owner
    owner.start()
    try:
        first = owner.intent(names[0], {"id": "c-b1", "kind": "start.run", "args": {}})
        check(first["state"] == "started", "the first Build starts at once")
        second = owner.intent(names[1], {"id": "c-b2", "kind": "start.run", "args": {}})
        check(second["state"] == "saved" and second.get("reason", {}).get("code") == "wait.turn"
              and second["reason"]["fields"].get("n") == 1 and second["reason"]["fields"].get("of") == 1,
              "the second is saved, waiting its turn: first in line, one at a time (%s)" % second.get("reason"))
        third = owner.intent(names[2], {"id": "c-b3", "kind": "start.run", "args": {}})
        fourth = owner.intent(names[3], {"id": "c-b4", "kind": "start.run", "args": {}})
        check(third["state"] == "saved" and third["reason"]["fields"].get("n") == 2
              and fourth["reason"]["fields"].get("n") == 3, "the third and the fourth are second and third in line")
        check(flowres.line(scope)["waiting"] == names[1:], "the line is in the order they were asked")
        # Build next on the fourth; the third is taken out of the line.
        flowres.first_in_line(scope, names[3])
        gone = owner.cancel(names[2], "c-b3")
        check(gone["state"] == "cancelled", "one taken out of the line is cancelled, not refused")
        check(wait_for(lambda: owner.card(names[3]).find("c-b4").get("waits", {}).get("n") == 1
                       and owner.card(names[1]).find("c-b2").get("waits", {}).get("n") == 2, 3),
              "the card put first says first in line, and the one before it second, with nothing clicked on either")
        check(ran(names[1]) == [] and ran(names[3]) == [], "nothing that waits has started while the first works")
        check(wait_for(lambda: ran(names[3]) == ["c-b4"], 6), "when the first is done, the card put first starts by itself")
        check(ran(names[1]) == [], "and only that one: the machine works on one at a time")
        check(wait_for(lambda: ran(names[1]) == ["c-b2"], 6), "then the next in line")
        check(wait_for(lambda: owner.card(names[1]).find("c-b2")["state"] == "done", 6) and ran(names[2]) == [],
              "the one taken out of the line never started")
        check(flowres.line(scope) == {"limit": 1, "working": [], "waiting": []}, "and the line is empty at the end")
    finally:
        owner.close()
        flowres.turn_limit = was


def due_build_test():
    """A plan approved while the machine has no turn free: the build is asked for (bin/flow BUILD_ASKED) and the card's
    owner keeps its place in line and starts it, once; taken out of the line, it is never asked for again."""
    print("== a build asked for while the machine was full starts when its turn comes")
    busy, waits, leaves = card("shop-full"), card("shop-approved"), card("shop-left")
    scope = flowres.turn_scope(TMP / "due-cache")
    was = flowres.turn_limit
    flowres.turn_limit = lambda: 1
    api = LineApi(TMP / "work", scope, hold=1.0)
    api.set_status("shop-full", build_status())
    # The owner looks at every card by itself now and then (its upkeep), as it does after each command it started ends.
    owner = flowowner.Owner(api, upkeep=0.3)
    api.owner = owner
    owner.start()
    try:
        owner.intent("shop-full", {"id": "c-full", "kind": "start.run", "args": {}})
        for d in (waits, leaves):
            (d / flowowner.BUILD_ASKED).write_text(json.dumps({"at": 1700000000000000000}))
            api.set_status(d.name, build_status(asked=1700000000000000000))
            owner.card(d.name)

        def due(name):
            return [i for i in owner.card(name).items if i.get("due") == "build"]
        check(wait_for(lambda: len(due("shop-approved")) == 1 and len(due("shop-left")) == 1, 5),
              "with nobody looking, the owner keeps each asked-for build's place in line")
        item = due("shop-approved")[0]
        check(item["kind"] == "start.run" and item["by"] == "you" and item["state"] == "saved"
              and (item.get("reason") or {}).get("code") == "wait.turn",
              "as the person's own Build, saved and waiting its turn (%s)" % item.get("reason"))
        owner.cancel("shop-left", due("shop-left")[0]["id"])
        check(not (leaves / flowowner.BUILD_ASKED).exists(), "taken out of the line, its ask is gone")
        api.set_status("shop-left", build_status())
        check(wait_for(lambda: ran("shop-approved") == [item["id"]], 6), "its build starts by itself when the turn frees")
        check(not (waits / flowowner.BUILD_ASKED).exists(), "and the ask goes as it starts, so it starts once")
        api.set_status("shop-approved", build_status())
        ticks(owner, "shop-approved", 1.5)
        check(len(ran("shop-approved")) == 1 and ran("shop-left") == [],
              "exactly once, and the one taken out of the line never")
        # Building no longer the next step (the plan was opened to change): the ask is not carried out.
        moved = card("shop-reopened")
        (moved / flowowner.BUILD_ASKED).write_text(json.dumps({"at": 1700000000000000001}))
        api.set_status("shop-reopened", build_status(asked=1700000000000000001, action="plan"))
        ticks(owner, "shop-reopened", 0.8)
        check(not [i for i in owner.card("shop-reopened").items if i.get("due") == "build"],
              "an ask on a card whose next step is no longer the build starts nothing")
    finally:
        owner.close()
        flowres.turn_limit = was


try:
    for suite in (line_test, due_build_test, serial_test, start_test, saved_test, cancel_moot_test, restart_test, order_test, moot_reasons_test,
                  failed_reason_test, cancel_running_test, ended_card_test, post_held_test, kinds_test, due_draft_test,
                  due_failed_test, due_unheld_test, due_fixes_test, due_late_build_test, failing_status_test, restarted_due_test,
                  stream_intent_test,
                  due_together_test, due_upkeep_test, cross_card_test):
        suite()
finally:
    shutil.rmtree(str(TMP), ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
