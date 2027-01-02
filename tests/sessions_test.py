#!/usr/bin/python3
"""Tests live sessions (lib/flowsessions.py, lib/flowbriefs.py, app/docs/design.md section 45):
python3 tests/sessions_test.py [unit|card|passes|plan]

flow home keeps each conversation's agent running between messages, and starts a conversation's next turn command
before the person sends. The unit part drives the session manager over the stand-in's live mode (tests/fake_agent.py
fake_live): messages into one process, Stop, the way back when a process fails, its lifecycle, living with a terminal
and another writer, a copy for a second item asked at once, and starting early. The card part runs flow itself and
the API's routes on an invented card with five findings: the overhead guard (Send to the agent under 100 ms on a
thread's prepared path), passes and briefs, the code-changed note, a long conversation staying in its session (a
thread's, the main chat's, a side chat's; the plan chat's in the plan part) with a token limit left in the settings
doing nothing, a conversation an earlier Flow moved to a fresh session carrying on from there, the main chat's briefs,
and a message that waits behind a terminal session with the way to take it over. The passes part goes through the reviewers'
comments on the person's own PR and the findings of a review of someone else's PR the same way, a follow-up round's
findings joining the pass open then. Never a real agent or the real ~/.claude.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import record_test as rt  # noqa: E402

sys.path.insert(0, os.path.join(rt.ROOT, "lib"))
import flowapi  # noqa: E402
import flowbriefs as fb  # noqa: E402
import flowsessions as fs  # noqa: E402

check = rt.check
FAKE = os.path.join(HERE, "fake_agent.py")
LIVE = {"enabled": True, "idle_minutes": 20, "max_live": 6, "warm_on_focus": True, "pass_group_items": 6,
        "max_prepared": 4}
# What an earlier Flow's settings may still hold: its token limit, which Flow no longer has.
OLD_LIMIT = {"rollover_tokens": 1000}


def load_flow():
    """bin/flow as a module."""
    import importlib.machinery
    import importlib.util
    loader = importlib.machinery.SourceFileLoader("flowbin", rt.FLOW)
    mod = importlib.util.module_from_spec(importlib.util.spec_from_loader("flowbin", loader))
    loader.exec_module(mod)
    return mod


def lines_of(text):
    out = []
    for raw in (text or "").splitlines():
        try:
            out.append(json.loads(raw))
        except ValueError:
            continue
    return out


def flow_events(lines, name):
    return [x for x in lines if isinstance(x, dict) and x.get("type") == "flow" and x.get("event") == name]


def counter(folder, name):
    p = os.path.join(folder, name)
    return int(open(p).read()) if os.path.exists(p) else 0


def arrivals(folder):
    p = os.path.join(folder, "live-arrivals")
    return [float(l.split()[0]) for l in open(p)] if os.path.exists(p) else []


def wait_for(test, secs=30):
    deadline = time.time() + secs
    while time.time() < deadline:
        try:
            if test():
                return True
        except (OSError, ValueError, KeyError, IndexError):
            pass
        time.sleep(0.05)
    return False


# ---------------------------------------------------------------------------------------------------- unit


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def unit_env(name):
    folder = Path(rt.TMP) / name
    count, home = folder / "count", folder / "claude-home"
    count.mkdir(parents=True)
    home.mkdir()
    env = dict(os.environ, FAKE_COUNTER_DIR=str(count), CLAUDE_CONFIG_DIR=str(home), FLOW_TASK_DIR=str(folder))
    return folder, count, env


def live_argv(session, how="new", extra=()):
    start = ["--session-id", session] if how == "new" else ["--resume", session]
    return [sys.executable, FAKE, "claude", "-p"] + start + list(extra) + [
        "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--input-format", "stream-json",
        "--replay-user-messages"]


def message(text):
    return json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n"


def turn(m, argv, env, cwd, text, **req):
    """One turn through the manager in this process: (its end, the raw lines it passed on)."""
    got = []
    end = m.turn(dict({"argv": argv, "env": env, "cwd": str(cwd), "message": message(text)}, **req),
                 lambda obj: got.append(obj))
    return end, got


def unit_test():
    print("== live sessions: one process takes every message of its conversation")
    folder, count, env = unit_env("live-unit")
    m = fs.Manager(lambda: {"live_sessions": LIVE}, logs=folder / "logs")
    sid = "11111111-1111-4111-8111-111111111111"
    end, got = turn(m, live_argv(sid), env, folder, "first question")
    evs = [json.loads(x["line"]) for x in got if "line" in x]
    check(end["code"] == 0 and any(e.get("type") == "assistant" for e in evs) and evs[-1].get("type") == "result",
          "a message goes into the live process and its turn streams back to its result")
    check(not any(e.get("type") == "user" and (e.get("message") or {}).get("content") == "first question" for e in evs),
          "the message's own echo is Flow's signal that the turn began, never passed on")
    end2, _ = turn(m, live_argv(sid), env, folder, "second question")
    check(end2["code"] == 0 and counter(count, "live-start") == 1 and m.stats["reused"] == 1,
          "the next message goes to the same process: no new start")
    check(len(arrivals(count)) == 2, "each message reached the agent once")

    print("== Stop interrupts the turn and keeps the process")
    open(count / "turn-sleep", "w").write("20")
    sock = folder / "s.sock"
    m.serve(sock)
    os.environ["FLOW_SESSIONS_SOCK"] = str(sock)
    try:
        lt = fs.live_turn(live_argv(sid), env, folder, message("a long one"))
        wait_for(lambda: os.path.exists(count / "turn-started"), 10)
        time.sleep(0.2)
        lt.send_signal(2)
        code = lt.wait()
    finally:
        os.environ.pop("FLOW_SESSIONS_SOCK", None)
    os.unlink(count / "turn-sleep")
    check(code == fs.EXIT_STOPPED and lt.end.get("stopped") is True, "Stop ends the turn as stopped (exit 130)")
    end3, _ = turn(m, live_argv(sid), env, folder, "after the stop")
    check(end3["code"] == 0 and counter(count, "live-start") == 1, "and the same process takes the next message")

    print("== a process that fails before it answers is replaced, unseen; after it answered, the turn fails")
    open(count / "live-crash", "w").write("before")
    end, got = turn(m, live_argv(sid), env, folder, "crash before")
    check(end["code"] == 0 and end["fell_back"] and any(x.get("event") == "fallback" for x in got)
          and counter(count, "live-start") == 2, "a crash before any answer: a fresh process resumes and answers")
    check("--resume" in json.loads(open(count / "live-argv").read().splitlines()[-1]),
          "the fresh process resumes the session (its file exists)")
    open(count / "live-crash", "w").write("after")
    end, got = turn(m, live_argv(sid), env, folder, "crash after")
    check(end["code"] == 1 and not end["fell_back"] and counter(count, "live-start") == 2,
          "a crash after the answer began fails that turn and never sends the message twice")
    end, _ = turn(m, live_argv(sid), env, folder, "next")
    check(end["code"] == 0 and counter(count, "live-start") == 3, "the next message starts a new process")
    hung = fs.Manager(lambda: {"live_sessions": LIVE}, logs=folder / "logs", hang_s=1.0)
    turn(hung, live_argv(sid), env, folder, "warm it")
    open(count / "live-hang", "w").write("1")
    end, got = turn(hung, live_argv(sid), env, folder, "hangs")
    check(end["code"] == 0 and end["fell_back"], "a process that takes a message and says nothing is replaced")
    hung.close()

    summarising_unit(folder, count, env)

    print("== lifecycle: idle timeout, the cap, and a turn that needs other arguments")
    clock = Clock()
    lm = fs.Manager(lambda: {"live_sessions": dict(LIVE, max_live=2, idle_minutes=1)}, logs=folder / "logs",
                    clock=clock)
    a, b, c = ("%d2222222-2222-4222-8222-222222222222" % i for i in (1, 2, 3))
    for s in (a, b):
        turn(lm, live_argv(s), env, folder, "hello")
        clock.now += 1
    turn(lm, live_argv(c), env, folder, "hello")
    check(set(lm.procs) == {b, c}, "past the cap, the least recently used idle process is closed")
    before = counter(count, "live-start")
    turn(lm, live_argv(c, extra=["--model", "other"]), env, folder, "other model")
    check(counter(count, "live-start") == before + 1 and lm.stats["closed"].get("replaced") == 1,
          "a turn that needs other arguments (another model) gets a new process")
    clock.now += 61
    lm.tick()
    check(not lm.procs, "an idle process past the timeout is closed")
    turn(lm, live_argv(a, "resume"), env, folder, "hello again")
    early = ["%d3333333-3333-4333-8333-333333333334" % i for i in (1, 2)]
    for s in early:
        clock.now += 1
        lm.warm({"argv": live_argv(s), "env": env, "cwd": str(folder)})
    check(set(lm.procs) == {a, early[1]},
          "past the cap, one started early that no message reached goes before the conversation the person used")
    lm.close()

    print("== living with a terminal and another writer")
    tm = fs.Manager(lambda: {"live_sessions": LIVE}, logs=folder / "logs")
    d = "33333333-3333-4333-8333-333333333333"
    turn(tm, live_argv(d), env, folder, "hello", card=str(folder), conversation="conversation:discuss")
    tm.tick(holders=lambda card, conv: [{"where": {"kind": "service"}}])
    check(d in tm.procs, "a turn of the service's holding the conversation leaves the idle process alone")
    tm.tick(holders=lambda card, conv: [{"where": {"kind": "terminal"}}] if conv == "conversation:discuss" else [])
    check(d not in tm.procs and tm.stats["closed"].get("terminal") == 1,
          "a terminal session taking the conversation closes its idle live process")
    turn(tm, live_argv(d, "resume"), env, folder, "back in the app")
    time.sleep(1.2)
    own = Path(env["CLAUDE_CONFIG_DIR"]) / "projects" / "stand-in" / ("%s.jsonl" % d)
    with open(own, "a") as f:
        f.write(json.dumps({"type": "user", "message": {"role": "user", "content": "from the terminal"}}) + "\n")
    before = counter(count, "live-start")
    turn(tm, live_argv(d, "resume"), env, folder, "after the terminal wrote")
    check(counter(count, "live-start") == before + 1,
          "a session someone else wrote since the last turn gets a fresh process, never a stale one")
    open(count / "turn-sleep", "w").write("0.6")
    ends = []
    threads = [threading.Thread(target=lambda w=w: ends.append(turn(tm, live_argv(d, "resume"), env, folder, w)[0]))
               for w in ("one", "two")]
    for th in threads:
        th.start()
        time.sleep(0.1)
    for th in threads:
        th.join(30)
    os.unlink(count / "turn-sleep")
    times = arrivals(count)[-2:]
    check(len(ends) == 2 and all(e["code"] == 0 for e in ends) and times[1] - times[0] >= 0.5,
          "two messages to one session never overlap: the second waits for the first's answer")

    print("== a second item asked while the first answers goes to a copy of the session")
    # Long enough that a busy machine never has the first answer over before the second message is sent.
    open(count / "turn-sleep", "w").write("3.0")
    copy = "44444444-4444-4444-8444-444444444444"
    first = threading.Thread(target=lambda: turn(tm, live_argv(d, "resume"), env, folder, "item A"))
    first.start()
    wait_for(lambda: tm.procs[d].busy, 10)
    start = time.time()
    end, got = turn(tm, live_argv(d, "resume"), env, folder, "item B", fork=copy)
    took = time.time() - start
    first.join(30)
    os.unlink(count / "turn-sleep")
    argv = json.loads(open(count / "live-argv").read().splitlines()[-1])
    check(end["code"] == 0 and any(x.get("event") == "forked" and x.get("session") == copy for x in got)
          and "--fork-session" in argv and argv[argv.index("--session-id") + 1] == copy,
          "the second message goes to a fork of the session, under its own id")
    check(took < 3.0 + 2.0, "and it never waited for the first item's answer")
    tm.close()

    print("== starting early: no message, no tokens")
    wm = fs.Manager(lambda: {"live_sessions": LIVE}, logs=folder / "logs")
    w = "55555555-5555-4555-8555-555555555555"
    os.environ.update(ANTHROPIC_API_KEY="made-up", FAKE_COUNTER_DIR=str(count))
    signed = dict(env, ANTHROPIC_API_KEY="made-up")
    before, heard = counter(count, "live-start"), len(arrivals(count))
    warmed = wm.warm({"argv": live_argv(w), "env": signed, "cwd": str(folder)})
    check(warmed and wait_for(lambda: counter(count, "live-start") == before + 1, 10) and len(arrivals(count)) == heard,
          "warm starts the process and sends it nothing")
    turn(wm, live_argv(w), signed, folder, "now", card=str(folder), conversation="conversation:thread-x")
    check(counter(count, "live-start") == before + 1, "the first message goes to the process started early")
    wm.end(w)
    check(wm.warm({"card": str(folder), "conversation": "conversation:thread-x"})
          and wait_for(lambda: counter(count, "live-start") == before + 2, 10) and "--resume" in json.loads(
              open(count / "live-argv").read().splitlines()[-1]),
          "a closed conversation's process starts again from its last turn's arguments, resuming its session")
    wm.close()

    print("== after flow home restarts, the first warm still knows how to start a closed conversation")
    saved = folder / fs.LAST_FILE
    kept = json.loads(saved.read_text()) if saved.exists() else {}
    check((saved.stat().st_mode & 0o777) == 0o600 and "conversation:thread-x" in kept
          and kept["conversation:thread-x"]["env"].get("CLAUDE_CONFIG_DIR") == env["CLAUDE_CONFIG_DIR"]
          and "ANTHROPIC_API_KEY" not in saved.read_text(),
          "the card keeps how to start it (only its own to read), never a secret-looking value")
    rm = fs.Manager(lambda: {"live_sessions": LIVE}, logs=folder / "logs")
    try:
        before = counter(count, "live-start")
        check(rm.warm({"card": str(folder), "conversation": "conversation:thread-x"})
              and wait_for(lambda: counter(count, "live-start") == before + 1, 10),
              "a new flow home starts it again on the first warm")
        end, _ = turn(rm, live_argv(w, "resume"), signed, folder, "after the restart", card=str(folder),
                      conversation="conversation:thread-x")
        check(end["code"] == 0 and counter(count, "live-start") == before + 1,
              "and the next message goes to that process (the secret came from flow home's own environment)")
    finally:
        rm.close()
        os.environ.pop("ANTHROPIC_API_KEY", None)
        os.environ.pop("FAKE_COUNTER_DIR", None)
    m.close()
    check(not (sock).exists(), "closing removes the socket")

    print("== the socket is the user's own")
    path = fs.socket_path()
    check(len(str(path)) < 100 and path.parent.name == "flow-%d" % os.getuid(),
          "the socket's path is short, in a folder named for the user")


def summarising_unit(folder, count, env):
    """The tool summarises a long conversation by itself, in the middle of a reply (the stand-in's turn-compact, in
    Claude Code's own events): the manager passes it on like anything else the agent says."""
    print("== the tool summarises by itself: the same reply carries on in the same process, and Flow's hang watch waits")
    sid = "77777777-7777-4777-8777-777777777777"
    m = fs.Manager(lambda: {"live_sessions": dict(LIVE, **OLD_LIMIT)}, logs=folder / "logs", hang_s=1.0)
    events = lambda got: [json.loads(x["line"]) for x in got if "line" in x]  # noqa: E731
    status = lambda evs: [(e.get("status"), e.get("compact_result")) for e in evs  # noqa: E731
                          if e.get("type") == "system" and e.get("subtype") == "status" and (
                              e.get("status") == "compacting" or e.get("compact_result"))]
    try:
        turn(m, live_argv(sid), env, folder, "start it")
        starts = counter(count, "live-start")
        # Longer than the hang watch: the reply opened with its own events, so the watch is over when it summarises.
        open(count / "turn-compact", "w").write("ok 1.6")
        end, got = turn(m, live_argv(sid), env, folder, "a long one")
        evs = events(got)
        kinds = [(e.get("type"), e.get("subtype")) for e in evs]
        check(end["code"] == 0 and not end["fell_back"] and counter(count, "live-start") == starts,
              "a reply during which the tool summarises ends well in the same process, never taken as hung (%s)" % end)
        check(status(evs) == [("compacting", None), (None, "success")] and ("system", "compact_boundary") in kinds
              and kinds.index(("system", "compact_boundary")) < kinds.index(("assistant", None))
              and evs[-1].get("type") == "result",
              "its start, its end and the mark that the earlier messages were replaced reach the stream, before the "
              "reply's words (%s)" % kinds)
        check("context" not in end and "window" not in end, "a turn's end says nothing of how large the context is")

        print("== the tool cannot summarise: the reply goes on")
        open(count / "turn-compact", "w").write("failed")
        end, got = turn(m, live_argv(sid), env, folder, "and now")
        evs = events(got)
        check(end["code"] == 0 and status(evs) == [("compacting", None), (None, "failed")]
              and not any(e.get("subtype") == "compact_boundary" for e in evs)
              and any(e.get("type") == "assistant" for e in evs),
              "a failed attempt says so in its end, leaves no mark, and the reply still arrives")

        print("== Stop while the tool summarises ends the turn as stopped, and the same process takes the next message")
        open(count / "turn-compact", "w").write("ok 20")
        said = counter(count, "turn-compact-said")
        sock = folder / "sum.sock"
        m.serve(sock)
        os.environ["FLOW_SESSIONS_SOCK"] = str(sock)
        try:
            lt = fs.live_turn(live_argv(sid), env, folder, message("summarise, then I stop you"))
            wait_for(lambda: counter(count, "turn-compact-said") == said + 1, 10)
            time.sleep(0.3)
            lt.send_signal(2)
            code = lt.wait()
        finally:
            os.environ.pop("FLOW_SESSIONS_SOCK", None)
        os.unlink(count / "turn-compact")
        check(code == fs.EXIT_STOPPED and lt.end.get("stopped") is True, "Stop during the summarising: stopped (exit 130)")
        end, _ = turn(m, live_argv(sid), env, folder, "after the stop")
        check(end["code"] == 0 and counter(count, "live-start") == starts, "the next message is answered by the same process")

        print("== the agent ends while it summarises: before its first words another answers, after them the turn fails")
        open(count / "turn-compact", "w").write("ok 5")
        open(count / "live-crash", "w").write("summarising")
        end, got = turn(m, live_argv(sid), env, folder, "ends before its first words")
        evs = events(got)
        inits = [i for i, e in enumerate(evs) if e.get("subtype") == "init"]
        gone = next((i for i, e in enumerate(evs) if e.get("status") == "compacting"), None)
        check(end["code"] == 0 and end["fell_back"] and counter(count, "live-start") == starts + 1,
              "an agent that ends while summarising before its first words is replaced, and the message answered")
        check(gone is not None and any(i > gone for i in inits) and status(evs) == [("compacting", None)]
              and not any(e.get("subtype") == "compact_boundary" for e in evs),
              "the new agent's own start follows the summarising in the stream, with no end of it and no mark: what the "
              "chat clears its line on (%s)" % [(e.get("type"), e.get("subtype"), e.get("status")) for e in evs])
        open(count / "turn-compact", "w").write("mid 5")
        open(count / "live-crash", "w").write("summarising")
        end, got = turn(m, live_argv(sid), env, folder, "ends after its first words")
        check(end["code"] == 1 and not end["fell_back"] and counter(count, "live-start") == starts + 1
              and "ended before it finished" in (end.get("error") or ""),
              "one that ends while summarising after its first words fails the turn, the message never sent twice (%s)" % end)
        end, _ = turn(m, live_argv(sid), env, folder, "next")
        check(end["code"] == 0, "and the next message starts a new process")
    finally:
        if os.path.exists(count / "turn-compact"):
            os.unlink(count / "turn-compact")
        m.close()

    print("== a token limit left in the settings does nothing, and the settings beside it still apply")
    got = fs.settings({"live_sessions": dict(OLD_LIMIT, idle_minutes=7, max_live="many")})
    check(got == dict(fs.DEFAULTS, enabled=True, idle_minutes=7) and "rollover_tokens" not in got,
          "the limit an earlier Flow had is skipped without an error; idle_minutes beside it is taken (%s)" % got)
    check(not hasattr(fs, "context_of") and "rollover_tokens" not in json.load(open(os.path.join(
        rt.ROOT, "config.defaults.json")))["live_sessions"], "Flow's own settings hold no token limit")
    clock = Clock()
    lm = fs.Manager(lambda: {"live_sessions": dict(LIVE, idle_minutes=1, **OLD_LIMIT)}, logs=folder / "logs", clock=clock)
    try:
        open(count / "turn-context", "w").write("150000")
        before = counter(count, "live-start")
        big = "88888888-8888-4888-8888-888888888888"
        ends = [turn(lm, live_argv(big), env, folder, w)[0] for w in ("one", "two", "three")]
        check([e["code"] for e in ends] == [0, 0, 0] and counter(count, "live-start") == before + 1
              and set(lm.procs) == {big},
              "with the old limit set to 1,000 and 150,000 tokens reported, every message goes to the same process")
        clock.now += 61
        lm.tick()
        check(not lm.procs, "and the idle timeout set beside it still closes the process")
    finally:
        os.unlink(count / "turn-context")
        lm.close()


def briefs_unit_test():
    print("== briefs: the finding, its code now, what that code calls, and the decisions that touch it")
    wt = Path(rt.TMP) / "briefs-unit"
    (wt / "shop").mkdir(parents=True)
    (wt / "shop" / "pricing.py").write_text(
        "from shop.discounts import lookup\n\n\ndef total(cart, code=None):\n    sub = sum(l.price for l in cart)\n"
        "    if code:\n        sub = apply(sub, lookup(code))\n    return sub + shipping(sub)\n\n\n"
        "def shipping(sub):\n    return 0 if sub >= 50 else 5\n\n\ndef apply(sub, rate):\n    return sub * (1 - rate)\n")
    (wt / "shop" / "discounts.py").write_text("CODES = {'SPRING10': 0.1}\n\n\ndef lookup(code):\n"
                                              "    return CODES[code]\n")
    f = {"key": "BUG-2@abc", "title": "Free shipping kept after the discount", "severity": "medium",
         "problem": "Shipping is worked out before the discount.", "fix": "Work shipping out after it.",
         "file": "shop/pricing.py", "line": 8}
    answers = [{"kind": "question", "id": "plan:Q1", "question": "Does a discount count toward free shipping?",
                "answer": "after the discount", "about": []},
               {"kind": "finding", "id": "UX-1@def", "question": "Codes typed in lower case", "answer": "fix it",
                "about": ["UX-1@def"]}]
    text = fb.brief(f, wt, files=["shop/pricing.py", "shop/discounts.py"], answers=answers)
    check(text.startswith("Brief for the finding “Free shipping kept after the discount”")
          and "- Problem: Shipping is worked out before the discount." in text and "Where: shop/pricing.py:8" in text,
          "a brief opens with the finding's own fields and where it is")
    check("   8      return sub + shipping(sub)" in text, "it quotes the code around it, numbered, as it is now")
    check("What it calls, shop/discounts.py" in text and "def lookup(code):" in text,
          "it adds what that code calls from the files it imports, one hop")
    check("free shipping? -> after the discount" in text and "lower case" not in text,
          "it lists the decisions that touch the finding, and only those")
    small = fb.brief(f, wt, files=["shop/discounts.py"], answers=answers, budget=600)
    check(len(small) <= 600 and "Brief for the finding" in small, "a brief over its budget is cut, never dropped")
    items = [{"key": "A", "file": "a.py"}, {"key": "B", "file": "b.py"}, {"key": "C", "file": "a.py"},
             {"key": "D", "file": "c.py"}, {"key": "E", "file": "c.py"}]
    check(fb.groups(items, 6) == [["A", "C", "B", "D", "E"]] and fb.groups(items, 2) == [["A", "C"], ["B"], ["D", "E"]],
          "a pass's findings are grouped by file, the groups at most pass_group_items")
    check(fb.pass_id(["A", "B"]) == fb.pass_id(["B", "A"]) != fb.pass_id(["A"]), "a pass is named by its findings")
    check(fb.names("WELCOME20 can never be used: is this real?", "WELCOME20 can never be used")
          and not fb.names("what about shipping?", "WELCOME20 can never be used"),
          "a message names a finding by its title")
    ex = [("How is tax worked out on discounted orders?", "On the subtotal."),
          ("And shipping?", "Before the discount."), ("thanks", "ok")]
    check(fb.earlier(ex, "remind me how tax is worked out") == "The user: How is tax worked out on discounted orders?"
          "\n\nYou: On the subtotal." and fb.earlier(ex, "something new entirely") is None,
          "an earlier exchange is found by the words it shares with the message, and none when none is close")


def linked_status():
    """What `flow status` says of an invented card whose record links everything a linked brief is made from."""
    b = lambda i, words, **more: dict({"id": i, "statement": words, "origin": "intended", "section": None}, **more)  # noqa: E731
    d = lambda i, q, chosen, **more: dict({"id": i, "subject": i, "question": q, "chosen": chosen, "why": "", "who": "user",  # noqa: E731
                                           "status": "current", "source": "recorded", "about": []}, **more)
    return {"walkthrough": {"parts": {"rules": True, "flows": True}}, "record": {
        "behaviours": [
            b("A1", "An admin can export up to 10,000 orders", facets=["R1"]),
            b("R1", "An export stops at 10,000 orders.", origin="built", section="rules", criteria=["A1"],
              before="Every order was written.", after="The file ends at 10,000.", code=["shop/export.py:4"],
              why_not="The test “Large export” ran on older code."),
            b("A2", "A member sees Export disabled", code=[])],
        "decisions": [
            d("rec:1", "What happens over the limit?", "Cut the file", subject="plan:Q1", about=["A1"],
              who="claude-recommended", why="a full file took minutes", why_by="flow",
              followed={"state": "followed", "why": "“Large export” shows it"}),
            d("rec:2", "How many orders is too many?", "10,000", about=["A1"], why="support asked for it"),
            d("rec:3", "Which formats?", "CSV only", why="nobody asked for more"),
            d("deviation:1", "The cut is not said in the file", "deviated", source="deviation", who="claude")],
        "evidence": [
            {"id": "codex:A1", "kind": "codex", "name": "The code against the plan", "proves": ["A1"], "result": "holds",
             "fresh": True, "observed": "4 claims checked"},
            {"id": "test:T1", "kind": "test", "name": "Large export", "scenario": "T1", "proves": ["A1"], "result": "holds", "fresh": True,
             "observed": "The file had 10,000 rows"},
            {"id": "test:T2", "kind": "test", "name": "Member", "scenario": "T2", "proves": ["A2"], "result": "holds", "fresh": True,
             "observed": "Export was disabled"}]}}


def linked_brief_unit_test():
    print("== linked briefs: everything the record links to a decision or a behaviour, and what nothing links, said so")
    wt = Path(rt.TMP) / "linked-briefs"
    (wt / "shop").mkdir(parents=True)
    (wt / "shop" / "export.py").write_text("LIMIT = 10000\n\n\ndef cut(orders):\n    return orders[:LIMIT]\n\n\n"
                                           "def other():\n    return 1\n")
    plan = {"open_decisions": [{"id": "Q1", "recommended": "Cut the file", "when": "An admin exports a big shop.",
                                "outcomes": [{"option": "Refuse it", "then": "The admin sees an error."}]}],
            "test_scenarios": [{"id": "T1", "how": "export 12,000 orders"}]}
    went = [{"summary": "The cut is not said in the file", "reason": "the format has no place for it", "about": ["A1", "Q1"],
             "expect": [{"what": "The file ends with no note", "via": "output"}]},
            {"summary": "The screen for it is not built", "reason": "it is the next change", "about": [], "expect": []}]
    status = linked_status()
    asked = status["record"]["decisions"][0]
    text = fb.linked_brief(status, plan, went, wt, decision=asked)
    check("- The user, taking Flow's recommendation, chose: Cut the file" in text
          and "- Flow's own reason (the user gave none): a full file took minutes" in text
          and '- What "Refuse it" meant: The admin sees an error.' in text and "- Testing saw it followed" in text,
          "a decision opens with who chose it, whose reason it is, and what each answer meant")
    head = text.split("What the change does here:")[0]
    check("- BUILT DIFFERENTLY: The cut is not said in the file. Why: the format has no place for it." in head
          and "- BUILT DIFFERENTLY: The cut is not said in the file" in text.split("What the change does here:")[1],
          "a deviation that touches it stands right under it, and under each behaviour it touches")
    check("How many orders is too many?" in text and "- The user's reason: support asked for it" in text,
          "another decision about the same behaviour comes with it")
    check("Nothing links these to this" in text and "- The screen for it is not built" in text
          and "not linked to anything" in text and "- Which formats? -> CSV only. The user's reason: nobody asked for more." in text,
          "a deviation and a choice that nothing links to it are listed, as not linked")
    check("The code, shop/export.py lines 4-5 as it is now" in text and "   5      return orders[:LIMIT]" in text
          and "def other" not in text, "the code it rests on is there as it is now, the definition and no more")
    chose = dict(status["record"]["decisions"][3], subject="deviation:1", about=["A1"])
    own = fb.linked_brief(status, plan, went, wt, decision=chose)
    check("- While building, Flow left the plan here: The cut is not said in the file. Why: the format has no place for "
          "it. What someone sees: The file ends with no note." in own and "chose: deviated" not in own
          and "- Question: What happens over the limit?" in own and "- The screen for it is not built" in own,
          "one of the build's own choices opens with what it did and why, and the plan's decision it touches")
    both = [fb.linked_brief(status, plan, went, wt, behaviour=i) for i in ("A1", "R1")]
    check(all("- As built: An export stops at 10,000 orders. Before: Every order was written. Now: The file ends at 10,000." in x
              and "- The plan asks for: An admin can export up to 10,000 orders" in x
              and "- Large export (works). Tried by: export 12,000 orders. Seen: The file had 10,000 rows" in x
              and "No test linked to it shows it yet: The test “Large export” ran on older code." in x
              and "BUILT DIFFERENTLY: The cut is not said in the file" in x for x in both),
          "a behaviour's has the plan's words, what was built, what testing saw, and where the build left the plan, "
          "whichever of the plan's row and the built one is asked about")
    check(all("Member" not in x and "Export disabled" not in x for x in both + [text]), "and nothing of another behaviour's")
    check("not by running it:\n- The code against the plan (agrees). Seen: 4 claims checked" in text.split("What testing saw:")[1],
          "what was only read in the code is never said to be seen in testing")
    only = linked_status()
    only["record"]["evidence"] = only["record"]["evidence"][:1]
    check("No test is linked to it." in fb.linked_brief(only, plan, went, wt, behaviour="A1"),
          "with no test, it says so whatever was read")
    notes = fb.found_not_fixed("# Deviations\n\n- One.\n\n## Found, not fixed\n\n- **Two files can be made.** I ran it.\n\n```json\n{}\n```\n")
    told = fb.linked_brief(status, plan, went, wt, behaviour="A1", left=notes, tests=[
        {"id": "T1", "name": "Large export", "result": "pass", "did": "called the service", "note": "No browser was used"},
        {"id": "T7", "name": "Old exports", "result": "pass", "seen": "A file of last year opened", "note": "One file only"}])
    check(notes == "- **Two files can be made.** I ran it." and "did not fix, as it wrote them" in told and notes in told,
          "the bugs the build found and left are in it, as the build wrote them")
    check("- Large export (works). Tried by: called the service. Seen: The file had 10,000 rows. Limit: No browser was used." in told
          and "- Old exports (works). Seen: A file of last year opened. Limit: One file only." in told.split("not linked to this.")[1],
          "a test says how it ran and what it does not show, and the change's other tests are there, as not linked")
    import flowsuites
    code = [f for f in ("shop/export.py", "tests/export_test.py", "web/src/list.spec.ts", "tests/run.py", "tests/data.json",
                        "docs/testing.md", "shop/__tests__/cut.js") if flowsuites.is_test(f)]
    named = fb.linked_brief(status, plan, went, wt, behaviour="A1", test_code=code)
    check("before you say something was not tried: tests/export_test.py, web/src/list.spec.ts, tests/run.py, "
          "shop/__tests__/cut.js." in named and "automated tests" not in told,
          "the automated tests the change wrote are named, so no answer says nothing tried it without looking")
    wanted = fb.linked_brief(status, plan, went, wt, decision=asked, request="Stop huge exports.\nCut the file, say so.")
    check(wanted.startswith("The request this change was made for, as written.") and "Stop huge exports.\nCut the file, say so." in wanted
          and wanted.index("Stop huge") < wanted.index("The decision:") and "The request this" not in text
          and "(cut: the rest is in" in fb.linked_brief(status, plan, went, wt, decision=asked, request="x " * 9000),
          "it starts with the request the change was made for, as written, so what the person asked for is never Flow's choice")
    import types
    fl, card = load_flow(), Path(tempfile.mkdtemp(dir=rt.TMP))
    of = lambda **state: fl.asked_for(types.SimpleNamespace(state=state, p=lambda n: card / n))  # noqa: E731
    none, own = of(ticket="ABC-123"), of(ticket="cut-exports", request="Stop huge exports.")
    (card / "ticket.md").write_text("# ABC-123 Huge exports\n")
    check(none == "" and own == "Stop huge exports." and of(ticket="ABC-123", notes="Only CSV")
          == "# ABC-123 Huge exports\n\nThe user's own notes on it:\nOnly CSV", "their request, or the ticket with their notes on it")
    # The person chose again in place of one of the build's own choices, and that change is not made yet.
    since = linked_status()
    rec = since["record"]["decisions"]
    rec[3].update(subject="deviation:1", status="superseded", superseded_by="rec:9")
    rec.append(dict(rec[2], id="rec:9", subject="rec:9", question="The cut is not said in the file", about=["A1"],
                    chosen="Say it in the last row", why="", after_build="asked", supersedes="deviation:1"))
    since["discuss"] = {"points": [{"id": "D1", "decision": "change", "status": "pending", "change_of": "rec:9"}]}
    after = fb.linked_brief(since, plan, went, wt, behaviour="A1", moved=True)
    check("CHOSEN AGAIN SINCE: The cut is not said in the file" in after and "BUILT DIFFERENTLY: The cut" not in after
          and "The user then chose: Say it in the last row. (Not made in the code yet.)" in after
          and "The code does NOT do it yet" in after and "a later fix may have settled one" in after
          and "a later fix" not in text,
          "a choice of the build's the person replaced is never said to stand, nor one still to be made to be made")
    far = linked_status()
    far["record"]["decisions"][2]["about"] = ["A9"]
    check("- Which formats? -> CSV only" in fb.linked_brief(far, plan, went, wt, behaviour="A1"),
          "a decision about something no longer there is listed as not linked, never lost")
    long = linked_status()
    (wt / "shop" / "long.py").write_text("def long(x):\n" + "    x += 1\n" * 90 + "    return x if x else None\n")
    long["record"]["behaviours"][1].update(code=["shop/long.py:1"], statement="word " * 400)
    cut = fb.linked_brief(long, plan, went, wt, behaviour="A1")
    check("(it goes on to line 92: read the file for the rest)" in cut and "\u2026 (cut)" in cut,
          "code and words that are cut say so")

    def why(**over):
        try:
            fb.linked_brief(**dict({"status": status, "plan": plan, "deviations": went, "worktree": wt, "behaviour": "A1"}, **over))
        except fb.NoBrief as e:
            return e.reason
        return None
    check(why() is None, "the whole case has a brief")
    check(why(deviations=went + [{"summary": "Old", "reason": "x"}]) == "deviations_unlinked",
          "none when a deviation does not say what it touches: a card built before they did")
    check(why(behaviour=None, decision=status["record"]["decisions"][2]) == "not_in_record",
          "none for a decision nothing links to a behaviour")
    check(why(behaviour="A2") == "no_code", "none for a behaviour with no code linked")
    check(why(behaviour=None, decision=dict(asked, chosen=None)) == "open", "none for a question with no answer")
    check(why(budget=900) == "too_long", "none when it does not fit: never a cut one")
    behind = linked_status()
    behind["walkthrough"]["parts"]["rules"] = False
    bare = linked_status()
    bare["record"]["behaviours"].append({"id": "S1", "statement": "The page says so.", "origin": "built", "section": "surface"})
    bare["record"]["behaviours"][0]["facets"].append("S1")
    check(why(status=behind) == why(status=bare) == "walkthrough_behind",
          "none when a part of the walkthrough it would quote is older than the code, whether or not it names code")
    gone = linked_status()
    gone["record"]["behaviours"][1]["code"] = ["shop/export.py:400"]
    check(why(status=gone) == "code_moved", "none when the code it names is not there")
    again = linked_status()
    again["record"]["decisions"][0]["superseded_by"] = "rec:2"
    check("- ANSWERED AGAIN SINCE: 10,000. The user's reason: support asked for it"
          in fb.linked_brief(again, plan, went, wt, decision=again["record"]["decisions"][0]),
          "an answer the person changed since says what it is now")


# ---------------------------------------------------------------------------------------------------- card

FINDINGS = [
    {"id": "BUG-1", "file": "shop/api.py", "line": 3, "severity": "high", "title": "WELCOME20 can never be used",
     "problem": "Applying a code spends it.", "fix": "Spend it when the order is placed.", "who": "new shoppers"},
    {"id": "BUG-2", "file": "shop/pricing.py", "line": 5, "severity": "medium",
     "title": "Free shipping kept after the discount", "problem": "Shipping is worked out before the discount.",
     "fix": "Work shipping out after it.", "who": "shoppers near the line"},
    {"id": "BUG-3", "file": "shop/pricing.py", "line": 4, "severity": "medium",
     "title": "Tax charged before the discount", "problem": "Tax uses the subtotal.", "fix": "Tax the discounted amount.",
     "who": "every order with a code"},
]


def built_card(e):
    """An invented shop card, built, with three findings left to the person (two files)."""
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/shop")
    open(e.repo + "/calc.js", "w").write("orig\n")
    open(e.repo + "/shop/pricing.py", "w").write("def total(cart):\n    return sum(cart)\n")
    open(e.repo + "/shop/api.py", "w").write("def quote(cart):\n    return total(cart)\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", "ABC-123")
    open(e.repo + "/shop/pricing.py", "a").write("\n\ndef shipping(sub):\n    return 0 if sub >= 50 else 5\n")
    open(e.repo + "/shop/api.py", "a").write("\n\ndef apply(code):\n    return lookup(code)\n")
    env = {"FAKE_PLAN_ANSWER": "yes", "FAKE_AUTOFIX_DEFER": "BUG-1,BUG-2,BUG-3", "FAKE_AUTOFIX": "",
           "FAKE_REVIEW_FINDINGS": json.dumps({"review-bugs": FINDINGS, "*": []})}
    for step in (["plan", "ABC-123"], ["approve"], ["run"]):
        e.run(*step, env=env, expect=None)
    return os.path.join(e.work, "ABC-123")


def card_api(e, live=True, more=None):
    """The API over this environment's cards, with live sessions on; `more`: live session settings over LIVE."""
    env = {k: v for k, v in e.env.items() if k.startswith(("FLOW_", "FAKE_", "CLAUDE_")) or k == "PATH"}
    return flowapi.Api([sys.executable, rt.FLOW], e.work, "t", "test", env=env,
                       settings=(lambda: {"live_sessions": dict(LIVE, **(more or {}))}) if live else None)


def old_settings(e, name, **more):
    """Gives this environment Flow's settings as an earlier Flow may have left them: its token limit under
    live_sessions (OLD_LIMIT), with `more` live session settings beside it. Returns those settings."""
    import shutil
    config = os.path.join(rt.TMP, name, "config")
    shutil.copytree(rt.CONFIG, config)
    path = os.path.join(config, "config.json")
    settings = json.load(open(path))
    settings["live_sessions"] = dict(OLD_LIMIT, **more)
    json.dump(settings, open(path, "w"))
    e.env["FLOW_CONFIG_DIR"] = config
    return settings["live_sessions"]


def transcript_of(task, kind, sid):
    return os.path.join(task, "conversations", "%s-%s.jsonl" % (kind, sid))


def never_moved(e, task, kind, sid, lines, what):
    """A long conversation's reply and the message after it: nothing of what an earlier Flow did past its token limit
    (a summary in the background, a fresh session with a handover note, a `summarised` line) happened."""
    entry = sessions_file(task).get(sid) or {}
    said = prompts(e, kind)[-1]
    check(flow_events(lines, "exit")[-1]["code"] == 0 and not flow_events(lines, "error"),
          "%s: the message after a reply with 150,000 tokens of context is answered, with no error" % what)
    check(not entry.get("seed") and entry.get("started", True) is not False and "rolled" not in entry
          and said["resume"] is True,
          "%s: it goes to the same session, which Flow resumes (%s)" % (what, {k: v for k, v in entry.items() if k != "code"}))
    check(not said["prompt"].startswith("Flow: this conversation grew long") and "Summary of what was said" not in said["prompt"],
          "%s: with no handover note in front of it" % what)
    text = open(transcript_of(task, kind, sid)).read()
    logs = [f for f in os.listdir(os.path.join(task, "logs")) if "rollover" in f or "summar" in f]
    kept = os.path.join(task, "sessions")
    left = [f for f in os.listdir(kept) if f.endswith((".seed.md", ".summary.md", ".rollover.json"))] \
        if os.path.isdir(kept) else []
    check('"summarised"' not in text and not logs and not left,
          "%s: no summary was started in the background, and the transcript has no summary line (%s)"
          % (what, logs + left))


def prompts(e, kind):
    path = os.path.join(e.count, "%s-turn-prompts" % kind)
    return [json.loads(l) for l in open(path)] if os.path.exists(path) else []


def sessions_file(task):
    p = os.path.join(task, "agent-sessions.json")
    return json.load(open(p)) if os.path.exists(p) else {}


def thread_sid(task, key):
    return json.load(open(os.path.join(task, "threads", "%s.json" % re.sub(r"[^A-Za-z0-9._-]", "_", key))))["session_id"]


def card_test():
    print("== a card's conversations through flow home's live sessions")
    e = rt.Env("sessions-card")
    e.env["CLAUDE_CONFIG_DIR"] = os.path.join(rt.TMP, "sessions-card", "claude-home")
    os.makedirs(e.env["CLAUDE_CONFIG_DIR"])
    # Flow's settings still hold a token limit of 1,000 from an earlier Flow, with another live session setting
    # changed beside it (a pass's groups of two findings at most).
    left = old_settings(e, "sessions-card", pass_group_items=2)
    task = built_card(e)
    status = e.json("status", "--json", cwd=e.repo)
    keys = {f["id"]: f["key"] for f in status["findings"]["open"]}
    check(sorted(keys) == ["BUG-1", "BUG-2", "BUG-3"], "the card has three findings to decide (%s)" % sorted(keys))
    if sorted(keys) != ["BUG-1", "BUG-2", "BUG-3"]:
        return
    api = card_api(e, more=left)
    try:
        card_live(e, api, task, keys)
    finally:
        api.live_close()


def turn_lines(api, name, key, words):
    return list(api.thread_turn(name, key, {"message": words}))


def card_live(e, api, task, keys):
    name = "ABC-123"
    print("== a finding's first question opens its pass; the next one shares the session, with its own brief")
    lines = turn_lines(api, name, keys["BUG-2"], "Is this real?")
    first = prompts(e, "thread")[-1]["prompt"]
    check(flow_events(lines, "exit")[-1]["code"] == 0 and first.startswith("Findings pass:")
          and "“Free shipping kept after the discount”; “Tax charged before the discount”" in first
          and "The change's whole diff:" in first and "+def shipping(sub):" in first,
          "the pass's opening names its group's findings and carries the change's diff once")
    check("WELCOME20" not in first.split("The change's whole diff:")[0],
          "the live session setting beside the old token limit applies: a pass's group holds two findings at most")
    check("Brief for the finding “Free shipping kept after the discount”" in first
          and first.rstrip().endswith("The user, about “Free shipping kept after the discount”: Is this real?"),
          "the first question about a finding comes with its brief and says which finding it is about")
    s2, s3 = thread_sid(task, keys["BUG-2"]), None
    group = sessions_file(task)[s2]["native"]
    check(group != s2 and json.load(open(os.path.join(task, "passes.json"))), "the thread goes to its group's session")
    opened = e.json("status", "--json", cwd=e.repo)["open"]
    listed = {k for p in json.load(open(os.path.join(task, "passes.json"))).values() for k in p["keys"]}
    want = {i["key"] for i in opened["items"] if i["kind"] == "finding"} | set(opened["early"])
    check(want and want <= listed, "every finding the card lists to decide is an item of the pass (%r)" % (want - listed))
    starts = counter(e.count, "live-start")
    lines = turn_lines(api, name, keys["BUG-3"], "And this one?")
    second = prompts(e, "thread")[-1]["prompt"]
    s3 = thread_sid(task, keys["BUG-3"])
    check(not second.startswith("Findings pass:") and "Brief for the finding “Tax charged before the discount”" in second
          and sessions_file(task)[s3]["native"] == group and counter(e.count, "live-start") == starts,
          "the group's next finding goes into the same running session, with its brief and no second opening")
    timing = flow_events(lines, "timing")[-1]
    check(timing.get("live") is True, "the turn went to the live agent (timing says live)")
    at = {name: next((i for i, x in enumerate(lines) if x.get("event") == name or x.get("type") == name), None)
          for name in ("result", "answered", "timing", "turn_end", "exit")}
    check(None not in at.values() and at["result"] < at["answered"] < at["timing"] < at["turn_end"] < at["exit"]
          and len(flow_events(lines, "answered")) == 1,
          "the stream says answered right after the agent's result, before Flow's bookkeeping, once (%s)" % at)

    print("== Send to the agent: under 100 ms of Flow's own on a thread's prepared path")
    api.warm(name, ["thread", keys["BUG-3"], "--turn"])
    time.sleep(4)
    heard = len(arrivals(e.count))
    sent = time.time()
    it = api.thread_turn(name, keys["BUG-3"], {"message": "How big is the fix?"})
    lines = list(it)
    got = arrivals(e.count)
    took = (got[heard] - sent) * 1000 if len(got) > heard else None
    timing = flow_events(lines, "timing")[-1]
    check(took is not None and took < 100 and timing.get("prepared") is True and timing.get("live") is True,
          "the message reached the running agent %s ms after Send, the turn prepared ahead and live (%s)"
          % (int(took) if took is not None else "never", {k: timing.get(k) for k in ("steps", "before_spawn")}))
    check(counter(e.count, "live-start") == starts, "and no agent started for it")

    print("== the code changed since the last reply: the next message says so")
    open(e.repo + "/shop/pricing.py", "a").write("\n# edited elsewhere\n")
    turn_lines(api, name, keys["BUG-3"], "Still true?")
    said = prompts(e, "thread")[-1]["prompt"]
    check(said.startswith("Flow: the code changed since your last reply") and "shop/pricing.py" in said,
          "a resumed conversation is told the code changed, with the files that differ")

    print("== the person decides one; the pass's next message says so in one line")
    r = e.run("decide", keys["BUG-2"], "drop", "--reason", "not in this change", expect=None)
    turn_lines(api, name, keys["BUG-3"], "ok, and now?")
    said = prompts(e, "thread")[-1]["prompt"]
    check("Decided since: “Free shipping kept after the discount” →" in said,
          "a finding decided since the group's last message is one line in the next one (%s)"
          % (r.stdout + r.stderr)[-300:])

    print("== deciding in the pass: the group's agent records it through its tool, for the finding asked about")
    argv = json.loads(open(os.path.join(e.count, "live-argv")).read().splitlines()[-1])
    config = argv[argv.index("--mcp-config") + 1] if "--mcp-config" in argv else "{}"
    check("pass-%s.json" % group in config and "mcp__decide__record_decision" in first
          and "In `about`, name the finding by its title" in first,
          "the group's agent has the group's record_decision tool, and the pass's opening says how to name the finding")
    starts = counter(e.count, "live-start")
    open(os.path.join(e.count, "thread-decide.json"), "w").write(json.dumps(
        {"choice": "Drop", "why": "made up", "about": "Free shipping kept after the discount"}))
    lines = turn_lines(api, name, keys["BUG-3"], "and drop the shipping one too")
    refused = open(os.path.join(e.count, "thread-decide-said")).read().splitlines()[-1]
    check("only the finding the user's message is about" in refused and not flow_events(lines, "recorded"),
          "a call about another finding of the group than the one asked about is refused (%s)" % refused)
    open(os.path.join(e.count, "thread-decide.json"), "w").write(json.dumps(
        {"choice": "Drop", "why": "tax rules differ by shop", "about": "Tax charged before the discount"}))
    lines = turn_lines(api, name, keys["BUG-3"], "ok, drop it, tax rules differ by shop")
    rec = flow_events(lines, "recorded")
    decided = {f["key"]: f for f in e.json("status", "--json", cwd=e.repo)["findings"].get("decided") or []}
    check(rec and rec[0]["entity"] == keys["BUG-3"] and rec[0]["finding"]["decision"] == "drop"
          and decided.get(keys["BUG-3"], {}).get("decided_in") == "thread"
          and decided[keys["BUG-3"]]["decided"]["reason"] == "tax rules differ by shop"
          and counter(e.count, "live-start") == starts,
          "the finding asked about is decided through its row's path, in the same running agent (%s)" % rec)

    print("== a long conversation stays in its session: 150,000 tokens of context, and an old limit of 1,000, move nothing")
    open(os.path.join(e.count, "turn-context"), "w").write("150000")
    starts = counter(e.count, "live-start")
    turn_lines(api, name, keys["BUG-3"], "remind me what tax does here")
    time.sleep(2)  # an earlier Flow started its summary in the background right after such a reply
    lines = turn_lines(api, name, keys["BUG-3"], "So what about tax on discounted orders?")
    never_moved(e, task, "thread", s3, lines, "a thread")
    check(sessions_file(task)[s3]["native"] == group and counter(e.count, "live-start") == starts,
          "a thread: the same running agent answers, in the session its pass shares")
    r = e.run("session-rollover", "--kind", "thread", "--session", s3, expect=None)
    check(r.returncode != 0 and '"summarised"' not in open(transcript_of(task, "thread", s3)).read(),
          "Flow has no command that moves a conversation to a fresh session")

    print("== the main chat: a finding named by its title comes with its brief, once")
    e.run("discuss", "--turn", "--message", "hello", expect=None)
    list(api.session_turn(name, "discuss", {"message": "WELCOME20 can never be used: is this real?"}))
    said = prompts(e, "discuss")[-1]["prompt"]
    check("Brief for the finding “WELCOME20 can never be used”" in said, "a message naming a finding brings its brief")
    list(api.session_turn(name, "discuss", {"message": "WELCOME20 can never be used: and the fix?"}))
    said = prompts(e, "discuss")[-1]["prompt"]
    check("Brief for the finding" not in said, "never twice in one session")

    print("== the main chat and a side chat stay in their sessions too")
    dsid = json.load(open(os.path.join(task, "state.json")))["stages"]["discuss"]["session_id"]
    list(api.session_turn(name, "discuss", {"message": "how is shipping worked out?"}))
    time.sleep(2)
    lines = list(api.session_turn(name, "discuss", {"message": "and for an order of exactly 50?"}))
    never_moved(e, task, "discuss", dsid, lines, "the main chat")
    made = api.card_chats_route("POST", name, [], {"title": "Rounding"})[1]
    cid = (made.get("chat") or made)["id"]
    list(api.card_chats_route("POST", name, [cid, "turn"], {"message": "how are totals rounded?"})[1])
    time.sleep(2)
    lines = list(api.card_chats_route("POST", name, [cid, "turn"], {"message": "to how many places?"})[1])
    csid = api.card_chat(Path(task), cid)["session_id"]
    never_moved(e, task, "chat", csid, lines, "a side chat")
    os.unlink(os.path.join(e.count, "turn-context"))
    check("session_rollover" not in open(os.path.join(task, "events.jsonl")).read(),
          "the card's log has no move of a conversation")

    moved_earlier(e, api, task, name, keys, s3, group)

    print("== a message while a terminal session holds the conversation waits, says so once, and can take it over")
    holder = subprocess.Popen([sys.executable, "-c", (
        "import sys, time; sys.path.insert(0, %r); import flowres; "
        "c = flowres.work(%r, 'running.discuss', command='discuss', label='main-chat'); "
        "c.take({'conversation:discuss': 'turn'}); print('held', flush=True); time.sleep(60)")
        % (os.path.join(rt.ROOT, "lib"), task)], env=dict(e.env, FLOW_TERMINAL="Terminal"), stdout=subprocess.PIPE,
        text=True)
    holder.stdout.readline()
    got, done = [], threading.Event()

    def send():
        for line in api.session_turn(name, "discuss", {"message": "are you there?"}):
            got.append(line)
        done.set()
    threading.Thread(target=send, daemon=True).start()
    wait_for(lambda: flow_events(got, "waiting"), 20)
    waiting = flow_events(got, "waiting")
    check(len(waiting) == 1 and waiting[0].get("terminal") is True and waiting[0].get("behind"),
          "the stream says once that it waits for the terminal session, naming the entry to take over")
    if waiting and waiting[0].get("behind"):
        api.owner.stop_entry(name, waiting[0]["behind"], True)
    check(done.wait(30) and flow_events(got, "exit")[-1]["code"] == 0,
          "taking it over (that entry's stop, confirmed) lets the message through")
    holder.kill()


def moved_earlier(e, api, task, name, keys, s3, group):
    """A conversation an earlier Flow moved to a fresh session it prepared but never used: saved as that Flow left it
    (agent-sessions.json: the new session not started, its handover note `seed`, the old session `rolled`; a
    `summarised` line in the transcript)."""
    print("== a conversation an earlier Flow moved to a fresh session carries on from there, from the app")
    new = "99999999-9999-4999-8999-999999999999"
    seed = os.path.join(task, "sessions", "%s.seed.md" % new)
    os.makedirs(os.path.dirname(seed), exist_ok=True)
    open(seed, "w").write(
        "Flow: this conversation grew long, so it carries on in a fresh session. Below are how it began, what was "
        "decided on the change, a summary of what was said, and the last exchanges word for word.\n\n"
        "How it began:\n\nFindings pass: the findings of this change, one at a time.\n\n"
        "Summary of what was said:\nThe person asked how tax is worked out on discounted orders.\n\n"
        "The last exchanges, word for word:\n\nThe user: So what about tax on discounted orders?\n\nYou: On the "
        "discounted amount.\n")
    transcript = transcript_of(task, "thread", s3)
    with open(transcript, "a") as f:
        f.write(json.dumps({"type": "flow", "event": "summarised", "at": "2026-12-01T10:00:00", "kind": "thread", "kept": {
            "summary": "The person asked how tax is worked out on discounted orders.", "preferences": [],
            "record_items": 1, "verbatim_turns": 3}}) + "\n")
    entries = sessions_file(task)
    for sid, entry in entries.items():
        if entry.get("native") == group:
            entries[sid] = dict(entry, native=new, started=False, seed=seed, rolled=group)
    json.dump(entries, open(os.path.join(task, "agent-sessions.json"), "w"))
    lines = turn_lines(api, name, keys["BUG-3"], "And for an order with two codes?")
    said = prompts(e, "thread")[-1]
    argv = json.loads(open(os.path.join(e.count, "live-argv")).read().splitlines()[-1])
    entry = sessions_file(task)[s3]
    check(flow_events(lines, "exit")[-1]["code"] == 0 and said["prompt"].startswith("Flow: this conversation grew long")
          and "Summary of what was said:" in said["prompt"] and "The last exchanges, word for word:" in said["prompt"]
          and said["prompt"].rstrip().endswith("And for an order with two codes?")
          and argv[argv.index("--session-id") + 1] == new,
          "the first message starts the prepared session with its handover note, then the person's words")
    check(entry["native"] == new and entry.get("started") is True and not entry.get("seed") and entry.get("rolled") == group,
          "the session is noted as started, the note used up, the link to the old session kept (%s)"
          % {k: v for k, v in entry.items() if k != "code"})
    starts = counter(e.count, "live-start")
    turn_lines(api, name, keys["BUG-3"], "Thanks, and with free shipping?")
    said = prompts(e, "thread")[-1]
    check(said["resume"] is True and "grew long" not in said["prompt"] and counter(e.count, "live-start") == starts
          and sessions_file(task)[s3]["native"] == new,
          "the next message continues that session, without the note")
    turn_lines(api, name, keys["BUG-3"], "How big is the fix again?")
    said = prompts(e, "thread")[-1]["prompt"]
    check("From earlier in this conversation (Flow found it in the full record, from before the summary):" in said
          and "The user: How big is the fix?" in said and sessions_file(task)[s3]["native"] == new,
          "a message about something said before the summary brings that exchange along (%s)" % said[:200])
    marks = [l for l in open(transcript) if '"summarised"' in l]
    check(len(marks) == 1, "and no new summary line is written")


def plan_chat_test():
    print("== the plan chat stays in its session however long it gets")
    e = pass_env("sessions-plan")
    left = old_settings(e, "sessions-plan", idle_minutes=7)
    open(e.repo + "/shop/cart.py", "w").write("def total(items):\n    return sum(items)\n")
    commit_all(e, "init")
    e.git("checkout", "-qb", "feature")
    e.run("plan", "feature", "--turn", "--message", "Round the totals", env={"FAKE_PLAN_ANSWER": "yes"}, expect=None)
    task = os.path.join(e.work, "feature")
    sid = json.load(open(os.path.join(task, "state.json")))["stages"]["plan"]["session_id"]
    api = card_api(e, more=left)
    try:
        check(api.live_settings()["idle_minutes"] == 7 and "rollover_tokens" not in api.live_settings(),
              "the service reads the settings beside the old token limit, and no limit")
        open(os.path.join(e.count, "turn-context"), "w").write("150000")
        list(api.session_turn("feature", "plan", {"message": "And the receipts?"}))
        time.sleep(2)
        lines = list(api.session_turn("feature", "plan", {"message": "To two places?"}))
        never_moved(e, task, "plan", sid, lines, "the plan chat")
    finally:
        if os.path.exists(os.path.join(e.count, "turn-context")):
            os.unlink(os.path.join(e.count, "turn-context"))
        api.live_close()


# ---------------------------------------------------------------------------------------------------- other passes


def commit_all(e, words):
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", words)


def pr_thread(n, line, comments):
    """A review thread as the stand-in gh gives it (FAKE_THREADS)."""
    return {"id": "PRRT_%d" % n, "isResolved": False, "isOutdated": False, "path": "shop/cart.py", "line": line,
            "originalLine": line, "comments": {"nodes": [
                {"databaseId": n * 100 + i, "author": {"login": who}, "body": body,
                 "url": "https://github.com/acme/shop/pull/7#discussion_r%d" % (n * 100),
                 "createdAt": "2026-10-01T00:00:00Z", "diffHunk": "@@ -5,2 +5,2 @@"}
                for i, (who, body) in enumerate(comments)]}}


def pass_env(name):
    e = rt.Env(name)
    e.env["CLAUDE_CONFIG_DIR"] = os.path.join(rt.TMP, name, "claude-home")
    os.makedirs(e.env["CLAUDE_CONFIG_DIR"])
    e.env["FAKE_PR_BRANCH"] = "feature"
    e.git("init", "-q", "-b", "main")
    os.makedirs(e.repo + "/shop")
    return e


def comments_test():
    print("== the reviewers' comments on the person's own PR: one pass, each comment's brief, decisions said once")
    e = pass_env("sessions-comments")
    e.env.update(FAKE_PR_AUTHOR="me", FAKE_THREADS=os.path.join(rt.TMP, "sessions-comments", "threads.json"))
    open(e.repo + "/shop/cart.py", "w").write(
        "def total(items):\n    return sum(items)\n\n\ndef average(items):\n    return total(items) / len(items)\n")
    commit_all(e, "init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/shop/cart.py", "a").write("\n\ndef discount(items, code):\n    return total(items) * 0.8\n")
    commit_all(e, "change")
    e.run("plan", "feature", env={"FAKE_PLAN_ANSWER": "yes"}, expect=None)
    json.dump([pr_thread(1, 6, [("lead", "an empty list breaks this"), ("sam", "only from the API?")]),
               pr_thread(2, 10, [("lead", "where does the code come from?")])], open(e.env["FAKE_THREADS"], "w"))
    e.run("address", "--threads", "--json", expect=None)
    e.run("address", "--prepare", expect=None)
    api = card_api(e)
    try:
        lines = turn_lines(api, "feature", "pr:PRRT_1", "Is this real?")
        first = (prompts(e, "thread") or [{"prompt": ""}])[-1]["prompt"]
        check(flow_events(lines, "exit")[-1]["code"] == 0 and first.startswith("Review comments pass:")
              and "“lead on shop/cart.py:6: an empty list breaks this”; “lead on shop/cart.py:10: where does the code "
              "come from?”" in first and "+def discount(items, code):" in first and "Fix it" in first,
              "a comment's first question opens its pass: the comments, how to answer, and the change's diff once")
        check("Brief for the review comment “lead on shop/cart.py:6: an empty list breaks this”" in first
              and "- lead: an empty list breaks this\n- sam: only from the API?" in first
              and "- Flow proposes: fix it" in first and "The change: The average of an empty list is 0." in first
              and "   6      return total(items) / len(items)" in first,
              "its brief has the reviewer's words in order, Flow's proposal, and the code at the line as it is now")
        check(len(flow_events(lines, "answered")) == 1, "the stream says when the answer is whole")
        task = os.path.join(e.work, "feature")
        group = sessions_file(task)[thread_sid(task, "pr:PRRT_1")]["native"]
        saved = json.load(open(os.path.join(e.work, "address-feature", "threads.json")))["threads"]
        r = e.run("address", "--decide", next(x["key"] for x in saved if x["id"] == "PRRT_1"), "--action", "skip", "--note", "the next PR covers it",
                  "--json", expect=None)
        starts = counter(e.count, "live-start")
        turn_lines(api, "feature", "pr:PRRT_2", "And this one?")
        said = prompts(e, "thread")[-1]["prompt"]
        check(not said.startswith("Review comments pass:") and sessions_file(task)[thread_sid(task, "pr:PRRT_2")][
            "native"] == group and counter(e.count, "live-start") == starts,
              "the next comment goes into the same running session, even after one was decided")
        check("Decided since: “lead on shop/cart.py:6: an empty list breaks this” → skip it: the next PR covers it"
              in said and "Brief for the review comment “lead on shop/cart.py:10: where does the code come from?”"
              in said and said.rstrip().endswith("about “lead on shop/cart.py:10: where does the code come from?”: "
                                                 "And this one?"),
              "with the decision made since in one line, and its own brief (%s)" % (r.stdout + r.stderr).strip()[-200:])
    finally:
        api.live_close()
    terminal_after_move(e, os.path.join(e.work, "feature"))


def terminal_after_move(e, task):
    print("== the terminal picks up a conversation an earlier Flow moved: the session it prepared, started with its note")
    sid = json.load(open(os.path.join(task, "state.json")))["stages"]["plan"]["session_id"]
    new, seed = "66666666-6666-4666-8666-666666666666", os.path.join(task, "sessions", "plan.seed.md")
    os.makedirs(os.path.dirname(seed), exist_ok=True)
    open(seed, "w").write("Flow: this conversation grew long. Summary of what was said: rounding was settled.\n")
    entries = sessions_file(task)
    entries[sid] = {"runner": "claude", "native": new, "started": False, "seed": seed, "rolled": sid}
    json.dump(entries, open(os.path.join(task, "agent-sessions.json"), "w"))
    e.run("plan", "round the totals too", env={"FAKE_PLAN_ANSWER": "yes"}, expect=None)
    said = open(os.path.join(e.count, "plan-prompt")).read()
    check(not said.startswith("RESUME ") and said.startswith("Flow: this conversation grew long")
          and "round the totals too" in said and sessions_file(task)[sid].get("started") is True,
          "the first terminal turn starts the new session with the seed and the person's words")
    e.run("plan", "and the receipts", env={"FAKE_PLAN_ANSWER": "yes"}, expect=None)
    said = open(os.path.join(e.count, "plan-prompt")).read()
    check(said.startswith("RESUME ") and "and the receipts" in said and "grew long" not in said,
          "the next one resumes it, the seed never given twice")


def review_findings_test():
    print("== a review of someone else's PR: its findings go through one pass, with briefs and decisions since")
    e = pass_env("sessions-review")
    open(e.repo + "/shop/pricing.py", "w").write("def total(cart):\n    return sum(cart)\n")
    open(e.repo + "/shop/api.py", "w").write("def quote(cart):\n    return total(cart)\n")
    commit_all(e, "init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/shop/pricing.py", "a").write("\n\ndef shipping(sub):\n    return 0 if sub >= 50 else 5\n")
    open(e.repo + "/shop/api.py", "a").write("\n\ndef apply(code):\n    return lookup(code)\n")
    commit_all(e, "change")
    e.git("checkout", "-q", "main")
    e.run("review", "https://github.com/acme/app/pull/7", "--no-triage", "--no-test", "--no-doc",
          env={"FAKE_REVIEW_FINDINGS": json.dumps({"review-bugs": FINDINGS, "*": []})}, expect=None)
    task = os.path.join(e.work, "review-feature")
    where = json.load(open(os.path.join(task, "state.json")))["worktree"]
    status = e.json("status", "--json", cwd=where)
    keys = {f["id"]: f["key"] for f in status["findings"]["open"]}
    check(sorted(keys) == ["BUG-1", "BUG-2", "BUG-3"], "the review has three findings to decide (%s)" % sorted(keys))
    if sorted(keys) != ["BUG-1", "BUG-2", "BUG-3"]:
        return
    api = card_api(e)
    try:
        lines = turn_lines(api, "review-feature", keys["BUG-2"], "Is this real?")
        first = (prompts(e, "thread") or [{"prompt": ""}])[-1]["prompt"]
        check(flow_events(lines, "exit")[-1]["code"] == 0 and first.startswith("Findings pass:")
              and "someone else's PR" in first and "Comment on it" in first and "+def shipping(sub):" in first
              and "Brief for the finding “Free shipping kept after the discount”" in first,
              "a review finding's first question opens a review's pass, with the finding's brief")
        group = sessions_file(task)[thread_sid(task, keys["BUG-2"])]["native"]
        e.run("decide", keys["BUG-2"], "drop", "--reason", "shipping is out of scope", cwd=where, expect=None)
        turn_lines(api, "review-feature", keys["BUG-3"], "And this one?")
        said = prompts(e, "thread")[-1]["prompt"]
        check(sessions_file(task)[thread_sid(task, keys["BUG-3"])]["native"] == group
              and "Decided since: “Free shipping kept after the discount” → drop it" in said
              and "Brief for the finding “Tax charged before the discount”" in said,
              "the next finding shares the session, told the decision since in one line")
        open(os.path.join(e.count, "thread-decide.json"), "w").write(json.dumps(
            {"choice": "Comment on it", "why": "ask why tax comes first", "about": "Tax charged before the discount"}))
        lines = turn_lines(api, "review-feature", keys["BUG-3"], "Ask the author why tax comes first")
        rec = flow_events(lines, "recorded")
        d = {x["key"]: x for x in e.json("status", "--json", cwd=where)["triage"]["decisions"]}.get(keys["BUG-3"], {})
        check("Comment on it or Drop it (asking the author something is Comment on it)" in first
              and rec and rec[0]["finding"]["decision"] == "comment" and d.get("decision") == "comment"
              and d.get("said") == "ask why tax comes first" and d.get("decided_in") == "thread",
              "deciding in the review's pass records it as the row's Comment on it, with the person's note (%s)" % d)
    finally:
        api.live_close()


ROUND = [
    {"id": "BUG-11", "file": "shop/refund.py", "line": 2, "severity": "high", "title": "Refunds round down to the cent",
     "problem": "int() drops the fraction.", "fix": "Round half up.", "who": "every refund"},
    {"id": "BUG-12", "file": "shop/refund.py", "line": 2, "severity": "medium",
     "title": "A refund above the total goes through", "problem": "Nothing caps it.", "fix": "Cap it at the total.",
     "who": "support staff"},
]


def follow_up_round(e, task, where):
    """One comment of yours on the PR, the author's push, and the follow-up round on it: its own review finds ROUND."""
    path = os.path.join(task, "state.json")
    state = json.load(open(path))
    state["review"].setdefault("posted_comments", []).append("BUG-1|shop/api.py|5")
    json.dump(state, open(path, "w"))
    e.env["FAKE_THREADS"] = os.path.join(e.count, "threads.json")
    json.dump([{"id": "T9", "isResolved": False, "isOutdated": False, "path": "shop/api.py", "line": 5,
                "originalLine": 5, "comments": {"nodes": [{
                    "databaseId": 1, "author": {"login": "lead"}, "body": "Spend it when ordered.",
                    "url": "https://github.com/acme/app/pull/7#discussion_r9", "createdAt": "t", "diffHunk": ""}]}}],
              open(e.env["FAKE_THREADS"], "w"))
    open(e.repo + "/shop/refund.py", "w").write("def refund(amount):\n    return int(amount)\n")
    commit_all(e, "author adds refunds")
    found = json.dumps({"review-bugs": ROUND, "*": []})
    return e.run("followup", "--no-test", cwd=where, env={"FAKE_REVIEW_FINDINGS": found}, expect=None)


def review_round_test():
    print("== a review's follow-up round: its findings are items of the pass open then, never asked cold")
    e = pass_env("sessions-round")
    open(e.repo + "/shop/pricing.py", "w").write("def total(cart):\n    return sum(cart)\n")
    open(e.repo + "/shop/api.py", "w").write("def quote(cart):\n    return total(cart)\n")
    commit_all(e, "init")
    e.git("checkout", "-qb", "feature")
    open(e.repo + "/shop/pricing.py", "a").write("\n\ndef shipping(sub):\n    return 0 if sub >= 50 else 5\n")
    open(e.repo + "/shop/api.py", "a").write("\n\ndef apply(code):\n    return lookup(code)\n")
    commit_all(e, "change")
    e.run("review", "https://github.com/acme/app/pull/7", "--no-triage", "--no-test",
          env={"FAKE_REVIEW_FINDINGS": json.dumps({"review-bugs": FINDINGS, "*": []})}, expect=None)
    task = os.path.join(e.work, "review-feature")
    where = json.load(open(os.path.join(task, "state.json")))["worktree"]
    keys = {f["id"]: f["key"] for f in e.json("status", "--json", cwd=where)["findings"]["open"]}
    check(sorted(keys) == ["BUG-1", "BUG-2", "BUG-3"], "the review has three findings to decide (%s)" % sorted(keys))
    if sorted(keys) != ["BUG-1", "BUG-2", "BUG-3"]:
        return
    api = card_api(e)
    name = "review-feature"

    def passes():
        return [p for p in json.load(open(os.path.join(task, "passes.json"))).values() if p.get("kind") == "findings"]
    try:
        turn_lines(api, name, keys["BUG-2"], "Is this real?")
        group = sessions_file(task)[thread_sid(task, keys["BUG-2"])]["native"]
        before = passes()
        r = follow_up_round(e, task, where)
        status = e.json("status", "--json", cwd=where)
        later = [f["key"] for f in status["followup"]["findings"]]
        open_now = status["followup"]["undecided"]
        landed = len(later) == 2 and set(later) <= set(open_now) and len(open_now) == 5
        check(landed, "the round's two findings are open to decide with the review's own (%r)%s"
              % (open_now, "" if landed else ": " + " ".join((r.stdout + r.stderr).split())[-300:]))

        print("== the review's main chat counts them, and knows where a round's finding is")
        e.run("discuss", "--turn", "--message", "How many are left?", cwd=where, expect=None)
        said = (prompts(e, "discuss") or [{"prompt": ""}])[-1]["prompt"]
        check("Findings open for the user to decide: 5" in said and all(k in said for k in later)
              and "round-<n>/findings.json" in said,
              "the chat is told the five the app shows, the round's among them (%s)"
              % next((l for l in said.splitlines() if "Findings open" in l), said[-300:]))

        print("== the last finding before them starts the round's group, and the round's first goes into it")
        last = before[0]["groups"][-1][-1] if before else None
        check(last and last != keys["BUG-2"], "the pass's last finding is one not asked yet (%r)" % before)
        starts = counter(e.count, "live-start")
        lines = turn_lines(api, name, last, "And this one?")
        said = prompts(e, "thread")[-1]["prompt"]
        check(sessions_file(task)[thread_sid(task, last)]["native"] == group
              and "Brief for the finding “%s”" % before[0]["titles"][last] in said,
              "a finding of the first review asked after the round stays in its group's session")
        check(wait_for(lambda: counter(e.count, "live-start") == starts + 1, 30),
              "reaching its group's last finding starts the next group, the round's, while the person reads (%d)"
              % (counter(e.count, "live-start") - starts))
        starts = counter(e.count, "live-start")
        lines = turn_lines(api, name, later[0], "Is this real?")
        said = prompts(e, "thread")[-1]["prompt"]
        native = sessions_file(task).get(thread_sid(task, later[0]), {}).get("native")
        check(flow_events(lines, "exit")[-1]["code"] == 0 and said.startswith("Findings pass:")
              and "“Refunds round down to the cent”; “A refund above the total goes through”" in said
              and "+def refund(amount):" in said
              and "Brief for the finding “Refunds round down to the cent”" in said
              and said.rstrip().endswith("about “Refunds round down to the cent”: Is this real?"),
              "a round's finding goes through its pass: the group's opening with the code as it is now, and its brief")
        check(native and native not in (group, thread_sid(task, later[0])) and counter(e.count, "live-start") == starts
              and flow_events(lines, "timing")[-1].get("live") is True,
              "into the session already started for it, no agent started on Send")
        after = passes()
        check(len(before) == len(after) == 1 and after[0]["groups"][:len(before[0]["groups"])] == before[0]["groups"]
              and after[0]["groups"][len(before[0]["groups"]):] == [later],
              "the round's findings joined the pass open then as its next group, the earlier groups as they were "
              "(%r -> %r)" % ([p["groups"] for p in before], [p["groups"] for p in after]))

        print("== every finding open to decide is an item of the pass; a round's decision is said once")
        e.run("decide", later[0], "comment", cwd=where, expect=None)
        turn_lines(api, name, later[1], "And the cap?")
        said = prompts(e, "thread")[-1]["prompt"]
        check(native and sessions_file(task).get(thread_sid(task, later[1]), {}).get("native") == native
              and "Decided since: “Refunds round down to the cent” → comment on it" in said
              and "Brief for the finding “A refund above the total goes through”" in said,
              "the round's next finding shares its session, told the decision on the first since")
        for key in set(keys.values()) - {keys["BUG-2"], last}:
            turn_lines(api, name, key, "And this?")
        undecided = e.json("status", "--json", cwd=where)["followup"]["undecided"]
        listed = {k for p in passes() for k in p["keys"]}
        asked = {k: sessions_file(task).get(thread_sid(task, k), {}).get("pass_id") for k in undecided}
        check(undecided and set(undecided) <= listed and all(asked.values()),
              "every finding the app lists to decide was asked through the pass (%r)" % asked)
    finally:
        api.live_close()


def repo_chat_test():
    print("== a repository chat: its next turn prepared ahead too, so Send only hands the words over")
    e = pass_env("sessions-repochat")
    open(e.repo + "/shop/cart.py", "w").write("def total(items):\n    return sum(items)\n")
    commit_all(e, "init")
    cid = e.json("repo-chat", "--new", "--repo", e.repo, "--json")["id"]
    api = card_api(e)
    try:
        lines = list(api.repo_chats_route("POST", [cid, "turn"], {"message": "What does the cart add up?"})[1])
        check(flow_events(lines, "exit")[-1]["code"] == 0 and len(flow_events(lines, "answered")) == 1,
              "a repository chat's turn answers, and says when the answer is whole")
        code, out = api.repo_chats_route("POST", [cid, "warm"], {})
        check(code == 200 and out == {"warmed": False}, "a warm while its next turn is already prepared starts nothing")
        time.sleep(3)
        heard = len(arrivals(e.count))
        sent = time.time()
        lines = list(api.repo_chats_route("POST", [cid, "turn"], {"message": "And with tax?"})[1])
        got = arrivals(e.count)
        took = (got[heard] - sent) * 1000 if len(got) > heard else None
        timing = flow_events(lines, "timing")[-1]
        check(flow_events(lines, "exit")[-1]["code"] == 0 and timing.get("prepared") is True
              and timing.get("live") is True and took is not None and timing.get("before_spawn", 1000) < 100,
              "the next message goes to the turn prepared when the last one ended and the agent kept running: under "
              "100 ms of Flow's own (%s ms; it reached the agent %s ms after Send)"
              % (timing.get("before_spawn"), int(took) if took is not None else "never"))
    finally:
        api.live_close()


def linked_card(name):
    """An invented card built by the stand-ins as a build now leaves one: the plan says which behaviour its question is
    about, and the build which ones it left the plan for. Returns (e, its folder)."""
    e = rt.Env(name)
    e.env["CLAUDE_CONFIG_DIR"] = os.path.join(rt.TMP, name, "claude-home")
    os.makedirs(e.env["CLAUDE_CONFIG_DIR"])
    e.git("init", "-q", "-b", "main")
    open(e.repo + "/calc.js", "w").write("orig\n")
    e.git("add", ".")
    e.git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init")
    e.git("checkout", "-qb", "ABC-123")
    task = os.path.join(e.work, "ABC-123")
    env = {"FAKE_PLAN_ANSWER": "round half up", "FAKE_AUTOFIX": "", "FAKE_REVIEW_FINDINGS": json.dumps({"*": []}),
           "FAKE_DEVIATIONS": json.dumps([
               {"summary": "The page rounds to one place, not two", "reason": "the column is narrow", "about": ["A1", "Q1"],
                "expect": [{"what": "The average shows one decimal", "via": "screen"}]},
               {"summary": "The helper stays in calc.js", "reason": "one caller", "about": [], "expect": []}])}
    e.run("plan", "ABC-123", env=env, expect=None)
    plan = os.path.join(task, "plan.md")
    text = open(plan).read()
    open(plan, "w").write(text.replace('"id": "Q1",', '"id": "Q1", "about": ["A1"],'))
    for step in (["approve"], ["run"]):
        e.run(*step, env=env, expect=None)
    return e, task


TODAY = "before you answer, and answer plainly"  # how an opening without a brief says to read the files first
ROUNDS = "The page rounds to one place, not two"


def linked_test():
    print("== a decision's and a behaviour's first question comes with what the record links to it")
    e, task = linked_card("sessions-linked")
    name = "ABC-123"
    rec = e.json("status", "--json", cwd=e.repo)["record"]
    about = {d["id"]: d["about"] for d in rec["decisions"]}
    check(about.get("plan:Q1") == ["A1"] and about.get("deviation:1") == ["A1"]
          and "deviation:1" in next(b for b in rec["behaviours"] if b["id"] == "A1")["decisions"],
          "the plan's question and the build's own choice are about the behaviour each named (%s)" % about)
    vectors = json.load(open(os.path.join(HERE, "fixtures", "passage-keys.json")))
    flow = load_flow()
    check(all(flow.passage_key(w, t) == k for w, t, k in vectors),
          "the engine makes a passage's key as the app does (app/tests/unit/record.test.ts reads the same list)")
    asked = {"decision": "%s/plan:Q1" % name, "deviation": "%s/deviation:1" % name,
             "behaviour": flow.passage_key("behaviour A1", ""), "built row": flow.passage_key("behaviour R1", "")}
    api = card_api(e)
    try:
        for what, key in asked.items():
            lines = turn_lines(api, name, key, "why?")
            said = prompts(e, "thread")[-1]["prompt"]
            check("Flow has put what the card's record links to this below" in said and TODAY not in said
                  and ROUNDS in said and "The average of no numbers is 0." in said and "// implement attempt 1" in said
                  and said.rstrip().endswith("The user: why?"),
                  "%s: its opening has where the build left the plan, what was built and the code" % what)
            check("BUILT DIFFERENTLY: %s" % ROUNDS in said and "- The helper stays in calc.js" in said,
                  "%s: what touches it stands under it, and what nothing links is listed" % what)
            check(flow_events(lines, "timing")[-1].get("brief") == "linked", "%s: the turn's timing says so" % what)
        other = turn_lines(api, name, "ask:dddd4444", "what is this?")
        said = prompts(e, "thread")[-1]["prompt"]
        check(TODAY in said and "links to this below" not in said
              and flow_events(other, "timing")[-1].get("brief") == "not_an_item",
              "a highlighted passage opens as it always did: the agent reads the files")

        print("== its agent starts when the question box opens, with no message, and the first question goes to it")
        key = "%s/walkthrough:DC1" % name
        starts, heard = counter(e.count, "live-start"), len(arrivals(e.count))
        api.warm(name, ["thread", key, "--turn"])
        check(wait_for(lambda: counter(e.count, "live-start") == starts + 1) and len(arrivals(e.count)) == heard,
              "opening the box starts one agent and sends it nothing")
        time.sleep(1.5)
        lines = turn_lines(api, name, key, "where is it?")
        check(flow_events(lines, "exit")[-1]["code"] == 0 and counter(e.count, "live-start") == starts + 1
              and len(arrivals(e.count)) == heard + 1 and flow_events(lines, "timing")[-1].get("prepared") is True,
              "the first question goes to that one: no second start")
        sid = thread_sid(task, key)
        lines = list(api.thread_turn(name, key, {"message": "start over", "new": True}))
        check(flow_events(lines, "exit")[-1]["code"] == 0 and thread_sid(task, key) != sid,
              "a conversation started over has a session of its own")

        print("== without the links, or with code newer than the walkthrough, the agent reads the files as before")
        file = os.path.join(task, "deviations.md")
        kept = open(file).read()
        open(file, "w").write(kept.replace('"about": ["A1", "Q1"], ', ""))
        for key in (asked["decision"], asked["behaviour"]):
            lines = list(api.thread_turn(name, key, {"message": "and now?", "new": True}))
            said = prompts(e, "thread")[-1]["prompt"]
            check(TODAY in said and "links to this below" not in said
                  and flow_events(lines, "timing")[-1].get("brief") == "deviations_unlinked",
                  "a card built before builds said what they touch: today's opening (%s)" % key)
        open(file, "w").write(kept)
        open(e.repo + "/calc.js", "a").write("// edited elsewhere\n")
        lines = list(api.thread_turn(name, asked["behaviour"], {"message": "and now?", "new": True}))
        check(TODAY in prompts(e, "thread")[-1]["prompt"]
              and flow_events(lines, "timing")[-1].get("brief") == "walkthrough_behind",
              "the code changed since the walkthrough: today's opening")
    finally:
        api.live_close()


def main():
    which = sys.argv[1:] or ["unit", "card", "passes", "plan", "linked"]
    try:
        if "unit" in which:
            unit_test()
            briefs_unit_test()
            linked_brief_unit_test()
        if {"card", "passes", "plan", "linked"} & set(which):
            rt.setup_home()
            os.environ["FLOW_AGENT_CHROME"] = os.path.join(rt.BIN, "chrome")
        if "card" in which:
            card_test()
        if "passes" in which:
            comments_test()
            review_findings_test()
            review_round_test()
            repo_chat_test()
        if "plan" in which:
            plan_chat_test()
        if "linked" in which:
            linked_test()
    finally:
        import shutil
        shutil.rmtree(rt.TMP, ignore_errors=True)
    failures = rt.failures
    print("\n%s" % ("ALL PASSED" if not failures else "%d FAILED:\n  %s" % (len(failures), "\n  ".join(failures))))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
