#!/usr/bin/env python3
"""A command that spins is bounded and seen (lib/flowapi.py start_command, lib/flowprogress.py LIMITS and judge):

- every command flow home starts in the background goes through one place, which writes its start and end in the
  card's events and keeps a log;
- a short check nobody waits on is ended at its kind's deadline, and its end says so;
- the check after a reply runs one at a time on a card, and asked again while it runs, once more, never once per ask;
- work a person started is never ended for them: once nothing works for it but itself and it shows nothing for its
  kind's limit, the card says so (stalled, with Stop), whatever the card's other commands write meanwhile;
- a recording is read and turned into text once for as long as its file stays the same;
- the engine's own background commands (bin/flow start_background) are held to the same: one place starts them, each
  leaves its start and end on the card, and one with a deadline ends itself and what it started when it passes it.

The "flow" here is a small stand-in script, so nothing depends on the engine or on an agent.

    python3 tests/background_test.py
"""
import ast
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
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "lib"))
import flowapi  # noqa: E402
import flowcast  # noqa: E402
import flowpid  # noqa: E402
import flowprogress as fp  # noqa: E402
import flowsupport  # noqa: E402

TMP = Path(tempfile.mkdtemp(prefix="flow-background-tests-"))
WORK = TMP / "work"
WORK.mkdir()
RUNS = TMP / "runs.jsonl"
STUB = TMP / "flow-stub.py"
STUB.write_text('''import json, os, sys, time
args = sys.argv[1:]
def note(what):
    with open(os.environ["STUB_RUNS"], "a") as f:
        f.write(json.dumps({"what": what, "at": time.time(), "pid": os.getpid(), "args": args[:2]}) + "\\n")
note("start")
if os.environ.get("STUB_SPIN") == "1":
    while True:
        pass
time.sleep(float(os.environ.get("STUB_SECONDS", "0")))
if args[:2] == ["record", "--draft"]:
    body = json.load(open(args[args.index("--draft-body") + 1]))
    sys.stderr.write("read the conversation\\n")
    print(json.dumps({"proposals": [], "from_turn": len(open(os.environ["STUB_RUNS"]).readlines()),
                      "conversation": body.get("session")}))
note("end")
''')
failures = []


def check(cond, msg):
    print(("PASS " if cond else "FAIL ") + msg)
    if not cond:
        failures.append(msg)


def api(**env):
    return flowapi.Api([sys.executable, str(STUB)], WORK, "token", "test", env=dict({"STUB_RUNS": str(RUNS)}, **env))


def card(name):
    d = WORK / name
    (d / "worktree").mkdir(parents=True)
    (d / "state.json").write_text(json.dumps({"kind": "build", "stages": {}, "worktree": str(d / "worktree")}))
    return d


def events(d, kind="background"):
    try:
        lines = (d / "events.jsonl").read_text().splitlines()
    except OSError:
        return []
    return [e for e in map(json.loads, lines) if e.get("type") == kind]


def runs():
    return [json.loads(l) for l in RUNS.read_text().splitlines()] if RUNS.exists() else []


def until(cond, secs=10):
    deadline = time.time() + secs
    while time.time() < deadline and not cond():
        time.sleep(0.05)
    return cond()


class limits:
    """The block runs with these limits for a kind of command, in place of the table's."""

    def __init__(self, kind, **over):
        self.kind, self.over = kind, over

    def __enter__(self):
        self.was = dict(fp.LIMITS[self.kind])
        fp.LIMITS[self.kind].update(self.over)

    def __exit__(self, *_):
        fp.LIMITS[self.kind] = self.was


def one_place_test():
    print("== flow home starts its background commands in one place")
    allowed = {"start_command": "the one place",
               "stream": "a turn the person waits on: its lines are streamed to them as they come",
               "turn_stream": "the same, for a turn no prepared command takes"}
    found = []
    for name in ("flowapi.py", "flowowner.py", "flowhome.py"):
        tree = ast.parse((ROOT / "lib" / name).read_text())
        for fn in ast.walk(tree):
            if not isinstance(fn, ast.FunctionDef):
                continue
            for n in ast.walk(fn):
                if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "Popen" \
                        and "flow_cmd" in ast.dump(n.args[0] if n.args else n) and fn.name not in allowed:
                    found.append("%s:%d %s()" % (name, n.lineno, fn.name))
    check(not found, "no flow command is started detached anywhere but start_command (%s)%s" % (
        ", ".join(sorted(set(found))) or "none",
        "\n  Start it with self.start_command(what, args, cwd, kind, name): it gets a log, its start and end in the "
        "card's events, and its kind's deadline (lib/flowprogress.py LIMITS)." if found else ""))
    check(all(isinstance(v.get("deadline_s"), (int, type(None))) and "quiet_s" in v for v in fp.LIMITS.values())
          and fp.LIMITS["work"]["deadline_s"] is None and fp.LIMITS["work"]["quiet_s"]
          and all(v["deadline_s"] for k, v in fp.LIMITS.items() if k != "work"),
          "every kind has its limit in one table: a deadline for what nobody watches, none for a person's work, which "
          "has a limit on silence instead")


