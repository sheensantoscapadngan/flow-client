#!/usr/bin/python3
"""How fast a change on a card reaches the app through its owner (lib/flowowner.py, design.md section 46): a status is
built once per change however many notice it (the watcher, a command's report, the app reading while it is built), and
what the person watches that state.json says outright (the title, the stage reached) rides the `card` line itself, so
it never waits for a build: python3 tests/feed_builds_test.py

Runs against a stand-in for the service's Api in a temp folder with an invented card; nothing outside it is touched.
The real service is timed in tests/run.py feed_latency_test."""
import json
import os
import queue
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(os.path.dirname(HERE), "lib")
TMP = Path(tempfile.mkdtemp(prefix="flow-feed-latency-"))
sys.path.insert(0, LIB)
import flowintent  # noqa: E402
import flowapi  # noqa: E402
import flowowner  # noqa: E402

failures = []
# How long the stand-in build takes: about what a real status takes, so a read always lands while one is built.
BUILD_S = 0.3


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


class FakeApi:
    """The parts of flowapi.Api the owner uses, with a status build that counts itself."""

    def __init__(self, work):
        self.work = work
        self.lock = threading.Lock()
        self.builds = []
        self._flights = {}

    def task_dir(self, name):
        return self.work / name

    def res_scopes(self, d):
        return {}

    def task_state(self, d):
        return json.loads((Path(d) / "state.json").read_text())

    def tree_stamp_fresh(self, wt):
        return None

    def single_flight(self, key, compute):
        return compute()

    def route(self, method, path, query, body):
        # POST /api/tasks/<card>/title, as `flow title` writes it.
        name = path.split("/")[3]
        p = self.work / name / "state.json"
        state = json.loads(p.read_text())
        state["title"] = body["title"]
        write(p, json.dumps(state))
        return 200, {"task": name, "title": body["title"]}

    def stamp(self, name):
        """What Api.stamp reads: every file of the card (its mtime and size), but its intents and progress."""
        d = self.work / name
        return tuple(sorted((e.name, e.stat().st_mtime_ns, e.stat().st_size) for e in os.scandir(str(d))
                            if e.is_file() and e.name not in (flowintent.FILE, flowintent.LOCK, "progress.json")
                            and not e.name.endswith((".lock", ".tmp"))))

    def build(self, name):
        def run():
            with self.lock:
                self.builds.append(time.time())
            state = json.loads((self.work / name / "state.json").read_text())
            time.sleep(BUILD_S)
            return {"task": {"name": name, "title": state.get("title")}, "open": {"items": []}}
        return run


def write(p, text):
    tmp = Path(str(p) + ".tmp")
    tmp.write_text(text)
    os.replace(str(tmp), str(p))


def card(name, title):
    d = TMP / "work" / name
    d.mkdir(parents=True, exist_ok=True)
    write(d / "state.json", json.dumps({"ticket": name, "branch": name, "stages": {}, "title": title,
                                        "reached": {"stage": "planning"}}))
    return d


def lines_until(q, pred, limit):
    """The feed's lines until one matches `pred` (that one last), or until `limit` seconds pass."""
    got, deadline = [], time.time() + limit
    while time.time() < deadline:
        try:
            got.append(q.get(timeout=max(0.0, deadline - time.time())))
        except queue.Empty:
            break
        if pred(got[-1]):
            break
    return got