def recorded_test():
    print("== a background command leaves its start, its end and a log on the card")
    d = card("ABC-1")
    a = api()
    got = a.record_draft("ABC-1", {"session": "discuss"})
    ev = events(d)
    check(got.get("conversation") == "discuss" and [e["status"] for e in ev] == ["start", "exit"],
          "the check after a reply answers, and its start and end are in the card's events (%s)" % ev)
    start, end = (ev + [{}, {}])[:2]
    log = d / start.get("log", "missing")
    check(start.get("what") == "draft" and start.get("command") == "record --draft" and start.get("group") == "check"
          and start.get("deadline_s") == fp.LIMITS["check"]["deadline_s"] and isinstance(start.get("pid"), int)
          and end.get("pid") == start.get("pid") and end.get("code") == 0 and isinstance(end.get("seconds"), int)
          and "error" not in end, "they say what ran, as which process, for how long it may and how it ended (%s)" % ev)
    check(log.is_file() and log.parent.name == "logs" and "read the conversation" in log.read_text(),
          "its log is in the card's logs folder, with what it wrote beside its answer (%s)" % start.get("log"))
    check("tmp" not in json.dumps([e.get("command") for e in ev]) and "flow-message" not in json.dumps(ev),
          "an event names the command, never the file its message was in")
    a.record_draft("ABC-1", {"session": "discuss", "pending": True})
    check(len(events(d)) == 2, "what waits is read in a moment, with no event for each look")
    a.keep_record_later("ABC-1", str(d / "worktree"))
    check(until(lambda: [e["status"] for e in events(d) if e["what"] == "record"] == ["start", "exit"]),
          "a command nobody waits on (the record kept) leaves the same two events (%s)" % events(d)[2:])
    rows = [r for r in flowsupport.run_lines("card-1", d, 0, lambda s: s) if r.get("type") == "background"]
    check([(r["command"], r["code"]) for r in rows] == [("draft", 0), ("record", 0)]
          and all(r["start"] and r["end"] and r["seconds"] is not None for r in rows),
          "the support logs list them, each with its start, end and length (%s)" % rows)


def coalesced_test():
    print("== the check after a reply runs one at a time on a card, and once more however often it is asked meanwhile")
    d = card("ABC-2")
    a = api(STUB_SECONDS="1")
    before = len(runs())
    answers, errors = [], []

    def ask(session="discuss"):
        try:
            answers.append(a.record_draft("ABC-2", {"session": session}))
        except Exception as e:  # noqa: BLE001
            errors.append(e)
    first = threading.Thread(target=ask)
    first.start()
    until(lambda: len([r for r in runs()[before:] if r["what"] == "start"]) == 1)
    later = [threading.Thread(target=ask) for _ in range(6)]
    for t in later:
        t.start()
        time.sleep(0.05)
    for t in [first] + later:
        t.join(30)
    mine = runs()[before:]
    starts = [r["at"] for r in mine if r["what"] == "start"]
    ends = [r["at"] for r in mine if r["what"] == "end"]
    check(len(starts) == 2 and not errors and len(answers) == 7,
          "seven asks, six of them while the first ran: two runs, and every ask is answered (%d runs, %d answers, %s)"
          % (len(starts), len(answers), errors))
    check(len(ends) == 2 and starts[1] >= ends[0], "the second starts once the first has ended, never beside it")
    check(len({json.dumps(x, sort_keys=True) for x in answers}) == 2 and len(events(d)) == 4,
          "the six that waited share the later run's answer, and the card's events show two checks")
    # Two conversations of one card: each is read, still one at a time.
    before = len(runs())
    ts = [threading.Thread(target=ask, args=(s,)) for s in ("discuss", "thread:a", "thread:b", "thread:a")]
    for t in ts:
        t.start()
        time.sleep(0.1)
    for t in ts:
        t.join(30)
    mine = runs()[before:]
    spans = sorted((r["at"], r["what"]) for r in mine)
    check([w for _, w in spans] == ["start", "end"] * 3 and {x.get("conversation") for x in answers[7:]} == {
        "discuss", "thread:a", "thread:b"},
          "another conversation's check is not dropped: each runs once, one after the other (%s)" % [w for _, w in spans])
    # Another card's check has a lane of its own: it never waits for this card's.
    slow = threading.Thread(target=ask)
    slow.start()
    until(lambda: len(runs()) > before + 6)
    started = time.time()
    got = a.latest_flight(("draft", "ABC-9"), "discuss", lambda: "its own lane")
    check(got == "its own lane" and time.time() - started < 0.5, "another card's check never waits for this card's")
    slow.join(30)


def deadline_test():
    print("== a check that spins is ended at its deadline, and its end says so")
    d = card("ABC-3")
    a = api(STUB_SPIN="1")
    with limits("check", deadline_s=1):
        started = time.time()
        try:
            a.record_draft("ABC-3", {"session": "discuss"})
            refused = None
        except flowapi.ApiError as e:
            refused = str(e)
        took = time.time() - started
    ev = events(d)
    end = ev[-1] if ev else {}
    check(refused is not None and "no answer" in refused and took < 10,
          "the ask is answered with why, within its deadline and the time to stop it (%.1f s: %s)" % (took, refused))
    check(end.get("status") == "exit" and "ended after 1 s" in (end.get("error") or "") and end.get("code") not in (0, None),
          "its end is in the card's events, saying it was ended and after how long (%s)" % end)
    check(not flowpid.alive(end.get("pid")), "the process is gone")
    log = d / ev[0]["log"]
    check("ended after 1 s" in log.read_text(), "and its log says the same")
    with limits("upkeep", deadline_s=1):
        a.keep_record_later("ABC-3", str(d / "worktree"))
        check(until(lambda: any(e["what"] == "record" and e["status"] == "exit" and e.get("error") for e in events(d)), 15),
              "a detached command that spins is ended the same way (%s)" % events(d)[-1])
    print("== work a person started is never ended for them")
    proc = a.start_command("run", ["run"], d / "worktree", "work", "ABC-3")
    time.sleep(2)
    start = [e for e in events(d) if e["what"] == "run"]
    check(proc.poll() is None and len(start) == 1 and "deadline_s" not in start[0],
          "it has no deadline and still runs; its progress is what says when it shows no sign of work")
    flowapi.end_group(proc, grace=2)
    check(until(lambda: any(e["what"] == "run" and e["status"] == "exit" for e in events(d))),
          "and its end is written when it is stopped")


def alone_test():
    print("== a command at work alone with nothing to show is stalled, whatever else writes to the card's logs")
    quiet = fp.LIMITS["work"]["quiet_s"]
    t0 = 1_800_000_000.0
    w = {"command": "followup", "state": "running", "pid": os.getpid(), "started": fp.stamp(t0),
         "last_output": fp.stamp(t0 + quiet * 3), "estimate_s": 600, "busy": False}
    alive = lambda pid: True  # noqa: E731
    check(fp.judge(w, now=t0 + quiet * 3 + 5, is_alive=alive)["state"] == "running",
          "while it does not say it is alone, a fresh file in the logs folder keeps it running, as before")
    j = fp.judge(dict(w, alone_since=fp.stamp(t0 + 60)), now=t0 + 60 + quiet - 1, is_alive=alive)
    check(j["state"] == "running", "alone for less than the limit: running")
    j = fp.judge(dict(w, alone_since=fp.stamp(t0 + 60)), now=t0 + quiet * 3 + 5, is_alive=alive)
    check(j["state"] == "stalled" and j["idle_s"] == int(quiet * 3 + 5 - 60),
          "alone and silent past the limit: stalled, for as long as it has been, though the logs folder was just "
          "written (%s, %s)" % (j["state"], j["idle_s"]))
    check(fp.judge(dict(w, alone_since=None), now=t0 + quiet * 3 + 5, is_alive=alive)["state"] == "running",
          "helped again: running")

    d = TMP / "ticker"
    (d / "logs").mkdir(parents=True)
    (d / "pending").mkdir()
    now = [t0]
    helped = [True]
    ticker = fp.Ticker("followup", d, d / "logs", d / "pending", lambda: {}, lambda: [], emit=None, clock=lambda: now[0],
                       helped=lambda: helped[0])
    try:
        read = lambda: json.loads((d / fp.FILE).read_text())  # noqa: E731
        ticker.poke()
        check(read().get("alone_since") is None, "with an agent, a process or a wait for it, it is not alone")
        now[0] += 100
        ticker.poke()
        helped[0] = False
        now[0] += 20
        ticker.poke()
        since = fp.seconds(read().get("alone_since"))
        check(since is not None and abs(since - (t0 + 100)) <= 1,
              "once nothing works for it, it says since when: the last time something did (%s)" % read().get("alone_since"))
        # Another command of the card writes to the same logs folder every minute (a chat's turn, a check).
        for i in range(8):
            now[0] += 60
            other = d / "logs" / ("app-discuss-%d.log" % i)
            other.write_text("a reply\n")
            os.utime(str(other), (now[0], now[0]))
            ticker.poke()
        j = fp.judge(read(), now=now[0], is_alive=alive)
        check(j["state"] == "stalled" and j["idle_s"] >= quiet,
              "eight minutes on, with the folder written every minute by something else: stalled (%s after %s s)"
              % (j["state"], j["idle_s"]))
        ticker.progress.count(1, 3, "scenarios")
        ticker.poke()
        j = fp.judge(read(), now=now[0] + 5, is_alive=alive)
        check(j["state"] == "running", "a step or a count that moves is a sign of work: running again (%s)" % j["state"])
        helped[0] = True
        ticker.poke()
        check(read().get("alone_since") is None, "and with help again it is no longer alone")
    finally:
        ticker.stop_event.set()

    print("== what works for a command: the processes it started")
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
    try:
        check(child.pid in (flowpid.children(os.getpid()) or []), "a process it started is one of its children")
    finally:
        child.kill()
        child.wait()
    check(child.pid not in (flowpid.children(os.getpid()) or [-1]), "one that ended is not")