def one_build_per_change_test():
    """The double build: a change noticed by the watcher, by a command's report and by the app's reads (one on every
    `card` line, as a status read lands right after it, and a poll every few ms) is built once."""
    name = "ABC-123"
    folder = card(name, "shop export")
    api = FakeApi(TMP / "work")
    owner = flowowner.Owner(api)
    stamp, build = (lambda: api.stamp(name)), api.build(name)
    try:
        owner.status(name, stamp, build)
        q = owner.subscribe([name])
        stop = threading.Event()
        app = queue.Queue()

        def reader():
            # The app: every line it gets is passed on, and a `card` line is followed by a status read at once.
            while not stop.is_set():
                try:
                    line = q.get(timeout=0.05)
                except queue.Empty:
                    continue
                if line.get("type") == "card":
                    owner.status(name, stamp, build)
                app.put(line)

        def poller():
            while not stop.is_set():
                owner.status(name, stamp, build)
                time.sleep(0.005)
        threads = [threading.Thread(target=reader, daemon=True), threading.Thread(target=poller, daemon=True)]
        for t in threads:
            t.start()
        counts = []
        for i in range(6):
            time.sleep(0.4)
            with api.lock:
                before = len(api.builds)
            write(folder / "notes.md", "the orders export, take %d\n" % i)
            if i % 2:
                # A command's report of the same write (lib/flowclient.py), racing the watcher.
                owner.report(name)
            lines_until(app, lambda l: l.get("type") == "stale" and "status" in l["what"], 10)
            # Anything a second build would push comes within one more build.
            time.sleep(BUILD_S * 2.5)
            with api.lock:
                counts.append(len(api.builds) - before)
        stop.set()
        for t in threads:
            t.join(5)
        check(counts == [1] * 6, "each change is built once, with the app reading on every line and polling while "
                                 "it is built, reported or not (builds per change: %r)" % counts)
        s, stale, _ = owner.status(name, stamp, build)
        check(not stale, "the status read after them is current")

        # A change made while a build is under way is built once more after it: the same inputs never twice, newer
        # ones always.
        with api.lock:
            before = len(api.builds)
        write(folder / "notes.md", "first\n")
        owner.report(name)
        time.sleep(BUILD_S / 3)
        write(folder / "notes.md", "second, while the first is built\n")
        owner.report(name)
        deadline = time.time() + 10
        while time.time() < deadline:
            s, stale, _ = owner.status(name, stamp, build)
            if not stale:
                break
            time.sleep(0.02)
        time.sleep(BUILD_S * 2.5)
        with api.lock:
            n = len(api.builds) - before
        check(n == 2 and not owner.status(name, stamp, build)[1],
              "a change while a build runs is built once more after it, and the status is then current (%d builds)" % n)

        # What the stamp cannot see (forget_status) is built again even when the stamp stayed the same.
        with api.lock:
            before = len(api.builds)
        owner.forget_status(name)
        time.sleep(BUILD_S * 2.5)
        with api.lock:
            n = len(api.builds) - before
        check(n == 1, "a change the stamp cannot see is built again, once (%d builds)" % n)
        owner.unsubscribe([name], q)
    finally:
        owner.close()


def title_inline_test():
    """A rename reaches the feed within one report, carried on the `card` line itself: no build waited for."""
    name = "ABC-124"
    folder = card(name, "shop export")
    api = FakeApi(TMP / "work")
    owner = flowowner.Owner(api, poll=60, follow=60)  # no watcher look: only the report and the intent push
    stamp, build = (lambda: api.stamp(name)), api.build(name)
    try:
        owner.status(name, stamp, build)
        q = owner.subscribe([name])
        with api.lock:
            before = len(api.builds)

        # A file written by a command that reports it: the line is on the feed by the time report() returns.
        state = json.loads((folder / "state.json").read_text())
        state.update(title="shop export, renamed", reached={"stage": "building"})
        write(folder / "state.json", json.dumps(state))
        began = time.time()
        owner.report(name)
        took = time.time() - began
        line = next((l for l in iter_now(q) if l.get("type") == "card"), None)
        head = (line or {}).get("sections", {}).get("head") or {}
        check(head.get("title") == "shop export, renamed" and head.get("reached") == {"stage": "building"},
              "the report's card line carries the new title and stage (%r)" % head)
        with api.lock:
            built = len(api.builds) - before
        check(took < BUILD_S / 2 and built <= 1,
              "it went out within the report (%.0f ms), not after a build of the status" % (took * 1000))

        # A read while the status is built again answers with the old status, but the new title and stage on it.
        s, stale, _ = owner.status(name, stamp, build)
        laid = flowowner.with_head(s, flowowner.head_of(folder))
        check(stale and s["task"]["title"] == "shop export" and laid["task"]["title"] == "shop export, renamed"
              and laid["reached"] == {"stage": "building"},
              "a read of the status still being built shows the new title too (with_head), never the old one")

        # `flow title` with flow home running: the owner writes it (a records-only intent), and the card line with
        # the new title is on the feed before the intent answers, so before the command that asked prints and ends.
        answer = owner.intent(name, {"kind": "card.title", "args": {"title": "shop export, final"}}, source="terminal")
        line = next((l for l in iter_now(q) if l.get("type") == "card"
                     and (l["sections"].get("head") or {}).get("title") == "shop export, final"), None)
        check(answer.get("state") == "done" and line is not None,
              "a title written through the owner is on the feed when its intent answers (%r)" % answer.get("state"))
        owner.unsubscribe([name], q)
    finally:
        owner.close()


class SharedFlights(FakeApi):
    """The stand-in with the service's own single_flight: callers asking at the same time share one build."""

    def __init__(self, work):
        super().__init__(work)
        self._lock = threading.Lock()

    single_flight = flowapi.Api.single_flight


def forced_after_write_test():
    print("== a read asked for after a write never takes a build that began before it")
    name = "shop-forced"
    d = card(name, "Old title")
    api = SharedFlights(TMP / "work")
    owner = flowowner.Owner(api)
    started, gate = threading.Event(), threading.Event()
    hold = [False]

    def build():
        title = json.loads((d / "state.json").read_text())["title"]
        if hold[0] and not started.is_set():
            # The background build read its inputs before the write below, and is still running.
            started.set()
            gate.wait(5)
        return {"task": {"name": name, "title": title}}

    def stamp():
        return api.stamp(name)

    first, _, _ = owner.status(name, stamp, build)
    hold[0] = True
    owner.forget_status(name)
    started.wait(5)
    s = json.loads((d / "state.json").read_text())
    s["title"] = "New title"
    write(d / "state.json", json.dumps(s))
    # An engine that joined the older build would wait for it: let it go after a second rather than hang.
    threading.Timer(1.0, gate.set).start()
    forced, stale, _ = owner.status(name, stamp, build, force=True)
    check(first["task"]["title"] == "Old title" and forced["task"]["title"] == "New title" and not stale,
          "a forced read (a refresh after a write) answers with what was written, not the build already under way")
    gate.set()
    c = owner.card(name)
    deadline = time.time() + 5
    while time.time() < deadline and c.building:
        time.sleep(0.01)
    check(not c.building and owner.built(name)[0]["task"]["title"] == "New title",
          "the older build, finishing after it, does not replace the newer status")
    owner.close()