def recording_once_test():
    print("== a recording is read and turned into text once while its file stays the same")
    d = TMP / "casts-card"
    cast = d / "test-casts" / "T1-run.cast"
    flowcast.write(cast, {"version": 2, "command": "shop list"}, [[0.0, "shop> lsit\x08\x08\x08ist\r\n3 orders\r\n"]])
    calls = []
    plain = flowcast.plain
    flowcast.plain = lambda c: (calls.append(1), plain(c))[1]
    try:
        first = flowcast.reader(d)("test-casts/T1-run.cast")
        for _ in range(5):
            again = flowcast.reader(d)("test-casts/T1-run.cast")
        check(first == again and first["response"] == "shop> list\n3 orders" and len(calls) == 1,
              "six reads of a card's status render it once (%d times)" % len(calls))
        time.sleep(0.01)
        flowcast.write(cast, {"version": 2, "command": "shop list"}, [[0.0, "4 orders\r\n"]])
        check(flowcast.reader(d)("test-casts/T1-run.cast")["response"] == "4 orders" and len(calls) == 2,
              "a recording written again is read again")
        check(flowcast.reader(d)("test-casts/none.cast") is None and flowcast.reader(d, lambda rel: False)(
            "test-casts/T1-run.cast") is None, "one that is not there, or not this scenario's, is still not read")
    finally:
        flowcast.plain = plain


ENGINE_STUB = TMP / "engine-stub.py"
ENGINE_STUB.write_text('''import importlib.machinery, importlib.util, os, subprocess, sys, time
# The engine's own entry (bin/flow background_run) around a stand-in for a command's work: it starts a helper, as a
# command starts an agent, then spins or ends.
loader = importlib.machinery.SourceFileLoader("flow_engine", os.environ["ENGINE"])
spec = importlib.util.spec_from_loader("flow_engine", loader)
flow = importlib.util.module_from_spec(spec)
loader.exec_module(flow)
def work():
    helper = subprocess.Popen(["sleep", "300"])
    open(os.environ["STUB_HELPER"], "w").write(str(helper.pid))
    print("inherits its own mark: %s" % (flow.BACKGROUND_ENV in os.environ), flush=True)
    while os.environ.get("STUB_SPIN") == "1":
        pass
    helper.kill()
    return int(os.environ.get("STUB_CODE", "0"))
sys.exit(flow.background_run(work))
''')


def load_engine():
    import importlib.machinery
    import importlib.util
    os.environ.update(HOME=str(TMP / "home"), FLOW_CONFIG_DIR=str(TMP / "config"), FLOW_WORK_DIR=str(WORK))
    for name in ("home", "config"):
        (TMP / name).mkdir(exist_ok=True)
    (TMP / "config" / "machine.json").write_text("{}")
    loader = importlib.machinery.SourceFileLoader("flow_engine", str(ROOT / "bin" / "flow"))
    spec = importlib.util.spec_from_loader("flow_engine", loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


def engine_test():
    print("== the engine starts its own background commands in one place")
    source = (ROOT / "bin" / "flow").read_text()
    # A process the engine starts that is not a command's background work, by the function that starts it.
    allowed = {"start_background": "the one place",
               "home_start_stop": "flow home itself, the service: it runs until it is stopped"}
    found = []
    for fn in ast.walk(ast.parse(source)):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for n in ast.walk(fn):
            if not (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "Popen"):
                continue
            detached = any(k.arg in ("start_new_session", "preexec_fn") for k in n.keywords)
            command = ast.dump(n.args[0]) if n.args else ""
            if detached and ("FLOW_CMD" in command or "'flow'" in command) and fn.name not in allowed:
                found.append("bin/flow:%d %s()" % (n.lineno, fn.name))
    check(not found, "no flow command is started detached in the engine anywhere but start_background (%s)%s" % (
        ", ".join(sorted(set(found))) or "none",
        "\n  Start it with start_background(t, what, args, kind): it gets a log, its start and end in the card's "
        "events, and its kind's deadline (lib/flowprogress.py LIMITS), which it keeps itself." if found else ""))
    flow = load_engine()
    flow.FLOW_CMD = [sys.executable, str(ENGINE_STUB)]
    helper = TMP / "helper.pid"
    os.environ.update(ENGINE=str(ROOT / "bin" / "flow"), STUB_HELPER=str(helper))

    def task(name):
        d = card(name)
        return d, type("T", (), {"dir": d, "worktree": d / "worktree", "state": None, "p": lambda self, n: d / n})()
    d, t = task("ABC-7")
    proc = flow.start_background(t, "record-check", ["record", "--check", "plan:Q1"], "check")
    check(until(lambda: len(events(d)) == 2, 30), "a check that ends leaves two events on its card (%s)" % events(d))
    start, end = (events(d) + [{}, {}])[:2]
    check(start.get("status") == "start" and start.get("what") == "record-check" and start.get("group") == "check"
          and start.get("command") == "record --check" and start.get("pid") == proc.pid
          and start.get("deadline_s") == fp.LIMITS["check"]["deadline_s"] and (d / str(start.get("log"))).is_file(),
          "its start says what it is, its kind, its deadline and where its log is (%s)" % start)
    check(end.get("status") == "exit" and end.get("pid") == proc.pid and end.get("code") == 0 and "error" not in end
          and isinstance(end.get("seconds"), int), "its end is written by the command itself, with how it ended (%s)" % end)
    check("inherits its own mark: False" in (d / start["log"]).read_text(),
          "what it starts in turn is not taken for a background command of that kind")
    rows = [r for r in flowsupport.run_lines("card-1", d, 0, lambda s: s) if r.get("type") == "background"]
    check(len(rows) == 1 and rows[0]["command"] == "record-check" and rows[0]["code"] == 0 and rows[0]["end"],
          "the support log reads it as one run, as it reads flow home's (%s)" % rows)

    print("== an engine check that spins ends itself at its deadline, with what it started, and says so")
    d, t = task("ABC-8")
    os.environ["STUB_SPIN"] = "1"
    try:
        with limits("check", deadline_s=1):
            proc = flow.start_background(t, "record-check", ["record", "--check", "plan:Q1"], "check")
        gone = until(lambda: proc.poll() is not None, 20)
        end = next((e for e in events(d) if e["status"] == "exit"), {})
        check(gone and "ended after 1 s" in (end.get("error") or "") and end.get("code") == 124,
              "nobody waits on it, so it ends itself, and its end says it was ended and after how long (%s)" % end)
        check(until(lambda: helper.exists() and not flowpid.alive(int(helper.read_text())), 10),
              "what it had started is gone with it")
        check("ended after 1 s" in (d / events(d)[0]["log"]).read_text(), "and its log says the same")
        print("== the card's own work started by the engine is never ended for the person")
        d, t = task("ABC-9")
        with limits("check", deadline_s=1):
            proc = flow.start_background(t, "set-up-blocked", ["test", "--set-up-blocked"], "work")
        time.sleep(3)
        check(proc.poll() is None and "deadline_s" not in events(d)[0] and len(events(d)) == 1,
              "it has no deadline and still runs (%s)" % events(d))
        flowapi.end_group(proc, grace=2)
        check(until(lambda: not flowpid.alive(int(helper.read_text())), 10), "until it is stopped")
    finally:
        os.environ.pop("STUB_SPIN", None)


def main():
    try:
        one_place_test()
        engine_test()
        recorded_test()
        coalesced_test()
        deadline_test()
        alone_test()
        recording_once_test()
    finally:
        shutil.rmtree(str(TMP), ignore_errors=True)
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED" % len(failures)))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