def shown_requests_test():
    """A status lists as applied only the requests it shows: one built before a request was applied never lists it,
    however late it is read, so the app keeps the click's own result over it; a `card` line, which carries no status,
    lists none."""
    name = "ABC-126"
    d = card(name, "x0")
    api = FakeApi(TMP / "work")
    owner = flowowner.Owner(api)
    started, gate = threading.Event(), threading.Event()
    hold = [False]

    def build():
        title = json.loads((d / "state.json").read_text())["title"]
        if hold[0] and not started.is_set():
            # This build read its inputs before the request below, and is still running when it is applied.
            started.set()
            gate.wait(5)
        return {"task": {"name": name, "title": title}}

    def stamp():
        return api.stamp(name)

    def building():
        c = owner.card(name)
        deadline = time.time() + 5
        while time.time() < deadline and c.building:
            time.sleep(0.01)
        return c.building

    owner.status(name, stamp, build)
    q = owner.subscribe([name])
    hold[0] = True
    owner.forget_status(name)
    started.wait(5)
    got = owner.intent(name, {"id": "c-one", "kind": "card.title", "args": {"title": "x1"}})
    s, stale, applied = owner.status(name, stamp, build)
    check(got["state"] == "done" and "c-one" in owner.sections(name)["applied"], "the request is applied")
    check(s["task"]["title"] == "x0" and stale and "c-one" not in applied,
          "a status built before the request, read after its answer, does not list it as applied")
    pushed = [l for l in iter_now(q) if l.get("type") == "card"]
    check(pushed and all("applied" not in l["sections"] for l in pushed),
          "the card line pushed for it lists no applied requests: it carries no status")
    gate.set()
    check(not building(), "the status is built again after the request")
    s, stale, applied = owner.status(name, stamp, build)
    check(s["task"]["title"] == "x1" and not stale and "c-one" in applied,
          "the status built after the request shows it, and lists it")
    hold[0] = False

    # Whatever the order of requests, builds and reads: every status that lists a request shows that request's
    # result or a later one's, never an earlier one.
    wrong, reads, stop = [], [0], threading.Event()

    def reader():
        while not stop.is_set():
            s, _, applied = owner.status(name, stamp, build)
            reads[0] += 1
            shown = int(s["task"]["title"][1:])
            listed = max([int(i[3:]) for i in applied if i.startswith("c-n")] or [0])
            if shown < listed:
                wrong.append((shown, listed))

    readers = [threading.Thread(target=reader) for _ in range(4)]
    for t in readers:
        t.start()
    for i in range(2, 42):
        owner.intent(name, {"id": "c-n%d" % i, "kind": "card.title", "args": {"title": "x%d" % i}})
        time.sleep(0.003 * (i % 4))
    check(not building(), "the builds settle")
    stop.set()
    for t in readers:
        t.join()
    s, stale, applied = owner.status(name, stamp, build)
    check(not wrong and reads[0] > 40, "over %d reads racing 40 requests, no status listed a request it did not show%s"
          % (reads[0], (": %s" % wrong[:3]) if wrong else ""))
    check(s["task"]["title"] == "x41" and "c-n41" in applied, "the last request shows, and is listed, once it settles")
    owner.unsubscribe([name], q)
    last = owner.sections(name)["rev"]
    owner.close()
    # The service started again: the card's rev goes on above where it ended, so the app, which ignores a status
    # older than the one it shows, takes the new service's.
    time.sleep(0.05)
    again = flowowner.Owner(api)
    check(again.sections(name)["rev"] > last, "a service started again counts the card's rev on from above the last one")
    again.close()


def iter_now(q):
    """The lines already on the feed, without waiting."""
    while True:
        try:
            yield q.get_nowait()
        except queue.Empty:
            return


def head_test():
    d = TMP / "work" / "review-ABC-125"
    d.mkdir(parents=True, exist_ok=True)
    write(d / "state.json", json.dumps({"kind": "review", "ticket": "ABC-125", "review": {"pr": {"title": "Shop list"}},
                                        "reached": {"stage": "planning"}}))
    check(flowowner.head_of(d) == {"title": "Shop list"},
          "a review card's head is its title as its status words it, and no build stage")
    write(d / "state.json", "{not json")
    check(flowowner.head_of(d) == {} and flowowner.with_head({"task": {"title": "x"}}, {}) == {"task": {"title": "x"}},
          "a state.json that does not read says nothing, and the status stays as built")


try:
    for suite in (one_build_per_change_test, title_inline_test, head_test, forced_after_write_test, shown_requests_test):
        suite()
finally:
    # Status builds still running in the background finish before their cards' folders go.
    for th in threading.enumerate():
        if th.name.startswith("flow-status-"):
            th.join(10)
    shutil.rmtree(str(TMP), ignore_errors=True)
if failures:
    print("\n%d FAILED" % len(failures))
    for f in failures:
        print("  - " + f)
    sys.exit(1)
print("\nALL PASSED")
